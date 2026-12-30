# iOS ve Worker veri akışı

İnceleme iOS kaynakları ve Battyz61/Strike-Legends deposunun e2537dc970a516cbf9427a255c9793ddc219e08a sürümüne dayanır. Üretime kurulu sürüm veya sağlayıcı panelleri doğrulanmadı.

| Kaynak | İşlem ve saklama |
|---|---|
| Game.swift, Rooms.swift, Rules.swift | Ses anahtarı uygulamaya özel UserDefaults içinde kalır. CA92.1 gerekçesi kullanılır. Pano yalnızca kullanıcı isteğiyle yazılır. Oyun bellektedir. Çıkışta ad, avatar ve seçili ayarlar korunur. |
| Relay.swift | Geçici URLSession, diskte yanıt önbelleği yok. WSS oda kodu, UUID, isim, avatar, oyun içeriği, tepkiler ve puan verilerini taşır. HTTPS AI isteği yalnızca üç oyun alanı içerir. |
| wrangler.jsonc, cloudflare/worker.js, room-relay.js | Altı haneli kod Durable Object seçiminde kullanılır. SQLite sınıf tanımı var. Mesajlar için storage, SQL veya KV yazımı görülmedi. WebSocket ekinde rol, bağlantı kimliği ve token uyku sırasında da korunabilir. Bağlantı kapanışında rol retired olur. Kesin fiziksel silme zamanı bilinmiyor. |
| cloudflare/ai-info.js, handleAi ve buildGeminiPrompt | Kurallı sonuç veya önbellek isabetinde Gemini çağrısı gerekmez. Diğer uygun isteklerde Google Generative Language API generateContent çağrısı yapılır. Model istemi cevap, kategori, harf ve türetilen harf bilgisini içerir. Özel önizleme vekili yalnız belirli Worker önizleme alanlarında etkinleşebilir. |
| AI önbelleği | Host, normalize kategori, harf ve cevap anahtara girer. Bu bir anonimleştirme işlemi değildir. Bellek en çok 500 kayıt, ayrıca Cloudflare Cache API. Her katmanda normal 86400 sn, belirsiz 21600 sn. Edge isabeti bellekte süreyi yeniden başlatabilir. Süresi dolan bellek girdileri okuma veya tahliyeye kadar kalabilir. |
| checkIpRateLimit, handleAi | CF-Connecting-IP veya X-Forwarded-For ilk değeri ve zaman damgaları bellekte. Önbelleksiz istekler için 60 sn içinde 24 sınırı. Eski damgalar tekrar erişimde temizlenir. Harita 1000 anahtarı aşınca fırsat buldukça temizlenir. 60 sn kesin silme süresi değildir. Beklenmeyen hata console.error ile kaydedilebilir. |

## Apple beyanı için çalışma tablosu

PrivacyInfo.xcprivacy içinde UserID, GameplayContent ve OtherUserContent ihtiyatlı olarak oyuncuyla ilişkili işaretlendi. IP ve zaman damgaları için OtherDataTypes eklendi. Worker sınır tablosu IP’yi adla eşleştirmiyor. Sağlayıcı kayıtlarıyla ilişkilendirme dışlanamadığından ilişkili kabul edildi. Amaç uygulama işlevi ve bu işlevin kötüye kullanımını önleme. Takip yok. UserDefaults dışındaki zorunlu gerekçe kapsamındaki API’lere doğrudan erişim saptanmadı.

App Store Connect kaydından önce gerçek zamanlı iletim istisnasını, IP sınıfını, bağlantı günlüklerini, Gemini planını, eğitim kullanımını, alt işleyenleri, aktarım bölgesini ve silme taleplerini doğrulayın. Sağlayıcılar farklı amaçlarla veri kullanıyorsa beyanı düzeltin. Başkasının cevabını gönderebilen oyuncunun onayı o kişinin onayı yerine geçmez. Bu riski ve web istemcisi davranışını ayrıca değerlendirin. iOS manifesti mağaza formunu otomatik doldurmaz.
