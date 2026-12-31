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
CORE_REASON="not_run"
D1_GAMEPLAY_STATUS="FAIL"
D1_GAMEPLAY_REASON="not_run"
D2_GAMEPLAY_STATUS="FAIL"
D2_GAMEPLAY_REASON="not_run"
D1_LIFECYCLE_STATUS="FAIL"
D1_LIFECYCLE_REASON="not_run"
D2_LIFECYCLE_STATUS="FAIL"
D2_LIFECYCLE_REASON="not_run"
CRASH_STATUS="FAIL"

extract_failure_instant_diag() {
  local gate_id="$1"
  local diag_ctx="$2"
  if [[ -z "$diag_ctx" ]]; then
    return 0
  fi
  python3 - "$RELAY_PORT" "$diag_ctx" "$OUT_DIR" "$gate_id" <<'PY' || true
import base64, json, pathlib, sys, urllib.error, urllib.request
port, ctx, out_dir, gate_id = sys.argv[1:]
url = f"http://127.0.0.1:{port}/api/_test-coord/{ctx}-failure-diag"
try:
    with urllib.request.urlopen(url, timeout=5) as resp:
        if resp.status != 200:
            sys.exit(0)
        obj = json.loads(resp.read().decode("utf-8"))
except Exception:
    sys.exit(0)
out = pathlib.Path(out_dir)
b64 = obj.pop("screenshotPngBase64", None)
if isinstance(b64, str) and b64:
    try:
        (out / f"{gate_id}-failure-instant.png").write_bytes(base64.b64decode(b64))
    except Exception:
        pass
(out / f"{gate_id}-failure-diag.json").write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY
}

echo "=== Zorunlu Kapı 1/5 [CORE]: Temel Açılış, Validasyon, Ses ve Yön ==="
rm -rf "$OUT_DIR/xcresult-core.xcresult"
set +e
xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir \
  -configuration Debug -destination "id=$UDID" -sdk iphonesimulator \
  -derivedDataPath "$DERIVED" \
  -resultBundlePath "$OUT_DIR/xcresult-core.xcresult" \
  -only-testing:IsimSehirUITests/IsimSehirUITests/testColdLaunchAndRelaunchStability \
  -only-testing:IsimSehirUITests/IsimSehirUITests/testHomeValidationAudioOrientationAndLifecycle \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
  DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
  test-without-building > "$OUT_DIR/xcodebuild-uitest-core.log" 2>&1
CORE_XC_RC=$?
set -e
if [[ "$CORE_XC_RC" -eq 0 ]] \
  && check_xctest_passed "testColdLaunchAndRelaunchStability" "$OUT_DIR/xcodebuild-uitest-core.log" \
  && check_xctest_passed "testHomeValidationAudioOrientationAndLifecycle" "$OUT_DIR/xcodebuild-uitest-core.log"; then
  CORE_STATUS="PASS"
  CORE_REASON="ok"
  rm -rf "$OUT_DIR/xcresult-core.xcresult"
else
  CORE_STATUS="FAIL"
  CORE_REASON="xcuitest_failed_rc_${CORE_XC_RC}"
  echo "HATA [CORE]: Temel XCUITest başarısız oldu veya atlandı (rc=$CORE_XC_RC). Son 80 satır:" >&2
  tail -n 80 "$OUT_DIR/xcodebuild-uitest-core.log" >&2 || true
  xcrun simctl io "$UDID" screenshot "$OUT_DIR/core-sim-post-teardown.png" || true
fi

LAST_GATE_STATUS="FAIL"
LAST_GATE_REASON="not_run"

run_real_web_gate() {
  local gate_id="$1"
  local gate_title="$2"
  local web_mode="$3"
  local guest_name="$4"
  local xctest_method="$5"
  local diag_ctx="$6"
  local web_log="$OUT_DIR/${gate_id}-web-stdout.log"
  local xc_log="$OUT_DIR/xcodebuild-uitest-${gate_id}.log"
  local xcresult_path="$OUT_DIR/xcresult-${gate_id}.xcresult"
  local ready_val=""
  local xc_rc=0
  local web_rc=0

  LAST_GATE_STATUS="FAIL"
  LAST_GATE_REASON="not_run"

  echo "=== ${gate_title} ==="
  xcrun simctl terminate "$UDID" com.batuhantysz.IsimSehir 2>/dev/null || true
  rm -rf "$xcresult_path"

  "$PW_PYTHON" -u Scripts/sim-real-web-peer.py \
    --mode "$web_mode" --port "$RELAY_PORT" --output-dir "$OUT_DIR" --guest-name "$guest_name" \
    --startup-timeout "$STARTUP_TIMEOUT" --gameplay-timeout "$GAMEPLAY_TIMEOUT" \
    > "$web_log" 2>&1 &
  WEB_PID="$!"

  for _ in $(seq 1 120); do
    if ready_val="$(python3 Scripts/parse-relay-ready.py --mode "$web_mode" "$web_log" 2>/dev/null)"; then
      break
    fi
    if ! kill -0 "$WEB_PID" 2>/dev/null; then
      break
    fi
    sleep 0.25
  done
  if [[ -z "$ready_val" ]]; then
    LAST_GATE_STATUS="FAIL"
    LAST_GATE_REASON="web_controller_not_ready"
    echo "HATA [${gate_id}]: Gerçek web denetleyicisi (${web_mode}) hazır olmadı." >&2
    cat "$web_log" >&2 || true
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
    WEB_PID=""
    return 0
  fi
  echo "[${gate_id}] Gerçek web denetleyicisi hazır (${web_mode}: ${ready_val})" | tee -a "$OUT_DIR/cold-launch.log"

  set +e
  env \
    "TEST_RUNNER_ISIMSEHIR_REQUIRE_REAL_WEB_E2E=1" \
    "TEST_RUNNER_ISIMSEHIR_TEST_RELAY_BASE=ws://127.0.0.1:$RELAY_PORT" \
    "TEST_RUNNER_ISIMSEHIR_TEST_HTTP_BASE=http://127.0.0.1:$RELAY_PORT" \
    xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir \
    -configuration Debug -destination "id=$UDID" -sdk iphonesimulator \
    -derivedDataPath "$DERIVED" \
    -resultBundlePath "$xcresult_path" \
    -only-testing:IsimSehirUITests/IsimSehirUITests/"$xctest_method" \
    CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO \
    DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
    test-without-building > "$xc_log" 2>&1
  xc_rc=$?
  set -e

  if [[ "$xc_rc" -ne 0 ]]; then
    extract_failure_instant_diag "$gate_id" "$diag_ctx"
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/${gate_id}-sim-post-teardown.png" || true
    for _ in $(seq 1 20); do
      if ! kill -0 "$WEB_PID" 2>/dev/null; then break; fi
      sleep 0.25
    done
    kill "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
    WEB_PID=""
    LAST_GATE_STATUS="FAIL"
    LAST_GATE_REASON="xcuitest_failed_rc_${xc_rc}"
    echo "HATA [${gate_id}]: XCUITest başarısız oldu (rc=$xc_rc). Son 60 satır:" >&2
    tail -n 60 "$xc_log" >&2 || true
    cat "$web_log" >&2 || true
    return 0
  fi

  set +e
  wait "$WEB_PID"
  web_rc=$?
  set -e
  WEB_PID=""

  if [[ "$web_rc" -ne 0 ]]; then
    extract_failure_instant_diag "$gate_id" "$diag_ctx"
    xcrun simctl io "$UDID" screenshot "$OUT_DIR/${gate_id}-sim-post-teardown.png" || true
    LAST_GATE_STATUS="FAIL"
    LAST_GATE_REASON="web_controller_failed_rc_${web_rc}"
    echo "HATA [${gate_id}]: Gerçek web doğrulaması başarısız oldu (rc=$web_rc):" >&2
    cat "$web_log" >&2 || true
    return 0
  fi

  if ! check_xctest_passed "$xctest_method" "$xc_log"; then
    extract_failure_instant_diag "$gate_id" "$diag_ctx"
    LAST_GATE_STATUS="FAIL"
    LAST_GATE_REASON="xcuitest_skipped_or_unconfirmed"
    echo "HATA [${gate_id}]: ${xctest_method} atlandı veya geçmedi." >&2
    tail -n 60 "$xc_log" >&2 || true
    return 0
  fi

  LAST_GATE_STATUS="PASS"
  LAST_GATE_REASON="ok"
  rm -rf "$xcresult_path"
  xcrun simctl io "$UDID" screenshot "$OUT_DIR/${gate_id}-sim-after.png" || true
}

# Run ALL 4 independent REQUIRED gates unconditionally (separate rooms & coordination keys; never skip!)
run_real_web_gate \
  "d1-gameplay" \
  "Zorunlu Kapı 2/5 [D1_GAMEPLAY]: Gerçek Web Host (/oyun) <-> Native iOS Guest (2 Tur, Home Bağımsız)" \
  "web-host" \
  "SimGuest" \
  "testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave" \
  ""
D1_GAMEPLAY_STATUS="$LAST_GATE_STATUS"
D1_GAMEPLAY_REASON="$LAST_GATE_REASON"

run_real_web_gate \
  "d2-gameplay" \
  "Zorunlu Kapı 3/5 [D2_GAMEPLAY]: Gerçek Native iOS Host <-> Web Guest (/oyun) (2 Tur, Home Bağımsız)" \
  "web-guest" \
  "WebGuest" \
  "testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave" \
  ""
D2_GAMEPLAY_STATUS="$LAST_GATE_STATUS"
D2_GAMEPLAY_REASON="$LAST_GATE_REASON"

run_real_web_gate \
  "d1-lifecycle" \
  "Zorunlu Kapı 4/5 [D1_LIFECYCLE]: Gerçek Web Host (/oyun) <-> Native iOS Guest (Active->BG->Active + Taslak/Süre/15-15)" \
  "web-host-lifecycle" \
  "SimGuestLC" \
  "testRealWebHostWithNativeGuestLifecycleBackgroundAndScore" \
  "D1LifecycleGuest"
D1_LIFECYCLE_STATUS="$LAST_GATE_STATUS"
D1_LIFECYCLE_REASON="$LAST_GATE_REASON"

run_real_web_gate \
  "d2-lifecycle" \
  "Zorunlu Kapı 5/5 [D2_LIFECYCLE]: Gerçek Native iOS Host <-> Web Guest (/oyun) (Active->BG->Active + Taslak/Süre/15-15)" \
  "web-guest-lifecycle" \
  "WebGuestLC" \
  "testRealNativeHostWithWebGuestLifecycleBackgroundAndScore" \
  "D2LifecycleHost"
D2_LIFECYCLE_STATUS="$LAST_GATE_STATUS"
D2_LIFECYCLE_REASON="$LAST_GATE_REASON"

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
if [[ "$CORE_STATUS" == "PASS" \
   && "$D1_GAMEPLAY_STATUS" == "PASS" \
   && "$D2_GAMEPLAY_STATUS" == "PASS" \
   && "$D1_LIFECYCLE_STATUS" == "PASS" \
   && "$D2_LIFECYCLE_STATUS" == "PASS" \
   && "$CRASH_STATUS" == "PASS" ]]; then
  OVERALL="PASS"
fi

python3 - \
  "$OUT_DIR/summary.json" \
  "$CORE_STATUS" "$CORE_REASON" \
  "$D1_GAMEPLAY_STATUS" "$D1_GAMEPLAY_REASON" \
  "$D2_GAMEPLAY_STATUS" "$D2_GAMEPLAY_REASON" \
  "$D1_LIFECYCLE_STATUS" "$D1_LIFECYCLE_REASON" \
  "$D2_LIFECYCLE_STATUS" "$D2_LIFECYCLE_REASON" \
  "$CRASH_STATUS" "$OVERALL" "$STARTUP_TIMEOUT" "$GAMEPLAY_TIMEOUT" <<'PY'
import json, os, sys
(
    out, core, core_r, d1g, d1g_r, d2g, d2g_r, d1l, d1l_r, d2l, d2l_r, crash, overall, st, gt
) = sys.argv[1:]
summary = {
    "overall": overall,
    "gates": {
        "core": {"required": True, "status": core, "reason": core_r},
        "d1_gameplay": {"required": True, "status": d1g, "reason": d1g_r},
        "d2_gameplay": {"required": True, "status": d2g, "reason": d2g_r},
        "d1_lifecycle": {"required": True, "status": d1l, "reason": d1l_r},
        "d2_lifecycle": {"required": True, "status": d2l, "reason": d2l_r},
        "crashes": {"required": True, "status": crash, "reason": "ok" if crash == "PASS" else "new_crash_reports"},
    },
    "startupTimeoutSec": int(st),
    "gameplayTimeoutSec": int(gt),
}
with open(out, "w", encoding="utf-8") as fh:
    json.dump(summary, fh, indent=2)
    fh.write("\n")

gh_summary = os.environ.get("GITHUB_STEP_SUMMARY")
if gh_summary:
    with open(gh_summary, "a", encoding="utf-8") as fh:
        fh.write("## iOS Simulator + Real Web (`/oyun`) Zorunlu Kapı Özeti\n\n")
        fh.write("| Kapı | Zorunlu | Sonuç | Neden |\n|---|---|---|---|\n")
        for name, item in summary["gates"].items():
            fh.write(f"| `{name}` | evet | **{item['status']}** | `{item['reason']}` |\n")
        fh.write(f"\n**Genel Sonuç (Aggregate Required):** `{overall}`\n")
PY

echo "=== Zorunlu Kapı Sonuçları (Bağımsız Çalıştırma, Aggregate Required Fail) ==="
echo "GATE_RESULT[core]=${CORE_STATUS} (${CORE_REASON})"
echo "GATE_RESULT[d1_gameplay]=${D1_GAMEPLAY_STATUS} (${D1_GAMEPLAY_REASON})"
echo "GATE_RESULT[d2_gameplay]=${D2_GAMEPLAY_STATUS} (${D2_GAMEPLAY_REASON})"
echo "GATE_RESULT[d1_lifecycle]=${D1_LIFECYCLE_STATUS} (${D1_LIFECYCLE_REASON})"
echo "GATE_RESULT[d2_lifecycle]=${D2_LIFECYCLE_STATUS} (${D2_LIFECYCLE_REASON})"
echo "GATE_RESULT[crashes]=${CRASH_STATUS}"
echo "GATE_RESULT[overall]=${OVERALL}"

if [[ "$OVERALL" != "PASS" ]]; then
  echo "HATA: Zorunlu Simulator + Gerçek Web kapılarından en az biri başarısız (${OVERALL}). Çıktı: $OUT_DIR" >&2
  exit 1
fi

echo "Tüm zorunlu Simulator oynanış + yaşam döngüsü kapıları başarıyla tamamlandı. Çıktı: $OUT_DIR"
