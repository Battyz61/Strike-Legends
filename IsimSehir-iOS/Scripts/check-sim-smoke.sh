#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != Darwin ]] || ! xcrun --find xcodebuild >/dev/null 2>&1 || ! xcrun --find simctl >/dev/null 2>&1; then
  echo 'Mac, tam Xcode ve iOS Simulator (simctl) kurulumu gerekiyor.' >&2
  exit 2
fi

OUT_DIR="${SIM_SMOKE_OUTPUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/isimsehir-sim-smoke.XXXXXX")}"
mkdir -p "$OUT_DIR"
DERIVED="$(mktemp -d "${TMPDIR:-/tmp}/isimsehir-sim-derived.XXXXXX")"
RELAY_PID=""
PEER_PID=""
BOOTED_BY_SCRIPT=0
UDID=""

cleanup() {
  if [[ -n "$PEER_PID" ]]; then kill "$PEER_PID" 2>/dev/null || true; fi
  if [[ -n "$RELAY_PID" ]]; then kill "$RELAY_PID" 2>/dev/null || true; fi
  if [[ -n "$UDID" ]]; then
    xcrun simctl terminate "$UDID" com.batuhantysz.IsimSehir 2>/dev/null || true
    if [[ "$BOOTED_BY_SCRIPT" -eq 1 ]]; then
      xcrun simctl shutdown "$UDID" 2>/dev/null || true
    fi
  fi
  rm -rf "$DERIVED"
}
trap cleanup EXIT

echo "=== Xcode & Proje Doğrulama ==="
xcodebuild -version | tee "$OUT_DIR/xcode-version.txt"
plutil -lint Info.plist PrivacyInfo.xcprivacy IsimSehir.xcodeproj/project.pbxproj

echo "=== Mevcut iPhone Simülatör Seçimi ==="
SIM_INFO="$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
data = json.load(sys.stdin)
candidates = []
for runtime, devs in data.get("devices", {}).items():
    if "iOS" not in runtime:
        continue
    m = re.search(r"iOS-(\d+)-(\d+)", runtime)
    ver = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
    for d in devs:
        if not d.get("isAvailable", False):
            continue
        name = d.get("name", "")
        if "iPhone" not in name:
            continue
        booted = 1 if d.get("state") == "Booted" else 0
        # Prefer standard non-SE/non-mini models on newest iOS runtime
        standard = 0 if ("SE" in name or "mini" in name) else 1
        candidates.append((booted, ver, standard, name, d["udid"], d.get("state", "")))
if not candidates:
    sys.exit("Uygun iPhone simulatoru bulunamadi.")
candidates.sort(reverse=True)
chosen = candidates[0]
print(f"{chosen[4]}\t{chosen[3]}\t{chosen[5]}")
')"
UDID="$(printf '%s' "$SIM_INFO" | cut -f1)"
SIM_NAME="$(printf '%s' "$SIM_INFO" | cut -f2)"
SIM_STATE="$(printf '%s' "$SIM_INFO" | cut -f3)"
echo "Seçilen simülatör: $SIM_NAME ($UDID, durum=$SIM_STATE)" | tee "$OUT_DIR/simulator.txt"

if [[ "$SIM_STATE" != "Booted" ]]; then
  xcrun simctl boot "$UDID"
  BOOTED_BY_SCRIPT=1
fi
xcrun simctl bootstatus "$UDID" -b

list_crash_reports() {
  find "$HOME/Library/Logs/DiagnosticReports" -maxdepth 2 \
    \( -name 'IsimSehir*.ips' -o -name 'IsimSehir*.crash' -o -name 'IsimSehir*.hang' \) \
    2>/dev/null | sort || true
}
list_crash_reports > "$OUT_DIR/crashes-before.txt"

echo "=== Simulator SDK Debug Derlemesi ==="
xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir -configuration Debug \
  -destination "id=$UDID" -sdk iphonesimulator -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
  DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
  build > "$OUT_DIR/xcodebuild-sim-build.log" 2>&1

APP="$DERIVED/Build/Products/Debug-iphonesimulator/IsimSehir.app"
test -x "$APP/IsimSehir"
xcrun simctl install "$UDID" "$APP"

echo "=== 3x Soğuk Açılış / Yeniden Başlatma ve Donma-Çökme Kontrolü ==="
for cycle in 1 2 3; do
  xcrun simctl terminate "$UDID" com.batuhantysz.IsimSehir 2>/dev/null || true
  LAUNCH_OUT="$(xcrun simctl launch "$UDID" com.batuhantysz.IsimSehir)"
  PID="$(printf '%s' "$LAUNCH_OUT" | awk '{print $NF}')"
  echo "Döngü $cycle: $LAUNCH_OUT" | tee -a "$OUT_DIR/cold-launch.log"
  sleep 3
  if ! ps -p "$PID" >/dev/null 2>&1; then
    echo "HATA: Döngü $cycle içinde uygulama (PID $PID) açılışta kapandı." >&2
    exit 1
  fi
  if [[ "$cycle" -eq 1 ]]; then
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/cold-launch-1.png" || true
  fi
  xcrun simctl terminate "$UDID" com.batuhantysz.IsimSehir 2>/dev/null || true
  sleep 1
done

list_crash_reports > "$OUT_DIR/crashes-after-launch.txt"
NEW_LAUNCH_CRASHES="$(comm -13 "$OUT_DIR/crashes-before.txt" "$OUT_DIR/crashes-after-launch.txt" || true)"
if [[ -n "$NEW_LAUNCH_CRASHES" ]]; then
  echo "HATA: Soğuk açılış sırasında yeni çökme/donma raporu oluştu:" >&2
  echo "$NEW_LAUNCH_CRASHES" >&2
  exit 1
fi

echo "=== Yerel İzole RoomRelay + Host Peer Başlatılıyor ==="
if ! command -v node >/dev/null 2>&1; then
  echo "HATA: Yerel RoomRelay testi için 'node' zorunludur; sessiz skip yapılamaz." >&2
  exit 1
fi
for required_file in ../cloudflare/room-relay.js Scripts/local-relay-server.mjs Scripts/sim-relay-peer.mjs Scripts/parse-relay-ready.py; do
  if [[ ! -f "$required_file" ]]; then
    echo "HATA: Gerekli yerel relay test dosyası eksik: $required_file" >&2
    exit 1
  fi
done

RELAY_LOG="$OUT_DIR/local-relay.log"
PEER_LOG="$OUT_DIR/sim-relay-peer.log"
ROOM_CODE="654321"
RELAY_PORT=""

node Scripts/local-relay-server.mjs > "$RELAY_LOG" 2>&1 &
RELAY_PID="$!"
for _ in $(seq 1 60); do
  if RELAY_PORT="$(python3 Scripts/parse-relay-ready.py --mode relay "$RELAY_LOG" 2>/dev/null)"; then
    break
  fi
  if ! kill -0 "$RELAY_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if [[ -z "$RELAY_PORT" ]]; then
  echo "HATA: Yerel RoomRelay hazır JSON kaydı okunamadı." >&2
  cat "$RELAY_LOG" >&2 || true
  exit 1
fi

if ! curl -fsS --max-time 3 "http://127.0.0.1:$RELAY_PORT/" >/dev/null; then
  echo "HATA: Yerel RoomRelay HTTP uç noktası (127.0.0.1:$RELAY_PORT) yanıt vermedi." >&2
  cat "$RELAY_LOG" >&2 || true
  exit 1
fi

RELAY_PORT="$RELAY_PORT" ROOM_CODE="$ROOM_CODE" HOST_NAME="SimHost" \
  node Scripts/sim-relay-peer.mjs > "$PEER_LOG" 2>&1 &
PEER_PID="$!"
PEER_OK=0
for _ in $(seq 1 60); do
  if python3 Scripts/parse-relay-ready.py --mode peer --room "$ROOM_CODE" "$PEER_LOG" >/dev/null 2>&1; then
    PEER_OK=1
    break
  fi
  if ! kill -0 "$PEER_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if [[ "$PEER_OK" -ne 1 ]]; then
  echo "HATA: Yerel sim-relay-peer hazır JSON kaydı okunamadı." >&2
  cat "$PEER_LOG" >&2 || true
  exit 1
fi
echo "Yerel izole relay hazır: ws://127.0.0.1:$RELAY_PORT (oda $ROOM_CODE)" | tee -a "$OUT_DIR/cold-launch.log"

echo "=== XCUITest Koşusu (IsimSehirUITests) ==="
XCTEST_ENV=(
  "TEST_RUNNER_ISIMSEHIR_TEST_RELAY_BASE=ws://127.0.0.1:$RELAY_PORT"
  "TEST_RUNNER_ISIMSEHIR_TEST_HTTP_BASE=http://127.0.0.1:$RELAY_PORT"
  "TEST_RUNNER_ISIMSEHIR_TEST_ROOM_CODE=$ROOM_CODE"
)

env "${XCTEST_ENV[@]}" xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir \
  -configuration Debug -destination "id=$UDID" -sdk iphonesimulator \
  -derivedDataPath "$DERIVED" -only-testing:IsimSehirUITests \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
  DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
  test > "$OUT_DIR/xcodebuild-uitest.log" 2>&1 || {
    echo "HATA: XCUITest başarısız oldu. Son 80 satır:" >&2
    tail -n 80 "$OUT_DIR/xcodebuild-uitest.log" >&2 || true
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/uitest-failure.png" || true
    exit 1
  }

if grep -Eqi 'testDebugLocalRelayRoomRoundAndVoting.*skipped' "$OUT_DIR/xcodebuild-uitest.log" || \
   ! grep -Eqi 'testDebugLocalRelayRoomRoundAndVoting.*passed' "$OUT_DIR/xcodebuild-uitest.log"; then
  echo "HATA: testDebugLocalRelayRoomRoundAndVoting atlandı veya geçmedi (sessiz skip engellendi)." >&2
  tail -n 80 "$OUT_DIR/xcodebuild-uitest.log" >&2 || true
  exit 1
fi

xcrun simctl io "$UDID" screenshot "$OUT_DIR/post-uitest.png" || true
list_crash_reports > "$OUT_DIR/crashes-after-uitest.txt"
NEW_UITEST_CRASHES="$(comm -13 "$OUT_DIR/crashes-before.txt" "$OUT_DIR/crashes-after-uitest.txt" || true)"
if [[ -n "$NEW_UITEST_CRASHES" ]]; then
  echo "HATA: XCUITest sırasında yeni çökme/donma raporu oluştu:" >&2
  echo "$NEW_UITEST_CRASHES" >&2
  exit 1
fi

echo "Simülatör smoke + XCUITest başarıyla tamamlandı. Çıktı: $OUT_DIR"
