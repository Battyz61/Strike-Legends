#if os(iOS)
import SwiftUI
import Foundation

// The Worker transports envelopes. Only the host advances the game.
@MainActor final class Relay: ObservableObject {
    typealias Packet = [String: Any]
    private var state: Binding<Match>?
    private var game: Match {
        get { state?.wrappedValue ?? Match() }
        set { state?.wrappedValue = newValue }
    }
    // Do not persist room traffic, cookies or AI responses to disk.
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()
    private var socket: URLSessionWebSocketTask?
    private var writer: Task<Void,Never>?
    private var timer: Task<Void,Never>?
    private var heartbeat: Task<Void,Never>?
    private var peers = [String:String]()
    private var done = Set<String>()

    private var deadline = Date()
    private var used = Set<String>()
    private var reactionTask: Task<Void,Never>?

    func leave() {
        guard let ws = socket, state != nil, game.page != 5 else { close(); return }
        let ids = Array(peers.keys)
        let host = game.host
        let name = game.name
        socket = nil
        close()
        Task {
            defer { ws.cancel(with:.normalClosure,reason:nil) }
            for id in (host ? ids : [""]) {
                let data:Packet = ["type":host ? "returnMenu" : "leave","from":name]
                var envelope:Packet = ["type":"data","data":data]
                if host { envelope["id"] = id }
                if let bytes = try? JSONSerialization.data(withJSONObject:envelope) {
                    try? await ws.send(.string(String(decoding:bytes,as:UTF8.self)))
                }
            }
        }
    }

    func close() {
        used.removeAll()
        reactionTask?.cancel()
        timer?.cancel()
        heartbeat?.cancel()
        writer?.cancel()
        writer = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        peers.removeAll()
        done.removeAll()
        state = nil
    }

    private func fail(_ message: String) {
        guard let state else { return }
        Audio.play("hata")
        var next = game
        next.exitRoom()
        next.message = message
        close()
        state.wrappedValue = next
    }

    private func safe(_ value: String) -> Bool {
        !value.isEmpty && value.count <= 40 &&
        value.rangeOfCharacter(from: CharacterSet(charactersIn: "<>&\"'|\\").union(.controlCharacters)) == nil &&
        !["__proto__", "constructor", "prototype"].contains(value)
    }

    func open(_ binding: Binding<Match>, _ host: Bool) {
        close()
        state = binding
        let name = game.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard safe(name), name.count <= 18 else { fail("1–18 karakterlik bir oyuncu adı gir."); return }
        let code = host ? String(Int.random(in: 100000...999999)) : game.code
        guard code.count == 6, code.allSatisfy({ "0123456789".contains($0) }),
              let url = URL(string:"wss://isim-sehir.batuhantysz.workers.dev/api/room-relay/" + code)
        else { fail("6 haneli oda kodunu gir."); return }
        game.name = name
        game.code = code
        game.host = host
        game.players = [name]
        game.avatars = [name:game.avatar]
        game.page = 5
        game.message = "Odaya bağlanılıyor…"
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("https://isim-sehir.batuhantysz.workers.dev", forHTTPHeaderField: "Origin")
        let ws = Self.session.webSocketTask(with: request)
        ws.maximumMessageSize = 262144
        socket = ws
        ws.resume()
        send(["type":"hello", "role":host ? "host" : "guest", "token":UUID().uuidString.lowercased()])
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                guard let self, self.socket === ws, !Task.isCancelled else { return }
                if self.game.message == "Odaya bağlanılıyor…" { self.fail("Oda yanıt vermedi."); return }
                do { try await ws.send(.string("ping")) }
                catch { if self.socket === ws { self.fail("Bağlantı kesildi.") }; return }
            }
        }
        Task { [weak self] in
            do {
                while self?.socket === ws {
                    let frame = try await ws.receive()
                    guard let self, self.socket === ws else { return }
                    if case .string(let json) = frame,
                       let m = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? Packet {
                        self.receive(m)
                    }
                }
            } catch { if self?.socket === ws { self?.fail("Bağlantı kesildi. Oda kodunu kontrol et.") } }
        }
    }

    private func send(_ packet: Packet) {
        guard let ws = socket, let bytes = try? JSONSerialization.data(withJSONObject: packet) else { return }
        let previous = writer
        writer = Task { [weak self] in
            await previous?.value
            guard self?.socket === ws else { return }
            do { try await ws.send(.string(String(decoding: bytes, as: UTF8.self))) }
            catch { if self?.socket === ws { self?.fail("Mesaj gönderilemedi.") } }
        }
    }

    private func post(_ data: Packet, to target: String? = nil) {
        if !game.host { send(["type":"data","data":data]); return }
        for id in peers.keys where target == nil || target == id {
            send(["type":"data","id":id,"data":data])
        }
    }

    private func receive(_ m: Packet) {
        let id = m["id"] as? String ?? ""
        switch m["type"] as? String {
        case "ready":
            Audio.play("sayfa")
            if game.host { game.page = 1; game.message = "" }
            else { post(["type":"join","name":game.name,"avatar":game.avatar]) }
        case "error": fail("Odaya erişilemedi. Yeni bir kod dene.")
        case "leave":
            if game.host, let name = peers.removeValue(forKey:id) {
                game.players.removeAll { $0 == name }
                game.avatars[name] = nil
                post(snapshot("players"))
                advance()
            }
        case "data":
            guard let d = m["data"] as? Packet, let kind = d["type"] as? String else { return }
            if game.host { fromGuest(id, kind, d) } else { fromHost(kind, d) }
        default: break
        }
    }

    private func snapshot(_ kind: String) -> Packet {
        ["type":kind,"round":game.round,"players":game.players,"cats":game.cats,
         "roomId":game.code,"letter":game.letter,"duration":game.duration,
         "wheel":game.wheel ? "on" : "off","letters":game.letters,
         "playerLimit":game.limit,"avatars":game.avatars,
         "totalRounds":game.rounds,"scores":game.scores,"bots":[String]()]
    }

    private func rows(_ words: [String]) -> [[String:String]] {
        zip(game.cats, words).map { ["cat":$0.0,"val":$0.1] }
    }
    private func cleanAnswer(_ word:String) -> String {
        let value = word.trimmingCharacters(in:.whitespacesAndNewlines)
        return safe(value.replacingOccurrences(of:"'",with:"’")) ? value : ""
    }
    private func values(_ rows: [[String:String]]) -> [String] {
        game.cats.map { cat in
            let s = rows.first { $0["cat"] == cat }?["val"] ?? ""
            return cleanAnswer(s)
        }
    }

    private func fromGuest(_ id: String, _ kind: String, _ d: Packet) {
        guard !id.isEmpty else { return }
        if kind == "join" {
            if game.page != 1 || peers.count >= game.limit - 1 {
                send(["type":"data","id":id,"data":["type":"roomFull","limit":game.limit]])
                send(["type":"close","id":id])
                return
            }
            guard peers[id] == nil,
                  let base = d["name"] as? String, safe(base) else {
                send(["type":"close","id":id]); return
            }
            var name = String(base.prefix(20))
            while game.players.contains(name) { name += "2" }
            peers[id] = name
            game.players.append(name)
            game.avatars[name] = min(7,max(0,d["avatar"] as? Int ?? 0))
            Audio.play("katil")
            if name != base { post(["type":"nameAssigned","name":name],to:id) }
            post(snapshot("roomState"),to:id)
            post(snapshot("players"))
            return
        }
        // Never use a client-supplied voter or player to select another player's state.
        guard let p = peers[id] else { return }
        if kind == "leave" { kick(p); advance(); return }
        if kind == "reaction", let emoji = d["emoji"] as? String {
            reaction(p, String(emoji.prefix(2)),d["text"] as? String ?? ""); return
        }
        if kind == "requestRematch" && game.page == 8 { game.message = p + " rövanş istiyor."; return }
        guard d["round"] as? Int == game.round else { return }
        if kind == "rushCountdown" { rush(p); return }
        if kind == "answers", [2,6].contains(game.page), game.answers[p] == nil,
           let all = d["answers"] as? [String:[[String:String]]], let a = all[p] {
            game.answers[p] = values(a)
            post(["type":"answerAck","player":p,"round":game.round],to:id)
            post(["type":"submissionStatus","round":game.round,"submitted":game.answers.mapValues { _ in true }])
            advance()
        } else if [3,7].contains(game.page), !done.contains(p) {
            if kind == "vote", let owner = d["owner"] as? String, game.players.contains(owner),
               let cat = d["cat"] as? String, let i = game.cats.firstIndex(of:cat),
               let yes = d["correct"] as? Bool {
                record(p,owner,i,yes)
            } else if kind == "votingDone" {
                done.insert(p)
                game.completed = completed()
                post(["type":"votingProgress","round":game.round,"votingDone":completed()])
                advance()
            }
        }
    }

    private func fromHost(_ kind: String, _ d: Packet) {
        if kind == "returnMenu" { fail("Oda sahibi ayrıldı."); return }
        if kind == "rematch" {
            game.resetMatch()
            game.message = "Rövanş başlıyor…"
            return
        }
        let round = d["round"] as? Int ?? game.round
        guard round >= game.round else { return }
        if let list = d["players"] as? [String], list.count <= 32, Set(list).count == list.count,
           list.contains(game.name) {
            if list.count > game.players.count { Audio.play("katil") }
            game.players = list
        }
        if let avatars = d["avatars"] as? [String:Int] { game.avatars = avatars }
        if let bots = d["bots"] as? [Packet] {
            for b in bots.prefix(10) {
                if let name = b["name"] as? String, !game.players.contains(name) {
                    game.players.append(name)
                    game.avatars[name] = b["avatar"] as? Int ?? 0
                }
            }
        }
        if ["roomState","gameSettings","start","roundStart","roundSync"].contains(kind) {
            if let n = d["duration"] as? Int, (1...600).contains(n) { game.duration = n }
            if let n = d["playerLimit"] as? Int, (2...10).contains(n) { game.limit = n }
            if let n = d["totalRounds"] as? Int, (1...100).contains(n) { game.rounds = n }
            if let pool = d["letters"] as? [String], !pool.isEmpty { game.letters = alphabet.filter { pool.contains($0) } }
            if let w = d["wheel"] as? String { game.wheel = w != "off" }
        }
        switch kind {
        case "reaction": reaction(d["sender"] as? String ?? "",d["emoji"] as? String ?? "",d["text"] as? String ?? "")
        case "rushCountdown": rush(d["sender"] as? String ?? "")
        case "roundPreparing": game.message = "Yeni tur hazırlanıyor…"
        case "ping":
            let phases = [1:"lobby",2:"round",9:"round",6:"waiting-players",3:"voting",7:"voting",4:"results",8:"results"]
            post(["type":"pong","round":game.round,"phase":phases[game.page] ?? "lobby","submitted":game.page == 6])
        case "voteUpdate":
            if let voter = d["voter"] as? String, let owner = d["owner"] as? String,
               let cat = d["cat"] as? String, let i = game.cats.firstIndex(of:cat),
               let yes = d["correct"] as? Bool, game.players.contains(voter), game.players.contains(owner) {
                game.remote[voter,default:[:]][owner,default:[:]][i] = yes
            }
        case "answers","submissionStatus":
            if round == game.round, [2,6,9].contains(game.page), let submitted = d["submitted"] as? [String:Bool] {
                game.completed = submitted
            }
        case "votingProgress":
            if let finished = d["votingDone"] as? [String:Bool] { game.completed = finished }
        case "nameAssigned": if let name = d["name"] as? String { game.name = name }
        case "kicked","roomFull": fail("Odaya katılamadın.")
        case "roomState":
            guard d["roomId"] as? String == game.code else { fail("Oda kodu eşleşmedi."); return }
            game.page = 1
            game.message = ""
            if let scores = d["scores"] as? [String:Double] { game.scores = scores }
            fallthrough
        case "gameSettings","start":
            if game.page == 1, let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
        case "roundStart","roundSync":
            guard round > game.round || game.page == 1,
                  let letter = d["letter"] as? String, letter.count == 1 else { return }
            if let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
            game.letter = letter
            game.round = round
            begin(d["remaining"] as? Int ?? game.duration, spin:kind == "roundStart" && game.wheel)
        case "answersReady":
            guard [1,2,6,9].contains(game.page), let a = d["answers"] as? [String:[[String:String]]] else { return }
            timer?.cancel()
            game.round = round
            if let letter = d["letter"] as? String { game.letter = letter }
            if let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
            game.answers = a.mapValues { values($0) }
            openVoting()
        case "votingResult","gameFinished":
            game.round = round
            timer?.cancel()
            if let s = d["scores"] as? [String:Double] { game.scores = s }
            game.message = kind == "gameFinished" ? "" : "Oda sahibi bekleniyor."
            game.page = kind == "gameFinished" ? 8 : 4
            if let gains = d["gains"] as? [String:Double] { game.gains = gains }
            if let details = d["details"] as? [Packet] { readDetails(details) }
            Audio.play("puan")
        default: break
        }
    }

    func explain(_ owner:String,_ i:Int) {
        guard game.page == 3, game.cats.indices.contains(i), let ws = socket,
              let url = URL(string:"https://isim-sehir.batuhantysz.workers.dev/api/ai-info") else { return }
        let round = game.round
        let payload = ["category":game.cats[i],"answer":game.answer(owner,i),"letter":game.letter]
        let key = owner + "|" + String(i)
        if game.info[key] == "Araştırılıyor…" { return }
        game.info[key] = "Araştırılıyor…"
        Task { [weak self] in
            var request = URLRequest(url:url,timeoutInterval:15)
            request.httpMethod = "POST"
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.setValue("https://isim-sehir.batuhantysz.workers.dev",forHTTPHeaderField:"Origin")
            var message = "Bilgi alınamadı."
            do {
                request.httpBody = try JSONEncoder().encode(payload)
                let (data,response) = try await Self.session.data(for:request)
                if (response as? HTTPURLResponse)?.statusCode == 200,
                   let object = try JSONSerialization.jsonObject(with:data) as? Packet,
                   let text = object["text"] as? String { message = text }
            } catch { }
            guard let self, self.socket === ws, self.game.round == round, self.game.page == 3 else { return }
            self.game.info[key] = message
        }
    }

    func settings() {
        guard game.host && game.page == 1 else { return }
        let size = game.players.count
        if game.limit < size { game.limit = size }
        post(snapshot("gameSettings"))
    }

    func kick(_ name:String) {
        guard game.host && game.page == 1, let id = peers.first(where: { $0.value == name })?.key else { return }
        post(["type":"kicked","target":name],to:id)
        send(["type":"close","id":id])
        peers[id] = nil
        game.players.removeAll { $0 == name }
        game.avatars[name] = nil
        post(snapshot("players"))
    }

    func react(_ emoji:String,_ text:String = "") { reaction(game.name,emoji,text) }
    private func reaction(_ player:String,_ emoji:String,_ text:String) {
        let label = safe(text) ? text : ""
        guard game.players.contains(player) else { return }
        if !game.host && player == game.name && game.reaction == player + "  " + emoji + " " + label { return }
        if game.host || player == game.name {
            post(["type":"reaction","sender":player,"emoji":emoji,"text":label,"round":game.round])
        }
        game.reaction = player + "  " + emoji + " " + label
        reactionTask?.cancel()
        reactionTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds:2_300_000_000)
            if !Task.isCancelled { self?.game.reaction = "" }
        }
    }

    func rematch() {
        if !game.host {
            post(["type":"requestRematch","from":game.name])
            game.message = "Rövanş istendi."
            return
        }
        used.removeAll()
        game.resetMatch()
        post(snapshot("rematch"))
        start()
    }

    func start() {
        guard game.host && [1,4].contains(game.page) else { return }
        guard game.players.count > 1 else { game.message = "Bir arkadaşının katılmasını bekle."; return }
        if game.page == 4 {
            if !game.nextRound() {
                post(snapshot("gameFinished"))
                return
            }
        } else { post(snapshot("start")) }
        var pool = game.letters.filter { !used.contains($0) }
        if pool.isEmpty { used.removeAll(); pool = game.letters }
        game.letter = pool.randomElement() ?? "A"
        used.insert(game.letter)
        post(snapshot("roundStart"))
        begin(game.duration,spin:game.wheel)
    }

    private func rush(_ sender:String) {
        guard [2,6].contains(game.page) && game.seconds > 15 else { return }
        deadline = min(deadline,Date().addingTimeInterval(15))
        game.seconds = 15
        if sender != game.name { game.message = sender + " bitirdi! Son 15 saniye!" }
        Audio.play("dur")
        if game.host || sender == game.name {
            post(["type":"rushCountdown","sender":sender,"round":game.round,"remaining":15])
        }
    }

    private func begin(_ seconds: Int, spin:Bool) {
        timer?.cancel()
        done.removeAll()
        let count = game.cats.count
        game.prepare(seconds,spin:spin)
        timer = Task { [weak self] in
            guard let self, !Task.isCancelled, self.socket != nil else { return }
            if spin {
                let start = Date()
                while Date().timeIntervalSince(start) < 4.6 {
                    guard !Task.isCancelled else { return }
                    self.game.wheelLetter = self.game.letters.randomElement() ?? ""
                    Audio.play("cark")
                    try? await Task.sleep(nanoseconds:110_000_000)
                }
                guard !Task.isCancelled else { return }
            }
            self.game.page = 2
            Audio.play("harf")
            self.deadline = Date().addingTimeInterval(Double(self.game.seconds))
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 500_000_000)
                guard !Task.isCancelled else { return }
                let left = max(0,Int(ceil(self.deadline.timeIntervalSinceNow)))
                if left < self.game.seconds && left <= 10 { Audio.play("saat") }
                self.game.seconds = left
                if self.game.seconds == 0 {
                    if self.game.page == 2 { self.submit() }
                    if !Task.isCancelled && self.game.host {
                        try? await Task.sleep(nanoseconds: 3_000_000_000)
                        guard !Task.isCancelled, self.game.page == 6 else { return }
                        for p in self.game.players where self.game.answers[p] == nil {
                            self.game.answers[p] = Array(repeating:"",count:count)
                        }
                        self.advance()
                    }
                    return
                }
            }
        }
    }

    func submit() {
        guard game.page == 2 else { return }
        let p = game.name
        let words = game.entries.map { cleanAnswer($0) }
        Audio.play("gonder")
        if game.seconds > 15 { rush(p) }
        game.answers[p] = words
        game.page = 6
        game.message = "Cevaplar gönderildi. Diğer oyuncular bekleniyor…"
        if game.host {
            var data = snapshot("answers")
            data["answers"] = game.answers.mapValues { rows($0) }
            data["submitted"] = game.answers.mapValues { _ in true }
            post(data)
            advance()
        }
        else { post(["type":"answers","round":game.round,"from":p,"answers":[p:rows(words)],"submitted":[p:true],"players":game.players]) }
    }

    private func record(_ voter:String,_ owner:String,_ i:Int,_ yes:Bool) {
        game.remote[voter,default:[:]][owner,default:[:]][i] = yes
        let data: Packet = ["type":game.host ? "voteUpdate" : "vote","round":game.round,
                            "voter":voter,"answer":owner,"owner":owner,"cat":game.cats[i],"correct":yes]
        post(data)
    }

    func vote(_ owner:String,_ i:Int,_ yes:Bool) {
        guard game.page == 3, game.cats.indices.contains(i), !game.answer(owner,i).isEmpty else { return }
        game.votes[owner,default:[:]][i] = yes
        game.message = ""
        record(game.name,owner,i,yes)
    }

    private func openVoting() {
        game.completed = [:]
        game.page = 3
        game.message = ""

    }

    private func completed() -> [String:Bool] {
        Dictionary(uniqueKeysWithValues:game.players.map { ($0,done.contains($0)) })
    }

    func finish() {
        guard game.page == 3 else { return }
        guard game.voted == game.required else {
            game.message = "Tüm cevaplara oy vermelisin."
            Audio.play("hata")
            return
        }
        let me = game.name
        game.page = 7
        game.message = "Diğer oylar bekleniyor…"
        if game.host {
            done.insert(me)
            game.completed = completed()
            post(["type":"votingProgress","round":game.round,"votingDone":completed()])
            advance()
        }
        else { post(["type":"votingDone","round":game.round,"player":me]) }
    }

    private func advance() {
        if game.page == 6 && game.players.allSatisfy({ game.answers[$0] != nil }) {
            timer?.cancel()
            var data = snapshot("answersReady")
            data["answers"] = game.answers.mapValues { rows($0) }
            data["submitted"] = Dictionary(uniqueKeysWithValues:game.players.map { ($0,true) })
            post(data)
            openVoting()
        } else if game.page == 7 && game.players.allSatisfy({ done.contains($0) }) {
            score()
        }
    }

    private func readDetails(_ records:[Packet]) {
        game.details = records.map { row in
            Detail(owner:row["owner"] as? String ?? "",cat:row["cat"] as? String ?? "",
                   word:row["answer"] as? String ?? "",yes:row["yes"] as? Int ?? 0,
                   no:row["no"] as? Int ?? 0,points:row["points"] as? Double ?? 0,duplicates:row["duplicateCount"] as? Int ?? 0)
        }
    }

    private func score() {
        game.settle()
        guard game.page == 4 else { return }
        Audio.play("puan")
        var result = snapshot("votingResult")
        let details:[Packet] = game.details.map { d in
            ["owner":d.owner,"cat":d.cat,"answer":d.word,"yes":d.yes,"no":d.no,
             "points":d.points,"approved":d.points > 0,"duplicateCount":d.duplicates]
        }
        result["details"] = details
        result["gains"] = game.gains
        post(result)
    }
}
#endif
