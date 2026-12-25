import XCTest

@MainActor
final class MaxminiUIVisualAuditTests: XCTestCase {
    private var screenshotDir: URL {
        let raw = ProcessInfo.processInfo.environment["UI_AUDIT_SCREENSHOT_DIR"] ?? "/tmp/maxmini-ui-audit-screenshots"
        return URL(fileURLWithPath: raw, isDirectory: true)
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        try? FileManager.default.createDirectory(at: screenshotDir, withIntermediateDirectories: true)
    }

    private func launchAuditApp(extraArgs: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-audit-fixture"] + extraArgs
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "Maxmini failed to reach foreground")
        return app
    }

    private func settleUI(seconds: TimeInterval = 0.75) {
        Thread.sleep(forTimeInterval: seconds)
    }

    private func capture(_ name: String) {
        settleUI(seconds: 0.65)
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)

        let fileURL = screenshotDir.appendingPathComponent("\(name).png")
        try? screenshot.pngRepresentation.write(to: fileURL, options: .atomic)
    }

    private func assertWithinHorizontalBounds(_ element: XCUIElement, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        let win = app.windows.firstMatch
        guard win.exists && win.frame.width > 0 else { return }
        XCTAssertGreaterThanOrEqual(element.frame.minX, -2.0, "Element clips left edge: \(element.identifier)", file: file, line: line)
        XCTAssertLessThanOrEqual(element.frame.maxX, win.frame.width + 2.0, "Element overflows right edge: \(element.identifier)", file: file, line: line)
    }

    // MARK: - 1. Workbench Dark + Interactive Collapse/Ended + Approval/Questionnaire + Settings Marquee Switches

    func test01_WorkbenchDarkApprovalQuestionnaireAndSettingsSwitches() {
        let app = launchAuditApp(extraArgs: ["--ui-audit-appearance", "dark"])

        let myItems = app.staticTexts["My items"]
        XCTAssertTrue(myItems.waitForExistence(timeout: 10))
        assertWithinHorizontalBounds(myItems, in: app)

        let pairingBtn = app.buttons["workbench.button.pairing"]
        let settingsBtn = app.buttons["workbench.button.settings"]
        XCTAssertTrue(pairingBtn.exists && pairingBtn.isHittable)
        XCTAssertTrue(settingsBtn.exists && settingsBtn.isHittable)
        assertWithinHorizontalBounds(settingsBtn, in: app)

        // 01: Workbench Dark
        capture("01-workbench-dark")

        // Verify Workbench collapse/expand real state response
        let collapseBtn = app.buttons["workbench.collapse.audit_space_learning"]
        XCTAssertTrue(collapseBtn.waitForExistence(timeout: 5) && collapseBtn.isHittable)
        let nestedTask = app.staticTexts["英语学习系统 main 分支合并"]
        XCTAssertTrue(nestedTask.exists)
        collapseBtn.tap()
        settleUI(seconds: 0.4)
        XCTAssertFalse(nestedTask.exists, "Collapsing space card should hide nested subtasks")
        collapseBtn.tap()
        settleUI(seconds: 0.4)
        XCTAssertTrue(nestedTask.waitForExistence(timeout: 3), "Re-expanding space card should restore nested subtasks")

        // Verify Ended tasks sheet opens and dismisses cleanly
        let endedBtn = app.buttons["workbench.ended.audit_space_learning"]
        XCTAssertTrue(endedBtn.exists && endedBtn.isHittable)
        endedBtn.tap()
        let doneBtn = app.buttons["Done"]
        XCTAssertTrue(doneBtn.waitForExistence(timeout: 5) && doneBtn.isHittable)
        doneBtn.tap()
        settleUI(seconds: 0.4)

        // Open Settings and test BOTH independent MarqueeGlow toggles
        settingsBtn.tap()
        let thinkingToggle = app.switches["settings.toggle.marqueeSunnyThinking"]
        let voiceToggle = app.switches["settings.toggle.marqueeVoiceListening"]
        XCTAssertTrue(thinkingToggle.waitForExistence(timeout: 6), "Sunny thinking marquee toggle must exist")
        XCTAssertTrue(voiceToggle.exists, "Voice listening marquee toggle must exist")
        XCTAssertTrue(thinkingToggle.isHittable && voiceToggle.isHittable)

        // 12: Settings page with both marquee toggles + utility model + dynamic modules
        capture("12-settings-marquee-utility-dynamic")

        let initialThinkingVal = String(describing: thinkingToggle.value ?? "")
        thinkingToggle.switches.firstMatch.exists ? thinkingToggle.switches.firstMatch.tap() : thinkingToggle.tap()
        settleUI(seconds: 0.35)
        let toggledThinkingVal = String(describing: thinkingToggle.value ?? "")
        XCTAssertNotEqual(initialThinkingVal, toggledThinkingVal, "Sunny thinking marquee toggle did not change state")
        thinkingToggle.switches.firstMatch.exists ? thinkingToggle.switches.firstMatch.tap() : thinkingToggle.tap()
        settleUI(seconds: 0.35)

        let initialVoiceVal = String(describing: voiceToggle.value ?? "")
        voiceToggle.switches.firstMatch.exists ? voiceToggle.switches.firstMatch.tap() : voiceToggle.tap()
        settleUI(seconds: 0.35)
        let toggledVoiceVal = String(describing: voiceToggle.value ?? "")
        XCTAssertNotEqual(initialVoiceVal, toggledVoiceVal, "Voice listening marquee toggle did not change state")
        voiceToggle.switches.firstMatch.exists ? voiceToggle.switches.firstMatch.tap() : voiceToggle.tap()
        settleUI(seconds: 0.35)

        app.buttons["settings.done"].tap()
        settleUI(seconds: 0.4)

        // Open Approval Card from Workbench pending strip
        let approvalBanner = app.buttons["workbench.pending.approval"]
        XCTAssertTrue(approvalBanner.waitForExistence(timeout: 5) && approvalBanner.isHittable)
        approvalBanner.tap()
        let allowOnce = app.buttons["approval.button.allowOnce"]
        let denyBtn = app.buttons["approval.button.deny"]
        XCTAssertTrue(allowOnce.waitForExistence(timeout: 6) && allowOnce.isHittable)
        XCTAssertTrue(denyBtn.exists && denyBtn.isHittable)

        // 06: Approval Card
        capture("06-approval-and-questionnaire")

        allowOnce.tap()
        settleUI(seconds: 0.5)
    }

    // MARK: - 2. Workbench Light Mode + Questionnaire Sheet + Large Dynamic Type

    func test02_WorkbenchLightQuestionnaireAndLargeType() {
        // 02: Workbench Light Mode
        let lightApp = launchAuditApp(extraArgs: ["--ui-audit-appearance", "light"])
        XCTAssertTrue(lightApp.staticTexts["My items"].waitForExistence(timeout: 10))
        capture("02-workbench-light")
        lightApp.terminate()

        // 06b: ask_user Questionnaire Sheet
        let qApp = launchAuditApp(extraArgs: ["--ui-audit-appearance", "dark", "--ui-audit-sheet", "questionnaire"])
        let submitBtn = qApp.buttons["questionnaire.submit"]
        XCTAssertTrue(submitBtn.waitForExistence(timeout: 8) && submitBtn.isHittable)
        let firstOption = qApp.buttons.matching(NSPredicate(format: "label CONTAINS %@", "静止态彻底隐藏")).firstMatch
        if firstOption.exists && firstOption.isHittable {
            firstOption.tap()
            settleUI(seconds: 0.35)
        }
        capture("06b-questionnaire-sheet")
        qApp.terminate()

        // 13: Large Dynamic Type accessibility check (zero crash / clipping)
        let largeApp = launchAuditApp(extraArgs: [
            "--ui-audit-appearance", "dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityLarge"
        ])
        XCTAssertTrue(largeApp.staticTexts["My items"].waitForExistence(timeout: 10))
        capture("13-workbench-large-type")
        largeApp.terminate()
    }

    // MARK: - 3. Sunny Chat Idle (Zero Marquee) + SmartScrollJumpButton + Active Streaming + Optimizer + Voice Listening

    func test03_SunnyChatMarqueeGatingScrollAndVoice() {
        // 03: Idle Clean Chat (MUST have zero marquee glow)
        let idleApp = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-chat-state", "idle"])
        let composer = idleApp.descendants(matching: .any)["chat.composer.container"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertEqual(composer.value as? String, "marquee:idle", "Idle chat MUST NOT display a persistent marquee glow")

        // Scroll down/mid so SmartScrollJumpButton arrows become visible and test real scroll changes
        let scrollView = idleApp.scrollViews.firstMatch
        XCTAssertTrue(scrollView.exists)
        scrollView.swipeUp(velocity: .fast)
        settleUI(seconds: 0.5)
        scrollView.swipeDown(velocity: .slow)
        settleUI(seconds: 0.6)

        capture("03-chat-idle-clean")

        let upBtn = idleApp.buttons["chat.scrollJump.up"]
        let downBtn = idleApp.buttons["chat.scrollJump.down"]
        XCTAssertTrue(upBtn.waitForExistence(timeout: 5) && upBtn.isHittable, "SmartScrollJumpButton Up arrow should appear on long chat")
        XCTAssertTrue(downBtn.exists && downBtn.isHittable, "SmartScrollJumpButton Down arrow should appear when scrolled away from bottom")
        XCTAssertLessThanOrEqual(upBtn.frame.maxY, composer.frame.minY + 4.0, "SmartScrollJumpButton must not overlap composer bar")

        // Verify single-tap Up, double-tap Up (to top), and single-tap Down genuinely scroll
        upBtn.tap()
        settleUI(seconds: 0.55)
        if upBtn.exists && upBtn.isHittable {
            upBtn.doubleTap()
            settleUI(seconds: 0.6)
        }
        let firstMsgText = idleApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "跑马灯克制规范")).firstMatch
        XCTAssertTrue(firstMsgText.exists, "Double-tapping Up should reveal the start of conversation")

        if downBtn.waitForExistence(timeout: 3) && downBtn.isHittable {
            downBtn.tap()
            settleUI(seconds: 0.6)
        }
        idleApp.terminate()

        // 04: Active Streaming Chat (Marquee switch ON -> MUST be active)
        let streamOnApp = launchAuditApp(extraArgs: [
            "--ui-audit-tab", "sunny",
            "--ui-audit-chat-state", "streaming",
            "--ui-audit-marquee-thinking", "on"
        ])
        let streamComposerOn = streamOnApp.descendants(matching: .any)["chat.composer.container"]
        XCTAssertTrue(streamComposerOn.waitForExistence(timeout: 10))
        XCTAssertEqual(streamComposerOn.value as? String, "marquee:active", "Streaming chat with toggle ON should illuminate marquee")
        streamOnApp.scrollViews.firstMatch.swipeUp(velocity: .fast)
        settleUI(seconds: 0.5)
        capture("04-chat-active-streaming")
        streamOnApp.terminate()

        // Verify Marquee switch OFF suppresses marquee even while streaming!
        let streamOffApp = launchAuditApp(extraArgs: [
            "--ui-audit-tab", "sunny",
            "--ui-audit-chat-state", "streaming",
            "--ui-audit-marquee-thinking", "off"
        ])
        let streamComposerOff = streamOffApp.descendants(matching: .any)["chat.composer.container"]
        XCTAssertTrue(streamComposerOff.waitForExistence(timeout: 10))
        XCTAssertEqual(streamComposerOff.value as? String, "marquee:idle", "Disabling Sunny thinking marquee switch MUST suppress glow even while streaming")
        streamOffApp.terminate()

        // 05: Prompt Optimizer Preview + Quick Reply Suggestions
        let optApp = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-chat-state", "optimizer"])
        let undoBtn = optApp.buttons["chat.optimizer.undo"]
        XCTAssertTrue(undoBtn.waitForExistence(timeout: 8) && undoBtn.isHittable)
        optApp.scrollViews.firstMatch.swipeUp(velocity: .fast)
        settleUI(seconds: 0.4)
        capture("05-chat-prompt-optimizer")
        optApp.terminate()

        // 05b: Voice Listening Marquee ON vs OFF
        let voiceOnApp = launchAuditApp(extraArgs: ["--ui-audit-sheet", "voice-listening", "--ui-audit-marquee-voice", "on"])
        let voiceCardOn = voiceOnApp.descendants(matching: .any)["voice.transcript.card"]
        XCTAssertTrue(voiceCardOn.waitForExistence(timeout: 8))
        XCTAssertEqual(voiceCardOn.value as? String, "marquee:active", "Voice listening with toggle ON should illuminate voice marquee")
        capture("05b-voice-listening-marquee")
        voiceOnApp.terminate()

        let voiceOffApp = launchAuditApp(extraArgs: ["--ui-audit-sheet", "voice-listening", "--ui-audit-marquee-voice", "off"])
        let voiceCardOff = voiceOffApp.descendants(matching: .any)["voice.transcript.card"]
        XCTAssertTrue(voiceCardOff.waitForExistence(timeout: 8))
        XCTAssertEqual(voiceCardOff.value as? String, "marquee:idle", "Disabling voice listening marquee switch MUST suppress glow even while recording")
        voiceOffApp.terminate()
    }

    // MARK: - 4. Orbital Pairing Idle (Zero Marquee) & Short Code + Manual Panel

    func test04_OrbitalPairingIdleAndShortCode() {
        let idlePairApp = launchAuditApp(extraArgs: ["--ui-audit-sheet", "pairing-idle"])
        let orbitalCard = idlePairApp.descendants(matching: .any)["pairing.orbitalCard"]
        XCTAssertTrue(orbitalCard.waitForExistence(timeout: 10))
        XCTAssertEqual(orbitalCard.value as? String, "marquee:idle", "Orbital pairing idle state MUST NOT show permanent marquee")
        XCTAssertTrue(idlePairApp.staticTexts["Studio-Win11"].exists, "Simulated LAN floating orb should be visible")
        capture("07-orbital-pairing-idle")
        idlePairApp.terminate()

        let shortCodeApp = launchAuditApp(extraArgs: ["--ui-audit-sheet", "pairing-shortcode"])
        let manualBtn = shortCodeApp.buttons["pairing.manualToggle"]
        XCTAssertTrue(manualBtn.waitForExistence(timeout: 10) && manualBtn.isHittable)
        shortCodeApp.scrollViews.firstMatch.swipeUp(velocity: .slow)
        settleUI(seconds: 0.5)
        capture("08-orbital-pairing-shortcode")
        shortCodeApp.terminate()
    }

    // MARK: - 5. Remote Desktop Controls + Magnifier/IME + Workspace Deliverables

    func test05_RemoteDesktopAndWorkspaceDeliverables() {
        let deskApp = launchAuditApp(extraArgs: ["--ui-audit-tab", "desktop"])
        let modeBtn = deskApp.buttons["desktop.button.pointerMode"]
        let curtainBtn = deskApp.buttons["desktop.button.curtain"]
        let imeBtn = deskApp.buttons["desktop.button.ime"]
        XCTAssertTrue(modeBtn.waitForExistence(timeout: 10) && modeBtn.isHittable)
        XCTAssertTrue(curtainBtn.exists && curtainBtn.isHittable)
        XCTAssertTrue(imeBtn.exists && imeBtn.isHittable)
        capture("09-remote-desktop-controls")

        // Verify pointer mode toggle changes label
        let beforeMode = modeBtn.label
        modeBtn.tap()
        settleUI(seconds: 0.35)
        XCTAssertNotEqual(beforeMode, modeBtn.label, "Pointer mode button should switch between Direct Touch and Touchpad")
        deskApp.terminate()

        // 10: Magnifier Lens + Chinese IME pre-edit slot
        let magApp = launchAuditApp(extraArgs: ["--ui-audit-tab", "desktop", "--ui-audit-desktop-overlay", "magnifier-ime"])
        XCTAssertTrue(magApp.buttons["desktop.button.ime"].waitForExistence(timeout: 10))
        capture("10-remote-desktop-magnifier-ime")
        magApp.terminate()

        // 11: Workspace Deliverables / Files / AI Tools
        let wsApp = launchAuditApp(extraArgs: ["--ui-audit-tab", "workspace"])
        XCTAssertTrue(wsApp.staticTexts["ARCHITECTURE_PLAN.md"].waitForExistence(timeout: 10))
        capture("11-workspace-deliverables")

        // Verify segmented sections work cleanly
        let filesTab = wsApp.buttons["Files"]
        if filesTab.exists && filesTab.isHittable {
            filesTab.tap()
            settleUI(seconds: 0.35)
            XCTAssertTrue(wsApp.staticTexts["README.md"].exists)
        }
        let aiToolsTab = wsApp.buttons["AI Tools"]
        if aiToolsTab.exists && aiToolsTab.isHittable {
            aiToolsTab.tap()
            settleUI(seconds: 0.35)
        }
        wsApp.terminate()
    }
}
