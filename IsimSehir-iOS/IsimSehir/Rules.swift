#if canImport(Foundation)
import Foundation
#endif
#if canImport(CoreFoundation) && (os(iOS) || os(macOS) || os(tvOS) || os(watchOS) || os(visionOS))
import CoreFoundation
#endif

let categories = ["İsim","Hayvan","Şehir","Eşya","Bitki","Ülke","Ünlü","Meslek","Dizi/Film","Sanatçı","Futbolcu","Yemek malzemesi","3 harfli kelime","8 harfli kelime","Şarkı","Erkek ismi","Renk","Yabancı isim","Makyaj malzemesi","Yiyecek","Tatlı"]
let alphabet = "ABCÇDEFGHİIJKLMNOÖPRSŞTUÜVYZ".map { String($0) }

enum WireValue {
    private static func isBoolObject(_ raw: Any) -> Bool {
        if type(of: raw) == Bool.self { return true }
        #if canImport(Foundation)
        if let num = raw as? NSNumber {
            #if canImport(CoreFoundation) && (os(iOS) || os(macOS) || os(tvOS) || os(watchOS) || os(visionOS))
            if CFGetTypeID(num) == CFBooleanGetTypeID() { return true }
            #endif
            return type(of: num) == type(of: NSNumber(value: true))
        }
        #endif
        return false
    }

    static func bool(_ raw: Any?) -> Bool? {
        guard let raw else { return nil }
        if type(of: raw) == Bool.self, let value = raw as? Bool { return value }
        #if canImport(Foundation)
        if let num = raw as? NSNumber, isBoolObject(num) {
            return num.boolValue
        }
        #endif
        return nil
    }

    static func int(_ raw: Any?, in range: ClosedRange<Int>? = nil) -> Int? {
        guard let raw, !isBoolObject(raw) else { return nil }
        let rawType = type(of: raw)
        let parsed: Int?
        if rawType == Int.self, let v = raw as? Int {
            parsed = v
        } else if rawType == Int64.self, let v = raw as? Int64 {
            parsed = Int(exactly: v)
        } else if rawType == Int32.self, let v = raw as? Int32 {
            parsed = Int(exactly: v)
        } else if rawType == UInt64.self, let v = raw as? UInt64 {
            parsed = Int(exactly: v)
        } else if rawType == UInt.self, let v = raw as? UInt {
            parsed = Int(exactly: v)
        } else if rawType == Double.self, let v = raw as? Double {
            parsed = v.isFinite ? Int(exactly: v) : nil
        } else if rawType == Float.self, let v = raw as? Float {
            parsed = v.isFinite ? Int(exactly: Double(v)) : nil
        } else {
            #if canImport(Foundation)
            if let num = raw as? NSNumber {
                let code = String(cString: num.objCType)
                switch code {
                case "f", "d":
                    let d = num.doubleValue
                    parsed = d.isFinite ? Int(exactly: d) : nil
                case "C", "S", "I", "L", "Q":
                    parsed = Int(exactly: num.uint64Value)
                case "c", "s", "i", "l", "q":
                    parsed = Int(exactly: num.int64Value)
                default:
                    let d = num.doubleValue
                    parsed = d.isFinite ? Int(exactly: d) : nil
                }
            } else {
                parsed = nil
            }
            #else
            parsed = nil
            #endif
        }
        guard let value = parsed else { return nil }
        if let range, !range.contains(value) { return nil }
        return value
    }

    static func double(_ raw: Any?, in range: ClosedRange<Double>? = nil) -> Double? {
        guard let raw, !isBoolObject(raw) else { return nil }
        let rawType = type(of: raw)
        let parsed: Double?
        if rawType == Double.self, let v = raw as? Double {
            parsed = v.isFinite ? v : nil
        } else if rawType == Float.self, let v = raw as? Float {
            let d = Double(v)
            parsed = d.isFinite ? d : nil
        } else if rawType == Int.self, let v = raw as? Int {
            parsed = Double(v)
        } else if rawType == Int64.self, let v = raw as? Int64 {
            parsed = Double(v)
        } else if rawType == UInt64.self, let v = raw as? UInt64 {
            parsed = Double(v)
        } else {
            #if canImport(Foundation)
            if let num = raw as? NSNumber {
                let d = num.doubleValue
                parsed = d.isFinite ? d : nil
            } else {
                parsed = nil
            }
            #else
            parsed = nil
            #endif
        }
        guard let value = parsed else { return nil }
        if let range, !range.contains(value) { return nil }
        return value
    }
}

enum NotebookGrid {
    static let defaultSpacing: Double = 32
    static let minHeight: Double = 864
    static let maxHeight: Double = 4096

    static func lineOffsets(height: Double, spacing: Double = defaultSpacing) -> [Double] {
        let step = spacing.isFinite && spacing >= 8 ? spacing : defaultSpacing
        let raw = height.isFinite && height > 0 ? height : minHeight
        let clamped = min(maxHeight, max(minHeight, raw))
        let count = max(1, Int(clamped / step))
        return (1...count).map { Double($0) * step }
    }
}

enum DebugRelayEndpoint {
    private static func parseLoopback(_ raw: String?, allowedScheme: String) -> (host: String, port: Int)? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 64 else { return nil }
        let prefix = allowedScheme + "://"
        guard trimmed.hasPrefix(prefix) else { return nil }
        let rest = String(trimmed.dropFirst(prefix.count))
        guard !rest.isEmpty,
              !rest.contains("/"),
              !rest.contains("?"),
              !rest.contains("#"),
              !rest.contains("@"),
              !rest.contains("\\") else { return nil }
        let parts = rest.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        let host = String(parts[0]).lowercased()
        guard host == "127.0.0.1" || host == "localhost" else { return nil }
        let portStr = String(parts[1])
        guard !portStr.isEmpty, portStr.allSatisfy({ "0123456789".contains($0) }),
              let port = Int(portStr), (1...65535).contains(port) else { return nil }
        return (host, port)
    }

    static func validatedWebSocketBase(_ raw: String?) -> String? {
        guard let parsed = parseLoopback(raw, allowedScheme: "ws") else { return nil }
        return "ws://\(parsed.host):\(parsed.port)"
    }

    static func validatedOriginForWebSocketBase(_ raw: String?) -> String? {
        guard let parsed = parseLoopback(raw, allowedScheme: "ws") else { return nil }
        return "http://\(parsed.host):\(parsed.port)"
    }

    static func validatedHttpBase(_ raw: String?) -> String? {
        guard let parsed = parseLoopback(raw, allowedScheme: "http") else { return nil }
        return "http://\(parsed.host):\(parsed.port)"
    }
}

struct PendingSubmission: Equatable {
    var round: Int
    var letter: String
    var words: [String]
}

enum RoundSyncOutcome: Equatable {
    case ignored
    case waitConfirmed(remaining: Int)
    case replaySubmission(PendingSubmission, remaining: Int)
    case preserveDraft(remaining: Int)
    case startFresh(remaining: Int)
}

struct Detail {
    var owner: String
    var cat: String
    var word: String
    var yes: Int
    var no: Int
    var points: Double
    var duplicates = 0
}

struct Match {
    var page = 0
    var name = ""
    var code = ""
    var avatar = 0
    var avatars = [String:Int]()
    var remote = [String:[String:[Int:Bool]]]()
    var completed = [String:Bool]()
    var info = [String:String]()
    var message = ""
    var players = [String]()
    var bots = [String]()
    var cats = Array(categories.prefix(6))
    var letters = alphabet
    var entries = [String]()
    var answers = [String:[String]]()
    var pendingSubmission: PendingSubmission? = nil
    var votes = [String:[Int:Bool]]()
    var scores = [String:Double]()
    var gains = [String:Double]()
    var details = [Detail]()
    var round = 1
    var letter = ""
    var host = false
    var reconnecting = false
    var seconds = 120
    var duration = 120
    var limit = 4
    var rounds = 5
    var wheel = true
    var wheelLetter = ""
    var reaction = ""
    var ranking: [String] { players.sorted { (scores[$0] ?? 0) > (scores[$1] ?? 0) } }
    func answer(_ p: String,_ i: Int) -> String {
        guard let words = answers[p], words.indices.contains(i) else { return "" }
        return words[i] == "Cevap yok" || words[i].allSatisfy({ $0.isWhitespace }) ? "" : words[i]
    }

    var required: Int { players.reduce(0) { n,p in n + cats.indices.filter { !answer(p,$0).isEmpty }.count } }
    var voted: Int { players.reduce(0) { n,p in n + cats.indices.filter { !answer(p,$0).isEmpty && votes[p]?[$0] != nil }.count } }
    func rank(_ player:String) -> Int {
        1 + players.filter { (scores[$0] ?? 0) > (scores[player] ?? 0) }.count
    }
    mutating func prepare(_ seconds:Int, spin:Bool) {
        details = []
        gains = [:]
        answers = [:]
        pendingSubmission = nil
        votes = [:]
        remote = [:]
        completed = [:]
        info = [:]
        wheelLetter = letters.first ?? ""
        let count = cats.count
        entries = Array(repeating:"", count:count)
        message = ""
        page = spin ? 9 : 2
        self.seconds = min(600,max(1,seconds))
    }
    mutating func markSubmittedLocally(_ words: [String]) {
        pendingSubmission = PendingSubmission(round: round, letter: letter, words: words)
        answers[name] = words
        page = 6
        message = "Cevaplar gönderildi. Diğer oyuncular bekleniyor…"
    }
    mutating func confirmSubmission(round targetRound: Int) {
        if pendingSubmission?.round == targetRound {
            pendingSubmission = nil
            if page == 6 {
                message = "Cevaplar gönderildi. Diğer oyuncular bekleniyor…"
            }
        }
    }
    func shouldPreserveDraft(round targetRound: Int, letter targetLetter: String) -> Bool {
        round == targetRound && letter == targetLetter && entries.count == cats.count && [2, 6, 9].contains(page)
    }
    mutating func applyRoundSync(
        round targetRound: Int,
        letter targetLetter: String,
        remaining rawRemaining: Int,
        cats newCats: [String]?,
        remoteAnswers: [String: [String]]?,
        submitted: [String: Bool]
    ) -> RoundSyncOutcome {
        guard targetRound >= round, targetLetter.count == 1 else { return .ignored }
        if targetRound == round && [3, 4, 7, 8].contains(page) { return .ignored }

        // Capture local pending state BEFORE overwriting answers or categories.
        let matchingPending: PendingSubmission? = {
            if let pending = pendingSubmission, pending.round == targetRound, pending.letter == targetLetter {
                return pending
            }
            if page == 6, round == targetRound, letter == targetLetter, let saved = answers[name] {
                return PendingSubmission(round: targetRound, letter: targetLetter, words: saved)
            }
            return nil
        }()
        let validNewCats = newCats.flatMap { (1...24).contains($0.count) ? $0 : nil }
        let catsUnchanged = validNewCats == nil || validNewCats == cats
        let keepDraft = shouldPreserveDraft(round: targetRound, letter: targetLetter) && catsUnchanged
        let remaining = min(600, max(0, rawRemaining))

        if let validNewCats { cats = validNewCats }
        if let remoteAnswers { answers = remoteAnswers }
        completed = submitted

        if submitted[name] == true {
            pendingSubmission = nil
            if answers[name] == nil, let pending = matchingPending {
                answers[name] = pending.words
            }
            round = targetRound
            letter = targetLetter
            seconds = remaining
            page = 6
            message = "Cevaplar gönderildi. Diğer oyuncular bekleniyor…"
            return .waitConfirmed(remaining: remaining)
        }

        if let pending = matchingPending {
            pendingSubmission = pending
            answers[name] = pending.words
            round = targetRound
            letter = targetLetter
            seconds = remaining
            page = 6
            message = "Cevaplar yeniden gönderiliyor…"
            return .replaySubmission(pending, remaining: remaining)
        }

        if keepDraft {
            pendingSubmission = nil
            round = targetRound
            letter = targetLetter
            seconds = remaining
            page = 2
            message = ""
            return .preserveDraft(remaining: remaining)
        }

        round = targetRound
        letter = targetLetter
        prepare(max(1, remaining), spin: false)
        if remaining == 0 { seconds = 0 }
        if let remoteAnswers { answers = remoteAnswers }
        completed = submitted
        return .startFresh(remaining: remaining)
    }
    mutating func applyRush(remaining: Int = 15) -> Bool {
        let target = min(15, max(1, remaining))
        guard [2, 6, 9].contains(page) && seconds > target else { return false }
        seconds = target
        return true
    }
    mutating func mergeRoster(humans: [String]?, avatarMap: [String: Int]?, botList: [(name: String, avatar: Int)]?) -> Bool {
        let previousCount = players.count
        if let botList {
            bots = []
            for bot in botList.prefix(10) where !bot.name.isEmpty && !bots.contains(bot.name) {
                bots.append(bot.name)
                avatars[bot.name] = min(7, max(0, bot.avatar))
            }
        }
        if let humans, humans.count <= 32, Set(humans).count == humans.count, humans.contains(name) {
            var merged = humans
            for bot in bots where !merged.contains(bot) {
                merged.append(bot)
            }
            players = merged
        } else if botList != nil {
            for bot in bots where !players.contains(bot) {
                players.append(bot)
            }
        }
        if let avatarMap {
            for (player, id) in avatarMap {
                avatars[player] = min(7, max(0, id))
            }
        }
        return players.count > previousCount
    }
    mutating func applyRemoteVotes(_ rawVotes: [String: String]) {
        for (compoundKey, value) in rawVotes {
            let parts = compoundKey.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
            guard parts.count == 3 else { continue }
            let voter = String(parts[0])
            let owner = String(parts[1])
            let cat = String(parts[2])
            guard players.contains(voter), players.contains(owner),
                  let catIndex = cats.firstIndex(of: cat),
                  !answer(owner, catIndex).isEmpty else { continue }
            let yes = value == "yes"
            guard yes || value == "no" else { continue }
            remote[voter, default: [:]][owner, default: [:]][catIndex] = yes
            if voter == name {
                votes[owner, default: [:]][catIndex] = yes
            }
        }
    }
    func serializedVotes() -> [String: String] {
        var out = [String: String]()
        for (voter, byOwner) in remote {
            for (owner, byCat) in byOwner {
                for (catIndex, yes) in byCat where cats.indices.contains(catIndex) {
                    out["\(voter)|\(owner)|\(cats[catIndex])"] = yes ? "yes" : "no"
                }
            }
        }
        return out
    }
    func admitGuestName(
        _ base: String,
        disconnected: Set<String>,
        slotKeys: [String: String] = [:],
        incomingKey: String? = nil,
        strictIdentity: Bool = false
    ) -> (name: String, isReconnect: Bool)? {
        let trimmed = String(base.prefix(18))
        guard !trimmed.isEmpty else { return nil }
        let cleanKey: String? = {
            guard let k = incomingKey, !k.isEmpty else { return nil }
            return k
        }()

        // 1) Primary path: reclaim an authenticated disconnected slot matching server-derived guestKey.
        if let cleanKey,
           let owner = players.first(where: {
               $0 != name && disconnected.contains($0) && slotKeys[$0] == cleanKey
           }) {
            return (owner, true)
        }

        // 2) Explicitly bounded legacy compatibility fallback ONLY during transition (strictIdentity == false),
        //    when BOTH the incoming guest and the disconnected slot lack a guestKey.
        //    An authenticated slot (slotKeys[trimmed] != nil) can NEVER be hijacked by name alone.
        if !strictIdentity,
           cleanKey == nil,
           disconnected.contains(trimmed),
           players.contains(trimmed),
           trimmed != name,
           slotKeys[trimmed] == nil {
            return (trimmed, true)
        }

        // 3) Otherwise admit only as a brand-new player in lobby with free capacity (never hijack).
        guard page == 1, players.count < limit else { return nil }
        var assigned = trimmed
        var suffix = 2
        while players.contains(assigned) {
            let tail = " \(suffix)"
            let headLen = max(1, 18 - tail.count)
            assigned = String(trimmed.prefix(headLen)) + tail
            suffix += 1
        }
        return (assigned, false)
    }
    mutating func resetMatch() {
        prepare(duration,spin:false)
        round = 1
        scores = [:]
        letter = ""
        page = 1
    }
    mutating func exitRoom() {
        var fresh = Match()
        fresh.name = name
        fresh.avatar = avatar
        fresh.duration = duration
        fresh.limit = limit
        fresh.rounds = rounds
        fresh.wheel = wheel
        self = fresh
    }
    mutating func nextRound() -> Bool {
        guard page == 4 else { return false }
        if round >= rounds { page = 8; return false }
        round += 1
        return true
    }
    static func key(_ word:String) -> String {
        var result = ""
        var gap = false
        for c in word {
            if "’'`´".contains(c) { continue }
            if c.isLetter || ("0"..."9").contains(c) {
                if gap && !result.isEmpty { result += " " }
                gap = false
                result += c == "I" ? "ı" : c == "İ" ? "i" : c.lowercased()
            } else { gap = true }
        }
        return result
    }
    mutating func settle() {
        guard page == 7, host, !players.isEmpty, players.allSatisfy({ completed[$0] == true }) else { return }
        pendingSubmission = nil
        gains = [:]
        details = []
        for i in cats.indices {
            let words = players.map { answer($0,i) }
            let keys = words.map { Self.key($0) }
            for (j,p) in players.enumerated() {
                let count = words[j].isEmpty ? 0 : keys.indices.filter { !words[$0].isEmpty && keys[$0] == keys[j] }.count
                let marks = players.compactMap { remote[$0]?[p]?[i] }
                let yes = marks.filter { $0 }.count
                let no = marks.count - yes
                let points = count > 0 && yes > no ? (1000 / Double(count)).rounded() / 100 : 0
                gains[p] = (((gains[p] ?? 0) + points) * 100).rounded() / 100
                details.append(Detail(owner:p,cat:cats[i],word:words[j],yes:yes,no:no,points:points,duplicates:count))
            }
        }
        for p in players { scores[p] = (((scores[p] ?? 0) + (gains[p] ?? 0)) * 100).rounded() / 100 }
        page = 4
        message = ""
    }
}

