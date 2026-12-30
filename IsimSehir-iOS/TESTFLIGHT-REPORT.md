# İsim Şehir iOS • TestFlight Hazırlık Durumu ve Kalan Engeller Raporu

- **Dal:** `ios/testflight-check` (`main` ve canlı web oyunu değiştirilmedi)
- **Hedef:** `IsimSehir` · `com.batuhantysz.IsimSehir` · `1.0 (1)` · iOS / iPadOS 17+ · Türkçe
- **Genel Durum:** **İmzasız macOS Release derlemesi geçti; TestFlight yüklemesi için Apple Developer üyelik onayı, macOS Simülatör Smoke CI koşusu ve fiziksel cihaz kabul testi bekleniyor.** İmzalama, ödeme, archive, push veya TestFlight yüklemesi **yapılmadı**.

---

## 1. GitHub Actions Derleme ve Simülatör Smoke Durumu (Dürüst Rapor)

- **Gerçek macOS İmzasız Release CI — Koşu `#52804481210` (commit `6b1fb52`):** **`SUCCESS`**.
  - 49/49 gerçek Swift kural + regresyon testi macOS üzerinde geçti.
  - `xcodebuild -sdk iphoneos -configuration Release` imzasız `arm64` derlemesi, `Assets.car`, `dSYM`, `plutil -lint`, `UISupportedInterfaceOrientations~ipad` ve sıfır ATS denetimi geçti; `isimsehir-ios-unsigned-release` paketi yüklendi.
- **Yeni: Standart Public `macos-latest` Simülatör Smoke + XCUITest Paketi (`.github/workflows/ios-sim-smoke.yml`, `Scripts/check-sim-smoke.sh`, `UITests/IsimSehirUITests.swift`):**
  - **Önemli dürüstlük notu:** Gerçek iOS Simulator koşusu yalnızca macOS + Xcode (`simctl`) üzerinde çalışabilir. Bu daldaki Linux ortamında **simülatör çalıştırılmamıştır** ve Linux test sonuçları simülatör geçişi olarak sunulmaz.
  - `Scripts/check-sim-smoke.sh` (Apple hesabı gerektirmez, ad-hoc `CODE_SIGN_IDENTITY="-"`):
    1. `xcrun simctl list devices available -j` ile mevcut en güncel iPhone simülatörünü dinamik seçer, açar (`bootstatus -b`).
    2. `xcodebuild -sdk iphonesimulator -configuration Debug` ile derler, `simctl install` yapar.
    3. **3 kez soğuk açılış / yeniden başlatma** çalıştırır, süreç canlılığını doğrular, ekran görüntüsü alır ve `~/Library/Logs/DiagnosticReports` altında `IsimSehir*.{ips,crash,hang}` olmadığını denetler.
    4. Yerel izole `Scripts/local-relay-server.mjs` (gerçek `cloudflare/room-relay.js`) + `Scripts/sim-relay-peer.mjs` (loopback host) başlatıp `xcodebuild test -only-testing:IsimSehirUITests` koşar:
       - `testColdLaunchAndRelaunchStability` (3x soğuk açılış),
       - `testHomeValidationAudioOrientationAndLifecycle` (ses düğmesi, 6 haneli kod & >18 karakter isim validasyonu, dikey↔yatay yön değişimi, arka plan↔ön plan),
       - `testDebugLocalRelayRoomRoundAndVoting` (gerçek native SwiftUI `URLSessionWebSocketTask` ↔ yerel izole `RoomRelay`: odaya katılma, arka plan/ön plan, tur cevabı gönderimi, oylama, sonuç ekranı ve temiz çıkış).
  - **Debug-yalnız yerel relay güvenlik sınırı (`Rules.swift` `DebugRelayEndpoint`, `Relay.swift`):**
    - Ortam değişkeni (`ISIMSEHIR_TEST_RELAY_BASE`) **yalnız `#if DEBUG`** içinde derlenir; Release ikilisinde tamamen yok edilir.
    - Yalnız `ws://127.0.0.1:<port>` ve `ws://localhost:<port>` kabul edilir; yabancı host, `wss://`, yol/sorgu/userinfo veya geçersiz port reddedilir.
    - `Info.plist` içine hiçbir `NSAppTransportSecurity` istisnası **eklenmedi** (Apple ATS loopback adreslere yerleşik izin verir; `check-release.sh` sıfır ATS denetimi korunur).

---

## 2. Aralıklı Açılış Donması ve Çökme Koruması Düzeltmeleri

1. **Kök `ZStack` `GeometryReader` + sınırsız çizgi döngüsü (`Game.swift`, `Rules.swift`):** iOS’ta `Canvas` ve sonlu/sınırlı (`[864, 4096]`) saf `NotebookGrid.lineOffsets` fonksiyonuna geçildi.
2. **Ana iş parçacığında senkron `AVAudioPlayer` / eksik `AVAudioSession` (`Game.swift`):** `.task { Audio.warmUp() }` ile `.ambient` (`.mixWithOthers`) oturumu ve 10 WAV buffer yüklemesi `Task.detached(priority: .utility)` arka plan görevine taşındı; kesinti (`interruptionNotification`), sessize alma ve `scenePhase != .active` için `Audio.stopAll()` eklendi.
3. **Her çizimde metin ayrıştıran `ReactionMark` (`Artwork.swift`):** `ReactionMark.outlines` statik olarak önceden hesaplandı; tüm vektör/palet erişimlerine sınır kontrolü eklendi.
4. **Saat geri atlamasına açık çark döngüsü ve yönetilmeyen alım görevi (`Relay.swift`):** Çark 42 sabit adıma bağlandı, `receiveTask` yönetilip `closeSocket()` içinde iptal edildi, `pong` dâhil `lastSeen` kontrolü eklendi.
5. **Taşmasız ve tür-güvenli ağ sayı/mantıksal ayrıştırma (`Rules.swift` `WireValue`, `Relay.swift`):** `Int(Double)` taşma/trap riski ve Foundation `NSNumber`/`Bool` köprüleme hataları giderildi; bağlam aralıkları uygulandı.

---

## 3. Native iOS–Web Çok Oyunculu Uyumluluğu ve Doğrulama Kapsamı

- **`roundSync` idempotent bekleyen gönderim (`Rules.swift` `PendingSubmission` + `Match.applyRoundSync`, `Relay.swift`):** Host henüz teslim almadıysa yerel bekleyen cevap silinmeden tekrar yollanır; host teslim aldıysa yeniden gönderilmez; yeni tur veya farklı harfte eski cevap sızmaz.
- **Doğrulama kapsamı ve sınırı:**
  - **Gerçek Swift 6.0 (Linux Docker):** `bash IsimSehir-iOS/Scripts/check-rules.sh` → **`PASS 51`** (önceki 49 kontrol + 2 `DebugRelayEndpoint` loopback güvenlik regresyonu) ve `swiftc -parse IsimSehir/*.swift Tests/RuleTests.swift UITests/IsimSehirUITests.swift`.
  - **Mevcut web ve ses testleri:** `node --test tests/*.test.mjs` (**53/53**) + `node tests/sound.cjs` (**6/6**).
  - **İzole iki yönlü protokol testi (`python3 IsimSehir-iOS/Scripts/check-web-compat.py`):** Gerçek `cloudflare/room-relay.js`, `cloudflare/ai-info.js` ve başsız Chrome (`isim-sehir/legacy.html`) karşısında çalıştırıldı. **Sınır:** Bu betikteki `IOSPeerModel`, `Relay.swift`/`Rules.swift` protokolünü aynalayan bir **Python modelidir; gerçek iOS Swift runtime değildir.**
  - **Gerçek native iOS Simulator testi (`Scripts/check-sim-smoke.sh`):** Yalnızca macOS + Xcode üzerinde çalışır; `ios-sim-smoke.yml` CI koşusu tamamlanmadan geçmiş sayılmaz.

---

## 4. Gizlilik, UGC ve Güvenlik Değerlendirmesi

- **`PrivacyInfo.xcprivacy`, `GIZLILIK.md`, `PRIVACY-AUDIT.md`, `DEVICE-QA-TR.md`:** `plistlib` ve kaynak taramasıyla doğrulandı (`CA92.1` yalnız `"muted"`; sıfır ATS istisnası; sıfır üçüncü taraf SDK; `ITSAppUsesNonExemptEncryption = false`).
- **Somut Kalan Güvenlik Riski — İsimle Bağlantısı Kopan Slotu Geri Alma (`admitGuestName`):**
  - Mevcut üretim Worker (`cloudflare/room-relay.js`) ve web istemcisi (`isim-sehir/legacy.html`) değiştirilmeden iOS oda sahibi misafir için kriptografik kimlik doğrulayamaz; 6 haneli kodu + kopan oyuncu adını bilen bir saldırgan bekleme penceresinde (lobi 15 sn / maç içi 60 sn) slot devralabilir.
  - Bu risk için sunucu-türetimli opak kalıcı misafir kimliği (`guestKey`) teknik tasarımı ve **ayrı, izole yerel prototip yaması** (Paket B) üretilmiştir; üretim veya `ios/testflight-check` iOS paketine (Paket A) karıştırılmamıştır.

---

## 5. Kalan Engeller (TestFlight Öncesi)

| # | Engel | Tür | Gerekli Aksiyon |
|---|---|---|---|
| 1 | **macOS Simülatör Smoke + XCUITest CI koşusu** | CI / Doğrulama | Paket A `ios/testflight-check` dalına alındıktan sonra `.github/workflows/ios-sim-smoke.yml` ve `.github/workflows/ios-check.yml` koşularının `macos-latest` üzerinde yeşil geçtiğini doğrula. |
| 2 | **Apple Developer Program üyelik onayı** | Harici / Hesap (Bloklayıcı) | Onay sonrası Team ID, `com.batuhantysz.IsimSehir` Bundle ID kaydı ve imzalı Archive / TestFlight yüklemesi. |
| 3 | **Fiziksel iPhone/iPad kabul testi** | Manuel QA (Bloklayıcı) | [DEVICE-QA-TR.md](DEVICE-QA-TR.md) içindeki 8 maddelik testin (gerçek Wi-Fi→LTE, taslak koruma, tekrar puan yok, donanım sessiz anahtarı, klavye, iPad Split View/4 yön) gerçek cihazda tamamlanması. |
| 4 | **İsimle disconnected slot reclaim riski** | Protokol / Güvenlik | Paket B tasarım ve prototipinin ayrı onay/aşamalı geçişle Worker + Web + iOS’a uygulanması (yüksek katılımlı dış kullanım öncesi önerilir). |
| 5 | **App Store Connect & hukuki gizlilik/UGC beyanları** | İdari / Hukuki | Kamuya açık Gizlilik Politikası URL’si, destek adresi, App Privacy formu, yaş derecelendirmesi, UGC inceleme notu ve Cloudflare/Gemini sözleşme doğrulaması. |
