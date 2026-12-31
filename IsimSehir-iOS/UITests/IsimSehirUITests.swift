import XCTest
import Foundation

final class IsimSehirUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    private func testEnv(_ key: String) -> String? {
        let env = ProcessInfo.processInfo.environment
        if let value = env[key], !value.isEmpty { return value }
        if let value = env["TEST_RUNNER_" + key], !value.isEmpty { return value }
        return nil
    }

    private func tapScrollingIfNeeded(_ element: XCUIElement, in app: XCUIApplication, maxSwipes: Int = 6) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), "Beklenen eleman bulunamadı: \(element.identifier)")
        var attempts = 0
        while !element.isHittable && attempts < maxSwipes {
            app.swipeUp()
            attempts += 1
        }
        XCTAssertTrue(element.isHittable, "Eleman dokunulabilir değil: \(element.identifier)")
        element.tap()
    }

    private func asciiSafePrefix(_ letter: String) -> String {
        let trimmed = letter.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return "A" }
        switch String(first) {
        case "Ç", "ç": return "C"
        case "Ğ", "ğ": return "G"
        case "İ", "I", "i", "ı": return "I"
        case "Ö", "ö": return "O"
        case "Ş", "ş": return "S"
        case "Ü", "ü": return "U"
        default:
            let upper = String(first).uppercased()
            if upper.unicodeScalars.allSatisfy({ $0.isASCII && CharacterSet.letters.contains($0) }) {
                return upper
            }
            return "A"
        }
    }

    private func parseLetter(fromTimerLabel label: String) -> String {
        if let range = label.range(of: " · ") {
            return String(label[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return label.split(separator: " ").first.map(String.init) ?? ""
    }

    private func parseRemainingSeconds(fromTimerLabel label: String) -> Int? {
        guard let range = label.range(of: " · ") else { return nil }
        let suffix = String(label[range.upperBound...])
            .replacingOccurrences(of: "sn", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return Int(suffix)
    }

    private func coordPost(_ httpBase: String, key: String, payload: [String: Any]) throws {
        guard let url = URL(string: "\(httpBase)/api/_test-coord/\(key)") else {
            XCTFail("Geçersiz coord URL: \(httpBase)/api/_test-coord/\(key)")
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let sem = DispatchSemaphore(value: 0)
        var status = 0
        var reqErr: Error?
        let task = URLSession(configuration: .ephemeral).dataTask(with: req) { _, resp, err in
            reqErr = err
            status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            sem.signal()
        }
        task.resume()
        let waited = sem.wait(timeout: .now() + 8)
        XCTAssertEqual(waited, .success, "coordPost \(key) zaman aşımı")
        XCTAssertNil(reqErr, "coordPost \(key) hatası: \(String(describing: reqErr))")
        XCTAssertEqual(status, 200, "coordPost \(key) HTTP \(status)")
    }

    private func coordGet(_ httpBase: String, key: String) -> [String: Any]? {
        guard let url = URL(string: "\(httpBase)/api/_test-coord/\(key)") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        let sem = DispatchSemaphore(value: 0)
        var result: [String: Any]?
        let task = URLSession(configuration: .ephemeral).dataTask(with: req) { data, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200,
               let data,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                result = obj
            }
            sem.signal()
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 5)
        return result
    }

    private func coordWait(_ httpBase: String, key: String, timeout: TimeInterval = 60) -> [String: Any] {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = coordGet(httpBase, key: key) {
                return found
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        XCTFail("coordWait '\(key)' \(Int(timeout)) sn içinde gelmedi.")
        return [:]
    }

    private func waitForCondition(timeout: TimeInterval, message: String, _ predicate: () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if predicate() { return }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        XCTFail(message)
    }

    private func cycleBackgroundAndReturnToForeground(
        _ app: XCUIApplication,
        context: String,
        backgroundTimeout: TimeInterval = 10,
        foregroundDeadline: TimeInterval = 20
    ) {
        let initialState = app.state
        guard initialState == .runningForeground else {
            XCTFail("\(context): Arka plan geçişi öncesi uygulama ön planda değil (state=\(initialState.rawValue)).")
            return
        }

        // 1) Press Home and verify the app genuinely enters background before re-activating.
        XCUIDevice.shared.press(.home)
        let bgDeadline = Date().addingTimeInterval(backgroundTimeout)
        var enteredBackground = false
        while Date() < bgDeadline {
            let st = app.state
            if st == .runningBackground || st == .runningBackgroundSuspended {
                enteredBackground = true
                break
            }
            if st == .notRunning {
                XCTFail("\(context): Home sonrası uygulama kapandı (notRunning).")
                return
            }
            let bgSlice = min(1.0, max(0.2, bgDeadline.timeIntervalSinceNow))
            if app.wait(for: .runningBackground, timeout: bgSlice) {
                enteredBackground = true
                break
            }
        }
        guard enteredBackground else {
            XCTFail("\(context): Home sonrası uygulama arka plana geçmedi (state=\(app.state.rawValue)).")
            return
        }

        // Brief realistic dwell in background before returning.
        RunLoop.current.run(until: Date().addingTimeInterval(1.0))

        // Hard pre-activate guard after dwell: never call activate() if the app died in background.
        let postDwellState = app.state
        guard postDwellState != .notRunning else {
            XCTFail("\(context): Arka plan beklemesi sırasında uygulama kapandı (notRunning); activate() çağrılmadı.")
            return
        }

        // 2) Bounded foreground activation without app.launch()/reset:
        //    On busy CI Simulators, SpringBoard can coalesce the first activate() while
        //    finishing Home/keyboard dismissal; retry activate() conservatively inside deadline
        //    with a hard .notRunning check immediately before every activate().
        let deadline = Date().addingTimeInterval(foregroundDeadline)
        var attempts = 0
        var stateTrace = [String]()
        while Date() < deadline {
            let preState = app.state
            if preState == .notRunning {
                XCTFail(
                    "\(context): activate() öncesi uygulama kapandı " +
                    "(notRunning, deneme=\(attempts + 1), trace=\(stateTrace.joined(separator: ",")))."
                )
                return
            }
            if attempts > 0 && preState == .runningForeground {
                // Already foregrounded after a valid prior activation; confirm stable state instead of re-activating.
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
                let stableState = app.state
                XCTAssertEqual(
                    stableState,
                    .runningForeground,
                    "\(context): Önceki aktivasyon sonrası ön plan durumu kararlı kalmadı (state=\(stableState.rawValue), trace=\(stateTrace.joined(separator: ",")))."
                )
                return
            }

            attempts += 1
            app.activate()
            let remaining = max(0.5, deadline.timeIntervalSinceNow)
            let waitSlice = min(5.0, remaining)
            if app.wait(for: .runningForeground, timeout: waitSlice) {
                let confirmedState = app.state
                XCTAssertEqual(
                    confirmedState,
                    .runningForeground,
                    "\(context): wait(.runningForeground) sonrası durum değişti (state=\(confirmedState.rawValue))."
                )
                return
            }
            let postWaitState = app.state
            stateTrace.append("attempt\(attempts)=pre(\(preState.rawValue))->post(\(postWaitState.rawValue))")
            if postWaitState == .notRunning {
                XCTFail("\(context): Arka plandan dönüşte uygulama kapandı (notRunning, trace=\(stateTrace.joined(separator: ","))).")
                return
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }

        XCTFail(
            "\(context): Uygulama \(Int(foregroundDeadline)) sn içinde ön plana dönmedi " +
            "(son durum=\(app.state.rawValue), deneme=\(attempts), trace=\(stateTrace.joined(separator: ",")))."
        )
    }

    func testColdLaunchAndRelaunchStability() {
        for cycle in 1...3 {
            let app = XCUIApplication()
            app.launch()
            XCTAssertEqual(app.state, .runningForeground, "Açılış döngüsü \(cycle) ön planda değil.")
            XCTAssertTrue(
                app.buttons["tab-create"].waitForExistence(timeout: 10),
                "Açılış döngüsü \(cycle) ana ekranı yüklenmedi."
            )
            XCTAssertTrue(app.buttons["tab-join"].isHittable, "Açılış döngüsü \(cycle) Katıl sekmesi dokunulabilir değil.")
            XCTAssertTrue(app.buttons["btn-enter"].isHittable, "Açılış döngüsü \(cycle) giriş düğmesi dokunulabilir değil.")
            app.terminate()
        }
    }

    func testHomeValidationAudioOrientationAndLifecycle() {
        let app = XCUIApplication()
        app.launch()

        let createTab = app.buttons["tab-create"]
        let joinTab = app.buttons["tab-join"]
        let enterBtn = app.buttons["btn-enter"]
        let audioBtn = app.buttons["btn-audio"]
        let nameField = app.textFields["field-name"]

        XCTAssertTrue(createTab.waitForExistence(timeout: 10))
        XCTAssertTrue(joinTab.waitForExistence(timeout: 5))
        XCTAssertTrue(enterBtn.waitForExistence(timeout: 5))
        XCTAssertTrue(audioBtn.waitForExistence(timeout: 5))

        let initialAudioLabel = audioBtn.label
        audioBtn.tap()
        let toggledAudioLabel = audioBtn.label
        XCTAssertNotEqual(initialAudioLabel, toggledAudioLabel, "Ses düğmesi durumu değişmedi.")
        audioBtn.tap()
        XCTAssertEqual(audioBtn.label, initialAudioLabel, "Ses düğmesi eski durumuna dönmedi.")

        joinTab.tap()
        let codeField = app.textFields["field-code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 5))
        codeField.tap()
        codeField.typeText("123")
        tapScrollingIfNeeded(enterBtn, in: app)

        let status = app.staticTexts["status-message"]
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertEqual(status.label, "6 haneli oda kodunu gir.")

        createTab.tap()
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("CokUzunOyuncuAdi12345")
        tapScrollingIfNeeded(enterBtn, in: app)
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertEqual(status.label, "Oyuncu adı en fazla 18 karakter olabilir.")

        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(createTab.waitForExistence(timeout: 5))
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(createTab.waitForExistence(timeout: 5))

        cycleBackgroundAndReturnToForeground(app, context: "HomeLifecycle")
        XCTAssertTrue(createTab.waitForExistence(timeout: 8))
    }

    func testDebugLocalRelayRoomRoundAndVoting() throws {
        guard let relayBase = testEnv("ISIMSEHIR_TEST_RELAY_BASE"),
              let roomCode = testEnv("ISIMSEHIR_TEST_ROOM_CODE") else {
            throw XCTSkip("ISIMSEHIR_TEST_RELAY_BASE / ISIMSEHIR_TEST_ROOM_CODE ayarlı değil.")
        }

        let app = XCUIApplication()
        app.launchEnvironment["ISIMSEHIR_TEST_RELAY_BASE"] = relayBase
        if let httpBase = testEnv("ISIMSEHIR_TEST_HTTP_BASE") {
            app.launchEnvironment["ISIMSEHIR_TEST_HTTP_BASE"] = httpBase
        }
        app.launch()

        let joinTab = app.buttons["tab-join"]
        XCTAssertTrue(joinTab.waitForExistence(timeout: 10))
        joinTab.tap()

        let nameField = app.textFields["field-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("SimGuest")

        let codeField = app.textFields["field-code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 5))
        codeField.tap()
        codeField.typeText(roomCode)

        tapScrollingIfNeeded(app.buttons["btn-enter"], in: app)

        let roundTimer = app.staticTexts["round-timer"]
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 20), "Yerel relay tur ekranı açılmadı.")

        cycleBackgroundAndReturnToForeground(app, context: "LocalRelayRound")
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 10), "Arka plan sonrası tur ekranı korunmadı.")

        let answer0 = app.textFields["round-answer-0"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 5))
        answer0.tap()
        answer0.typeText("Ali")

        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer1.waitForExistence(timeout: 5))
        answer1.tap()
        answer1.typeText("Ankara")

        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        let votingLetter = app.staticTexts["voting-letter"]
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 20), "Oylama ekranı açılmadı.")

        for identifier in ["vote-yes-SimHost-0", "vote-yes-SimGuest-0", "vote-yes-SimHost-1", "vote-yes-SimGuest-1"] {
            tapScrollingIfNeeded(app.buttons[identifier], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        let roundResult = app.staticTexts["results-round-title"]
        XCTAssertTrue(roundResult.waitForExistence(timeout: 20), "Tur sonuç ekranı açılmadı.")

        tapScrollingIfNeeded(app.buttons["btn-menu"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-leave"], in: app)
        XCTAssertTrue(app.buttons["tab-create"].waitForExistence(timeout: 10), "Ana menüye dönülmedi.")
    }

    // Direction 1: Real Web Host (/oyun in Chromium) <-> Real Native iOS Simulator Guest
    func testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave() throws {
        let required = testEnv("ISIMSEHIR_REQUIRE_REAL_WEB_E2E") == "1"
        guard let relayBase = testEnv("ISIMSEHIR_TEST_RELAY_BASE"),
              let httpBase = testEnv("ISIMSEHIR_TEST_HTTP_BASE") else {
            if required {
                XCTFail("ISIMSEHIR_TEST_RELAY_BASE / ISIMSEHIR_TEST_HTTP_BASE zorunlu (sessiz skip yasak).")
                return
            }
            throw XCTSkip("Gerçek web E2E ortam değişkenleri ayarlı değil; Scripts/check-sim-smoke.sh ile çalışır.")
        }

        let hostInfo = coordWait(httpBase, key: "d1-web-host-ready", timeout: 45)
        guard let roomCode = hostInfo["roomCode"] as? String, roomCode.count == 6 else {
            XCTFail("Web Host geçerli oda kodu yayınlamadı: \(hostInfo)")
            return
        }

        let app = XCUIApplication()
        app.launchEnvironment["ISIMSEHIR_TEST_RELAY_BASE"] = relayBase
        app.launchEnvironment["ISIMSEHIR_TEST_HTTP_BASE"] = httpBase
        app.launch()

        // Join real Web Host room as SimGuest
        let joinTab = app.buttons["tab-join"]
        XCTAssertTrue(joinTab.waitForExistence(timeout: 12))
        joinTab.tap()

        let nameField = app.textFields["field-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("SimGuest")

        let codeField = app.textFields["field-code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 5))
        codeField.tap()
        codeField.typeText(roomCode)
        // Signal startup completion right before joining so Web Host starts its gameplay join budget now.
        try coordPost(httpBase, key: "d1-peer-entering", payload: ["entering": true, "guestName": "SimGuest", "roomCode": roomCode])
        tapScrollingIfNeeded(app.buttons["btn-enter"], in: app)

        // Round 1 started by real Web Host (2 categories: İsim, Şehir)
        let r1Info = coordWait(httpBase, key: "d1-r1-web-started", timeout: 60)
        let lt1 = (r1Info["letter"] as? String) ?? ""
        let p1 = (r1Info["prefix"] as? String) ?? asciiSafePrefix(lt1)
        XCTAssertFalse(lt1.isEmpty, "Round 1 harfi boş.")

        let roundTimer = app.staticTexts["round-timer"]
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 25), "D1 Tur 1 ekranı açılmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt1), "D1 Tur 1 harf eşleşmedi: \(roundTimer.label) vs \(lt1)")
        XCTAssertTrue(roundTimer.label.contains("sn"), "D1 Tur 1 süre metni eksik: \(roundTimer.label)")

        let answer0 = app.textFields["round-answer-0"]
        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 8))
        XCTAssertTrue(answer1.waitForExistence(timeout: 8))
        XCTAssertFalse(app.textFields["round-answer-2"].exists, "Web Host 2 kategori gönderdi; 3. alan olmamalı.")

        answer0.tap()
        answer0.typeText("\(p1)li")
        answer1.tap()
        answer1.typeText("\(p1)nkara")

        // Background -> foreground mid-Round 1 preserves live round, remaining timer, and both draft fields
        let d1SecBeforeBg = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let beforeSec = d1SecBeforeBg, beforeSec > 0 else {
            XCTFail("Arka plan öncesi Tur 1 süresi okunamadı: \(roundTimer.label)")
            return
        }
        cycleBackgroundAndReturnToForeground(app, context: "D1Round1Guest")
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 12), "Arka plan sonrası Tur 1 korunmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt1), "Arka plan sonrası Tur 1 harfi değişti: \(roundTimer.label)")
        let d1SecAfterBg = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let afterSec = d1SecAfterBg else {
            XCTFail("Arka plan sonrası Tur 1 süresi okunamadı: \(roundTimer.label)")
            return
        }
        XCTAssertGreaterThan(afterSec, 0, "Arka plan sonrası Tur 1 süresi sıfırlanmamalı: \(roundTimer.label)")
        XCTAssertLessThanOrEqual(
            afterSec,
            beforeSec + 1,
            "Arka plan sonrası Tur 1 süresi başa sarıldı (önce=\(beforeSec), sonra=\(afterSec))."
        )
        XCTAssertEqual(answer0.value as? String, "\(p1)li", "Arka plan sonrası Tur 1 1. taslak kayboldu.")
        XCTAssertEqual(answer1.value as? String, "\(p1)nkara", "Arka plan sonrası Tur 1 2. taslak kayboldu.")

        // Signal verified foreground + draft + timer state so Web Host can now submit without triggering an early rush.
        try coordPost(httpBase, key: "d1-r1-foreground-verified", payload: [
            "round": 1,
            "letter": lt1,
            "foregroundVerified": true,
            "draftsVerified": true,
            "timerBeforeSec": beforeSec,
            "timerAfterSec": afterSec
        ])
        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        // Round 1 Voting & exact 15/15 score parity
        let votingLetter = app.staticTexts["voting-letter"]
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 25), "D1 Tur 1 oylama ekranı açılmadı.")
        XCTAssertTrue(votingLetter.label.contains(lt1), "D1 Tur 1 oylama harfi uyuşmadı: \(votingLetter.label)")
        for id in ["vote-yes-WebHost-0", "vote-yes-SimGuest-0", "vote-yes-WebHost-1", "vote-yes-SimGuest-1"] {
            tapScrollingIfNeeded(app.buttons[id], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        let roundTitle = app.staticTexts["results-round-title"]
        XCTAssertTrue(roundTitle.waitForExistence(timeout: 25), "D1 Tur 1 sonuç ekranı açılmadı.")
        XCTAssertEqual(roundTitle.label, "Tur 1 tamamlandı")
        XCTAssertEqual(app.staticTexts["results-score-WebHost"].label, "15")
        XCTAssertEqual(app.staticTexts["results-score-SimGuest"].label, "15")
        try coordPost(httpBase, key: "d1-r1-peer-done", payload: ["round": 1, "scores": ["WebHost": 15, "SimGuest": 15]])

        // Round 2: enter Round 2 -> Web Host performs REAL page.reload() -> Native Guest auto-reconnects!
        let r2Info = coordWait(httpBase, key: "d1-r2-web-started", timeout: 45)
        let lt2 = (r2Info["letter"] as? String) ?? ""
        let p2 = (r2Info["prefix"] as? String) ?? asciiSafePrefix(lt2)
        XCTAssertFalse(lt2.isEmpty)
        waitForCondition(timeout: 25, message: "D1 Tur 2 harfi (\(lt2)) native ekrana gelmedi.") {
            roundTimer.exists && roundTimer.label.contains(lt2)
        }
        try coordPost(httpBase, key: "d1-r2-peer-in-round", payload: ["round": 2, "letter": lt2])

        // Wait until real Web Host finishes page.reload(), verifies same guestKey reconnect & anti-hijack
        _ = coordWait(httpBase, key: "d1-r2-web-reloaded", timeout: 45)
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 15), "Web Host reload sonrası Tur 2 ekranı korunmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt2), "Web Host reload sonrası Tur 2 harfi değişti: \(roundTimer.label)")

        answer0.tap()
        answer0.typeText("\(p2)li")
        answer1.tap()
        answer1.typeText("\(p2)ntalya")
        XCTAssertEqual(answer0.value as? String, "\(p2)li", "D1 Tur 2 1. cevap yazılmadı.")
        XCTAssertEqual(answer1.value as? String, "\(p2)ntalya", "D1 Tur 2 2. cevap yazılmadı.")
        // Signal Round 2 answers typed so Web Host does not trigger 15s rush before Native Guest finishes typing.
        try coordPost(httpBase, key: "d1-r2-peer-ready-to-submit", payload: [
            "round": 2,
            "letter": lt2,
            "answersTyped": true
        ])
        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        // Round 2 Voting & exact 30/30 cumulative score parity (once-only scoring)
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 25), "D1 Tur 2 oylama ekranı açılmadı.")
        XCTAssertTrue(votingLetter.label.contains(lt2), "D1 Tur 2 oylama harfi uyuşmadı: \(votingLetter.label)")
        for id in ["vote-yes-WebHost-0", "vote-yes-SimGuest-0", "vote-yes-WebHost-1", "vote-yes-SimGuest-1"] {
            tapScrollingIfNeeded(app.buttons[id], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        waitForCondition(timeout: 25, message: "D1 Tur 2 sonuç ekranı açılmadı.") {
            roundTitle.exists && roundTitle.label == "Tur 2 tamamlandı"
        }
        XCTAssertEqual(app.staticTexts["results-score-WebHost"].label, "30")
        XCTAssertEqual(app.staticTexts["results-score-SimGuest"].label, "30")

        // Explicit Leave from Native iOS Guest
        tapScrollingIfNeeded(app.buttons["btn-menu"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-leave"], in: app)
        XCTAssertTrue(app.buttons["tab-create"].waitForExistence(timeout: 12), "D1 ana menüye dönülmedi.")
        try coordPost(httpBase, key: "d1-r2-peer-left", payload: ["left": true])
    }

    // Direction 2: Real Native iOS Simulator Host <-> Real Web Guest (/oyun in Chromium)
    func testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave() throws {
        let required = testEnv("ISIMSEHIR_REQUIRE_REAL_WEB_E2E") == "1"
        guard let relayBase = testEnv("ISIMSEHIR_TEST_RELAY_BASE"),
              let httpBase = testEnv("ISIMSEHIR_TEST_HTTP_BASE") else {
            if required {
                XCTFail("ISIMSEHIR_TEST_RELAY_BASE / ISIMSEHIR_TEST_HTTP_BASE zorunlu (sessiz skip yasak).")
                return
            }
            throw XCTSkip("Gerçek web E2E ortam değişkenleri ayarlı değil; Scripts/check-sim-smoke.sh ile çalışır.")
        }

        let app = XCUIApplication()
        app.launchEnvironment["ISIMSEHIR_TEST_RELAY_BASE"] = relayBase
        app.launchEnvironment["ISIMSEHIR_TEST_HTTP_BASE"] = httpBase
        app.launch()

        // Create room on Native iOS Host with wheel OFF for deterministic timing
        let createTab = app.buttons["tab-create"]
        XCTAssertTrue(createTab.waitForExistence(timeout: 12))
        let nameField = app.textFields["field-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("SimHost")

        tapScrollingIfNeeded(app.buttons["setting-1"], in: app)
        tapScrollingIfNeeded(app.buttons["setting-opt-0"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-enter"], in: app)

        let lobbyCode = app.staticTexts["lobby-code"]
        XCTAssertTrue(lobbyCode.waitForExistence(timeout: 20), "D2 Native Host lobi kodu görünmedi.")
        let roomCode = lobbyCode.label.trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertEqual(roomCode.count, 6, "Geçersiz 6 haneli lobi kodu: \(roomCode)")

        try coordPost(httpBase, key: "d2-host-ready", payload: ["roomCode": roomCode, "hostName": "SimHost"])

        // Wait for real Web Guest (/oyun) to join Native Host lobby
        _ = coordWait(httpBase, key: "d2-web-guest-joined", timeout: 45)
        XCTAssertTrue(
            app.staticTexts["roster-player-WebGuest"].waitForExistence(timeout: 20),
            "WebGuest Native Host lobisinde görünmedi."
        )

        // Start Round 1 from Native iOS Host
        tapScrollingIfNeeded(app.buttons["btn-start"], in: app)
        let roundTimer = app.staticTexts["round-timer"]
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 20), "D2 Tur 1 ekranı açılmadı.")
        let lt1 = parseLetter(fromTimerLabel: roundTimer.label)
        let p1 = asciiSafePrefix(lt1)
        XCTAssertFalse(lt1.isEmpty, "D2 Tur 1 harfi okunamadı: \(roundTimer.label)")
        try coordPost(httpBase, key: "d2-r1-host-started", payload: ["round": 1, "letter": lt1])

        // Wait for Web Guest to complete mid-round reload + anti-hijack probes + submit!
        _ = coordWait(httpBase, key: "d2-r1-web-submitted", timeout: 60)

        let answer0 = app.textFields["round-answer-0"]
        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 8))
        XCTAssertTrue(answer1.waitForExistence(timeout: 8))
        answer0.tap()
        answer0.typeText("\(p1)li")
        answer1.tap()
        answer1.typeText("\(p1)slan")
        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        // Round 1 Voting & exact 15/15 score parity
        let votingLetter = app.staticTexts["voting-letter"]
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 25), "D2 Tur 1 oylama ekranı açılmadı.")
        XCTAssertTrue(votingLetter.label.contains(lt1))
        for id in ["vote-yes-SimHost-0", "vote-yes-WebGuest-0", "vote-yes-SimHost-1", "vote-yes-WebGuest-1"] {
            tapScrollingIfNeeded(app.buttons[id], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        let roundTitle = app.staticTexts["results-round-title"]
        XCTAssertTrue(roundTitle.waitForExistence(timeout: 25), "D2 Tur 1 sonuç ekranı açılmadı.")
        XCTAssertEqual(roundTitle.label, "Tur 1 tamamlandı")
        XCTAssertEqual(app.staticTexts["results-score-SimHost"].label, "15")
        XCTAssertEqual(app.staticTexts["results-score-WebGuest"].label, "15")
        _ = coordWait(httpBase, key: "d2-r1-web-done", timeout: 45)

        // Start Round 2 from Native iOS Host
        tapScrollingIfNeeded(app.buttons["btn-next-round"], in: app)
        waitForCondition(timeout: 20, message: "D2 Tur 2 başlamadı.") {
            roundTimer.exists && !roundTimer.label.hasPrefix("\(lt1) · ")
        }
        let lt2 = parseLetter(fromTimerLabel: roundTimer.label)
        let p2 = asciiSafePrefix(lt2)
        XCTAssertFalse(lt2.isEmpty)
        XCTAssertNotEqual(lt2, lt1)
        try coordPost(httpBase, key: "d2-r2-host-started", payload: ["round": 2, "letter": lt2])

        // Native Host background -> foreground lifecycle mid-Round 2 preserves round & monotonic timer
        let d2SecBeforeBg = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        XCTAssertNotNil(d2SecBeforeBg, "D2 arka plan öncesi Tur 2 süresi okunamadı: \(roundTimer.label)")
        cycleBackgroundAndReturnToForeground(app, context: "D2Round2Host")
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 12), "D2 Native Host arka plan sonrası Tur 2 korunmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt2), "D2 arka plan sonrası Tur 2 harfi değişti: \(roundTimer.label)")
        if let beforeSec = d2SecBeforeBg {
            let afterSec = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
            XCTAssertNotNil(afterSec, "D2 arka plan sonrası Tur 2 süresi okunamadı: \(roundTimer.label)")
            if let afterSec {
                XCTAssertGreaterThan(afterSec, 0, "D2 arka plan sonrası Tur 2 süresi sıfırlanmamalı: \(roundTimer.label)")
                XCTAssertLessThanOrEqual(
                    afterSec,
                    beforeSec + 1,
                    "D2 arka plan sonrası Tur 2 süresi başa sarıldı (önce=\(beforeSec), sonra=\(afterSec))."
                )
            }
        }

        _ = coordWait(httpBase, key: "d2-r2-web-submitted", timeout: 60)
        answer0.tap()
        answer0.typeText("\(p2)li")
        answer1.tap()
        answer1.typeText("\(p2)yi")
        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        // Round 2 Voting & exact 30/30 cumulative score parity (once-only scoring)
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 25), "D2 Tur 2 oylama ekranı açılmadı.")
        XCTAssertTrue(votingLetter.label.contains(lt2))
        for id in ["vote-yes-SimHost-0", "vote-yes-WebGuest-0", "vote-yes-SimHost-1", "vote-yes-WebGuest-1"] {
            tapScrollingIfNeeded(app.buttons[id], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        waitForCondition(timeout: 25, message: "D2 Tur 2 sonuç ekranı açılmadı.") {
            roundTitle.exists && roundTitle.label == "Tur 2 tamamlandı"
        }
        XCTAssertEqual(app.staticTexts["results-score-SimHost"].label, "30")
        XCTAssertEqual(app.staticTexts["results-score-WebGuest"].label, "30")
        _ = coordWait(httpBase, key: "d2-r2-web-done", timeout: 45)

        // Explicit Leave from Native iOS Host (sends returnMenu + closeRoom)
        tapScrollingIfNeeded(app.buttons["btn-menu"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-leave"], in: app)
        XCTAssertTrue(app.buttons["tab-create"].waitForExistence(timeout: 12), "D2 ana menüye dönülmedi.")
    }
}
