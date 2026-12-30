# İsim Şehir iOS • TestFlight Hazırlık Durumu ve Kalan Engeller Raporu

- **Dal:** `ios/testflight-check` (`main` ve canlı web oyunu değiştirilmedi)
- **Hedef:** `IsimSehir` · `com.batuhantysz.IsimSehir` · `1.0 (1)` · iOS / iPadOS 17+ · Türkçe
- **Genel Durum:** **TestFlight için HENÜZ HAZIR DEĞİL.** Gerçek macOS/Xcode `iphoneos` derlemesi henüz çalışıp geçmedi ve Apple Developer üyelik onayı bekleniyor. İmzalama, ödeme, archive, push veya TestFlight yüklemesi **yapılmadı**.

---

## 1. GitHub Actions İmzasız Release Derlemesi Durumu (Dürüst Rapor)

- **Koşu `52789003832` (commit `cff38d9`):** Sonuç **`failure`** (`completedAt: 2026-12-30T17:03:42Z`).
  - `release` işi (`163397056732`): **`cancelled`**, `runner_name` boş (`null`), **0 adım** çalıştı.
  - GitHub açıklamaları: *"The job was not acquired by Runner of type hosted even after multiple attempts"* ve *"Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times."*
- **Açık sonuç:** Gerçek iOS Xcode derlemesi (`xcodebuild -sdk iphoneos`, `arm64` bağlama, `actool`/`Assets.car`, `dSYM`, `plutil -lint`) **çalışmadı**. Bu adım macOS + Xcode üzerinde yeşil geçmeden paket TestFlight’a hazır kabul edilemez.
- **Hazırlanan yapılandırma iyileştirmeleri:**
  - `IsimSehir.xcodeproj/project.pbxproj` içine iPad çoklu görev doğrulaması (`ITMS-90474` önlemi) için `INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad` (4 yön) eklendi (Debug ve Release).
  - `Scripts/check-release.sh`, `UISupportedInterfaceOrientations~ipad` anahtarını doğrulayacak ve `RELEASE_OUTPUT_DIR` tanımlıysa doğrulanmış imzasız `IsimSehir.app`, `IsimSehir.app.dSYM`, `Info.plist`, `PrivacyInfo.xcprivacy`, `GIZLILIK.md`, `PRIVACY-AUDIT.md` ve `BETA-TR.md` dosyalarını toplayacak şekilde güncellendi.
  - `.github/workflows/ios-check.yml`, `isimsehir-ios-unsigned-release` artifact yüklemesiyle güncellendi (`actions/upload-artifact` v4 commit SHA ile sabitlendi).
  - `Scripts/check-rules.sh`, hem macOS (`xcrun swiftc`) hem Linux (`swiftc -lm`) üzerinde derlenip çalışacak AOT yapıya geçirildi.

---

## 2. Aralıklı Açılış Donması ve Çökme Koruması Düzeltmeleri

1. **Kök `ZStack` `GeometryReader` + sınırsız çizgi döngüsü (`Game.swift`, `Rules.swift`):** iOS’ta `Canvas` ve sonlu/sınırlı (`[864, 4096]`) saf `NotebookGrid.lineOffsets` fonksiyonuna geçildi.
2. **Ana iş parçacığında senkron `AVAudioPlayer` / eksik `AVAudioSession` (`Game.swift`):** `.task { Audio.warmUp() }` ile `.ambient` (`.mixWithOthers`) oturumu ve 10 WAV buffer yüklemesi `Task.detached(priority: .utility)` arka plan görevine taşındı; kesinti (`interruptionNotification`), sessize alma ve `scenePhase != .active` için `Audio.stopAll()` eklendi.
3. **Her çizimde metin ayrıştıran `ReactionMark` (`Artwork.swift`):** `ReactionMark.outlines` statik olarak önceden hesaplandı; tüm vektör/palet erişimlerine sınır kontrolü eklendi.
4. **Saat geri atlamasına açık çark döngüsü ve yönetilmeyen alım görevi (`Relay.swift`):** Çark 42 sabit adıma bağlandı, `receiveTask` yönetilip `closeSocket()` içinde iptal edildi, `pong` dâhil `lastSeen` kontrolü eklendi.
5. **Taşmasız ve tür-güvenli ağ sayı/mantıksal ayrıştırma (`Rules.swift` `WireValue`, `Relay.swift`):**
   - Önceki `Int(Double)` dönüşümündeki sonlu taşma (`1e30`, `Double(Int.max)`) trap riski ve Foundation `NSNumber` / `Bool` örtük köprüleme hataları giderildi.
   - `WireValue.int(_:in:)`, `WireValue.double(_:in:)` ve `WireValue.bool(_:)` tam Swift tür kontrolü (`type(of:)`), `Int(exactly:)`, `CFBooleanGetTypeID()` / `NSNumber.objCType` ayrımı ve bağlam aralıkları (`round: 1...1000`, `remaining: 0...600`, `avatar: 0...7`, `duration: 1...600`, `playerLimit: 2...10`, `totalRounds: 1...100`) ile bozuk uzak paketlerin uygulamayı çökertmesini önler.

---

## 3. Native iOS–Web Çok Oyunculu Uyumluluğu ve `roundSync` İdempotentliği

- **`roundSync` yerel bekleyen gönderim düzeltmesi (`Rules.swift` `PendingSubmission` + `Match.applyRoundSync`, `Relay.swift`):**
  - Önceki sürümde `game.answers = parsedAnswers` satırı, `page == 6` ve `submitted[me] != true` durumunda yerel cevabı okumadan önce siliyordu.
  - Artık yerel `pendingSubmission` (`round`, `letter`, `words`) ve taslak durumu, uzak `answers`/`cats` uygulanmadan **önce** yakalanır:
    - Host zaten teslim aldıysa (`submitted[me] == true` veya `answerAck` geldiyse): `pendingSubmission` temizlenir, `page = 6` korunur, **tekrar gönderim yapılmaz** (idempotent).
    - Host henüz teslim almadıysa ve aynı `(round, letter)` için yerel bekleyen gönderim varsa: yerel cevaplar korunur ve `answers` paketi tekrar yollanır; tekrarlı kopmalarda host onaylayana dek güvenli biçimde yeniden denenir.
    - Yeni tur veya farklı harf gelirse eski bekleyen gönderim temizlenir, asla yanlış tura/harfe sızdırılmaz.
    - `remaining == 0` (süre bitimi) durumunda taslak korunup gönderilir, bekleyen gönderim ise yine tekrar yollanır.
- **Diğer uyumluluk düzeltmeleri:** Bot listesi/avatar koruması (`Match.mergeRoster`), `answersReady` oy/bitiş geri yüklemesi (`Match.applyRemoteVotes`), çark sırasında `rushCountdown` işleme (`Match.applyRush`), oylama/tepki/çip dokunma sesleri, iOS 17 iki parametreli `onChange`.
- **Doğrulama kapsamı ve sınırı (önemli not):**
  - **Gerçek Swift 6.0 derleyicisiyle çalıştırılan testler:** `bash IsimSehir-iOS/Scripts/check-rules.sh` → **`PASS 49`** (16 özgün kural + 17 açılış/protokol regresyonu + 8 `WireValue` taşma/NaN/Infinity/kesir/Bool/NSNumber/JSON testi + 8 `applyRoundSync` ilk-gönderim-kaybı / host-ack-kaybı / tekrar-reconnect / yeni-tur / farklı-harf / süre-bitimi / duplicate-puan testi) ve `swiftc -parse IsimSehir/*.swift Tests/RuleTests.swift` → **`SWIFT_PARSE_OK`**.
  - **Mevcut web ve ses testleri:** `node --test tests/*.test.mjs && node tests/sound.cjs` → **53/53 + ses testleri geçti**.
  - **İzole iki yönlü protokol testi (`python3 IsimSehir-iOS/Scripts/check-web-compat.py`):** Gerçek `cloudflare/room-relay.js`, gerçek `cloudflare/ai-info.js` ve başsız Chrome (`isim-sehir/legacy.html`) karşısında çalıştırıldı. **Önemli sınır:** Bu betikteki `IOSPeerModel`, `Relay.swift` / `Rules.swift` protokol akışını aynalayan bir **Python protokol modelidir; gerçek iOS Swift çalışma zamanı (URLSessionWebSocketTask / SwiftUI / AVFoundation) değildir.** Gerçek cihaz / Xcode runtime testinin yerini tutmaz.

---

## 4. Gizlilik ve Güvenlik Değerlendirmesi

- **`PrivacyInfo.xcprivacy`, `GIZLILIK.md`, `PRIVACY-AUDIT.md`:** `plistlib` ve kaynak kod taramasıyla doğrulandı (`NSPrivacyAccessedAPICategoryUserDefaults` → `CA92.1` yalnız `"muted"`; bildirilmemiş başka Required Reason API’si yok; bellekteki yeniden bağlanma `UUID` anahtarı disk/`UserDefaults`’a yazılmaz).
- **Somut Kalan Güvenlik Riski — İsimle Bağlantısı Kopan Slotu Geri Alma (`admitGuestName`):**
  - **Kök neden:** `cloudflare/room-relay.js` misafir bağlantısının `hello.token` değerini (veya türetilmiş kalıcı bir kimliği) oda sahibine **iletmez** ve her yeni WebSocket bağlantısına rastgele yeni bir `id` atar (`tests/room-relay.test.mjs:113`). Üretimdeki web istemcisi (`isim-sehir/legacy.html:1086-1088`) de `join` mesajında yalnızca `{type: "join", name, avatar}` gönderir.
  - **Risk:** Mevcut üretim web istemcisi ve Cloudflare Worker protokolünü değiştirmeden, iOS oda sahibi bir web misafirinin kriptografik kimliğini doğrulayamaz. Dolayısıyla hem 6 haneli oda kodunu hem de bağlantısı kopan oyuncunun takma adını bilen başka bir kişi, geçici bekleme penceresinde (lobi 15 sn / maç içi 60 sn) aynı adla bağlanıp o oyuncunun slotunu devralabilir (puan/cevap/oy kimliğini miras alabilir).
  - **Mevcut iOS-içi azaltımlar:** Aktif (bağlı) bir oyuncunun veya oda sahibinin slotu asla devralınamaz; açık `leave` ile çıkan oyuncunun slotu anında silinir; bekleme penceresi maç içinde 60 sn ile sınırlıdır (web’de 90 sn).
  - **Önerilen kalıcı çözüm (iOS-yalnız kapsam dışı, koordineli Worker/Web değişikliği gerekir):** `RoomRelay`’in oda sahibine ham `token` yerine oda-özgü opak bir özet (`guestKey = HMAC/SHA-256(roomCode, token)`) iletmesi veya hem web hem iOS misafirlerinin oda sahibinin verdiği oturum anahtarını `join` içinde geri göndermesi.

---

## 5. Kalan Engeller (TestFlight Öncesi)

| # | Engel | Tür | Gerekli Aksiyon |
|---|---|---|---|
| 1 | **macOS + Xcode imzasız Release derlemesi henüz çalışmadı** | CI / Derleme (Bloklayıcı) | CI `52789003832` runner atanamadığı için `failure`/`cancelled` (0 adım) oldu. Yerel Mac’te `bash IsimSehir-iOS/Scripts/check-release.sh` veya GitHub `macos-latest` kapasitesi açılınca temiz CI koşusu yeşil geçmeden TestFlight hazır sayılamaz. |
| 2 | **Apple Developer Program üyelik onayı** | Harici / Hesap (Bloklayıcı) | Onay sonrası Team ID, `com.batuhantysz.IsimSehir` Bundle ID kaydı ve imzalı Archive / TestFlight yüklemesi. |
| 3 | **Gerçek iOS Swift runtime & cihaz QA testi** | Manuel QA (Bloklayıcı) | `check-web-compat.py` Python protokol modelidir. Fiziksel iPhone/iPad + Safari üzerinde `URLSessionWebSocketTask`, `AVAudioPlayer` donanım sessiz anahtarı, `PatrickHand-Regular` fontu, klavye, iPad split-view ve gerçek ağ geçişi doğrulanmalıdır. |
| 4 | **İsimle disconnected slot reclaim güvenlik riski** | Protokol / Güvenlik | Mevcut web/worker protokolü değiştirilmeden kapatılamaz; kamuya açık yüksek katılımlı kullanım öncesi Worker’da opak `guestKey` veya oturum gizli anahtarı planlanmalıdır. |
| 5 | **App Store Connect & hukuki gizlilik beyanları** | İdari / Hukuki | Kamuya açık Gizlilik Politikası URL’si (veri sorumlusu, başvuru kanalı, kesin saklama/silme), destek adresi, App Privacy formu, yaş derecelendirmesi, UGC moderasyon değerlendirmesi, Cloudflare/Gemini sözleşme doğrulaması. |
