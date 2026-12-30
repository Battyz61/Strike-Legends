# İsim Şehir iOS beta gizlilik açıklaması

Oyunda takma ad kullanın. Gerçek isim, telefon, adres, sağlık bilgisi veya başka kişisel bilgileri cevaplara yazmayın. Davet bağlantısını ve kodunu yalnızca birlikte oynadığınız kişilerle paylaşın.

## Oyun ve bağlantı

Uygulama yalnızca ses tercihini cihazda (`UserDefaults`) saklar. Avatar, takma ad, cevaplar, tepkiler, oylar, puanlar, oda ayarları ve bağlantı kopması hâlinde otomatik yeniden bağlanmak için üretilen rastgele oda anahtarı (`UUID`) yalnızca aktif oyun sırasında bellekte tutulur; odadan ayrılınca bellekten silinir, diske veya `UserDefaults` içine yazılmaz. Oda kodu bağlantı adresinin parçasıdır. Bir davet bağlantısıyla (`?join=`) uygulama açılırsa kod yalnızca ana ekrandaki alana bellekte doldurulur; siz “Odaya Katıl” demeden sunucuya gönderilmez. Daveti kopyalarsanız kod veya bağlantı yalnızca sizin isteğinizle sistem panosuna yazılır.

Cloudflare, bağlantı için IP adresinizi ve istek bilgilerinizi işler. Oyun mesajları şifreli bağlantıyla oda sahibine, oradan ilgili oyunculara iletilir. Oda sahibi gönderdiğiniz içeriği görebilir. Bu iletişim uçtan uca şifrelenmez. Diğer oyuncuların kaydettiği içerikler sizin çıkışınızla silinmez. Bağlantı rolü, geçici kimlik ve rastgele üretilmiş bağlantı anahtarı sunucudaki WebSocket durumuyla ilişkilidir. Sunucu kodunda kalıcı bir maç geçmişi kaydı bulunmuyor.

## İsteğe bağlı AI Bilgisi

Oylamada bir oyuncu bir cevabı incelemeye gönderebilir. Cevap başka bir oyuncuya ait olabilir. iOS’ta Gönder seçilince cevap, harf ve kategori Cloudflare’a gider. Vazgeç seçilirse bu istek yapılmaz. Diğer oyuncuların kendi cihazlarından yaptıkları istekler bağımsızdır. Worker önce kuralları ve mevcut sonuçları kullanabilir. Gerektiğinde Google Gemini’ye bu içerikle bir değerlendirme isteği gönderir. Oyuncu adı, oda kodu ve IP bu isteğin metnine ayrı alan olarak eklenmez. Cevaba yazılmış bilgiler aktarılabilir.

Sonuçlar benzer isteklerde yeniden kullanılabilir. Önbellek anahtarında cevabın normalleştirilmiş biçimi bulunur. Olağan sonuçlar için 24, belirsiz sonuçlar için 6 saatlik süre uygulanır. Bunlar kesin silme süreleri değildir. IP bilgisi kötüye kullanımı önlemek için istek sınırlamasında kullanılır.

## Sınırlar ve seçenekler

Uygulamada reklam, reklam amaçlı izleme veya analiz SDK’sı bulunmuyor. Odayı terk etmek bağlantıyı sonlandırır. Uygulama içinden sağlayıcı kayıtlarını temizleme işlevi yoktur. Cloudflare günlüklerinin ve Google’ın veri saklama, model iyileştirme ve uluslararası aktarım koşulları yapılandırma ve sözleşmeye bağlıdır. Bu süreler henüz doğrulanmadı.

Bu metin beta taslağıdır. Kamuya açık gizlilik politikası olarak kullanmadan önce veri sorumlusu, özel başvuru kanalı, hukuki dayanaklar, aktarım ülkeleri ve güvenceleri, kesin saklama ve silme süreçleri doğrulanıp eklenmelidir. Kişisel bilgilerinizi herkese açık GitHub kayıtlarına göndermeyin.
