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

Anlık WebSocket kopmalarında uygulama bellekteki oturum anahtarıyla otomatik yeniden bağlanmayı dener (geri çekilmeli 5 deneme), tur taslağını ve oyları korur. Oda sahibi ise kopan misafire geçici bekleme süresi tanır ve döndüğünde aktif fazı (`roundSync`, `answersReady`, `votingResult`, `gameFinished`) yeniden gönderir. Uygulama tamamen kapatılıp yeniden açılırsa disk oturum kaydı olmadığından ana menüye dönülür. Uygulama oda sahibi olduğunda gerçek oyuncularla oynanır. Web oda sahibinin eklediği botlar oyuncu listesinde gösterilebilir ve korunur. Uygulamadan bot eklenmez.

## Kural ve regresyon testleri

Rules.swift uygulama ve test için ortak kaynaktır. Tests/RuleTests.swift ile IsimSehir/Rules.swift dosyalarını ayrı bir SwiftUI hedefinde veya `bash Scripts/check-rules.sh` ile derleyip çalıştırabilirsiniz. Test giriş noktası uygulama hedefine eklenmemelidir. Başarılı çalışmada `PASS 51` görünür. Testler oda açmaz. Türkçe harf dönüşümü, eksik oy, boş cevap, eşitlik, ortak puan, çift hesaplama koruması, sonraki tur, final, rövanş, çıkış, sınırlı defter çizgi geometrisi (açılış donması regresyonu), taşmasız/tür-güvenli sayı ayrıştırma (`WireValue`), `roundSync` idempotent bekleyen gönderim tekrarı, `DebugRelayEndpoint` loopback güvenlik doğrulaması, bot koruma, çark sırasında son 15 saniye ve yeniden bağlanma durumları denetlenir.

İzole yerel ortamda gerçek Chrome (`isim-sehir/legacy.html`) + gerçek `cloudflare/room-relay.js` karşısında iki yönlü protokol/puanlama/yeniden bağlanma/ses uyumluluğu için `python3 Scripts/check-web-compat.py` çalıştırılabilir (not: bu betik `Relay.swift`/`Rules.swift` protokolünü aynalayan bir Python modelidir; gerçek iOS Swift çalışma zamanının yerini tutmaz).

Mac üzerinde gerçek iOS Simulator soğuk açılış, çökme/donma ve `IsimSehirUITests` (Debug-yalnız yerel izole `RoomRelay` akışı dâhil) denetimi için `bash Scripts/check-sim-smoke.sh` çalıştırın; bu adım GitHub Actions üzerinde ayrı `.github/workflows/ios-sim-smoke.yml` iş akışıyla da yürütülür. Fiziksel iPhone/iPad kısa kabul testi ve gizlilik/UGC kontrol listesi [DEVICE-QA-TR.md](DEVICE-QA-TR.md), TestFlight kontrol listesi ve imzasız Mac derlemesi [BETA-TR.md](BETA-TR.md) dosyalarındadır. Font, Info.plist içindeki UIAppFonts ile kaydedilir.

Mac üzerinde aynı 51 kontrol için `bash Scripts/check-rules.sh` çalıştırın. GitHub Actions, `ios/testflight-check` dalında bu denetimi, imzasız Release derlemesini (`ios-check.yml`) ve simülatör smoke testini (`ios-sim-smoke.yml`) standart `macos-latest` ortamında yürütür.

