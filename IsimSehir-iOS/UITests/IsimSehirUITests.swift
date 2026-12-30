import XCTest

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

    private func tapScrollingIfNeeded(_ element: XCUIElement, in app: XCUIApplication, maxSwipes: Int = 5) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "Beklenen eleman bulunamadı: \(element.identifier)")
        var attempts = 0
        while !element.isHittable && attempts < maxSwipes {
            app.swipeUp()
            attempts += 1
        }
        XCTAssertTrue(element.isHittable, "Eleman dokunulabilir değil: \(element.identifier)")
        element.tap()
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

        // Audio mute button toggles cleanly between Sesi Kapat and Sesi Aç.
        let initialAudioLabel = audioBtn.label
        audioBtn.tap()
        let toggledAudioLabel = audioBtn.label
        XCTAssertNotEqual(initialAudioLabel, toggledAudioLabel, "Ses düğmesi durumu değişmedi.")
        audioBtn.tap()
        XCTAssertEqual(audioBtn.label, initialAudioLabel, "Ses düğmesi eski durumuna dönmedi.")

        // Join tab: invalid short room code shows validation message without connecting.
        joinTab.tap()
        let codeField = app.textFields["field-code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 5))
        codeField.tap()
        codeField.typeText("123")
        tapScrollingIfNeeded(enterBtn, in: app)

        let status = app.staticTexts["status-message"]
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertEqual(status.label, "6 haneli oda kodunu gir.")

        // Create tab: >18 character player name shows validation message.
        createTab.tap()
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText("CokUzunOyuncuAdi12345")
        tapScrollingIfNeeded(enterBtn, in: app)
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertEqual(status.label, "Oyuncu adı en fazla 18 karakter olabilir.")

        // Orientation rotation portrait -> landscape -> portrait stays responsive.
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(createTab.waitForExistence(timeout: 5))
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(createTab.waitForExistence(timeout: 5))

        // Background -> foreground lifecycle does not freeze or crash.
        XCUIDevice.shared.press(.home)
        RunLoop.current.run(until: Date().addingTimeInterval(1.0))
        app.activate()
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertTrue(createTab.waitForExistence(timeout: 8))
    }

    func testDebugLocalRelayRoomRoundAndVoting() throws {
        guard let relayBase = testEnv("ISIMSEHIR_TEST_RELAY_BASE"),
              let roomCode = testEnv("ISIMSEHIR_TEST_ROOM_CODE") else {
            throw XCTSkip("ISIMSEHIR_TEST_RELAY_BASE ayarlı değil; yerel izole relay smoke testi Scripts/check-sim-smoke.sh ile çalışır.")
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

        // Wait for the local host peer to admit and start Round 1 (wheel off -> roundForm).
        let roundTimer = app.staticTexts["round-timer"]
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 20), "Yerel relay tur ekranı açılmadı.")

        // Background/foreground cycle inside an active round preserves live state.
        XCUIDevice.shared.press(.home)
        RunLoop.current.run(until: Date().addingTimeInterval(1.0))
        app.activate()
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertTrue(roundTimer.waitForExistence(timeout: 10), "Arka plan sonrası tur ekranı korunmadı.")

        // Fill 2 categories and submit answers.
        let answer0 = app.textFields["round-answer-0"]
        XCTAssertTrue(answer0.waitForExistence(timeout: 5))
        answer0.tap()
        answer0.typeText("Ali")

        let answer1 = app.textFields["round-answer-1"]
        XCTAssertTrue(answer1.waitForExistence(timeout: 5))
        answer1.tap()
        answer1.typeText("Ankara")

        tapScrollingIfNeeded(app.buttons["btn-submit"], in: app)

        // Wait for Voting screen from local isolated host peer.
        let votingLetter = app.staticTexts["voting-letter"]
        XCTAssertTrue(votingLetter.waitForExistence(timeout: 20), "Oylama ekranı açılmadı.")

        let voteButtons = [
            "vote-yes-SimHost-0",
            "vote-yes-SimGuest-0",
            "vote-yes-SimHost-1",
            "vote-yes-SimGuest-1"
        ]
        for identifier in voteButtons {
            tapScrollingIfNeeded(app.buttons[identifier], in: app)
        }

        tapScrollingIfNeeded(app.buttons["btn-finish-vote"], in: app)

        // Wait for Round 1 Results screen settled by host.
        let roundResult = app.staticTexts["results-round-title"]
        XCTAssertTrue(roundResult.waitForExistence(timeout: 20), "Tur sonuç ekranı açılmadı.")

        // Leave cleanly back to home.
        tapScrollingIfNeeded(app.buttons["btn-menu"], in: app)
        tapScrollingIfNeeded(app.buttons["btn-leave"], in: app)
        XCTAssertTrue(app.buttons["tab-create"].waitForExistence(timeout: 10), "Ana menüye dönülmedi.")
    }
}
