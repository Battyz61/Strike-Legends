# İsim Şehir iOS • Fiziksel Cihaz Kabul Testi, Gizlilik / UGC ve TestFlight Kontrol Listesi

- **Kapsam:** `IsimSehir` (`com.batuhantysz.IsimSehir`) · `1.0 (1)` · iOS / iPadOS 17+ · Türkçe
- **Not:** Mevcut oyun kuralları (benzersiz doğru 10 puan, ortak doğru `10 / kişi`, eşit/ret 0 puan, ilk gönderimde 15 sn hızlandırma, çark ve defter tasarımı) aynen korunur.

---

## 1. Fiziksel iPhone / iPad Kısa Kabul Testi (≈ 15 dakika)

İki cihaz kullanın: **Cihaz A** (fiziksel iPhone veya iPad, native iOS uygulaması) ve **Cihaz B** (Safari/masaüstü tarayıcı, `https://isim-sehir.batuhantysz.workers.dev/`).

| # | Senaryo | Adımlar | Kabul Kriteri (Geçti / Kaldı) |
|---|---|---|---|
| 1 | **Soğuk açılış & UI** | Uygulamayı 3 kez tamamen kapatıp yeniden aç. | Donma/çökme yok; defter çizgileri, `PatrickHand-Regular` fontu, avatarlar ve `Oda Kur` / `Odaya Katıl` sekmeleri <2 sn içinde etkileşimli. |
| 2 | **Gerçek Wi-Fi → LTE geçişi (taslak koruma)** | Web oda kursun (3 tur, 60–90 sn), iPhone katılsın. Tur 1’de 3 kategoriye cevap yaz ama **gönderme**. Denetim Merkezi’nden Wi-Fi’yi kapat (hücresel LTE/5G’ye düşsün). 3–5 sn bekle. | Uygulama otomatik yeniden bağlanır (`Bağlantı koptu, yeniden bağlanılıyor…` → aktif). Yazılan taslak cevaplar **silinmez** ve kalan süre senkron kalır. |
| 3 | **Gönderim sırasında ağ kesintisi & tekrar puan yok** | Cevapları doldur, Uçak Modu’nu aç, `Cevapları Gönder`’e bas, 2 sn sonra Uçak Modu’nu kapat. Oylamayı tamamla ve sonuç ekranına geç. | Yeniden bağlanmada bekleyen cevap idempotent tekrar yollanır; host zaten aldıysa çift gönderim olmaz. Sonuçta ortak cevap 5, benzersiz cevap 10 puan verir; puanlar **iki kez eklenmez** (`gains` ve `scores` web ile birebir eşit). |
| 4 | **Ters rol (iOS Host ↔ Web Guest)** | iPhone oda kursun, Safari katılsın. Bir turda iPhone arka plana alınsın (5 sn) sonra öne dönsün; misafir kısa kopma yaşasın. | Oda ayakta kalır, misafir geri bağlandığında aktif faz (`roundSync` / `answersReady`) geri yüklenir, final + rövanş puanları sıfırlar. |
| 5 | **Ses ve donanım sessiz anahtarı** | `Sesi Kapat` / `Sesi Aç` düğmesini dene; ayrıca iPhone fiziksel sessiz (Silent) anahtarını aç/kapat; arka planda müzik çalarken uygulamayı aç. | `.ambient` + `.mixWithOthers` nedeniyle arka plan müziği kesilmez; fiziksel sessiz anahtarında efektler susar; uygulama içi sessiz tercihi yeniden açılışta (`UserDefaults: "muted"`) korunur. |
| 6 | **Klavye & kaydırma** | Tur ekranında 6+ kategori seçiliyken dikey ve yatay konumda tüm alanları doldur; klavyede `İleri` / `Bitti` ve etkileşimli aşağı kaydırma ile klavye kapatmayı dene. | Aktif alan klavye altında kalmaz (`ScrollViewReader`), son alan ve `Cevapları Gönder` düğmesi her iki yönde erişilebilir. |
| 7 | **iPad yön & Split View** | iPad’de 4 yönü (Dikey, Ters Dikey, Yatay Sol, Yatay Sağ) ve 50/50 + 1/3 Split View modlarını dene. | Ekran kırpılmıyor, çark/oylama kartları taşmıyor, klavye açılınca alt çubuk bozulmuyor. |
| 8 | **AI Bilgisi rıza akışı** | Oylama ekranında `✦ AI Bilgisi` → önce `Vazgeç` (ağ çağrısı yok), sonra `Gönder`. | Rıza uyarısı görünür; `Vazgeç` hiçbir veri yollamaz; `Gönder` sonucu doğru cevabın altına yazar. |

---

## 2. Gizlilik, UGC ve App Store / TestFlight Ön Kontrol Listesi

### Gizlilik & Manifest (`PrivacyInfo.xcprivacy`, `GIZLILIK.md`, `PRIVACY-AUDIT.md`)
- [ ] **Required Reason API:** `PrivacyInfo.xcprivacy` yalnızca `NSPrivacyAccessedAPICategoryUserDefaults` (`CA92.1`, yalnız `"muted"` anahtarı) içeriyor; başka bildirilmemiş API yok.
- [ ] **ATS & Şifreleme:** `Info.plist` içinde `NSAppTransportSecurity` istisnası yok; `ITSAppUsesNonExemptEncryption = false`; Release ikilisinde `#if DEBUG` yerel relay kodu derlenmez (`wss://` / `https://` üretim uçları sabit).
- [ ] **Ephemeral ağ & bellekte oturum:** `URLSessionConfiguration.ephemeral`, çerez yok, `urlCache = nil`, yeniden bağlanma `UUID` anahtarı diske veya `UserDefaults`’a yazılmaz.
- [ ] **Takip / reklam SDK’sı:** Sıfır üçüncü taraf SDK; `NSPrivacyTracking = false`; IDFA / ATT / mikrofon / kamera / konum / yerel ağ izni istenmez.
- [ ] **Harici yayın öncesi hukuki doğrulama:** Kamuya açık Gizlilik Politikası URL’si, veri sorumlusu & iletişim kanalı, destek URL’si ve Cloudflare / Google Gemini saklama-log politikalarının App Store Connect App Privacy formuyla birebir eşleştirilmesi.

### Kullanıcı İçeriği (UGC) Değerlendirmesi (App Store Review 1.2)
- [ ] **Paylaşım yüzeyi:** Oyuncular yalnızca özel 6 haneli oda kodunu bilen kişilerle takma ad ve kısa kelime cevapları paylaşır; herkese açık oda dizini, global sohbet veya kalıcı profil yoktur.
- [ ] **Mevcut oda-içi kontroller:** Oda sahibi lobide oyuncu çıkarabilir (`kick`), istemci tehlikeli/kontrol karakterlerini filtreler (`safe()`), kullanıcılar dilediği anda odadan ayrılabilir (`Menü → Odadan ayrıl`).
- [ ] **İnceleme notu & dış beta:** App Review / TestFlight dış beta açıklamasında uygulamanın yalnızca davet kodlu özel arkadaş odaları sunduğunu, açık keşif/akış olmadığını belirt; inceleme ekibi ek bildirim/engelleme isterse rapor/engelleme mekanizmasını dış beta öncesi planla.

### TestFlight İmzalama & Yükleme Öncesi (Apple Üyeliği Onaylanınca)
- [ ] Apple Developer Program üyeliği aktif, Team ID ve `com.batuhantysz.IsimSehir` Bundle ID kaydı doğrulandı.
- [ ] Son `ios/testflight-check` commit’inde hem `iOS unsigned Release` (`check-release.sh`) hem `iOS Simulator Smoke` (`check-sim-smoke.sh`) macOS CI üzerinde yeşil geçti.
- [ ] Her yüklemede `CURRENT_PROJECT_VERSION` artırıldı; imzalı Archive (`xcodebuild archive` / Xcode Organizer) doğrulandı ve önce **Internal Testing** grubuna yüklendi.
- [ ] Yukarıdaki 8 maddelik fiziksel iPhone/iPad kabul testi gerçek cihazda tamamlandı; kalan bilinen güvenlik konusu (isimle disconnected slot reclaim — bkz. ayrı tasarım/prototip paketi B) risk değerlendirmesiyle onaylandı.
