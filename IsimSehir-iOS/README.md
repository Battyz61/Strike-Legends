# İsim Şehir • SwiftUI

IsimSehir.xcodeproj dosyasını güncel kararlı Xcode sürümünde açın. IsimSehir hedefi iPhone ve iPad için iOS 17 veya üzerini kullanır. Fiziksel cihazda imzalama ekibi ve gerekirse benzersiz bir uygulama kimliği seçilmelidir.

## Uygulama

- Game.swift menüyü, ayarları ve ekran durumunu içerir. Rooms.swift lobi, tur, oylama, sonuç, final ve rövanş ekranlarını oluşturur.
- Artwork.swift özgün SVG avatarlarını ve tepkileri SwiftUI Path ile çizer. Başlık Patrick Hand harf çizgilerinden üretildi. Assets dizinindeki Patrick Hand fontu OFL.txt lisansıyla dağıtılır.
- Sesler projenin isim-sehir-sesler.js ve sayfa-cevir.js dosyalarındaki Web Audio tariflerinin 44,1 kHz tek kanallı kayıtlarıdır. AVAudioPlayer bu kayıtları çalar. Gürültü içeren efektlerde her çalmada aynı örnek kullanılır.
- Relay.swift yalnızca iOS hedefinde derlenir. wss://isim-sehir.batuhantysz.workers.dev/api/room-relay/ adresine altı haneli oda kodu eklenir. Cloudflare iletileri aktarır. Oda sahibi turu, cevapları, oyları ve puanları yönetir. Bağlantı kimlikleri bellekte tutulur. AI Bilgisi düğmesi seçilen cevabı, kategoriyi ve harfi oyunun /api/ai-info uç noktasına gönderir.
- Web içerik görüntüleyicisi, çevrimdışı oyun veya yerel oda yoktur. İsim ve cevaplar odadaki diğer kişilerle paylaşılır.

## Doğrulama sınırları

Cloud önizlemesinde SwiftUI alt kümesi WebAssembly ile çalışır. Oda açma veya katılma denemesi ağ uyarısı gösterir. Bu ortamda iOS ses motoru, paket fontu ve URLSessionWebSocketTask çalışmaz. Başlık ve avatarlar vektör olarak çizilir. Diğer metinler yedek font kullanır.

Canlı tarayıcı ile bağımsız WebSocket protokol istemcisi iki rol yönünde sınandı. Web oda sahibi olduğunda eşit cevaplar için iki oyuncuya da 30 puan verdi. Tarayıcı misafir olduğunda odaya katıldı, cevaplarını ve oylama bitişini gönderdi. Bunlar iOS çalıştırma testinin yerini tutmaz.

Cihazda iki rolü de deneyin. Bir oyuncu Safari’de özgün oyunu açsın, diğeri uygulamayı kullansın. Lobi, avatar, tur harfi, ilk gönderimden sonraki 15 saniye, zorunlu oylar, puan paylaşımı, final ve rövanşı karşılaştırın. iPad bölünmüş görünümünde klavyeyi ve ses anahtarını kontrol edin.

Bu sürümde WebSocket koptuğunda kullanıcı tekrar bağlanmak için menüye döner. Web sürümündeki oturum kurtarma ve aktif maç sırasında yeniden giriş tam olarak taşınmadı. Uygulama oda sahibi olduğunda gerçek oyuncularla oynanır. Web oda sahibinin eklediği botlar oyuncu listesinde gösterilebilir. Uygulamadan bot eklenmez.

## Kural testleri

Rules.swift uygulama ve test için ortak kaynaktır. Tests/RuleTests.swift ile IsimSehir/Rules.swift dosyalarını ayrı bir SwiftUI hedefinde birlikte derleyin. Test giriş noktası uygulama hedefine eklenmemelidir. Başarılı çalışmada PASS 16 görünür. Testler oda açmaz. Türkçe harf dönüşümü, eksik oy, boş cevap, eşitlik, ortak puan, çift hesaplama koruması, sonraki tur, final, rövanş ve çıkış denetlenir.

TestFlight kontrol listesi ve imzasız Mac derlemesi için [BETA-TR.md](BETA-TR.md) dosyasına bakın. Font, Info.plist içindeki UIAppFonts ile kaydedilir.

Mac üzerinde aynı 16 kontrol için `bash Scripts/check-rules.sh` çalıştırın. GitHub Actions, ios/testflight-check dalında bu denetimi ve imzasız Release derlemesini standart macos-latest ortamında yapar.
