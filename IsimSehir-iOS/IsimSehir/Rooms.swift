import SwiftUI
#if os(iOS)
import UIKit
#endif

extension Notebook {
    func leave() {
        #if os(iOS)
        relay.leave()
        #endif
        g.exitRoom()
        menu = false
        quick = false
        choice = -1
    }
    func small(_ label:String,_ action:@escaping ()->Void) -> some View {
        Button {
            sound("dokun")
            action()
        } label: {
            Text(label).font(hand(17)).padding(.horizontal,9).frame(minHeight:38)
                .background(Color.white).outlined()
        }
    }
    @ViewBuilder var room: some View {
        if menu {
            VStack(spacing:16) {
                Text("Odadan ayrılmak istiyor musun?").font(hand(24))
                if g.host { Text("Oda sahibi ayrıldığında bağlantı kapanır.") }
                button("Oyuna dön") { menu = false }.accessibilityIdentifier("btn-return-game")
                button("Odadan ayrıl",false) { leave() }.accessibilityIdentifier("btn-leave")
            }.card()
        } else if g.page == 5 {
            button("İptal",false) { leave() }.accessibilityIdentifier("btn-cancel")
        } else if g.page == 1 {
            lobby
        } else {
            HStack {
                Text("İsim Şehir").font(hand(20))
                Spacer()
                audioButton.outlined()
                Text("\(g.round). Tur").foregroundColor(red)
                small("Menü") { menu = true }.accessibilityIdentifier("btn-menu")
            }.card(8)
            if g.page == 2 { roundForm }
            if g.page == 9 { wheel }
            if g.page == 3 { voting }
            if g.page == 4 || g.page == 8 { results }
            if g.page == 6 || g.page == 7 { roster }
        }
        if !menu && g.page != 5 {
            reactions
        }
    }
    var reactions: some View {
        VStack {
            HStack(spacing:5) {
                ForEach(0..<7,id:\.self) { i in
                    Button {
                        sound("dokun")
                        if i == 6 { quick.toggle() }
                        else {
                            #if os(iOS)
                            relay.react(reactionIcons[i])
                            #endif
                        }
                    } label: {
                        ReactionMark(index:i).frame(width:34,height:34).background(Color.white).outlined()
                            .rotationEffect(.degrees(i % 2 == 0 ? -2 : 2))
                    }.accessibilityLabel(reactionIcons[i])
                }
            }
            if quick {
                ForEach(0..<quickTexts.count,id:\.self) { i in
                    small(quickIcons[i] + " " + quickTexts[i]) {
                        quick = false
                        #if os(iOS)
                        relay.react(quickIcons[i],quickTexts[i])
                        #endif
                    }
                }
            }
        }
    }
    @ViewBuilder var dock: some View {
        if !g.reaction.isEmpty { Text(g.reaction).padding(8).background(yellow).outlined() }
        if !menu {
            if g.page == 1 && g.host {
                button("Oyunu Başlat  →") {
                    #if os(iOS)
                    relay.start()
                    #endif
                }.accessibilityIdentifier("btn-start").padding(14).background(paper)
            } else if g.page == 2 {
                button("Cevapları Gönder") {
                    #if os(iOS)
                    answerFocus = nil
                    relay.submit()
                    #endif
                }.accessibilityIdentifier("btn-submit").padding(14).background(paper)
            } else if g.page == 3 {
                button(g.required == 0 ? "Oylamayı Geç" : "Oyları Tamamla · \(g.voted)/\(g.required)") {
                    #if os(iOS)
                    relay.finish()
                    #endif
                }.accessibilityIdentifier("btn-finish-vote").padding(14).background(paper)
            } else if g.page == 4 && g.host {
                button(g.round < g.rounds ? "Sonraki Tur (\(g.round+1)/\(g.rounds))  →" : "Finali Göster  →") {
                    #if os(iOS)
                    relay.start()
                    #endif
                }.accessibilityIdentifier("btn-next-round").padding(14).background(paper)
            } else if g.page == 8 {
                button(g.host ? "Rövanş Başlat" : "Rövanş İste",false) {
                    #if os(iOS)
                    relay.rematch()
                    #endif
                }.padding(.horizontal,14)
                button("Ana Menü") { leave() }.accessibilityIdentifier("btn-main-menu").padding(14).background(paper)
            }
        }
    }
    var lobby: some View {
        VStack(spacing:15) {
            VStack(spacing:7) {
                Text("İSİM ŞEHİR  /  LOBİ").font(hand(15))
                HStack {
                    Text("Oda")
                    Text("Hazır").foregroundColor(red)
                }.font(hand(38))
                Text("Oda kodunu paylaş, arkadaşlarını davet et.").font(hand(16))
                VStack(spacing:4) {
                    Text("ODA KODU").font(hand(14))
                    Text(g.code).font(hand(36)).bold().accessibilityIdentifier("lobby-code")
                    HStack(spacing:6) {
                        small("Kopyala") { copy(false) }
                        small("Davet linki") { copy(true) }
                        small("Menü") { menu = true }.accessibilityIdentifier("btn-menu")
                        audioButton.outlined()
                    }
                }.padding(9).frame(maxWidth:.infinity).outlined(ink.opacity(0.65),1)
            }.card()
            roster
            VStack(alignment:.leading,spacing:10) {
                Text("TUR İÇERİĞİ").font(hand(14))
                Text("Kategoriler").font(hand(25))
                chips(categories,3,false)
                Text("Harf havuzu").font(hand(25))
                chips(alphabet,7,true)
                if g.host {
                    small("Tüm harfler") { g.letters = alphabet; syncSettings() }
                    small("Yaygın harfler") { g.letters = alphabet.filter { !"IÖÜ".contains($0) }; syncSettings() }
                    settings
                        .onChange(of:choice) { old, new in if old != -1 && new == -1 { syncSettings() } }
                } else {
                    Text("\(g.duration) sn · \(g.rounds) tur · Çark " + (g.wheel ? "açık" : "kapalı"))
                    Text("Oda sahibinin başlatması bekleniyor.")
                }
            }.card()
        }
    }
    func copy(_ link:Bool) {
        #if os(iOS)
        UIPasteboard.general.string = (link ? "https://isim-sehir.batuhantysz.workers.dev/?join=" : "") + g.code
        g.message = link ? "Davet linki kopyalandı." : "Kod kopyalandı."
        #endif
    }
    func syncSettings() {
        #if os(iOS)
        relay.settings()
        #endif
    }
    func chips(_ list:[String],_ columns:Int,_ letters:Bool) -> some View {
        VStack(spacing:7) {
            ForEach(0..<((list.count+columns-1)/columns),id:\.self) { row in
                HStack(spacing:5) {
                    ForEach(0..<columns,id:\.self) { col in
                        if row*columns+col < list.count {
                            chip(list[row*columns+col],letters)
                        }
                    }
                }
            }
        }
    }
    func chip(_ title:String,_ letters:Bool) -> some View {
        let selected = (letters ? g.letters : g.cats).contains(title)
        return Button {
            guard g.host else { return }
            var list = letters ? g.letters : g.cats
            if selected {
                guard list.count > 1 else { return }
                list.removeAll { $0 == title }
            } else { list.append(title) }
            sound("dokun")
            if letters { g.letters = list } else { g.cats = list }
            syncSettings()
        } label: {
            Text(title).font(hand(15)).lineLimit(2).minimumScaleFactor(0.75)
                .frame(maxWidth:.infinity).frame(height:36)
                .foregroundColor(selected ? Color.white : ink)
                .background(selected ? ink : Color.white).outlined(ink,1)
        }
    }
    var roster: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("OYUNCULAR").font(hand(14))
            HStack {
                Text("Kimler burada?").font(hand(24))
                Spacer()
                Text("\(g.players.count) / \(g.limit) kişi")
            }
            ForEach(g.players,id:\.self) { p in
                HStack {
                    Avatar(number:g.avatars[p] ?? 0,side:36)
                    Text(p).accessibilityIdentifier("roster-player-\(p)")
                    if g.players.first == p { Text("HOST").font(hand(13)).foregroundColor(red) }
                    Spacer()
                    if g.page == 6 {
                        Text(g.answers[p] != nil || g.completed[p] == true ? "Gönderdi" : "Yazıyor…").font(hand(15))
                    } else if g.page == 7 {
                        Text(g.completed[p] == true || p == g.name ? "Hazır" : "Oyluyor…").font(hand(15))
                    }
                    if g.host && p != g.name && g.page == 1 {
                        small("×") {
                            #if os(iOS)
                            relay.kick(p)
                            #endif
                        }
                    }
                }
                Divider()
            }
            Text(g.reconnecting ? "●  Bağlantı yeniden kuruluyor…" : "●  Oyuncu bağlantısı aktif")
                .font(hand(15)).foregroundColor(g.reconnecting ? red : green)
        }.card()
    }
    var wheel: some View {
        VStack(spacing:24) {
            Text("Harf seçiliyor…").font(hand(25))
            ZStack {
                Circle().fill(yellow).frame(width:230,height:230)
                Circle().stroke(ink,lineWidth:4).frame(width:230,height:230)
                Text(g.wheelLetter).font(hand(98)).foregroundColor(red)
            }
        }.card()
    }
    var roundForm: some View {
        VStack(spacing:14) {
            HStack {
                Text("\(g.letter) · \(g.seconds) sn").font(hand(20)).bold().foregroundColor(g.seconds <= 10 ? red : ink)
                    .accessibilityIdentifier("round-timer")
                GeometryReader { geo in
                    Capsule().fill(ink.opacity(0.15))
                    Capsule().fill(ink).frame(width:geo.size.width * CGFloat(g.seconds) / CGFloat(max(1,g.duration)))
                }.frame(height:6)
                Avatar(number:g.avatar,side:30)
            }.card(9)
            Text("Cevaplarını \(g.letter) harfiyle doldur.").font(hand(16))
            VStack(spacing:10) {
                ForEach(g.cats.indices,id:\.self) { i in
                    HStack {
                        Text(g.cats[i]).frame(width:108,alignment:.leading)
                        VStack(spacing:1) {
                            TextField(g.cats[i]+"…",text:entry(i)).frame(height:43)
                                .accessibilityIdentifier("round-answer-\(i)")
                                #if os(iOS)
                                .focused($answerFocus,equals:i)
                                .submitLabel(i + 1 == g.cats.count ? .done : .next)
                                .autocorrectionDisabled()
                                .onSubmit {
                                    if i + 1 < g.cats.count { answerFocus = i + 1 }
                                    else { answerFocus = nil; relay.submit() }
                                }.id(i)
                                #endif
                            Rectangle().fill(ink).frame(height:1.5)
                        }
                    }
                }
            }.card()
            HStack {
                stat("Toplam Puan",points(g.scores[g.name] ?? 0))
                stat("Lider",g.players.filter { g.rank($0) == 1 }.count > 1 ? "Eşit" : (g.ranking.first ?? "–"))
                stat("Bu Tur",points(g.gains[g.name] ?? 0))
            }
        }
    }
    func entry(_ i:Int) -> Binding<String> {
        Binding(get:{ g.entries.indices.contains(i) ? g.entries[i] : "" },set:{ value in
            if g.entries.indices.contains(i) { g.entries[i] = String(value.prefix(30)) }
        })
    }
    func stat(_ title:String,_ value:String) -> some View {
        VStack {
            Text(title).font(hand(14))
            Text(value).font(hand(21))
        }.card(9)
    }
    var voting: some View {
        VStack(spacing:15) {
            ForEach(g.players,id:\.self) { p in
                HStack {
                    Avatar(number:g.avatars[p] ?? 0,side:24)
                    Text(p)
                    Spacer()
                    Text(g.completed[p] == true ? "Hazır" : "Oyluyor…")
                }.font(hand(16))
            }
            Text("Değerlendirmen: \(g.voted)/\(g.required)")
            VStack {
                Text("HARF  " + g.letter).foregroundColor(red).padding(8).outlined(red,1)
                    .accessibilityIdentifier("voting-letter")
                Text("Cevapları değerlendir").font(hand(25))
                Text("Her cevap için doğru veya yanlış seç. Süre sınırı yok.").font(hand(15))
            }.card()
            ForEach(g.cats.indices,id:\.self) { i in
                VStack(alignment:.leading,spacing:10) {
                    Text(g.letter + " ile " + g.cats[i]).font(hand(23))
                    ForEach(g.players,id:\.self) { p in
                        Divider()
                        HStack {
                            Avatar(number:g.avatars[p] ?? 0,side:32)
                            VStack(alignment:.leading) {
                                Text(p + (p == g.name ? " (Sen)" : "")).font(hand(15))
                                Text(g.answer(p,i).isEmpty ? "Cevap yok" : g.answer(p,i)).font(hand(21))
                            }
                            Spacer()
                            if !g.answer(p,i).isEmpty {
                                vote(p,i,false)
                                vote(p,i,true)
                            }
                        }
                        if !g.answer(p,i).isEmpty { voteInfo(p,i) }
                    }
                }.card()
            }
        }
    }
    func voteInfo(_ p:String,_ i:Int) -> some View {
        let votes = g.players.compactMap { g.remote[$0]?[p]?[i] }
        let count = votes.filter { $0 }.count
        return VStack(alignment:.leading) {
            HStack {
                Text("\(count) kabul · \(votes.count-count) ret").font(hand(15))
                Spacer()
                small("✦ AI Bilgisi") {
                    #if os(iOS)
                    aiRequest = AIRequest(owner:p,index:i,round:g.round,word:g.answer(p,i))
                    #endif
                }
            }
            if let text = g.info[p+"|"+String(i)] { Text(text).font(hand(16)) }
        }
    }
    func vote(_ p:String,_ i:Int,_ yes:Bool) -> some View {
        let selected = g.votes[p]?[i] == yes
        let color = yes ? green : red
        return Button {
            sound("dokun")
            #if os(iOS)
            relay.vote(p,i,yes)
            #endif
        } label: {
            Text(yes ? "✓" : "×").font(.title2).frame(width:44,height:44)
                .foregroundColor(selected ? Color.white : color)
                .background(selected ? color : Color.white).outlined(color)
        }.accessibilityIdentifier("vote-\(yes ? "yes" : "no")-\(p)-\(i)")
    }
    func points(_ x:Double) -> String {
        let n = Int((min(999999,max(0,x))*100).rounded())
        let f = n % 100
        return String(n/100) + (f == 0 ? "" : (f < 10 ? ",0" : ",") + String(f))
    }
    var winner: String {
        let high = g.players.map { g.scores[$0] ?? 0 }.max() ?? 0
        let leaders = g.players.filter { (g.scores[$0] ?? 0) == high }
        if leaders.count == g.players.count { return "Tüm oyuncular eşit puanda" }
        if leaders.count > 1 { return leaders.joined(separator:", ") + " birinciliği paylaştı" }
        return leaders.first == g.name ? "Şampiyon sensin!" : "Kazanan " + (leaders.first ?? "")
    }
    func rank(_ player:String,_ index:Int) -> Int {
        if g.page != 8 { return index + 1 }
        return g.rank(player)
    }
    var results: some View {
        VStack(spacing:14) {
            if g.page == 8 {
                Text("TOPLAM PUANIN").font(hand(16)).accessibilityIdentifier("results-final-title")
                Text(points(g.scores[g.name] ?? 0)).font(hand(54))
                Text(winner).font(hand(31)).foregroundColor(red)
            } else {
                HStack {
                    Text("Tur \(g.round) tamamlandı").font(hand(22)).accessibilityIdentifier("results-round-title")
                    Spacer()
                    Text("+" + points(g.gains[g.name] ?? 0)).font(hand(36)).foregroundColor(red)
                }
            }
            VStack(spacing:5) {
                ForEach(g.ranking.indices,id:\.self) { i in
                    let p = g.ranking[i]
                    HStack {
                        Text("\(rank(p,i)).")
                        if g.page == 8 { Avatar(number:g.avatars[p] ?? 0,side:32) }
                        Text(p == g.name ? "Sen" : p)
                        Spacer()
                        if g.page == 4 { Text("+" + points(g.gains[p] ?? 0)).foregroundColor(green).accessibilityIdentifier("results-gain-\(p)") }
                        Text(points(g.scores[p] ?? 0)).bold().accessibilityIdentifier("results-score-\(p)")
                    }.padding(9).background(g.rank(p) == 1 ? yellow : Color.white)
                }
            }.card()
            if g.page == 4 {
                VStack(spacing:9) {
                    ForEach(g.details.indices,id:\.self) { i in
                        let d = g.details[i]
                        if d.owner == g.name {
                            HStack {
                                Text(d.points > 0 ? "✓" : "×").foregroundColor(d.points > 0 ? green : red)
                                VStack(alignment:.leading) {
                                    Text(d.cat + " · " + (d.word.isEmpty ? "Cevap yok" : d.word))
                                    if d.duplicates > 1 { Text("Aynı cevap · \(d.duplicates) kişi").font(hand(15)) }
                                    Text("\(d.yes) kabul · \(d.no) ret").font(hand(15))
                                }
                                Spacer()
                                Text("+"+points(d.points)).foregroundColor(green)
                            }
                            Divider()
                        }
                    }
                }.card()
                Text("Benzersiz doğru: 10    Aynı cevap: puan bölünür").font(hand(15))
            }
        }
    }
}
