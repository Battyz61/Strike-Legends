#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != Darwin ]] || ! xcrun --find xcodebuild >/dev/null 2>&1 || ! xcrun --find simctl >/dev/null 2>&1; then
  echo 'Mac, tam Xcode ve iOS Simulator (simctl) kurulumu gerekiyor.' >&2
  exit 2
fi

PW_PYTHON="${PLAYWRIGHT_PYTHON:-python3}"
STARTUP_TIMEOUT="${SIM_STARTUP_TIMEOUT:-180}"
GAMEPLAY_TIMEOUT="${SIM_GAMEPLAY_TIMEOUT:-75}"
OUT_DIR="${SIM_SMOKE_OUTPUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/isimsehir-sim-smoke.XXXXXX")}"
mkdir -p "$OUT_DIR"
DERIVED="$(mktemp -d "${TMPDIR:-/tmp}/isimsehir-sim-derived.XXXXXX")"
RELAY_PID=""
WEB_PID=""
BOOTED_BY_SCRIPT=0
UDID=""

cleanup() {
  if [[ -n "$WEB_PID" ]]; then kill "$WEB_PID" 2>/dev/null || true; fi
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

echo "=== Zorunlu Ön Koşullar (Sessiz Skip Yasak) ==="
if ! command -v node >/dev/null 2>&1; then
  echo "HATA: Yerel RoomRelay testi için 'node' zorunludur." >&2
  exit 1
fi
if ! "$PW_PYTHON" -c "import playwright" >/dev/null 2>&1; then
  echo "HATA: Gerçek web tarayıcı E2E için Playwright Python modülü ($PW_PYTHON) zorunludur; sessiz skip yapılamaz." >&2
  exit 1
fi
for required_file in \
  ../cloudflare/room-relay.js \
  ../isim-sehir/legacy.html \
  ../isim-sehir/public/room-relay-client.js \
  Scripts/local-relay-server.mjs \
  Scripts/sim-real-web-peer.py \
  Scripts/parse-relay-ready.py; do
  if [[ ! -f "$required_file" ]]; then
    echo "HATA: Gerekli gerçek web + iOS E2E dosyası eksik: $required_file" >&2
    exit 1
  fi
done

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

echo "=== Simulator SDK Debug Derlemesi (build-for-testing) ==="
xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir -configuration Debug \
  -destination "id=$UDID" -sdk iphonesimulator -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
  DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
  build-for-testing > "$OUT_DIR/xcodebuild-sim-build.log" 2>&1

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

echo "=== Yerel İzole RoomRelay Başlatılıyor ==="
RELAY_LOG="$OUT_DIR/local-relay.log"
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
if ! curl -fsS --max-time 3 "http://127.0.0.1:$RELAY_PORT/oyun" >/dev/null; then
  echo "HATA: Yerel RoomRelay /oyun uç noktası (127.0.0.1:$RELAY_PORT) yanıt vermedi." >&2
  cat "$RELAY_LOG" >&2 || true
  exit 1
fi
echo "Yerel izole relay + /oyun hazır: http://127.0.0.1:$RELAY_PORT (startup=${STARTUP_TIMEOUT}s, gameplay=${GAMEPLAY_TIMEOUT}s)" | tee -a "$OUT_DIR/cold-launch.log"

check_xctest_passed() {
  local test_name="$1"
  local log_file="$2"
  if grep -Eqi "${test_name}.*skipped" "$log_file" || \
     ! grep -Eqi "${test_name}.*passed" "$log_file"; then
    return 1
  fi
  return 0
}

CORE_STATUS="FAIL"
D1_STATUS="FAIL"
D1_REASON="not_run"
D2_STATUS="FAIL"
D2_REASON="not_run"
CRASH_STATUS="FAIL"

echo "=== XCUITest 1/3: Temel Açılış, Validasyon, Ses ve Yön ==="
if xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir \
  -configuration Debug -destination "id=$UDID" -sdk iphonesimulator \
  -derivedDataPath "$DERIVED" \
  -only-testing:IsimSehirUITests/IsimSehirUITests/testColdLaunchAndRelaunchStability \
  -only-testing:IsimSehirUITests/IsimSehirUITests/testHomeValidationAudioOrientationAndLifecycle \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
  DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
  test-without-building > "$OUT_DIR/xcodebuild-uitest-core.log" 2>&1 \
  && check_xctest_passed "testColdLaunchAndRelaunchStability" "$OUT_DIR/xcodebuild-uitest-core.log" \
  && check_xctest_passed "testHomeValidationAudioOrientationAndLifecycle" "$OUT_DIR/xcodebuild-uitest-core.log"; then
  CORE_STATUS="PASS"
else
  echo "HATA: Temel XCUITest başarısız oldu veya atlandı. Son 80 satır:" >&2
  tail -n 80 "$OUT_DIR/xcodebuild-uitest-core.log" >&2 || true
  xcrun simctl io "$UDID" screenshot "$OUT_DIR/uitest-core-failure.png" || true
  exit 1
fi

run_direction_1() {
  echo "=== XCUITest 2/3 (Yön 1): Gerçek Web Host (/oyun) <-> Gerçek Native iOS Guest ==="
  local d1_web_log="$OUT_DIR/d1-web-host-stdout.log"
  local d1_room=""
  local xc_rc=0
  local web_rc=0
  "$PW_PYTHON" -u Scripts/sim-real-web-peer.py \
    --mode web-host --port "$RELAY_PORT" --output-dir "$OUT_DIR" --guest-name SimGuest \
    --startup-timeout "$STARTUP_TIMEOUT" --gameplay-timeout "$GAMEPLAY_TIMEOUT" \
    > "$d1_web_log" 2>&1 &
  WEB_PID="$!"
  for _ in $(seq 1 120); do
    if d1_room="$(python3 Scripts/parse-relay-ready.py --mode web-host "$d1_web_log" 2>/dev/null)"; then
      break
    fi
    if ! kill -0 "$WEB_PID" 2>/dev/null; then
      break
    fi
    sleep 0.25
  done
  if [[ -z "$d1_room" ]]; then
    D1_STATUS="FAIL"
    D1_REASON="web_host_not_ready"
    echo "HATA [D1]: Gerçek Web Host (/oyun) hazır olmadı." >&2
    cat "$d1_web_log" >&2 || true
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
    WEB_PID=""
    return 0
  fi
  echo "Yön 1 Gerçek Web Host oda hazır: $d1_room" | tee -a "$OUT_DIR/cold-launch.log"

  set +e
  env \
    "TEST_RUNNER_ISIMSEHIR_REQUIRE_REAL_WEB_E2E=1" \
    "TEST_RUNNER_ISIMSEHIR_TEST_RELAY_BASE=ws://127.0.0.1:$RELAY_PORT" \
    "TEST_RUNNER_ISIMSEHIR_TEST_HTTP_BASE=http://127.0.0.1:$RELAY_PORT" \
    xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir \
    -configuration Debug -destination "id=$UDID" -sdk iphonesimulator \
    -derivedDataPath "$DERIVED" \
    -only-testing:IsimSehirUITests/IsimSehirUITests/testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave \
    CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
    DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
    test-without-building > "$OUT_DIR/xcodebuild-uitest-d1.log" 2>&1
  xc_rc=$?
  set -e

  if [[ "$xc_rc" -ne 0 ]]; then
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/d1-sim-failure.png" || true
    # Give web controller a brief moment to flush its failure diag if still exiting, then stop it cleanly.
    for _ in $(seq 1 20); do
      if ! kill -0 "$WEB_PID" 2>/dev/null; then break; fi
      sleep 0.25
    done
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
    WEB_PID=""
    D1_STATUS="FAIL"
    D1_REASON="xcuitest_failed_rc_${xc_rc}"
    echo "HATA [D1]: XCUITest başarısız oldu (rc=$xc_rc). Son 60 satır:" >&2
    tail -n 60 "$OUT_DIR/xcodebuild-uitest-d1.log" >&2 || true
    cat "$d1_web_log" >&2 || true
    return 0
  fi

  set +e
  wait "$WEB_PID"
  web_rc=$?
  set -e
  WEB_PID=""

  if [[ "$web_rc" -ne 0 ]]; then
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/d1-sim-failure.png" || true
    D1_STATUS="FAIL"
    D1_REASON="web_host_failed_rc_${web_rc}"
    echo "HATA [D1]: Gerçek Web Host (/oyun) doğrulaması başarısız oldu (rc=$web_rc):" >&2
    cat "$d1_web_log" >&2 || true
    return 0
  fi

  if ! check_xctest_passed "testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave" "$OUT_DIR/xcodebuild-uitest-d1.log"; then
    D1_STATUS="FAIL"
    D1_REASON="xcuitest_skipped_or_unconfirmed"
    echo "HATA [D1]: testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave atlandı veya geçmedi." >&2
    tail -n 60 "$OUT_DIR/xcodebuild-uitest-d1.log" >&2 || true
    return 0
  fi

  D1_STATUS="PASS"
  D1_REASON="ok"
  xcrun simctl io "$UDID" screenshot "$OUT_DIR/d1-sim-after.png" || true
}

run_direction_2() {
  echo "=== XCUITest 3/3 (Yön 2): Gerçek Native iOS Host <-> Gerçek Web Guest (/oyun) ==="
  local d2_web_log="$OUT_DIR/d2-web-guest-stdout.log"
  local d2_ok=0
  local xc_rc=0
  local web_rc=0
  "$PW_PYTHON" -u Scripts/sim-real-web-peer.py \
    --mode web-guest --port "$RELAY_PORT" --output-dir "$OUT_DIR" --guest-name WebGuest \
    --startup-timeout "$STARTUP_TIMEOUT" --gameplay-timeout "$GAMEPLAY_TIMEOUT" \
    > "$d2_web_log" 2>&1 &
  WEB_PID="$!"
  for _ in $(seq 1 120); do
    if python3 Scripts/parse-relay-ready.py --mode web-guest "$d2_web_log" >/dev/null 2>&1; then
      d2_ok=1
      break
    fi
    if ! kill -0 "$WEB_PID" 2>/dev/null; then
      break
    fi
    sleep 0.25
  done
  if [[ "$d2_ok" -ne 1 ]]; then
    D2_STATUS="FAIL"
    D2_REASON="web_guest_not_ready"
    echo "HATA [D2]: Gerçek Web Guest (/oyun) denetleyicisi hazır olmadı." >&2
    cat "$d2_web_log" >&2 || true
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
    WEB_PID=""
    return 0
  fi

  set +e
  env \
    "TEST_RUNNER_ISIMSEHIR_REQUIRE_REAL_WEB_E2E=1" \
    "TEST_RUNNER_ISIMSEHIR_TEST_RELAY_BASE=ws://127.0.0.1:$RELAY_PORT" \
    "TEST_RUNNER_ISIMSEHIR_TEST_HTTP_BASE=http://127.0.0.1:$RELAY_PORT" \
    xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir \
    -configuration Debug -destination "id=$UDID" -sdk iphonesimulator \
    -derivedDataPath "$DERIVED" \
    -only-testing:IsimSehirUITests/IsimSehirUITests/testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave \
    CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
    DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
    test-without-building > "$OUT_DIR/xcodebuild-uitest-d2.log" 2>&1
  xc_rc=$?
  set -e

  if [[ "$xc_rc" -ne 0 ]]; then
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/d2-sim-failure.png" || true
    for _ in $(seq 1 20); do
      if ! kill -0 "$WEB_PID" 2>/dev/null; then break; fi
      sleep 0.25
    done
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
    WEB_PID=""
    D2_STATUS="FAIL"
    D2_REASON="xcuitest_failed_rc_${xc_rc}"
    echo "HATA [D2]: XCUITest başarısız oldu (rc=$xc_rc). Son 60 satır:" >&2
    tail -n 60 "$OUT_DIR/xcodebuild-uitest-d2.log" >&2 || true
    cat "$d2_web_log" >&2 || true
    return 0
  fi

  set +e
  wait "$WEB_PID"
  web_rc=$?
  set -e
  WEB_PID=""

  if [[ "$web_rc" -ne 0 ]]; then
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/d2-sim-failure.png" || true
    D2_STATUS="FAIL"
    D2_REASON="web_guest_failed_rc_${web_rc}"
    echo "HATA [D2]: Gerçek Web Guest (/oyun) doğrulaması başarısız oldu (rc=$web_rc):" >&2
    cat "$d2_web_log" >&2 || true
    return 0
  fi

  if ! check_xctest_passed "testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave" "$OUT_DIR/xcodebuild-uitest-d2.log"; then
    D2_STATUS="FAIL"
    D2_REASON="xcuitest_skipped_or_unconfirmed"
    echo "HATA [D2]: testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave atlandı veya geçmedi." >&2
    tail -n 60 "$OUT_DIR/xcodebuild-uitest-d2.log" >&2 || true
    return 0
  fi

  D2_STATUS="PASS"
  D2_REASON="ok"
  xcrun simctl io "$UDID" screenshot "$OUT_DIR/d2-sim-after.png" || true
}

# Run BOTH directions independently so D2 always reports even if D1 fails, then fail closed!
run_direction_1
xcrun simctl terminate "$UDID" com.batuhantysz.IsimSehir 2>/dev/null || true
run_direction_2

list_crash_reports > "$OUT_DIR/crashes-after-uitest.txt"
NEW_UITEST_CRASHES="$(comm -13 "$OUT_DIR/crashes-before.txt" "$OUT_DIR/crashes-after-uitest.txt" || true)"
if [[ -z "$NEW_UITEST_CRASHES" ]]; then
  CRASH_STATUS="PASS"
else
  CRASH_STATUS="FAIL"
  echo "HATA: XCUITest sırasında yeni çökme/donma raporu oluştu:" >&2
  echo "$NEW_UITEST_CRASHES" >&2
fi

OVERALL="FAIL"
if [[ "$CORE_STATUS" == "PASS" && "$D1_STATUS" == "PASS" && "$D2_STATUS" == "PASS" && "$CRASH_STATUS" == "PASS" ]]; then
  OVERALL="PASS"
fi

python3 - "$OUT_DIR/summary.json" "$CORE_STATUS" "$D1_STATUS" "$D1_REASON" "$D2_STATUS" "$D2_REASON" "$CRASH_STATUS" "$OVERALL" "$STARTUP_TIMEOUT" "$GAMEPLAY_TIMEOUT" <<'PY'
import json, sys
out, core, d1, d1_r, d2, d2_r, crash, overall, st, gt = sys.argv[1:]
with open(out, "w", encoding="utf-8") as fh:
    json.dump({
        "overall": overall,
        "core": core,
        "direction1_web_host_native_guest": {"status": d1, "reason": d1_r},
        "direction2_native_host_web_guest": {"status": d2, "reason": d2_r},
        "crashCheck": crash,
        "startupTimeoutSec": int(st),
        "gameplayTimeoutSec": int(gt),
    }, fh, indent=2)
    fh.write("\n")
PY

echo "=== İki Yönlü Gerçek Web (/oyun) <-> Native iOS Özeti ==="
echo "Core XCUITest                          : $CORE_STATUS"
echo "Yön 1 (Web Host <-> Native iOS Guest)  : $D1_STATUS ($D1_REASON)"
echo "Yön 2 (Native iOS Host <-> Web Guest)  : $D2_STATUS ($D2_REASON)"
echo "Çökme / Donma Raporu Kontrolü          : $CRASH_STATUS"
echo "Genel Sonuç                            : $OVERALL"

if [[ "$OVERALL" != "PASS" ]]; then
  echo "HATA: Simülatör + gerçek Web E2E doğrulaması başarısız ($OVERALL). Çıktı: $OUT_DIR" >&2
  exit 1
fi

echo "Simülatör smoke + iki yönlü gerçek Web (/oyun) <-> Native iOS E2E başarıyla tamamlandı. Çıktı: $OUT_DIR"
