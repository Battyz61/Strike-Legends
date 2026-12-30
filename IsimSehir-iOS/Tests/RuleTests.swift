import SwiftUI

@main struct RuleTests: App {
    func run() -> String {
        var failures = [String]()
        var total = 0
        func check(_ ok:Bool,_ title:String) {
            total += 1
            if !ok { failures.append(title) }
        }
        check(Match.key("İZ-MİR!") == "iz mir","İ")
        check(Match.key("IĞDIR’ı") == "ığdırı","I")
        var m = Match()
        m.name = "A"
        m.host = true
        m.players = ["A","B","C"]
        m.cats = ["İsim","Şehir"]
        m.prepare(120,spin:true)
        check(m.page == 9 && m.entries.count == 2,"wheel")
        m.answers = ["A":["İpek","İzmir"],"B":["İPEK","Cevap yok"],"C":["ipek"," "]]
        m.votes = ["A":[0:true,1:true],"B":[0:false,1:true]]
        check(m.required == 4 && m.voted == 3,"missing")
        m.votes["C"] = [0:true]
        check(m.voted == m.required,"votes")
        m.page = 7
        m.scores = ["A":0.67]
        m.remote["A"] = m.votes
        m.remote["C"] = ["B":[0:true]]
        m.settle()
        check(m.page == 7,"pending")
        m.completed = ["A":true,"B":true,"C":true]
        m.settle()
        check(m.gains["A"] == 13.33 && m.scores["A"] == 14,"split")
        check(m.gains["B"] == 0,"tie")
        check(m.gains["C"] == 3.33,"third")
        m.settle()
        check(m.scores["A"] == 14,"once")
        m.rounds = 2
        check(m.nextRound() && m.round == 2,"next")
        m.prepare(60,spin:false)
        check(m.page == 2 && m.details.isEmpty && m.voted == 0 && m.scores["A"] == 14,"clear")
        m.page = 4
        check(!m.nextRound() && m.page == 8,"final")
        m.scores["B"] = 14
        check(m.rank("B") == 1 && m.rank("C") == 3,"rank")
        m.resetMatch()
        check(m.round == 1 && m.scores.isEmpty && m.players.count == 3,"rematch")
        m.exitRoom()
        check(m.name == "A" && m.players.isEmpty && !m.host && m.page == 0,"exit")
        return failures.isEmpty ? "PASS \(total)" : "FAIL " + failures.joined(separator:", ")
    }
    var body: some Scene { WindowGroup { Text(run()) } }
}
