# Dot için önizleme test raporu

23 Aralık 2026 · `dot/websocket-room-prototype` · [Test Worker’ı](https://isim-sehir-preview.batuhantysz.workers.dev/)

Başlangıç sürümü [87c9d1b](https://github.com/Battyz61/Strike-Legends/commit/87c9d1b28e61be08f6288aa35adcd568bba5e60f). Önizleme ana sayfası bu sürümün yerel derlemesiyle bayt düzeyinde eşleşti.

- [Windows çark testi](https://github.com/Battyz61/Strike-Legends/actions/runs/51434298002) Chrome 159 ve Edge 159 üzerinde geçti. Her tarayıcıda normal ve azaltılmış hareketle üçer tur oynandı. Ölçülen dönüş açısı değişti, harf açıldı ve dört botlu maç finale ulaştı.
- Kalıcı önizlemede misafirle oynanan üç turluk maçta host tarafı 50–50, 95–95 ve 145–135 sonuçlarını kaydetti ve finali açtı. Host otomasyonla oynadı. Misafirin cihaz ve ağ türü bağımsız olarak doğrulanmadı.
- İki bağımsız tarayıcı oturumunda yanlış kod, çıkıp katılma, iki tarafın soketini yenileme, yanıtsız misafir, eski bağlantı henüz açıkken yeni bağlantı, taslak koruma, oylama ve sıralama geçti. İki oturumda da final 40–30 oldu. Bu senaryo fiziksel bir mobil ağ değişimini kanıtlamaz.
- Dokuz ses efekti ve iOS ses kesintisinden dönüş otomatik testleri geçti. Chromium ile masaüstünde ve dokunmatik emülasyonda ilk etkileşim, sessize alma ve yeniden açma çalıştı.
- Test API’si İzmir ve Iğdır için doğru harfi kabul etti. Trabzon’u ülke, Karga’yı G harfli cevap olarak reddetti. Bu yanıtlar kurallardan geldi. Gemini gerektiren isteklerde 503 AI_NOT_CONFIGURED alındı. Yazım hataları, belirsizlik, 429, önbellek ve eşzamanlı istekler kontrollü testlerde sınandı. Gerçek Gemini kotası tüketilmedi.
- [f143159](https://github.com/Battyz61/Strike-Legends/commit/f14315957688b353f0bb9f1f3e8f519210e88ee4) ile API anahtarı sorgu adresinden çıkarıldı ve sağlayıcının ham hata metninin kullanıcıya dönmesi engellendi. [26 test ve ses kontrolleri](https://github.com/Battyz61/Strike-Legends/actions/runs/51434784190) geçti. Gemini testi anahtar olmadığı için atlandı.

## Yayın durumu

Yeni Worker paketi yalnızca `wrangler.preview.jsonc` ile kuru çalıştırmada derlendi. Dağıtım erişimi bekleniyor. Gerçek Gemini testi için yalnızca test ortamında mevcut ücretsiz anahtarla `node tests/ai-live.mjs` çalıştırılabilir. Anahtarı kod, sohbet veya loglara eklemeyin. Ana dal ve üretim yayını değiştirilmedi.
