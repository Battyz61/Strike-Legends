#if canImport(SwiftUI) && !os(macOS)
import SwiftUI
#endif

func runRuleChecks() -> String {
    var failures = [String]()
    var total = 0
    func check(_ ok:Bool,_ title:String) {
        total += 1
        if !ok { failures.append(title) }
    }
    // Core Turkish normalization and scoring rules (16 original checks)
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

    // Launch-freeze regression checks: bounded grid geometry and clean cold-start defaults
    let zeroGrid = NotebookGrid.lineOffsets(height: 0)
    let negGrid = NotebookGrid.lineOffsets(height: -200)
    let nanGrid = NotebookGrid.lineOffsets(height: .nan)
    let infGrid = NotebookGrid.lineOffsets(height: .infinity)
    let hugeGrid = NotebookGrid.lineOffsets(height: 1_000_000)
    let badSpacing = NotebookGrid.lineOffsets(height: 900, spacing: 0)
    check(zeroGrid.count == 27 && negGrid.count == 27 && nanGrid.count == 27 && infGrid.count == 27,"grid-fallback")
    check(hugeGrid.count == 128 && badSpacing.count == 28,"grid-bounded")
    check(infGrid.allSatisfy { $0.isFinite && $0 > 0 } && hugeGrid.allSatisfy { $0.isFinite && $0 > 0 },"grid-finite")
    let cold = Match()
    check(cold.page == 0 && !cold.reconnecting && cold.message.isEmpty && cold.cats.count == 6 && cold.letters.count == 28,"cold-launch")

    // Multiplayer compatibility and reconnection regression checks
    var g = Match()
    g.name = "Guest"
    g.cats = ["İsim","Şehir"]
    g.page = 1
    _ = g.mergeRoster(humans: ["Host","Guest"], avatarMap: ["Host":1,"Guest":2], botList: [(name:"Bot 1",avatar:5)])
    check(g.players == ["Host","Guest","Bot 1"] && g.avatars["Bot 1"] == 5,"roster-bots")
    _ = g.mergeRoster(humans: ["Host","Guest"], avatarMap: ["Host":1,"Guest":2], botList: nil)
    check(g.players == ["Host","Guest","Bot 1"] && g.avatars["Bot 1"] == 5,"roster-preserve-bots")

    g.letter = "A"
    g.prepare(90, spin: true)
    check(g.applyRush(remaining: 15) && g.seconds == 15,"rush-during-wheel")
    check(!g.applyRush(remaining: 20) && g.seconds == 15,"rush-no-extend")

    g.page = 2
    g.entries = ["Ali","Ankara"]
    check(g.shouldPreserveDraft(round: 1, letter: "A"),"draft-preserve-same")
    check(!g.shouldPreserveDraft(round: 2, letter: "A") && !g.shouldPreserveDraft(round: 1, letter: "B"),"draft-reset-new")

    g.answers = ["Host":["Ali","Ankara"],"Guest":["Ali","Adana"],"Bot 1":["Aslı",""]]
    g.applyRemoteVotes(["Guest|Host|İsim":"yes","Host|Guest|İsim":"yes","Bot 1|Host|Şehir":"no","Guest|Bot 1|Şehir":"yes"])
    check(g.votes["Host"]?[0] == true && g.remote["Bot 1"]?["Host"]?[1] == false && g.votes["Bot 1"]?[1] == nil,"vote-rehydrate")
    let serialized = g.serializedVotes()
    check(serialized["Guest|Host|İsim"] == "yes" && serialized["Bot 1|Host|Şehir"] == "no","vote-serialize")

    var h = Match()
    h.name = "Host"
    h.host = true
    h.limit = 2
    h.page = 1
    h.players = ["Host","LongPlayerName1234"]
    let dup = h.admitGuestName("LongPlayerName1234", disconnected: [])
    check(dup == nil,"room-full-limit")
    h.limit = 4
    let renamed = h.admitGuestName("LongPlayerName1234", disconnected: [])
    check(renamed != nil && renamed!.name.count <= 18 && renamed!.name.hasSuffix(" 2") && !renamed!.isReconnect,"dup-name-18")
    h.limit = 2
    h.page = 2
    let stranger = h.admitGuestName("Newbie", disconnected: ["LongPlayerName1234"])
    let returning = h.admitGuestName("LongPlayerName1234", disconnected: ["LongPlayerName1234"])
    check(stranger == nil && returning?.name == "LongPlayerName1234" && returning?.isReconnect == true,"midgame-reclaim")

    // 2-way duplicate scoring parity (5.0 each) and 6-way duplicate parity (1.67 each)
    var s2 = Match()
    s2.host = true
    s2.page = 7
    s2.cats = ["İsim"]
    s2.players = ["P1","P2"]
    s2.answers = ["P1":["Ayşe"],"P2":["AYŞE"]]
    s2.remote = ["P1":["P1":[0:true],"P2":[0:true]],"P2":["P1":[0:true],"P2":[0:true]]]
    s2.completed = ["P1":true,"P2":true]
    s2.settle()
    check(s2.gains["P1"] == 5 && s2.gains["P2"] == 5,"two-way-dup")

    var s6 = Match()
    s6.host = true
    s6.page = 7
    s6.cats = ["Şehir"]
    s6.players = ["P1","P2","P3","P4","P5","P6"]
    for p in s6.players {
        s6.answers[p] = ["İstanbul"]
        s6.completed[p] = true
        for o in s6.players { s6.remote[p, default: [:]][o, default: [:]][0] = true }
    }
    s6.settle()
    check(s6.gains["P1"] == 1.67 && s6.scores["P6"] == 1.67,"six-way-dup")

    // WireValue safe numeric & boolean parsing regression checks (no Int(Double) overflow traps)
    check(
        WireValue.int(0) == 0 &&
        WireValue.int(42) == 42 &&
        WireValue.int(-7) == -7 &&
        WireValue.int(Int.max) == Int.max &&
        WireValue.int(Int.min) == Int.min &&
        WireValue.int(15.0) == 15 &&
        WireValue.int(-0.0) == 0 &&
        WireValue.int(Double(Int.min)) == Int.min,
        "wire-int-valid"
    )
    check(
        WireValue.int(1e30) == nil &&
        WireValue.int(-1e30) == nil &&
        WireValue.int(Double.greatestFiniteMagnitude) == nil &&
        WireValue.int(-Double.greatestFiniteMagnitude) == nil &&
        WireValue.int(Double(Int.max)) == nil &&
        WireValue.int(Double(Int.min).nextDown) == nil &&
        WireValue.int(UInt64.max) == nil,
        "wire-int-overflow"
    )
    check(
        WireValue.int(Double.nan) == nil &&
        WireValue.int(Double.infinity) == nil &&
        WireValue.int(-Double.infinity) == nil &&
        WireValue.int(Float.nan) == nil &&
        WireValue.int(Float.infinity) == nil,
        "wire-int-nonfinite"
    )
    check(
        WireValue.int(1.5) == nil &&
        WireValue.int(-0.1) == nil &&
        WireValue.int(15.0001) == nil &&
        WireValue.int(Float(2.5)) == nil,
        "wire-int-fractional"
    )
    check(
        WireValue.int(true) == nil &&
        WireValue.int(false) == nil &&
        WireValue.double(true) == nil &&
        WireValue.double(false) == nil &&
        WireValue.bool(true) == true &&
        WireValue.bool(false) == false &&
        WireValue.bool(1) == nil &&
        WireValue.bool(0) == nil &&
        WireValue.bool("true") == nil,
        "wire-int-bool-reject"
    )
    check(
        WireValue.int(1, in: 1...1000) == 1 &&
        WireValue.int(0, in: 1...1000) == nil &&
        WireValue.int(-5, in: 0...600) == nil &&
        WireValue.int(601, in: 0...600) == nil &&
        WireValue.int(0, in: 0...7) == 0 &&
        WireValue.int(7, in: 0...7) == 7 &&
        WireValue.int(8, in: 0...7) == nil,
        "wire-int-bounds"
    )
    #if canImport(Foundation)
    let rawJson = #"{"round":1e30,"remaining":-5,"avatar":true,"ok":3,"frac":2.5,"u64":18446744073709551615,"flag":false}"#
    let parsedObj = (try? JSONSerialization.jsonObject(with: Data(rawJson.utf8))) as? [String: Any] ?? [:]
    check(
        WireValue.int(NSNumber(value: true)) == nil &&
        WireValue.double(NSNumber(value: true)) == nil &&
        WireValue.bool(NSNumber(value: true)) == true &&
        WireValue.bool(NSNumber(value: 1)) == nil &&
        WireValue.bool(NSNumber(value: 0)) == nil &&
        WireValue.int(NSNumber(value: 7), in: 0...7) == 7 &&
        WireValue.int(NSNumber(value: 15.0), in: 0...600) == 15 &&
        WireValue.int(NSNumber(value: 1.5)) == nil &&
        WireValue.int(NSNumber(value: 1e30)) == nil &&
        WireValue.int(NSNumber(value: UInt64.max)) == nil &&
        WireValue.int(NSNumber(value: Double.nan)) == nil &&
        WireValue.double(NSNumber(value: 12.5), in: 0...1000) == 12.5 &&
        WireValue.int(parsedObj["round"], in: 1...1000) == nil &&
        WireValue.int(parsedObj["remaining"], in: 0...600) == nil &&
        WireValue.int(parsedObj["avatar"], in: 0...7) == nil &&
        WireValue.int(parsedObj["ok"], in: 1...1000) == 3 &&
        WireValue.int(parsedObj["frac"], in: 1...1000) == nil &&
        WireValue.int(parsedObj["u64"], in: 1...1000) == nil &&
        WireValue.bool(parsedObj["flag"]) == false,
        "wire-nsnumber-safe"
    )
    #else
    check(true, "wire-nsnumber-safe")
    #endif
    check(
        WireValue.double(0.0, in: 0...1_000_000) == 0.0 &&
        WireValue.double(3.33, in: 0...1_000_000) == 3.33 &&
        WireValue.double(10, in: 0...1_000_000) == 10.0 &&
        WireValue.double(-1.0, in: 0...1_000_000) == nil &&
        WireValue.double(Double.nan, in: 0...1_000_000) == nil &&
        WireValue.double(Double.infinity, in: 0...1_000_000) == nil,
        "wire-double-safe"
    )

    // roundSync pending submission replay & idempotency regression checks
    var rs = Match()
    rs.name = "Guest"
    rs.players = ["Host","Guest"]
    rs.cats = ["İsim","Şehir"]
    rs.round = 1
    rs.letter = "A"
    rs.prepare(60, spin: false)
    rs.entries = ["Ali","Ankara"]
    rs.markSubmittedLocally(["Ali","Ankara"])
    // 1) First send lost: host has empty answers and submitted=false -> must NOT wipe local answers, must replay
    let outLost = rs.applyRoundSync(round: 1, letter: "A", remaining: 14, cats: ["İsim","Şehir"], remoteAnswers: [:], submitted: [:])
    check(
        outLost == .replaySubmission(PendingSubmission(round: 1, letter: "A", words: ["Ali","Ankara"]), remaining: 14) &&
        rs.page == 6 &&
        rs.answers["Guest"] == ["Ali","Ankara"] &&
        rs.pendingSubmission?.words == ["Ali","Ankara"],
        "sync-first-send-lost"
    )
    // 2) Repeated reconnect before host confirms: host now has Host's answers, still missing Guest -> must replay again & preserve both
    let outRepeat = rs.applyRoundSync(round: 1, letter: "A", remaining: 10, cats: ["İsim","Şehir"], remoteAnswers: ["Host":["Ayşe","Adana"]], submitted: ["Host":true])
    check(
        outRepeat == .replaySubmission(PendingSubmission(round: 1, letter: "A", words: ["Ali","Ankara"]), remaining: 10) &&
        rs.answers["Guest"] == ["Ali","Ankara"] &&
        rs.answers["Host"] == ["Ayşe","Adana"] &&
        rs.pendingSubmission != nil,
        "sync-repeat-reconnect"
    )
    // 3) Host ack lost (host already has Guest submitted=true) -> must NOT replay, clears pending, keeps page 6
    let outAckLost = rs.applyRoundSync(round: 1, letter: "A", remaining: 8, cats: ["İsim","Şehir"], remoteAnswers: ["Host":["Ayşe","Adana"],"Guest":["Ali","Ankara"]], submitted: ["Host":true,"Guest":true])
    check(
        outAckLost == .waitConfirmed(remaining: 8) &&
        rs.page == 6 &&
        rs.pendingSubmission == nil,
        "sync-host-ack-lost-idempotent"
    )
    // 4) Pending submission from Round 1 must NOT leak into Round 2
    rs.markSubmittedLocally(["Ali","Ankara"])
    let outNewRound = rs.applyRoundSync(round: 2, letter: "B", remaining: 55, cats: ["İsim","Şehir"], remoteAnswers: [:], submitted: [:])
    check(
        outNewRound == .startFresh(remaining: 55) &&
        rs.round == 2 &&
        rs.letter == "B" &&
        rs.page == 2 &&
        rs.pendingSubmission == nil &&
        rs.entries == ["",""],
        "sync-new-round-no-leak"
    )
    // 5) Pending submission for letter B must NOT replay if roundSync has different letter K
    rs.entries = ["Berk","Bursa"]
    rs.markSubmittedLocally(["Berk","Bursa"])
    let outDiffLetter = rs.applyRoundSync(round: 2, letter: "K", remaining: 50, cats: ["İsim","Şehir"], remoteAnswers: [:], submitted: [:])
    check(
        outDiffLetter == .startFresh(remaining: 50) &&
        rs.letter == "K" &&
        rs.page == 2 &&
        rs.pendingSubmission == nil &&
        rs.answers["Guest"] == nil,
        "sync-diff-letter-no-leak"
    )
    // 6) Timeout remaining==0: preserves draft when drafting, still replays when pending submission exists
    rs.entries = ["Kemal","Konya"]
    let outDraftZero = rs.applyRoundSync(round: 2, letter: "K", remaining: 0, cats: ["İsim","Şehir"], remoteAnswers: [:], submitted: [:])
    var rsTimeoutSub = Match()
    rsTimeoutSub.name = "Guest"
    rsTimeoutSub.cats = ["İsim","Şehir"]
    rsTimeoutSub.round = 1
    rsTimeoutSub.letter = "A"
    rsTimeoutSub.prepare(30, spin: false)
    rsTimeoutSub.markSubmittedLocally(["Ali","Ankara"])
    let outSubZero = rsTimeoutSub.applyRoundSync(round: 1, letter: "A", remaining: 0, cats: ["İsim","Şehir"], remoteAnswers: [:], submitted: [:])
    check(
        outDraftZero == .preserveDraft(remaining: 0) &&
        rs.entries == ["Kemal","Konya"] &&
        rs.seconds == 0 &&
        outSubZero == .replaySubmission(PendingSubmission(round: 1, letter: "A", words: ["Ali","Ankara"]), remaining: 0),
        "sync-timeout-zero"
    )
    // 7) Duplicate scoring after replayed submission matches web (5 + 10 = 15)
    var hostReplay = Match()
    hostReplay.name = "Host"
    hostReplay.host = true
    hostReplay.players = ["Host","Guest"]
    hostReplay.cats = ["İsim","Şehir"]
    hostReplay.page = 7
    hostReplay.answers = ["Host":["Ali","Adana"],"Guest":["ALİ","Ankara"]]
    hostReplay.remote = [
        "Host":["Host":[0:true,1:true],"Guest":[0:true,1:true]],
        "Guest":["Host":[0:true,1:true],"Guest":[0:true,1:true]]
    ]
    hostReplay.completed = ["Host":true,"Guest":true]
    hostReplay.settle()
    check(hostReplay.gains["Host"] == 15 && hostReplay.gains["Guest"] == 15 && hostReplay.scores["Guest"] == 15,"sync-duplicate-score-after-replay")
    // 8) Late roundSync for same round is ignored once guest reached voting/results
    rs.page = 3
    let outLate = rs.applyRoundSync(round: 2, letter: "K", remaining: 5, cats: ["İsim","Şehir"], remoteAnswers: [:], submitted: [:])
    check(outLate == .ignored && rs.page == 3,"sync-ignore-post-round")

    // DebugRelayEndpoint loopback-only validation regressions
    check(
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1:43210") == "ws://127.0.0.1:43210" &&
        DebugRelayEndpoint.validatedOriginForWebSocketBase("ws://127.0.0.1:43210") == "http://127.0.0.1:43210" &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://LOCALHOST:8080") == "ws://localhost:8080" &&
        DebugRelayEndpoint.validatedHttpBase("http://127.0.0.1:43210") == "http://127.0.0.1:43210",
        "debug-relay-valid-loopback"
    )
    check(
        DebugRelayEndpoint.validatedWebSocketBase("wss://evil.example:443") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://192.168.1.5:8080") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1@evil.example:8080") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1.evil.example:8080") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1:8080/api") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1:8080?x=1") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1:0") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("ws://127.0.0.1:70000") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("http://127.0.0.1:8080") == nil &&
        DebugRelayEndpoint.validatedHttpBase("https://127.0.0.1:8080") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase("") == nil &&
        DebugRelayEndpoint.validatedWebSocketBase(nil) == nil,
        "debug-relay-rejects-unsafe"
    )

    // Package B v3: Safe reconnect slot reclamation with opaque server-derived guestKey
    var sec = Match()
    sec.name = "Host"
    sec.players = ["Host", "Ali"]
    sec.limit = 4
    sec.page = 2 // mid-round
    let aliKey = "gk_11111111111111111111111111111111"
    let attackerKey = "gk_22222222222222222222222222222222"
    let keys = ["Ali": aliKey]
    let legitReclaim = sec.admitGuestName("Ali", disconnected: ["Ali"], slotKeys: keys, incomingKey: aliKey)
    let legitRenamed = sec.admitGuestName("BaskaAd", disconnected: ["Ali"], slotKeys: keys, incomingKey: aliKey)
    check(
        legitReclaim?.name == "Ali" && legitReclaim?.isReconnect == true &&
        legitRenamed?.name == "Ali" && legitRenamed?.isReconnect == true,
        "sec-legit-reclaim"
    )
    let wrongKeyMid = sec.admitGuestName("Ali", disconnected: ["Ali"], slotKeys: keys, incomingKey: attackerKey)
    check(wrongKeyMid == nil, "sec-attacker-rejected-midgame")
    let tokenlessMid = sec.admitGuestName("Ali", disconnected: ["Ali"], slotKeys: keys, incomingKey: nil)
    check(tokenlessMid == nil, "sec-tokenless-cannot-hijack-auth-slot")
    sec.page = 1
    let attackerLobby = sec.admitGuestName("Ali", disconnected: ["Ali"], slotKeys: keys, incomingKey: attackerKey)
    let hostCollision = sec.admitGuestName("Host", disconnected: ["Host"], slotKeys: keys, incomingKey: attackerKey)
    check(
        attackerLobby?.name == "Ali 2" && attackerLobby?.isReconnect == false &&
        hostCollision?.name == "Host 2" && hostCollision?.isReconnect == false,
        "sec-attacker-renamed-lobby-and-host-safe"
    )
    sec.page = 2
    let legacyCompat = sec.admitGuestName("Ali", disconnected: ["Ali"], slotKeys: [:], incomingKey: nil, strictIdentity: false)
    let legacyStrict = sec.admitGuestName("Ali", disconnected: ["Ali"], slotKeys: [:], incomingKey: nil, strictIdentity: true)
    check(legacyCompat?.name == "Ali" && legacyCompat?.isReconnect == true && legacyStrict == nil, "sec-legacy-compat-and-strict")
    var eight = Match()
    eight.name = "P1"
    eight.host = true
    eight.limit = 8
    eight.cats = ["İsim", "Şehir"]
    eight.players = (1...8).map { "P\($0)" }
    eight.page = 7
    for idx in 1...8 {
        let p = "P\(idx)"
        let isim = idx <= 2 ? "Ali" : "Ad\(idx)"
        eight.answers[p] = [isim, "Ankara"]
        eight.completed[p] = true
    }
    for voter in eight.players {
        for owner in eight.players {
            eight.remote[voter, default: [:]][owner, default: [:]][0] = true
            eight.remote[voter, default: [:]][owner, default: [:]][1] = true
        }
    }
    eight.settle()
    let snapshotScores = eight.scores
    eight.settle()
    check(
        eight.page == 4 &&
        eight.scores == snapshotScores &&
        eight.gains["P1"] == 6.25 &&
        eight.gains["P2"] == 6.25 &&
        eight.gains["P3"] == 11.25 &&
        eight.gains["P8"] == 11.25,
        "sec-8-player-once-only-settle"
    )

    return failures.isEmpty ? "PASS \(total)" : "FAIL " + failures.joined(separator:", ")
}

#if canImport(SwiftUI) && !os(macOS)
@main struct RuleTests: App {
    var body: some Scene { WindowGroup { Text(runRuleChecks()) } }
}
#endif
