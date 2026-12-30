# İsim Şehir • TestFlight hazırlığı

1.0 (1) · iOS ve iPadOS 17+ · Türkçe · Aday kimlik `com.batuhantysz.IsimSehir`

## Test kullanıcıları için

İki cihazla oynayın. Birinde uygulamayı, diğerinde Safari’de https://isim-sehir.batuhantysz.workers.dev/ adresini açın. Takma ad kullanın. Oda kodunu yalnızca birlikte oynadığınız kişiyle paylaşın. Cevaplara kişisel bilgi yazmayın.

1. Farklı avatarlar seçin. Uygulamada üç turluk bir oda kurun. Web oyuncusu altı haneli kodla katılsın. Lobide isimleri, avatarları ve ayarları karşılaştırın.
2. Harf, kategori sırası ve süre eşleşmeli. Klavyede İleri ve Bitti’yi deneyin. Dikey ve yatay konumda son alan ile gönderme düğmesine erişebildiğinizi kontrol edin. İlk gönderimde 15 saniyeden fazla kaldıysa süre 15’e düşmeli.
3. Bir kategoride aynı cevabı verin, birini boş bırakın. Boş satır oy gerektirmemeli. Bir oyu eksik bırakıp tamamlamayı deneyin. İki oyuncunun da kabul ettiği ortak cevap kişi başı 5 puan, benzersiz cevap 10 puan, eşit kabul ve ret 0 puan olmalı.
4. Tur toplamlarını, final sıralamasını ve eşitliği karşılaştırın. Rövanşta puanlar sıfırlanmalı. Menüden çıkışı önce misafir, sonra oda sahibi olarak deneyin.
5. Web oyuncusu oda kursun, uygulama katılsın. Aynı adımları tekrarlayın. Sesi kapatıp yeniden açın, yazı tipini ve efektleri kontrol edin. iPad’de bölünmüş görünümü, arka plana geçişi ve kısa ağ kesintisini sınayın. Kısa bağlantı kopmalarında otomatik yeniden bağlanma denenir; uygulama tamamen kapatılırsa ana menüye dönülür.
6. AI Bilgisi isteğe bağlıdır. Vazgeç isteği iptal etmeli. Gönder ile cevap, kategori ve harf Cloudflare’a, gerekirse Google Gemini’ye iletilir. GIZLILIK.md ve PRIVACY-AUDIT.md dosyalarını inceleyin.

Hata bildiriminde cihaz modeli, sistem sürümü, build, rol, tur, beklenen ve görülen sonucu yazın. Ekran görüntüsünde oda kodunu ve isimleri kapatın.

## Geliştirici kontrol listesi

- Mac’te güncel kararlı Xcode ve iOS SDK seçiliyken proje dizininden `bash Scripts/check-release.sh` (imzasız generic `iphoneos` Release) ve `bash Scripts/check-sim-smoke.sh` (iPhone simülatör 3x soğuk açılış + `IsimSehirUITests` + yerel izole `RoomRelay` smoke) çalıştırın. Apple hesabı gerekmez. İmzalama, archive ve yükleme yapmaz. Bağımsız Swift kural kontrolleri (`bash Scripts/check-rules.sh`) README’de açıklanır.
- Üyelik etkinleşince kimliğin kullanılabilirliğini ve varsa mevcut uygulama kaydıyla eşleşmesini doğrulayın. Apple kaydı, takım ve imza bu pakette yapılandırılmadı. Kimlik veya sürüm değişirse iki yapılandırmayı ve kontrol betiğindeki beklenen değerleri güncelleyin. Her yeni yüklemede kullanılmamış bir build numarası seçin.
- Fiziksel iPhone/iPad kısa kabul testi (Wi-Fi→LTE, taslak koruma, tekrar puan yok, donanım sessiz anahtarı, klavye, iPad yön/Split View) ve gizlilik/UGC kontrol listesi için `DEVICE-QA-TR.md` dosyasını tamamlayın. Cloud kartı iOS’a özel Relay, AVFoundation, font kaydı, klavye ve kaynak kataloğunu sınamaz. HTTPS davet adresi web oyununa gider. Universal Links yapılandırılmadı.
- App Store Connect beyanları öncesi Cloudflare ve AI sağlayıcısında kayıt, saklama, IP ve üçüncü taraf işlemeyi doğrulayın. Manifest oyuncu takma adını kullanıcı kimliği, oyun cevap ve puanlarını oyun içeriği, diğer girdileri kullanıcı içeriği olarak ihtiyatlı biçimde kullanıcıyla ilişkili ve uygulama işlevi amaçlı sayar. Sunucuda yalnızca anlık işlenip saklanmayan verileri Apple tanımıyla yeniden değerlendirin. İstemcide reklam, analiz SDK’sı veya takip yok. Ses tercihi UserDefaults için CA92.1 gerekçesini kullanır.
- Yalnızca Apple sistem TLS’i üzerinden WSS ve HTTPS kullanılıyor. Özel şifreleme bulunmadığı için muaf olmayan şifreleme anahtarı false. Yeni bağımlılıklarda yeniden değerlendirin. ATS istisnası, yerel ağ, mikrofon, konum veya takip izni gerekmiyor. Panoya yalnızca kullanıcı isteğiyle yazılıyor.
- Gizlilik politikası, destek adresi, beta iletişimi, yaş derecelendirmesi, oyuncu içeriği için bildirim ve engelleme gereksinimleri ile ikon onayını tamamlayın. Kabul koşulları sağlanınca ayrı onayla takım seçimi, imzalı arşiv, doğrulama, yükleme ve TestFlight grup işlemlerine geçilebilir. Dış test beta incelemesi gerektirebilir.
