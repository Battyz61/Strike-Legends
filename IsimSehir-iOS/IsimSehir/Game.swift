import SwiftUI
#if os(iOS)
import AVFoundation
#endif

let ink = Color(red: 0.110, green: 0.184, blue: 0.420)
let paper = Color(red: 0.9843, green: 0.9804, blue: 0.9569)
let red = Color(red: 0.75, green: 0.14, blue: 0.09)
let yellow = Color(red: 1, green: 0.95, blue: 0.76)
let green = Color(red: 0, green: 0.44, blue: 0.25)
func hand(_ size: CGFloat) -> Font {
    #if os(iOS)
    return .custom("PatrickHand-Regular",size:size)
    #else
    return .system(size:size * 0.87, weight:.medium, design:.rounded)
    #endif
}

#if os(iOS)
@MainActor enum Audio {
    static let effects = ["cark","dokun","dur","gonder","harf","hata","katil","puan","saat","sayfa"]
    static var buffers = [String:Data]()
    static var players = [String:AVAudioPlayer]()
    private static var prepared = false
    private static var interruptionObserver: NSObjectProtocol?

    static func warmUp() {
        guard !prepared else { return }
        prepared = true
        if interruptionObserver == nil {
            interruptionObserver = NotificationCenter.default.addObserver(
                forName: AVAudioSession.interruptionNotification,
                object: nil,
                queue: .main
            ) { notification in
                let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                if rawType == AVAudioSession.InterruptionType.began.rawValue {
                    Task { @MainActor in Audio.stopAll() }
                }
            }
        }
        let urls: [(String, URL)] = effects.compactMap { name in
            guard let url = Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "Assets") else { return nil }
            return (name, url)
        }
        Task.detached(priority: .utility) {
            try? AVAudioSession.sharedInstance().setCategory(.ambient, options: [.mixWithOthers])
            var loaded = [String: Data]()
            for (name, url) in urls {
                if let data = try? Data(contentsOf: url) {
                    loaded[name] = data
                }
            }
            let snapshot = loaded
            await MainActor.run {
                for (name, data) in snapshot where buffers[name] == nil {
                    buffers[name] = data
                }
            }
        }
    }

    static func stopAll() {
        for player in players.values {
            player.stop()
            player.currentTime = 0
        }
    }

    static func play(_ effect: String) {
        guard !UserDefaults.standard.bool(forKey:"muted") else { return }
        if players[effect] == nil {
            if let data = buffers[effect] {
                players[effect] = try? AVAudioPlayer(data: data)
            } else if let file = Bundle.main.url(forResource:effect,withExtension:"wav",subdirectory:"Assets") {
                players[effect] = try? AVAudioPlayer(contentsOf:file)
            }
        }
        players[effect]?.currentTime = 0
        players[effect]?.play()
    }
}
#endif

@main struct IsimSehirApp: App {
    var body: some Scene { WindowGroup { Notebook() } }
}

extension View {
    func outlined(_ color: Color = ink, _ width: CGFloat = 2) -> some View {
        self.cornerRadius(6).overlay(RoundedRectangle(cornerRadius:6).stroke(color,lineWidth:width).allowsHitTesting(false))
    }
    func card(_ pad: CGFloat = 14) -> some View {
        self.padding(pad).frame(maxWidth:.infinity).background(Color.white).outlined()
            .background(RoundedRectangle(cornerRadius:6).fill(ink).offset(x:4,y:4))
    }
}

#if os(iOS)
@MainActor
#endif
struct Notebook: View {
    @State var g = Match()
    @State var joining = false
    @State var choice = -1
    @State var menu = false
    @State var quick = false
    #if os(iOS)
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("muted") var muted = false
    struct AIRequest: Identifiable {
        let id = UUID()
        let owner: String
        let index: Int
        let round: Int
        let word: String
    }
    @State var aiRequest: AIRequest?
    @FocusState var answerFocus: Int?
    @StateObject var relay = Relay()
    #else
    @State var muted = false
    #endif
    func sound(_ effect: String) {
        #if os(iOS)
        Audio.play(effect)
        #endif
    }

    var notebookScroll: some View {
        ScrollView {
            VStack(spacing:14) {
                if g.page == 0 { home } else { room }
            }.padding(.horizontal,g.page == 0 ? 20 : 15)
                .padding(.vertical,18).frame(maxWidth:560).frame(maxWidth:.infinity)
        }
    }
    var body: some View {
        ZStack {
            paper.ignoresSafeArea()
            #if os(iOS)
            Canvas { context, size in
                let width = max(400, size.width.isFinite ? size.width : 400)
                var path = Path()
                for offset in NotebookGrid.lineOffsets(height: Double(size.height)) {
                    let y = CGFloat(offset)
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: width, y: y))
                }
                context.stroke(path, with: .color(Color.blue.opacity(0.2)), lineWidth: 1)
            }.ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
            #else
            GeometryReader { geo in
                Path { p in
                    let width = max(400, geo.size.width.isFinite ? geo.size.width : 400)
                    for offset in NotebookGrid.lineOffsets(height: Double(geo.size.height)) {
                        let y = CGFloat(offset)
                        p.move(to:CGPoint(x:0,y:y))
                        p.addLine(to:CGPoint(x:width,y:y))
                    }
                }.stroke(Color.blue.opacity(0.2),lineWidth:1)
            }.ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
            #endif
            VStack(spacing:0) {
                #if os(iOS)
                ScrollViewReader { reader in
                    notebookScroll
                        .scrollDismissesKeyboard(.interactively)
                        .id(g.page)
                        .onChange(of:answerFocus) { _, index in
                            if let index { withAnimation { reader.scrollTo(index,anchor:.center) } }
                        }
                        .onChange(of:g.page) { _,_ in answerFocus = nil; aiRequest = nil }
                        .onChange(of:menu) { _,_ in answerFocus = nil }
                }
                #else
                notebookScroll
                #endif
                if !g.message.isEmpty {
                    Text(g.message).font(hand(17)).foregroundColor(red).padding(12).frame(maxWidth:.infinity).background(paper)
                        .accessibilityIdentifier("status-message")
                }
                if g.page != 0 { dock }
            }
        }.font(hand(18)).foregroundColor(ink).buttonStyle(.plain)
        #if os(iOS)
        .preferredColorScheme(.light)
        .task { Audio.warmUp() }
        .onChange(of: muted) { _, isMuted in
            if isMuted { Audio.stopAll() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                relay.handleForeground()
            } else {
                Audio.stopAll()
            }
        }
        .alert(item:$aiRequest) { request in
            Alert(title:Text("AI bilgisi istiyor musun?"),
                  message:Text("Cevap, kategori ve harf Cloudflare’a gönderilir. Google Gemini’ye iletilebilir ve sonuç önbelleğe alınabilir. Kişisel bilgi içeren cevapları gönderme."),
                  primaryButton:.default(Text("Gönder")) {
                      guard g.page == 3, g.round == request.round,
                            g.answer(request.owner,request.index) == request.word else { return }
                      relay.explain(request.owner,request.index)
                  }, secondaryButton:.cancel(Text("Vazgeç")))
        }
        .onOpenURL { url in
            if g.page == 0, let code = URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name == "join"})?.value {
                joining = true
                g.code = code
            }
        }
        #endif
    }

    func button(_ title:String, _ filled:Bool = true, _ action:@escaping ()->Void) -> some View {
        Button {
            sound("dokun")
            action()
        } label: {
            Text(title).font(hand(20)).foregroundColor(filled ? .white : ink)
                .frame(maxWidth:.infinity).frame(height:46).background(filled ? ink : Color.white).outlined()
        }
    }
    var audioButton: some View {
        Button {
            muted.toggle()
            #if os(iOS)
            if muted { Audio.stopAll() } else { sound("dokun") }
            #else
            sound("dokun")
            #endif
        } label: {
            #if os(iOS)
            Image(systemName:muted ? "speaker.slash" : "speaker.wave.2").font(.system(size:17)).frame(width:38,height:38)
            #else
            Speaker(muted:muted).frame(width:38,height:38)
            #endif
        }.accessibilityLabel(muted ? "Sesi Aç" : "Sesi Kapat")
            .accessibilityIdentifier("btn-audio")
    }

    var header: some View {
        VStack(spacing:10) {
            ZStack(alignment:.topTrailing) {
                VStack(spacing:1) {
                    Wordmark()
                    Path { p in
                        p.move(to:CGPoint(x:0,y:5))
                        p.addQuadCurve(to:CGPoint(x:153,y:4),control:CGPoint(x:90,y:-2))
                        p.addLine(to:CGPoint(x:22,y:6))
                    }.stroke(red,lineWidth:1.7).frame(width:154,height:8)
                }.frame(maxWidth:.infinity)
                audioButton
            }
            Text("Kelime bul, puan topla, arkadaşlarınla yarış.").font(hand(17)).lineLimit(1).minimumScaleFactor(0.7)
            HStack(spacing:6) {
                tile("A",-6)
                tile("K",4)
                tile("?",-3)
            }
        }.padding(.bottom,12)
    }
    func tile(_ s:String,_ angle:Double) -> some View {
        Text(s).font(hand(22)).foregroundColor(.white).frame(width:38,height:38)
            .background(s == "?" ? red : ink).cornerRadius(5)
            .background(RoundedRectangle(cornerRadius:5).fill(ink.opacity(0.4)).offset(x:3,y:3))
            .rotationEffect(.degrees(angle))
    }
    var home: some View {
        VStack(spacing:15) {
            header
            HStack(spacing:8) {
                button("Oda Kur",!joining) { changeTab(false) }.accessibilityIdentifier("tab-create")
                button("Odaya Katıl",joining) { changeTab(true) }.accessibilityIdentifier("tab-join")
            }
            VStack(alignment:.leading,spacing:12) {
                HStack { PadIcon(); Text(joining ? "Odaya Katıl" : "Oda Kur").font(hand(24)) }
                field("Oyuncu adı","Adını yaz",$g.name, id: "field-name")
                avatars
                if joining {
                    field("Oda kodu","6 haneli kod",$g.code, id: "field-code")
                } else {
                    settings
                }
                button(joining ? "Odaya Katıl  →" : "Oda Oluştur  →") { enter() }
                    .accessibilityIdentifier("btn-enter")
            }.card(17)
        }
    }
    func changeTab(_ join:Bool) {
        joining = join
        choice = -1
        g.message = ""
    }
    func field(_ label:String,_ hint:String,_ value:Binding<String>, id: String = "") -> some View {
        VStack(alignment:.leading,spacing:5) {
            Text(label).font(hand(16))
            TextField(hint,text:value).font(hand(19)).padding(.horizontal,12).frame(height:46)
                .background(Color.white).outlined(ink.opacity(0.55),1.2)
                .accessibilityIdentifier(id)
        }
    }
    var avatars: some View {
        VStack(spacing:6) {
            HStack {
                Text("Avatarını seç")
                Spacer()
                Text(names[g.avatar])
            }.font(hand(16))
            HStack(spacing:3) {
                ForEach(0..<8,id:\.self) { i in
                    Button {
                        sound("dokun")
                        g.avatar = i
                    } label: {
                        Avatar(number:i,side:27).frame(maxWidth:.infinity).frame(height:36)
                            .background(g.avatar == i ? yellow : Color.white)
                            .outlined(g.avatar == i ? red : ink.opacity(0.45),g.avatar == i ? 2 : 1)
                    }.accessibilityLabel(names[i])
                }
            }
        }
    }
    var settings: some View {
        VStack(spacing:12) {
            HStack(spacing:10) {
                setting(0,"Tur süresi","\(g.duration) sn")
                setting(1,"Çark",g.wheel ? "Açık" : "Kapalı")
            }
            if choice == 0 || choice == 1 { options }
            HStack(spacing:10) {
                setting(2,"Oyuncu","\(g.limit) Oyuncu")
                setting(3,"Tur sayısı","\(g.rounds) Tur")
            }
            if choice == 2 || choice == 3 { options }
        }
    }
    func setting(_ i:Int,_ label:String,_ value:String) -> some View {
        VStack(alignment:.leading,spacing:5) {
            Text(label).font(hand(16))
            Button {
                sound("dokun")
                choice = choice == i ? -1 : i
            } label: {
                HStack {
                    Text(value).font(hand(18))
                    Spacer()
                    Text("⌄")
                }.padding(.horizontal,11).frame(height:40).background(Color.white).outlined(ink.opacity(0.55),1.2)
            }.accessibilityIdentifier("setting-\(i)")
        }.frame(maxWidth:.infinity)
    }
    var options: some View {
        let list = choice == 0 ? [30,60,90,120,180] : choice == 1 ? [1,0] : choice == 2 ? Array(2...10) : [3,5,10]
        return HStack(spacing:2) {
            ForEach(list,id:\.self) { value in
                Button {
                    switch choice {
                    case 0: g.duration = value
                    case 1: g.wheel = value == 1
                    case 2: g.limit = value
                    default: g.rounds = value
                    }
                    choice = -1
                    sound("dokun")
                } label: {
                    Text(choice == 1 ? (value == 1 ? "Açık" : "Kapalı") : String(value))
                        .font(hand(16)).frame(maxWidth:.infinity).frame(height:42).background(yellow).cornerRadius(4)
                }.accessibilityIdentifier("setting-opt-\(value)")
            }
        }
    }
    func enter() {
        choice = -1
        if joining && (g.code.count != 6 || !g.code.allSatisfy({ "0123456789".contains($0) })) {
            g.message = "6 haneli oda kodunu gir."
            sound("hata")
            return
        }
        if g.name.isEmpty { g.name = "Oyuncu" }
        if g.name.count > 18 { g.message = "Oyuncu adı en fazla 18 karakter olabilir."; return }
        #if os(iOS)
        relay.open($g,!joining)
        #else
        g.message = "Cloud önizlemesinde ağ kapalı. Gerçek oda için uygulamayı iPhone veya iPad’de aç."
        #endif
    }
}
