let categories = ["İsim","Hayvan","Şehir","Eşya","Bitki","Ülke","Ünlü","Meslek","Dizi/Film","Sanatçı","Futbolcu","Yemek malzemesi","3 harfli kelime","8 harfli kelime","Şarkı","Erkek ismi","Renk","Yabancı isim","Makyaj malzemesi","Yiyecek","Tatlı"]
let alphabet = "ABCÇDEFGHİIJKLMNOÖPRSŞTUÜVYZ".map { String($0) }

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
    var cats = Array(categories.prefix(6))
    var letters = alphabet
    var entries = [String]()
    var answers = [String:[String]]()
    var votes = [String:[Int:Bool]]()
    var scores = [String:Double]()
    var gains = [String:Double]()
    var details = [Detail]()
    var round = 1
    var letter = ""
    var host = false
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
