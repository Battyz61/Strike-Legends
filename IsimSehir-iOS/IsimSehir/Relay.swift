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
    // Do not persist room traffic, cookies, reconnect tokens or AI responses to disk.
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void,Never>?
    private var writer: Task<Void,Never>?
    private var timer: Task<Void,Never>?
    private var heartbeat: Task<Void,Never>?
    private var reconnectTask: Task<Void,Never>?
    private var reactionTask: Task<Void,Never>?
    private var peers = [String:String]()
    private var peerKeys = [String:String]()
    private var slotKeys = [String:String]()
    private var disconnectedPeers = [String:Task<Void,Never>]()
    private var done = Set<String>()
    private var sessionToken = ""
    private var admitted = false
    private var reconnectAttempts = 0
    private var lastSeen = Date()
    private var deadline = Date()
    private var used = Set<String>()

    func leave() {
        guard let ws = socket, state != nil, game.page != 5 else { close(); return }
        let ids = Array(peers.keys)
        let host = game.host
        let name = game.name
        socket = nil
        close()
        Task {
            let reason = host ? Data("Room closed".utf8) : nil
            defer { ws.cancel(with:.normalClosure,reason:reason) }
            for id in (host ? ids : [""]) {
                let data:Packet = ["type":host ? "returnMenu" : "leave","from":name]
                var envelope:Packet = ["type":"data","data":data]
                if host { envelope["id"] = id }
                if let bytes = try? JSONSerialization.data(withJSONObject:envelope) {
                    try? await ws.send(.string(String(decoding:bytes,as:UTF8.self)))
                }
            }
            if host, let bytes = try? JSONSerialization.data(withJSONObject:["type":"closeRoom"]) {
                try? await ws.send(.string(String(decoding:bytes,as:UTF8.self)))
            }
        }
    }

    private func closeSocket() {
        receiveTask?.cancel()
        receiveTask = nil
        heartbeat?.cancel()
        heartbeat = nil
        writer?.cancel()
        writer = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }

    func close() {
        closeSocket()
        reconnectTask?.cancel()
        reconnectTask = nil
        reactionTask?.cancel()
        reactionTask = nil
        timer?.cancel()
        timer = nil
        for task in disconnectedPeers.values { task.cancel() }
        disconnectedPeers.removeAll()
        used.removeAll()
        peers.removeAll()
        peerKeys.removeAll()
        slotKeys.removeAll()
        done.removeAll()
        sessionToken = ""
        admitted = false
        reconnectAttempts = 0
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

    private func doubleValue(_ raw: Any?, in range: ClosedRange<Double>? = nil) -> Double? {
        WireValue.double(raw, in: range)
    }

    private func intValue(_ raw: Any?, in range: ClosedRange<Int>? = nil) -> Int? {
        WireValue.int(raw, in: range)
    }

    private func boolValue(_ raw: Any?) -> Bool? {
        WireValue.bool(raw)
    }

    private func parseNumbers(_ raw: Any?) -> [String: Double]? {
        guard let dict = raw as? [String: Any] else { return nil }
        var out = [String: Double]()
        for (key, value) in dict {
            if let num = doubleValue(value, in: 0...1_000_000) { out[key] = num }
        }
        return out
    }

    private func parseAvatars(_ raw: Any?) -> [String: Int]? {
        guard let dict = raw as? [String: Any] else { return nil }
        var out = [String: Int]()
        for (key, value) in dict {
            if let num = intValue(value, in: 0...7) { out[key] = num }
        }
        return out
    }

    private func parseBots(_ raw: Any?) -> [(name: String, avatar: Int)]? {
        guard let list = raw as? [Packet] else { return nil }
        return list.prefix(10).compactMap { item in
            guard let name = item["name"] as? String, !name.isEmpty else { return nil }
            return (name: name, avatar: intValue(item["avatar"], in: 0...7) ?? 0)
        }
    }

    private func parseBools(_ raw: Any?) -> [String: Bool]? {
        guard let dict = raw as? [String: Any] else { return nil }
        var out = [String: Bool]()
        for (key, value) in dict {
            if let b = boolValue(value) { out[key] = b }
        }
        return out
    }

    private func parseAnswerRows(_ raw: Any?) -> [[String: String]]? {
        guard let list = raw as? [Packet] else { return nil }
        return list.compactMap { row in
            guard let cat = row["cat"] as? String else { return nil }
            let val = row["val"] as? String ?? ""
            return ["cat": cat, "val": val]
        }
    }

    private func parseAllAnswers(_ raw: Any?) -> [String: [String]]? {
        guard let dict = raw as? [String: Any] else { return nil }
        var out = [String: [String]]()
        for (player, value) in dict {
            if let rows = parseAnswerRows(value) {
                out[player] = values(rows)
            }
        }
        return out
    }

    func open(_ binding: Binding<Match>, _ host: Bool) {
        close()
        state = binding
        let name = game.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard safe(name), name.count <= 18 else { fail("1–18 karakterlik bir oyuncu adı gir."); return }
        let code = host ? String(Int.random(in: 100000...999999)) : game.code
        guard code.count == 6, code.allSatisfy({ "0123456789".contains($0) }) else {
            fail("6 haneli oda kodunu gir."); return
        }
        sessionToken = UUID().uuidString.lowercased()
        admitted = false
        reconnectAttempts = 0
        var next = game
        next.name = name
        next.code = code
        next.host = host
        next.players = [name]
        next.bots = []
        next.avatars = [name: next.avatar]
        next.reconnecting = false
        next.page = 5
        next.message = "Odaya bağlanılıyor…"
        game = next
        connectSocket(isReconnect: false)
    }

    private static let prodWebSocketBase = "wss://isim-sehir.batuhantysz.workers.dev"
    private static let prodHttpBase = "https://isim-sehir.batuhantysz.workers.dev"

    private static var relayEndpoints: (wsBase: String, httpBase: String, origin: String) {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if let rawWs = env["ISIMSEHIR_TEST_RELAY_BASE"],
           let wsBase = DebugRelayEndpoint.validatedWebSocketBase(rawWs),
           let wsOrigin = DebugRelayEndpoint.validatedOriginForWebSocketBase(rawWs) {
            let httpBase = DebugRelayEndpoint.validatedHttpBase(env["ISIMSEHIR_TEST_HTTP_BASE"]) ?? wsOrigin
            return (wsBase: wsBase, httpBase: httpBase, origin: wsOrigin)
        }
        #endif
        return (wsBase: prodWebSocketBase, httpBase: prodHttpBase, origin: prodHttpBase)
    }

    private func connectSocket(isReconnect: Bool) {
        let endpoints = Self.relayEndpoints
        guard state != nil, !sessionToken.isEmpty,
              let url = URL(string: endpoints.wsBase + "/api/room-relay/" + game.code) else {
            fail("Oda adresi oluşturulamadı."); return
        }
        closeSocket()
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue(endpoints.origin, forHTTPHeaderField: "Origin")
        let ws = Self.session.webSocketTask(with: request)
        ws.maximumMessageSize = 262144
        socket = ws
        lastSeen = Date()
        ws.resume()
        send(["type":"hello", "role":game.host ? "host" : "guest", "token":sessionToken])

        heartbeat = Task { [weak self] in
            let interval: UInt64 = 10_000_000_000
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: interval)
                guard let self, self.socket === ws, !Task.isCancelled else { return }
                let silentFor = Date().timeIntervalSince(self.lastSeen)
                if !self.admitted {
                    if silentFor >= 15 { self.fail("Oda yanıt vermedi."); return }
                    continue
                }
                if silentFor > 25 {
                    self.handleSocketDrop()
                    return
                }
                do { try await ws.send(.string("ping")) }
                catch { if self.socket === ws { self.handleSocketDrop() }; return }
            }
        }

        receiveTask = Task { [weak self] in
            do {
                while let self, self.socket === ws, !Task.isCancelled {
                    let frame = try await ws.receive()
                    guard self.socket === ws, !Task.isCancelled else { return }
                    self.lastSeen = Date()
                    if case .string(let json) = frame {
                        if json == "pong" { continue }
                        if let m = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? Packet {
                            self.receive(m)
                        }
                    }
                }
            } catch {
                if let self, self.socket === ws, !Task.isCancelled {
                    self.handleSocketDrop()
                }
            }
        }
    }

    private func handleSocketDrop() {
        guard state != nil else { return }
        if !admitted {
            fail("Bağlantı kesildi. Oda kodunu kontrol et.")
            return
        }
        closeSocket()
        let delays: [UInt64] = [1, 2, 3, 4, 5]
        guard reconnectAttempts < delays.count else {
            fail("Bağlantı yeniden kurulamadı.")
            return
        }
        let waitSeconds = delays[reconnectAttempts]
        reconnectAttempts += 1
        game.reconnecting = true
        game.message = "Bağlantı koptu, yeniden bağlanılıyor…"
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: waitSeconds * 1_000_000_000)
            guard let self, !Task.isCancelled, self.state != nil else { return }
            self.connectSocket(isReconnect: true)
        }
    }

    func handleForeground() {
        guard state != nil, admitted else { return }
        if socket == nil || game.reconnecting {
            reconnectTask?.cancel()
            reconnectTask = nil
            connectSocket(isReconnect: true)
            return
        }
        if Date().timeIntervalSince(lastSeen) > 10, let ws = socket {
            Task { [weak self] in
                do { try await ws.send(.string("ping")) }
                catch { if self?.socket === ws { self?.handleSocketDrop() } }
            }
        }
    }

    private func send(_ packet: Packet) {
        guard let ws = socket, let bytes = try? JSONSerialization.data(withJSONObject: packet) else { return }
        let previous = writer
        writer = Task { [weak self] in
            await previous?.value
            guard let self, self.socket === ws, !Task.isCancelled else { return }
            do { try await ws.send(.string(String(decoding: bytes, as: UTF8.self))) }
            catch { if self.socket === ws { self.handleSocketDrop() } }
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
        let envelopeGuestKey = (m["guestKey"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        switch m["type"] as? String {
        case "ready":
            let wasAdmitted = admitted
            if game.host {
                admitted = true
                reconnectAttempts = 0
                game.reconnecting = false
                if !wasAdmitted {
                    Audio.play("sayfa")
                    game.page = 1
                    game.message = ""
                } else {
                    game.message = ""
                    let staleNames = Array(peers.values)
                    peers.removeAll()
                    peerKeys.removeAll()
                    for guestName in staleNames {
                        scheduleDisconnectGrace(for: guestName)
                    }
                }
            } else {
                if !wasAdmitted { Audio.play("sayfa") }
                post(["type":"join","name":game.name,"avatar":game.avatar])
            }
        case "join":
            if game.host, !id.isEmpty, let key = envelopeGuestKey {
                peerKeys[id] = key
            }
        case "error":
            let errorType = m["errorType"] as? String ?? ""
            if errorType == "peer-unavailable" {
                fail("Oda bulunamadı. Oda kodunu kontrol et.")
            } else if errorType == "unavailable-id" {
                fail("Oda kodu kullanımda. Yeni bir kod dene.")
            } else {
                fail("Odaya erişilemedi. Yeni bir kod dene.")
            }
        case "leave":
            if game.host {
                peerKeys.removeValue(forKey: id)
                if let name = peers.removeValue(forKey:id) {
                    scheduleDisconnectGrace(for: name)
                }
            }
        case "data":
            guard let d = m["data"] as? Packet, let kind = d["type"] as? String else { return }
            if game.host {
                if !id.isEmpty, let key = envelopeGuestKey { peerKeys[id] = key }
                fromGuest(id, kind, d)
            } else { fromHost(kind, d) }
        default: break
        }
    }

    private func scheduleDisconnectGrace(for name: String) {
        guard game.host, name != game.name, game.players.contains(name) else { return }
        disconnectedPeers[name]?.cancel()
        let graceSeconds: UInt64 = game.page == 1 ? 15 : 60
        disconnectedPeers[name] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: graceSeconds * 1_000_000_000)
            guard let self, !Task.isCancelled, self.state != nil else { return }
            self.disconnectedPeers[name] = nil
            guard !self.peers.values.contains(name) else { return }
            self.removePlayerNow(name)
        }
    }

    private func removePlayerNow(_ name: String) {
        disconnectedPeers[name]?.cancel()
        disconnectedPeers[name] = nil
        slotKeys.removeValue(forKey: name)
        game.players.removeAll { $0 == name }
        game.avatars[name] = nil
        game.answers[name] = nil
        done.remove(name)
        game.completed[name] = nil
        post(snapshot("players"))
        advance()
    }

    private func snapshot(_ kind: String) -> Packet {
        ["type":kind,"round":game.round,"players":game.players,"cats":game.cats,
         "roomId":game.code,"letter":game.letter,"duration":game.duration,
         "wheel":game.wheel ? "on" : "off","letters":game.letters,
         "playerLimit":game.limit,"avatars":game.avatars,
         "totalRounds":game.rounds,"scores":game.scores,"bots":[String]()]
    }

    private func currentPhaseName() -> String {
        switch game.page {
        case 2, 9: return "round"
        case 6: return "waiting-players"
        case 3, 7: return "voting"
        case 4, 8: return "results"
        default: return "lobby"
        }
    }

    private func remainingSeconds() -> Int {
        let delta = deadline.timeIntervalSinceNow
        guard delta.isFinite, delta > 0 else { return 0 }
        return min(game.duration, max(0, Int(min(Double(game.duration), ceil(delta)))))
    }

    private func sendCurrentPhase(to id: String, force: Bool, remote: Packet? = nil) {
        guard game.host, let playerName = peers[id] else { return }
        let remoteRound = intValue(remote?["round"], in: 1...1000)
        let remotePhase = remote?["phase"] as? String
        let remoteSubmitted = boolValue(remote?["submitted"])

        if [2, 6, 9].contains(game.page) && !game.letter.isEmpty {
            let needsRound = remoteRound != game.round || !["round", "waiting-players"].contains(remotePhase ?? "")
            let isSubmitted = game.answers[playerName] != nil
            if force || needsRound || remoteSubmitted != isSubmitted {
                let remaining = game.page == 9 ? game.seconds : remainingSeconds()
                var sync = snapshot("roundSync")
                sync["remaining"] = remaining
                sync["answers"] = game.answers.mapValues { rows($0) }
                sync["submitted"] = game.answers.mapValues { _ in true }
                post(sync, to: id)
            }
        } else if [3, 7].contains(game.page) {
            if force || remoteRound != game.round || remotePhase != "voting" {
                var ready = snapshot("answersReady")
                ready["answers"] = game.answers.mapValues { rows($0) }
                ready["submitted"] = Dictionary(uniqueKeysWithValues: game.players.map { ($0, true) })
                ready["votes"] = game.serializedVotes()
                ready["votingDone"] = completed()
                post(ready, to: id)
            }
        } else if game.page == 4 {
            if force || remoteRound != game.round || remotePhase != "results" {
                post(resultPacket(), to: id)
            }
        } else if game.page == 8 {
            if force || remoteRound != game.round || remotePhase != "results" {
                post(snapshot("gameFinished"), to: id)
            }
        }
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
            guard peers[id] == nil,
                  let base = (d["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  safe(base) else {
                send(["type":"close","id":id]); return
            }
            let incomingKey = peerKeys[id]
            guard let admission = game.admitGuestName(
                base,
                disconnected: Set(disconnectedPeers.keys),
                slotKeys: slotKeys,
                incomingKey: incomingKey
            ) else {
                send(["type":"data","id":id,"data":["type":"roomFull","limit":game.limit]])
                send(["type":"close","id":id])
                return
            }
            let name = admission.name
            if admission.isReconnect {
                disconnectedPeers[name]?.cancel()
                disconnectedPeers[name] = nil
                peers[id] = name
                if let incomingKey { slotKeys[name] = incomingKey }
                if let av = intValue(d["avatar"], in: 0...7) { game.avatars[name] = av }
                if name != base { post(["type":"nameAssigned","name":name], to: id) }
                post(snapshot("roomState"), to: id)
                post(snapshot("players"))
                sendCurrentPhase(to: id, force: true)
            } else {
                peers[id] = name
                if let incomingKey { slotKeys[name] = incomingKey }
                game.players.append(name)
                game.avatars[name] = intValue(d["avatar"], in: 0...7) ?? 0
                Audio.play("katil")
                if name != base { post(["type":"nameAssigned","name":name], to: id) }
                post(snapshot("roomState"), to: id)
                post(snapshot("players"))
            }
            return
        }
        // Never use a client-supplied voter or player to select another player's state.
        guard let p = peers[id] else { return }
        if kind == "pong" { sendCurrentPhase(to: id, force: false, remote: d); return }
        if kind == "leave" {
            peers[id] = nil
            peerKeys[id] = nil
            removePlayerNow(p)
            return
        }
        if kind == "reaction", let emoji = d["emoji"] as? String {
            reaction(p, String(emoji.prefix(2)), d["text"] as? String ?? ""); return
        }
        if kind == "requestRematch" && game.page == 8 { game.message = p + " rövanş istiyor."; return }
        guard intValue(d["round"], in: 1...1000) == game.round else { return }
        if kind == "rushCountdown" {
            let rem = d["remaining"] == nil ? 15 : intValue(d["remaining"], in: 1...600)
            guard let rem else { return }
            rush(p, remaining: rem)
            return
        }
        if kind == "answers", [2,6,9].contains(game.page) {
            if game.answers[p] != nil {
                // Idempotent replay ack: never overwrite stored answers or double-advance.
                post(["type":"answerAck","player":p,"round":game.round,"submitted":game.answers.mapValues { _ in true }], to: id)
                return
            }
            if let all = parseAllAnswers(d["answers"]), let a = all[p] {
                game.answers[p] = a
                post(["type":"answerAck","player":p,"round":game.round,"submitted":game.answers.mapValues { _ in true }], to: id)
                post(["type":"submissionStatus","round":game.round,"submitted":game.answers.mapValues { _ in true }])
                advance()
            }
        } else if [3,7].contains(game.page), !done.contains(p) {
            if kind == "vote",
               let owner = (d["owner"] as? String) ?? (d["answer"] as? String),
               game.players.contains(owner),
               let cat = d["cat"] as? String, let i = game.cats.firstIndex(of:cat),
               let yes = boolValue(d["correct"]) {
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
            timer?.cancel()
            timer = nil
            game.resetMatch()
            game.reconnecting = false
            game.message = "Rövanş başlıyor…"
            return
        }
        let round: Int
        if let rawRound = d["round"] {
            guard let parsedRound = intValue(rawRound, in: 1...1000) else { return }
            round = parsedRound
        } else {
            round = game.round
        }
        guard round >= game.round else { return }

        if kind == "nameAssigned", let assigned = d["name"] as? String, !assigned.isEmpty {
            game.name = assigned
            return
        }

        let joinedMore = game.mergeRoster(
            humans: d["players"] as? [String],
            avatarMap: parseAvatars(d["avatars"]),
            botList: parseBots(d["bots"])
        )
        if joinedMore && admitted { Audio.play("katil") }

        if ["roomState","gameSettings","start","roundStart","roundSync"].contains(kind) {
            if let n = intValue(d["duration"], in: 1...600) { game.duration = n }
            if let n = intValue(d["playerLimit"], in: 2...10) { game.limit = n }
            if let n = intValue(d["totalRounds"], in: 1...100) { game.rounds = n }
            if let pool = d["letters"] as? [String], !pool.isEmpty { game.letters = alphabet.filter { pool.contains($0) } }
            if let w = d["wheel"] as? String { game.wheel = w != "off" }
        }
        switch kind {
        case "reaction": reaction(d["sender"] as? String ?? "", d["emoji"] as? String ?? "", d["text"] as? String ?? "")
        case "rushCountdown":
            let rem = d["remaining"] == nil ? 15 : intValue(d["remaining"], in: 1...600)
            guard let rem else { return }
            rush(d["sender"] as? String ?? "", remaining: rem)
        case "roundPreparing": game.message = "Yeni tur hazırlanıyor…"
        case "ping":
            post(["type":"pong","round":game.round,"phase":currentPhaseName(),"submitted":game.page == 6])
        case "voteUpdate":
            if let voter = d["voter"] as? String,
               let owner = (d["owner"] as? String) ?? (d["answer"] as? String),
               let cat = d["cat"] as? String, let i = game.cats.firstIndex(of:cat),
               let yes = boolValue(d["correct"]), game.players.contains(voter), game.players.contains(owner) {
                game.remote[voter,default:[:]][owner,default:[:]][i] = yes
                if voter == game.name { game.votes[owner,default:[:]][i] = yes }
            }
        case "answers","submissionStatus","answerAck":
            if round == game.round, [2,6,9].contains(game.page) {
                if let submitted = parseBools(d["submitted"]) {
                    game.completed = submitted
                    if submitted[game.name] == true { game.confirmSubmission(round: round) }
                }
                if kind == "answerAck", (d["player"] as? String) == game.name {
                    game.confirmSubmission(round: round)
                }
            }
        case "votingProgress":
            if let finished = parseBools(d["votingDone"]) { game.completed = finished }
        case "kicked": fail("Oda sahibi tarafından odadan çıkarıldın.")
        case "roomFull": fail("Oda dolu veya oyun başlamış.")
        case "roomState":
            guard d["roomId"] as? String == game.code else { fail("Oda kodu eşleşmedi."); return }
            admitted = true
            reconnectAttempts = 0
            game.reconnecting = false
            game.message = ""
            if game.page == 5 { game.page = 1 }
            if let scores = parseNumbers(d["scores"]) { game.scores = scores }
            if game.page == 1, let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
        case "gameSettings","start":
            if game.page == 1, let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
        case "roundStart","roundSync":
            guard let letter = d["letter"] as? String, letter.count == 1 else { return }
            let remaining: Int
            if let rawRem = d["remaining"] {
                guard let parsedRem = intValue(rawRem, in: 0...600) else { return }
                remaining = parsedRem
            } else {
                remaining = game.duration
            }
            let submitted = parseBools(d["submitted"]) ?? [:]
            if kind == "roundSync" {
                let outcome = game.applyRoundSync(
                    round: round,
                    letter: letter,
                    remaining: remaining,
                    cats: d["cats"] as? [String],
                    remoteAnswers: parseAllAnswers(d["answers"]),
                    submitted: submitted
                )
                switch outcome {
                case .ignored:
                    return
                case .waitConfirmed:
                    timer?.cancel()
                    timer = nil
                    return
                case .replaySubmission(let pending, let rem):
                    deadline = Date().addingTimeInterval(Double(rem))
                    post(["type":"answers","round":pending.round,"from":game.name,"answers":[game.name:rows(pending.words)],"submitted":[game.name:true],"players":game.players])
                    return
                case .preserveDraft(let rem):
                    if rem == 0 {
                        timer?.cancel()
                        timer = nil
                        submit()
                    } else {
                        deadline = Date().addingTimeInterval(Double(rem))
                        if timer == nil { startCountdownTimer(count: game.cats.count) }
                    }
                    return
                case .startFresh(let rem):
                    if rem == 0 {
                        timer?.cancel()
                        timer = nil
                        submit()
                    } else {
                        Audio.play("harf")
                        deadline = Date().addingTimeInterval(Double(rem))
                        startCountdownTimer(count: game.cats.count)
                    }
                    return
                }
            }
            guard round > game.round || game.page == 1 else { return }
            if let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
            game.letter = letter
            game.round = round
            begin(max(1, remaining), spin: game.wheel)
        case "answersReady":
            guard [1,2,3,6,7,9].contains(game.page), let parsed = parseAllAnswers(d["answers"]) else { return }
            timer?.cancel()
            timer = nil
            game.pendingSubmission = nil
            game.round = round
            if let letter = d["letter"] as? String, !letter.isEmpty { game.letter = letter }
            if let cats = d["cats"] as? [String], (1...24).contains(cats.count) { game.cats = cats }
            game.answers = parsed
            game.votes = [:]
            game.remote = [:]
            if let rawVotes = d["votes"] as? [String: String] {
                game.applyRemoteVotes(rawVotes)
            }
            let finishedMap = parseBools(d["votingDone"]) ?? [:]
            game.completed = finishedMap
            if finishedMap[game.name] == true {
                game.page = 7
                game.message = "Diğer oylar bekleniyor…"
            } else {
                openVoting(preserveCompleted: true)
            }
        case "votingResult","gameFinished":
            game.round = round
            game.pendingSubmission = nil
            timer?.cancel()
            timer = nil
            if let s = parseNumbers(d["scores"]) { game.scores = s }
            game.message = kind == "gameFinished" ? "" : "Oda sahibi bekleniyor."
            game.page = kind == "gameFinished" ? 8 : 4
            if let gains = parseNumbers(d["gains"]) { game.gains = gains }
            if let details = d["details"] as? [Packet] { readDetails(details) }
            Audio.play("puan")
        default: break
        }
    }

    func explain(_ owner:String,_ i:Int) {
        let endpoints = Self.relayEndpoints
        guard game.page == 3, game.cats.indices.contains(i), let ws = socket,
              let url = URL(string: endpoints.httpBase + "/api/ai-info") else { return }
        let round = game.round
        let payload = ["category":game.cats[i],"answer":game.answer(owner,i),"letter":game.letter]
        let key = owner + "|" + String(i)
        if game.info[key] == "Araştırılıyor…" { return }
        game.info[key] = "Araştırılıyor…"
        Task { [weak self] in
            var request = URLRequest(url:url,timeoutInterval:15)
            request.httpMethod = "POST"
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.setValue(endpoints.origin,forHTTPHeaderField:"Origin")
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
        removePlayerNow(name)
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

    private func rush(_ sender:String, remaining: Int = 15) {
        guard game.applyRush(remaining: remaining) else { return }
        let target = game.seconds
        deadline = min(deadline, Date().addingTimeInterval(Double(target)))
        if sender != game.name { game.message = sender + " bitirdi! Son \(target) saniye!" }
        Audio.play("dur")
        if game.host || sender == game.name {
            post(["type":"rushCountdown","sender":sender,"round":game.round,"remaining":target])
        }
    }

    private func begin(_ seconds: Int, spin:Bool) {
        timer?.cancel()
        timer = nil
        done.removeAll()
        let count = game.cats.count
        game.prepare(seconds,spin:spin)
        if spin {
            timer = Task { [weak self] in
                guard let self, !Task.isCancelled, self.state != nil else { return }
                let totalTicks = 42
                for tick in 0..<totalTicks {
                    guard !Task.isCancelled else { return }
                    if tick >= totalTicks - 3 {
                        self.game.wheelLetter = self.game.letter
                    } else {
                        self.game.wheelLetter = self.game.letters.randomElement() ?? self.game.letter
                    }
                    Audio.play("cark")
                    try? await Task.sleep(nanoseconds: 110_000_000)
                }
                guard !Task.isCancelled else { return }
                self.game.page = 2
                Audio.play("harf")
                self.deadline = Date().addingTimeInterval(Double(self.game.seconds))
                await self.runCountdownLoop(count: count)
            }
        } else {
            Audio.play("harf")
            deadline = Date().addingTimeInterval(Double(game.seconds))
            startCountdownTimer(count: count)
        }
    }

    private func startCountdownTimer(count: Int) {
        timer?.cancel()
        timer = Task { [weak self] in
            await self?.runCountdownLoop(count: count)
        }
    }

    private func runCountdownLoop(count: Int) async {
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard !Task.isCancelled, state != nil else { return }
            let left = remainingSeconds()
            if left < game.seconds && left <= 10 { Audio.play("saat") }
            game.seconds = left
            if game.seconds == 0 {
                if game.page == 2 { submit() }
                if !Task.isCancelled && game.host {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    guard !Task.isCancelled, game.page == 6 else { return }
                    for p in game.players where game.answers[p] == nil {
                        game.answers[p] = Array(repeating:"", count:count)
                    }
                    advance()
                }
                return
            }
        }
    }

    func submit() {
        guard game.page == 2 else { return }
        let p = game.name
        let words = game.entries.map { cleanAnswer($0) }
        Audio.play("gonder")
        if game.seconds > 15 { rush(p) }
        if game.host {
            game.answers[p] = words
            game.page = 6
            game.message = "Cevaplar gönderildi. Diğer oyuncular bekleniyor…"
            var data = snapshot("answers")
            data["answers"] = game.answers.mapValues { rows($0) }
            data["submitted"] = game.answers.mapValues { _ in true }
            post(data)
            advance()
        } else {
            game.markSubmittedLocally(words)
            post(["type":"answers","round":game.round,"from":p,"answers":[p:rows(words)],"submitted":[p:true],"players":game.players])
        }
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

    private func openVoting(preserveCompleted: Bool = false) {
        if !preserveCompleted { game.completed = [:] }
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
            timer = nil
            var data = snapshot("answersReady")
            data["answers"] = game.answers.mapValues { rows($0) }
            data["submitted"] = Dictionary(uniqueKeysWithValues:game.players.map { ($0,true) })
            data["votes"] = game.serializedVotes()
            data["votingDone"] = completed()
            post(data)
            openVoting()
        } else if game.page == 7 && game.players.allSatisfy({ done.contains($0) }) {
            score()
        }
    }

    private func readDetails(_ records:[Packet]) {
        game.details = records.map { row in
            Detail(owner:row["owner"] as? String ?? "",cat:row["cat"] as? String ?? "",
                   word:row["answer"] as? String ?? "",yes:intValue(row["yes"], in: 0...1000) ?? 0,
                   no:intValue(row["no"], in: 0...1000) ?? 0,points:doubleValue(row["points"], in: 0...1000) ?? 0,
                   duplicates:intValue(row["duplicateCount"], in: 0...1000) ?? 0)
        }
    }

    private func resultPacket() -> Packet {
        var result = snapshot("votingResult")
        let details:[Packet] = game.details.map { d in
            ["owner":d.owner,"cat":d.cat,"answer":d.word.isEmpty ? "Cevap yok" : d.word,"yes":d.yes,"no":d.no,
             "points":d.points,"approved":d.points > 0,"duplicateCount":d.duplicates]
        }
        result["details"] = details
        result["gains"] = game.gains
        return result
    }

    private func score() {
        game.settle()
        guard game.page == 4 else { return }
        Audio.play("puan")
        post(resultPacket())
    }
}
#endif
