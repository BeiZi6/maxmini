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
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "Sunny failed to reach foreground")
        return app
    }

    private func capture(_ name: String) {
        Thread.sleep(forTimeInterval: 0.65)
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        let fileURL = screenshotDir.appendingPathComponent("\(name).png")
        try? screenshot.pngRepresentation.write(to: fileURL, options: .atomic)
    }

    func test01_UnpairedAstrolabeOnboardingHeroDarkAndLight() {
        let appDark = launchAuditApp(extraArgs: ["--ui-audit-unpaired", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appDark.otherElements["pairing.astrolabe.hero"].waitForExistence(timeout: 8))
        XCTAssertFalse(appDark.buttons["pairing.done"].exists, "Unpaired onboarding root MUST NOT show Done button")
        capture("01-pairing-onboarding-dark")
        appDark.terminate()

        let appLight = launchAuditApp(extraArgs: ["--ui-audit-unpaired", "--ui-audit-appearance", "light"])
        XCTAssertTrue(appLight.otherElements["pairing.astrolabe.hero"].waitForExistence(timeout: 8))
        capture("02-pairing-onboarding-light")
    }

    func test02_WorkbenchDarkAndLightWithGrayscaleTabIcon() {
        let appDark = launchAuditApp(extraArgs: ["--ui-audit-tab", "workbench", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appDark.staticTexts["我的事项"].waitForExistence(timeout: 8))
        capture("03-workbench-dark")
        appDark.terminate()

        let appLight = launchAuditApp(extraArgs: ["--ui-audit-tab", "workbench", "--ui-audit-appearance", "light"])
        XCTAssertTrue(appLight.staticTexts["我的事项"].waitForExistence(timeout: 8))
        capture("04-workbench-light")
    }

    func test03_ChatAutoEffortThinkingTranslationAttachmentsAndVoice() {
        let appDark = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-attachments", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appDark.buttons["chat.composer.attachments"].waitForExistence(timeout: 8))
        XCTAssertTrue(appDark.buttons["chat.composer.effort"].exists)
        capture("05-chat-dark-auto-attachments")
        appDark.terminate()

        let appLight = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-attachments", "--ui-audit-appearance", "light"])
        XCTAssertTrue(appLight.buttons["chat.composer.attachments"].waitForExistence(timeout: 8))
        capture("06-chat-light-auto-attachments")
        appLight.terminate()

        let appVoice = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-open-voice", "--ui-audit-appearance", "dark"])
        Thread.sleep(forTimeInterval: 0.7)
        capture("07-chat-voice-capsule-dark")
    }

    private func launchTurn(_ scenario: String) -> XCUIApplication {
        let app = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-stop", scenario])
        XCTAssertTrue(app.buttons["chat.composer.send"].waitForExistence(timeout: 8))
        if scenario != "queued" {
            let stop = app.buttons["chat.composer.stopGeneration"]
            XCTAssertTrue(stop.waitForExistence(timeout: 8))
            XCTAssertEqual(stop.label, "停止生成")
            XCTAssertTrue(app.staticTexts["未提交片段"].exists)
            stop.tap()
        }
        return app
    }

    func testQueueAndAcceptedStopAreNotTerminal() {
        let queued = launchTurn("queued")
        XCTAssertFalse(queued.buttons["chat.composer.stopGeneration"].exists)
        queued.terminate()
        let app = launchTurn("accepted")
        let stop = app.buttons["chat.composer.stopGeneration"]
        XCTAssertTrue(stop.wait(for: \.label, toEqual: "正在停止生成…", timeout: 4))
        XCTAssertFalse(stop.isEnabled)
        XCTAssertTrue(app.staticTexts["未提交片段"].exists)
    }

    func testDiscardRemovesOnlyTheUncommittedSegment() {
        let app = launchTurn("discard")
        XCTAssertTrue(app.staticTexts["未提交片段"].waitForNonExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["本轮新回复"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["已提交片段"].exists)
        XCTAssertTrue(app.buttons["chat.composer.stopGeneration"].exists)
    }

    func testCancelledTerminalAndLateConflictDoNotStopSuccessor() {
        let cancelled = launchTurn("cancelled")
        XCTAssertTrue(cancelled.buttons["chat.composer.stopGeneration"].waitForNonExistence(timeout: 4))
        XCTAssertFalse(cancelled.staticTexts["未提交片段"].exists)
        XCTAssertTrue(cancelled.staticTexts["已提交片段"].exists)
        cancelled.terminate()
        let app = launchTurn("successor")
        XCTAssertTrue(app.staticTexts["后续回复"].waitForExistence(timeout: 4))
        let stop = app.buttons["chat.composer.stopGeneration"]
        XCTAssertTrue(stop.isEnabled)
        XCTAssertEqual(stop.label, "停止生成")
    }

    func testExpiredStopDoesNotClaimCancellation() {
        let app = launchTurn("expired")
        let stop = app.buttons["chat.composer.stopGeneration"]
        XCTAssertTrue(stop.wait(for: \.label, toEqual: "等待本轮结束…", timeout: 4))
        XCTAssertFalse(stop.isEnabled)
        XCTAssertTrue(app.staticTexts["未提交片段"].exists)
    }

    func test04_FixedHeightStewardStatusCardFrontAndBack() {
        let app = launchAuditApp(extraArgs: ["--ui-audit-tab", "sunny", "--ui-audit-open-status", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(app.buttons["steward.status.flipToDetails"].waitForExistence(timeout: 8))
        capture("08-steward-status-card-front")
        app.buttons["steward.status.flipToDetails"].tap()
        XCTAssertTrue(app.buttons["steward.status.flipToOverview"].waitForExistence(timeout: 6))
        capture("09-steward-status-card-back")
    }

    func test05_MinimalistSettingsAndT3UsageSheet() {
        let appDark = launchAuditApp(extraArgs: ["--ui-audit-open-settings", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appDark.switches["settings.toggle.marqueeSunnyThinking"].waitForExistence(timeout: 8))
        XCTAssertFalse(appDark.staticTexts["Utility Model (10/10)"].exists, "Utility Model form must be removed in V3")
        capture("10-settings-minimal-dark")
        appDark.terminate()

        let appLight = launchAuditApp(extraArgs: ["--ui-audit-open-settings", "--ui-audit-appearance", "light"])
        XCTAssertTrue(appLight.switches["settings.toggle.marqueeSunnyThinking"].waitForExistence(timeout: 8))
        capture("11-settings-minimal-light")
        appLight.terminate()

        let appUsage = launchAuditApp(extraArgs: ["--ui-audit-tab", "usage", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appUsage.otherElements["usage.particle.hero"].waitForExistence(timeout: 8))
        capture("12-usage-t3-sheet-dark")
        appUsage.terminate()

        let appModelPicker = launchAuditApp(extraArgs: ["--ui-audit-open-models", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appModelPicker.navigationBars["切换模型"].waitForExistence(timeout: 8))
        capture("15-model-picker-sheet-dark")
    }

    func test07_ReviewedMemoryAndArtifactActions() {
        let files = launchAuditApp(extraArgs: ["--ui-audit-tab", "workspace"])
        XCTAssertTrue(files.staticTexts["ac402cab1111eddf"].waitForExistence(timeout: 8))
        for label in ["预览", "下载", "按授权取件", "撤销授权"] { XCTAssertTrue(files.buttons[label].exists) }
        files.buttons["撤销授权"].tap()
        XCTAssertTrue(files.buttons["确认"].waitForExistence(timeout: 4))
        capture("16-artifact-revoke-confirmation")
        files.terminate()
        let settings = launchAuditApp(extraArgs: ["--ui-audit-open-settings"])
        let row = settings.buttons["settings.row.memory"]
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        if !row.isHittable { settings.swipeUp() }
        row.tap()
        XCTAssertTrue(settings.switches["memory.toggle"].waitForExistence(timeout: 8))
        XCTAssertTrue(settings.buttons["允许写入"].exists)
        capture("17-memory-review")
    }

    func test08_ThreadGoalControls() {
        let app = launchAuditApp(extraArgs: ["--ui-audit-open-settings"])
        let row = app.buttons["settings.row.goal"]
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        if !row.isHittable { app.swipeUp() }
        row.tap()
        XCTAssertTrue(app.buttons["暂停目标"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["独立核验中"].exists)
        XCTAssertTrue(app.staticTexts["未归类 40 Token · 已计入总量"].exists)
        capture("18-thread-goal")
    }

    func test09_SessionControls() {
        let app = launchAuditApp(extraArgs: ["--ui-audit-open-settings"])
        let row = app.buttons["settings.row.controls"]
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        if !row.isHittable { app.swipeUp() }
        row.tap()
        XCTAssertTrue(app.switches["controls.plan"].waitForExistence(timeout: 8))
        capture("19-session-controls")
    }

    func test06_WorkspaceAndRemoteDesktop() {
        let appWs = launchAuditApp(extraArgs: ["--ui-audit-tab", "workspace", "--ui-audit-appearance", "dark"])
        XCTAssertTrue(appWs.navigationBars["空间"].waitForExistence(timeout: 8))
        capture("13-workspace-dark")
        appWs.terminate()

        let appDesk = launchAuditApp(extraArgs: ["--ui-audit-tab", "desktop", "--ui-audit-appearance", "dark"])
        Thread.sleep(forTimeInterval: 0.7)
        capture("14-remote-desktop-dark")
    }
}
