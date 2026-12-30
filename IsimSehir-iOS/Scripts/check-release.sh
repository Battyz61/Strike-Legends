#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(uname -s)" != Darwin ]] || ! xcrun --find xcodebuild >/dev/null 2>&1; then
  echo 'Mac ve tam Xcode kurulumu gerekiyor.' >&2
  exit 2
fi
xcodebuild -version
plutil -lint Info.plist PrivacyInfo.xcprivacy IsimSehir.xcodeproj/project.pbxproj
icon=App.xcassets/AppIcon.appiconset/AppIcon.png
for key in pixelWidth pixelHeight; do
  sips -g "$key" "$icon" | grep -q "$key: 1024"
done
sips -g hasAlpha "$icon" | grep -q 'hasAlpha: no'
derived=$(mktemp -d "$PWD/.release-check.XXXXXX")
echo "Derleme dizini $derived"
xcodebuild -project IsimSehir.xcodeproj -scheme IsimSehir -configuration Release \
  -destination 'generic/platform=iOS' -sdk iphoneos -derivedDataPath "$derived" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= \
  DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= build
app="$derived/Build/Products/Release-iphoneos/IsimSehir.app"
test -x "$app/IsimSehir"
xcrun lipo "$app/IsimSehir" -verify_arch arm64
test -s "$app/Assets.car"
test -d "$app.dSYM"
test ! -e "$app/_CodeSignature"
test ! -e "$app/embedded.mobileprovision"
plutil -lint "$app/Info.plist" "$app/PrivacyInfo.xcprivacy"
get() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Info.plist"; }
test "$(get CFBundleIdentifier)" = com.batuhantysz.IsimSehir
test "$(get CFBundleShortVersionString)" = 1.0
test "$(get CFBundleVersion)" = 1
test "$(get CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName)" = AppIcon
test "$(get UIAppFonts:0)" = Assets/PatrickHand-Regular.ttf
test "$(get ITSAppUsesNonExemptEncryption)" = false
test "$(get 'UISupportedInterfaceOrientations~ipad:3')" = UIInterfaceOrientationLandscapeRight
if get NSAppTransportSecurity >/dev/null 2>&1; then
  echo 'Beklenmeyen ATS ayarı' >&2
  exit 1
fi
for file in Assets/{PatrickHand-Regular.ttf,OFL.txt,cark.wav,dokun.wav,dur.wav,gonder.wav,harf.wav,hata.wav,katil.wav,puan.wav,saat.wav,sayfa.wav}; do
  cmp "$file" "$app/$file"
done
if [[ -n "${RELEASE_OUTPUT_DIR:-}" ]]; then
  rm -rf "$RELEASE_OUTPUT_DIR"
  mkdir -p "$RELEASE_OUTPUT_DIR"
  cp -R "$app" "$RELEASE_OUTPUT_DIR/IsimSehir.app"
  cp -R "$app.dSYM" "$RELEASE_OUTPUT_DIR/IsimSehir.app.dSYM"
  cp Info.plist PrivacyInfo.xcprivacy GIZLILIK.md PRIVACY-AUDIT.md BETA-TR.md "$RELEASE_OUTPUT_DIR/"
fi
echo "İmzasız Release doğrulandı. $app"

