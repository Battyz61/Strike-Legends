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

    private func captureFailureInstant(
        _ context: String,
        app: XCUIApplication,
        foregroundProbe: XCUIElement?,
        reason: String,
        trace: [String],
        httpBase: String?
    ) {
        let shot = XCUIScreen.main.screenshot()
        let imgAtt = XCTAttachment(screenshot: shot)
        imgAtt.name = "\(context)-failure-instant"
        imgAtt.lifetime = .keepAlways
        add(imgAtt)

        let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let sbIcons = sb.icons.firstMatch
        let diag: [String: Any] = [
            "context": context,
            "reason": reason,
            "timestamp": ISO8601DateFormatter().string(from: Date()),
            "appState": app.state.rawValue,
            "springboardState": sb.state.rawValue,
            "sbIconsExist": sbIcons.exists,
            "sbIconsHittable": sbIcons.exists && sbIcons.isHittable,
            "probeExists": foregroundProbe?.exists ?? false,
            "probeHittable": foregroundProbe.map { $0.exists && $0.isHittable } ?? false,
            "keyboardCount": app.keyboards.count,
            "trace": trace
        ]
        if let jsonData = try? JSONSerialization.data(withJSONObject: diag, options: [.prettyPrinted, .sortedKeys]),
           let jsonText = String(data: jsonData, encoding: .utf8) {
            let textAtt = XCTAttachment(string: jsonText)
            textAtt.name = "\(context)-failure-diag.json"
            textAtt.lifetime = .keepAlways
            add(textAtt)
        }
        if let httpBase, !httpBase.isEmpty {
            var payload = diag
            payload["screenshotPngBase64"] = shot.pngRepresentation.base64EncodedString()
            if let url = URL(string: "\(httpBase)/api/_test-coord/\(context)-failure-diag"),
               let body = try? JSONSerialization.data(withJSONObject: payload) {
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = body
                let sem = DispatchSemaphore(value: 0)
                URLSession(configuration: .ephemeral).dataTask(with: req) { _, _, _ in sem.signal() }.resume()
                _ = sem.wait(timeout: .now() + 5)
            }
        }
    }

    @discardableResult
    private func cycleBackgroundAndReturnToForeground(
        _ app: XCUIApplication,
        context: String,
        foregroundProbe: XCUIElement? = nil,
        httpBase: String? = nil,
        backgroundTimeout: TimeInterval = 15,
        foregroundDeadline: TimeInterval = 20
    ) -> String {
        let initialState = app.state
        guard initialState == .runningForeground else {
            captureFailureInstant(
                context,
                app: app,
                foregroundProbe: foregroundProbe,
                reason: "not_foreground_before_home",
                trace: ["initial=\(initialState.rawValue)"],
                httpBase: httpBase
            )
            XCTFail("\(context): Arka plan geçişi öncesi uygulama ön planda değil (state=\(initialState.rawValue)).")
            return ""
        }

        // 1) Press Home and verify a genuine background transition.
        //    Retry press(.home) up to 3 times ONLY while app.state == .runningForeground (e.g. first press
        //    consumed by keyboard/focus dismissal on busy CI Simulators). Never waive the transition check:
        //    require either app.state in (.runningBackground, .runningBackgroundSuspended) OR explicit
        //    observable OS+UI proof (SpringBoard foreground + Home icons hittable + app UI no longer hittable).
        let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let bgDeadline = Date().addingTimeInterval(backgroundTimeout)
        let maxBgAttempts = 3
        var bgAttempts = 0
        var bgProof = ""
        var bgTrace = [String]()

        while Date() < bgDeadline && bgAttempts < maxBgAttempts {
            let preHomeState = app.state
            if preHomeState == .notRunning {
                captureFailureInstant(
                    context,
                    app: app,
                    foregroundProbe: foregroundProbe,
                    reason: "app_died_before_home",
                    trace: bgTrace,
                    httpBase: httpBase
                )
                XCTFail("\(context): Home öncesi uygulama kapandı (notRunning).")
                return ""
            }
            if preHomeState == .runningBackground || preHomeState == .runningBackgroundSuspended {
                bgProof = "app_state_bg"
                break
            }
            if preHomeState == .runningForeground {
                bgAttempts += 1
                XCUIDevice.shared.press(.home)
            }

            let sliceEnd = min(bgDeadline, Date().addingTimeInterval(3.5))
            while Date() < sliceEnd {
                let st = app.state
                if st == .runningBackground || st == .runningBackgroundSuspended {
                    bgProof = "app_state_bg"
                    break
                }
                if st == .notRunning {
                    captureFailureInstant(
                        context,
                        app: app,
                        foregroundProbe: foregroundProbe,
                        reason: "app_died_after_home",
                        trace: bgTrace,
                        httpBase: httpBase
                    )
                    XCTFail("\(context): Home sonrası uygulama kapandı (notRunning).")
                    return ""
                }
                let waitSlice = min(1.0, max(0.2, sliceEnd.timeIntervalSinceNow))
                if app.wait(for: .runningBackground, timeout: waitSlice) {
                    bgProof = "app_state_bg"
                    break
                }
                let sbFg = sb.state == .runningForeground
                let sbIcons = sb.icons.firstMatch
                let sbIconsHittable = sbIcons.exists && sbIcons.isHittable
                let probeHittable = foregroundProbe.map { $0.exists && $0.isHittable } ?? false
                if sbFg && sbIconsHittable && !probeHittable && app.state != .notRunning {
                    // SpringBoard Home icons are observably foregrounded while app UI is off-screen;
                    // give app.state 1s to synchronize, otherwise accept corroborated OS+UI evidence.
                    if app.wait(for: .runningBackground, timeout: 1.0)
                        || app.state == .runningBackground
                        || app.state == .runningBackgroundSuspended {
                        bgProof = "app_state_bg"
                    } else if sb.state == .runningForeground && sbIcons.exists && sbIcons.isHittable && app.state != .notRunning {
                        bgProof = "springboard_icons"
                    }
                    break
                }
            }
            if !bgProof.isEmpty { break }
            let sbIcons = sb.icons.firstMatch
            let probeHittable = foregroundProbe.map { $0.exists && $0.isHittable } ?? false
            bgTrace.append(
                "bgAttempt\(bgAttempts)=app(\(app.state.rawValue)),sb(\(sb.state.rawValue))," +
                "sbIcons(\(sbIcons.exists && sbIcons.isHittable)),probeHittable(\(probeHittable)),kbd(\(app.keyboards.count))"
            )
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }

        guard !bgProof.isEmpty else {
            captureFailureInstant(
                context,
                app: app,
                foregroundProbe: foregroundProbe,
                reason: "failed_to_enter_background",
                trace: bgTrace,
                httpBase: httpBase
            )
            XCTFail(
                "\(context): Home sonrası uygulama arka plana geçmedi " +
                "(state=\(app.state.rawValue), sbState=\(sb.state.rawValue), trace=\(bgTrace.joined(separator: ";")))."
            )
            return ""
        }

        // Brief realistic dwell in background before returning.
        RunLoop.current.run(until: Date().addingTimeInterval(1.0))

        // Hard pre-activate guard after dwell: never call activate() if the app died in background.
        let postDwellState = app.state
        guard postDwellState != .notRunning else {
            captureFailureInstant(
                context,
                app: app,
                foregroundProbe: foregroundProbe,
                reason: "app_died_during_background_dwell",
                trace: bgTrace,
                httpBase: httpBase
            )
            XCTFail("\(context): Arka plan beklemesi sırasında uygulama kapandı (notRunning); activate() çağrılmadı.")
            return ""
        }

        // 2) Bounded foreground activation without app.launch()/reset:
        //    Retry activate() conservatively inside deadline with a hard .notRunning check
        //    immediately before every activate() so a terminated process is never relaunched.
        let deadline = Date().addingTimeInterval(foregroundDeadline)
        var attempts = 0
        var stateTrace = [String]()
        while Date() < deadline {
            let preState = app.state
            if preState == .notRunning {
                captureFailureInstant(
                    context,
                    app: app,
                    foregroundProbe: foregroundProbe,
                    reason: "app_died_before_activate",
                    trace: bgTrace + stateTrace,
                    httpBase: httpBase
                )
                XCTFail(
                    "\(context): activate() öncesi uygulama kapandı " +
                    "(notRunning, deneme=\(attempts + 1), trace=\(stateTrace.joined(separator: ",")))."
                )
                return ""
            }
            if attempts > 0 && preState == .runningForeground {
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
                let stableState = app.state
                XCTAssertEqual(
                    stableState,
                    .runningForeground,
                    "\(context): Önceki aktivasyon sonrası ön plan durumu kararlı kalmadı (state=\(stableState.rawValue), trace=\(stateTrace.joined(separator: ",")))."
                )
                return bgProof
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
                if let probe = foregroundProbe {
                    XCTAssertTrue(
                        probe.waitForExistence(timeout: 5),
                        "\(context): Ön plana dönüş sonrası beklenen UI elemanı (\(probe.identifier)) görünmedi."
                    )
                }
                return bgProof
            }
            let postWaitState = app.state
            stateTrace.append("attempt\(attempts)=pre(\(preState.rawValue))->post(\(postWaitState.rawValue))")
            if postWaitState == .notRunning {
                captureFailureInstant(
                    context,
                    app: app,
                    foregroundProbe: foregroundProbe,
                    reason: "app_died_during_activate_wait",
                    trace: bgTrace + stateTrace,
                    httpBase: httpBase
                )
                XCTFail("\(context): Arka plandan dönüşte uygulama kapandı (notRunning, trace=\(stateTrace.joined(separator: ","))).")
                return ""
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }

        captureFailureInstant(
            context,
            app: app,
            foregroundProbe: foregroundProbe,
            reason: "failed_to_return_foreground",
            trace: bgTrace + stateTrace,
            httpBase: httpBase
        )
        XCTFail(
            "\(context): Uygulama \(Int(foregroundDeadline)) sn içinde ön plana dönmedi " +
            "(son durum=\(app.state.rawValue), deneme=\(attempts), trace=\(stateTrace.joined(separator: ",")))."
        )
        return ""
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
        XCTAssertEqual(answer0.value as? String, "\(p1)li", "D1 Tur 1 1. cevap yazılmadı.")
        XCTAssertEqual(answer1.value as? String, "\(p1)nkara", "D1 Tur 1 2. cevap yazılmadı.")
        let d1TimerSec = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let timerSec = d1TimerSec, timerSec > 0 else {
            XCTFail("D1 Tur 1 geçerli kalan süre okunamadı: \(roundTimer.label)")
            return
        }

        // Gameplay gate has NO Home dependency (dedicated lifecycle gate tests active -> background -> active).
        // Signal explicit readiness after BOTH drafts are typed so Web Host does not trigger an early 15s rush.
        try coordPost(httpBase, key: "d1-r1-peer-ready-to-submit", payload: [
            "round": 1,
            "letter": lt1,
            "answersTyped": true,
            "timerSec": timerSec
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

        // Wait for Web Guest to complete mid-round reload + anti-hijack probes before host types & submits!
        _ = coordWait(httpBase, key: "d2-r1-web-ready-after-reload", timeout: 60)

        let answer0 = app.textFields["round-answer-0"]
        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 8))
        XCTAssertTrue(answer1.waitForExistence(timeout: 8))
        answer0.tap()
        answer0.typeText("\(p1)li")
        answer1.tap()
        answer1.typeText("\(p1)slan")
        XCTAssertEqual(answer0.value as? String, "\(p1)li", "D2 Tur 1 1. cevap yazılmadı.")
        XCTAssertEqual(answer1.value as? String, "\(p1)slan", "D2 Tur 1 2. cevap yazılmadı.")
        let d2r1TimerSec = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let r1Sec = d2r1TimerSec, r1Sec > 0 else {
            XCTFail("D2 Tur 1 geçerli kalan süre okunamadı: \(roundTimer.label)")
            return
        }
        try coordPost(httpBase, key: "d2-r1-host-ready-to-submit", payload: [
            "round": 1,
            "letter": lt1,
            "answersTyped": true,
            "timerSec": r1Sec
        ])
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

        // Start Round 2 from Native iOS Host (NO Home dependency; dedicated D2_LIFECYCLE gate tests Host lifecycle)
        tapScrollingIfNeeded(app.buttons["btn-next-round"], in: app)
        waitForCondition(timeout: 20, message: "D2 Tur 2 başlamadı.") {
            roundTimer.exists && !roundTimer.label.hasPrefix("\(lt1) · ")
        }
        let lt2 = parseLetter(fromTimerLabel: roundTimer.label)
        let p2 = asciiSafePrefix(lt2)
        XCTAssertFalse(lt2.isEmpty)
        XCTAssertNotEqual(lt2, lt1)
        try coordPost(httpBase, key: "d2-r2-host-started", payload: ["round": 2, "letter": lt2])

        _ = coordWait(httpBase, key: "d2-r2-web-filled", timeout: 45)
        answer0.tap()
        answer0.typeText("\(p2)li")
        answer1.tap()
        answer1.typeText("\(p2)yi")
        XCTAssertEqual(answer0.value as? String, "\(p2)li", "D2 Tur 2 1. cevap yazılmadı.")
        XCTAssertEqual(answer1.value as? String, "\(p2)yi", "D2 Tur 2 2. cevap yazılmadı.")
        try coordPost(httpBase, key: "d2-r2-host-ready-to-submit", payload: [
            "round": 2,
            "letter": lt2,
            "answersTyped": true
        ])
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

    // Lifecycle Gate 1: Fresh isolated match verifying Native iOS Guest active -> background -> active
    // preserves BOTH typed drafts, letter, monotonic non-reset timer, once-only submit, and exact 15/15 score.
    func testRealWebHostWithNativeGuestLifecycleBackgroundAndScore() throws {
        let required = testEnv("ISIMSEHIR_REQUIRE_REAL_WEB_E2E") == "1"
        guard let relayBase = testEnv("ISIMSEHIR_TEST_RELAY_BASE"),
              let httpBase = testEnv("ISIMSEHIR_TEST_HTTP_BASE") else {
            if required {
                XCTFail("ISIMSEHIR_TEST_RELAY_BASE / ISIMSEHIR_TEST_HTTP_BASE zorunlu (sessiz skip yasak).")
                return
            }
            throw XCTSkip("Gerçek web E2E ortam değişkenleri ayarlı değil; Scripts/check-sim-smoke.sh ile çalışır.")
        }

        let hostInfo = coordWait(httpBase, key: "d1-lc-web-host-ready", timeout: 45)
        guard let roomCode = hostInfo["roomCode"] as? String, roomCode.count == 6 else {
            XCTFail("D1_LIFECYCLE Web Host geçerli oda kodu yayınlamadı: \(hostInfo)")
            return
        }

        let app = XCUIApplication()
        app.launchEnvironment["ISIMSEHIR_TEST_RELAY_BASE"] = relayBase
        app.launchEnvironment["ISIMSEHIR_TEST_HTTP_BASE"] = httpBase
        app.launch()

        let joinTab = app.buttons["tab-join"]
        XCTAssertTrue(joinTab.waitForExistence(timeout: 12))
        joinTab.tap()

        let nameField = app.textFields["field-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("SimGuestLC")

        let codeField = app.textFields["field-code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 5))
        codeField.tap()
        codeField.typeText(roomCode)
        try coordPost(httpBase, key: "d1-lc-peer-entering", payload: ["entering": true, "guestName": "SimGuestLC", "roomCode": roomCode])
        tapScrollingIfNeeded(app.buttons["btn-enter"], in: app)

        let r1Info = coordWait(httpBase, key: "d1-lc-r1-web-started", timeout: 60)
        let lt1 = (r1Info["letter"] as? String) ?? ""
        let p1 = (r1Info["prefix"] as? String) ?? asciiSafePrefix(lt1)
        XCTAssertFalse(lt1.isEmpty, "D1_LIFECYCLE Tur 1 harfi boş.")

        let roundTimer = app.staticTexts["round-timer"]
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 25), "D1_LIFECYCLE Tur 1 ekranı açılmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt1), "D1_LIFECYCLE Tur 1 harf eşleşmedi: \(roundTimer.label) vs \(lt1)")

        let answer0 = app.textFields["round-answer-0"]
        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 8))
        XCTAssertTrue(answer1.waitForExistence(timeout: 8))
        answer0.tap()
        answer0.typeText("\(p1)li")
        answer1.tap()
        answer1.typeText("\(p1)nkara")

        let secBeforeOpt = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let beforeSec = secBeforeOpt, beforeSec > 0 else {
            XCTFail("D1_LIFECYCLE arka plan öncesi süre okunamadı: \(roundTimer.label)")
            return
        }

        let bgProof = cycleBackgroundAndReturnToForeground(
            app,
            context: "D1LifecycleGuest",
            foregroundProbe: roundTimer,
            httpBase: httpBase
        )
        guard !bgProof.isEmpty else { return }

        XCTAssertTrue(roundTimer.waitForExistence(timeout: 12), "D1_LIFECYCLE arka plan sonrası Tur 1 korunmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt1), "D1_LIFECYCLE arka plan sonrası Tur 1 harfi değişti: \(roundTimer.label)")
        let secAfterOpt = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let afterSec = secAfterOpt else {
            XCTFail("D1_LIFECYCLE arka plan sonrası süre okunamadı: \(roundTimer.label)")
            return
        }
        XCTAssertGreaterThan(afterSec, 0, "D1_LIFECYCLE arka plan sonrası süre sıfırlanmamalı: \(roundTimer.label)")
        XCTAssertLessThanOrEqual(
            afterSec,
            beforeSec + 1,
            "D1_LIFECYCLE arka plan sonrası süre başa sarıldı (önce=\(beforeSec), sonra=\(afterSec))."
        )
        XCTAssertEqual(answer0.value as? String, "\(p1)li", "D1_LIFECYCLE arka plan sonrası 1. taslak kayboldu.")
        XCTAssertEqual(answer1.value as? String, "\(p1)nkara", "D1_LIFECYCLE arka plan sonrası 2. taslak kayboldu.")

        try coordPost(httpBase, key: "d1-lc-r1-foreground-verified", payload: [
            "round": 1,
            "letter": lt1,
            "foregroundVerified": true,
            "draftsVerified": true,
            "timerBeforeSec": beforeSec,
            "timerAfterSec": afterSec,
            "bgProof": bgProof
        ])
        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        let votingLetter = app.staticTexts["voting-letter"]
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 25), "D1_LIFECYCLE oylama ekranı açılmadı.")
        XCTAssertTrue(votingLetter.label.contains(lt1))
        for id in ["vote-yes-WebHost-0", "vote-yes-SimGuestLC-0", "vote-yes-WebHost-1", "vote-yes-SimGuestLC-1"] {
            tapScrollingIfNeeded(app.buttons[id], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        let roundTitle = app.staticTexts["results-round-title"]
        XCTAssertTrue(roundTitle.waitForExistence(timeout: 25), "D1_LIFECYCLE sonuç ekranı açılmadı.")
        XCTAssertEqual(roundTitle.label, "Tur 1 tamamlandı")
        XCTAssertEqual(app.staticTexts["results-score-WebHost"].label, "15")
        XCTAssertEqual(app.staticTexts["results-score-SimGuestLC"].label, "15")
        _ = coordWait(httpBase, key: "d1-lc-r1-web-results", timeout: 45)

        tapScrollingIfNeeded(app.buttons["btn-menu"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-leave"], in: app)
        XCTAssertTrue(app.buttons["tab-create"].waitForExistence(timeout: 12), "D1_LIFECYCLE ana menüye dönülmedi.")
        try coordPost(httpBase, key: "d1-lc-peer-left", payload: ["left": true])
    }

    // Lifecycle Gate 2: Fresh isolated match verifying Native iOS Host active -> background -> active
    // preserves BOTH typed drafts, letter, monotonic non-reset timer, once-only submit, exact 15/15 score, and closeRoom.
    func testRealNativeHostWithWebGuestLifecycleBackgroundAndScore() throws {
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

        let createTab = app.buttons["tab-create"]
        XCTAssertTrue(createTab.waitForExistence(timeout: 12))
        let nameField = app.textFields["field-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("SimHostLC")

        tapScrollingIfNeeded(app.buttons["setting-1"], in: app)
        tapScrollingIfNeeded(app.buttons["setting-opt-0"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-enter"], in: app)

        let lobbyCode = app.staticTexts["lobby-code"]
        XCTAssertTrue(lobbyCode.waitForExistence(timeout: 20), "D2_LIFECYCLE lobi kodu görünmedi.")
        let roomCode = lobbyCode.label.trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertEqual(roomCode.count, 6, "Geçersiz 6 haneli lobi kodu: \(roomCode)")

        try coordPost(httpBase, key: "d2-lc-host-ready", payload: ["roomCode": roomCode, "hostName": "SimHostLC"])
        _ = coordWait(httpBase, key: "d2-lc-web-guest-joined", timeout: 45)
        XCTAssertTrue(
            app.staticTexts["roster-player-WebGuestLC"].waitForExistence(timeout: 20),
            "WebGuestLC Native Host lobisinde görünmedi."
        )

        tapScrollingIfNeeded(app.buttons["btn-start"], in: app)
        let roundTimer = app.staticTexts["round-timer"]
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 20), "D2_LIFECYCLE Tur 1 ekranı açılmadı.")
        let lt1 = parseLetter(fromTimerLabel: roundTimer.label)
        let p1 = asciiSafePrefix(lt1)
        XCTAssertFalse(lt1.isEmpty)
        try coordPost(httpBase, key: "d2-lc-r1-host-started", payload: ["round": 1, "letter": lt1])

        let answer0 = app.textFields["round-answer-0"]
        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 8))
        XCTAssertTrue(answer1.waitForExistence(timeout: 8))
        answer0.tap()
        answer0.typeText("\(p1)li")
        answer1.tap()
        answer1.typeText("\(p1)slan")

        let secBeforeOpt = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let beforeSec = secBeforeOpt, beforeSec > 0 else {
            XCTFail("D2_LIFECYCLE arka plan öncesi süre okunamadı: \(roundTimer.label)")
            return
        }

        let bgProof = cycleBackgroundAndReturnToForeground(
            app,
            context: "D2LifecycleHost",
            foregroundProbe: roundTimer,
            httpBase: httpBase
        )
        guard !bgProof.isEmpty else { return }

        XCTAssertTrue(roundTimer.waitForExistence(timeout: 12), "D2_LIFECYCLE arka plan sonrası Tur 1 korunmadı.")
        XCTAssertTrue(roundTimer.label.contains(lt1), "D2_LIFECYCLE arka plan sonrası Tur 1 harfi değişti: \(roundTimer.label)")
        let secAfterOpt = parseRemainingSeconds(fromTimerLabel: roundTimer.label)
        guard let afterSec = secAfterOpt else {
            XCTFail("D2_LIFECYCLE arka plan sonrası süre okunamadı: \(roundTimer.label)")
            return
        }
        XCTAssertGreaterThan(afterSec, 0, "D2_LIFECYCLE arka plan sonrası süre sıfırlanmamalı: \(roundTimer.label)")
        XCTAssertLessThanOrEqual(
            afterSec,
            beforeSec + 1,
            "D2_LIFECYCLE arka plan sonrası süre başa sarıldı (önce=\(beforeSec), sonra=\(afterSec))."
        )
        XCTAssertEqual(answer0.value as? String, "\(p1)li", "D2_LIFECYCLE arka plan sonrası 1. taslak kayboldu.")
        XCTAssertEqual(answer1.value as? String, "\(p1)slan", "D2_LIFECYCLE arka plan sonrası 2. taslak kayboldu.")

        try coordPost(httpBase, key: "d2-lc-r1-foreground-verified", payload: [
            "round": 1,
            "letter": lt1,
            "foregroundVerified": true,
            "draftsVerified": true,
            "timerBeforeSec": beforeSec,
            "timerAfterSec": afterSec,
            "bgProof": bgProof
        ])
        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        let votingLetter = app.staticTexts["voting-letter"]
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 25), "D2_LIFECYCLE oylama ekranı açılmadı.")
        XCTAssertTrue(votingLetter.label.contains(lt1))
        for id in ["vote-yes-SimHostLC-0", "vote-yes-WebGuestLC-0", "vote-yes-SimHostLC-1", "vote-yes-WebGuestLC-1"] {
            tapScrollingIfNeeded(app.buttons[id], in: app)
        }
        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        let roundTitle = app.staticTexts["results-round-title"]
        XCTAssertTrue(roundTitle.waitForExistence(timeout: 25), "D2_LIFECYCLE sonuç ekranı açılmadı.")
        XCTAssertEqual(roundTitle.label, "Tur 1 tamamlandı")
        XCTAssertEqual(app.staticTexts["results-score-SimHostLC"].label, "15")
        XCTAssertEqual(app.staticTexts["results-score-WebGuestLC"].label, "15")
        _ = coordWait(httpBase, key: "d2-lc-r1-web-done", timeout: 45)

        tapScrollingIfNeeded(app.buttons["btn-menu"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-leave"], in: app)
        XCTAssertTrue(app.buttons["tab-create"].waitForExistence(timeout: 12), "D2_LIFECYCLE ana menüye dönülmedi.")
    }
}
