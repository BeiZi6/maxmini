import AppIntents
import Foundation

/// Opens Sunny directly into the Chat tab with the B-version dot-wave voice capsule active.
/// Available in Control Center, Lock Screen corner controls, Action Button, Shortcuts, and Siri.
struct QuickVoiceSunnyIntent: AppIntent {
    static let title: LocalizedStringResource = "语音呼叫 Sunny"
    static let description = IntentDescription("打开 Sunny 并立即开启点阵声浪语音输入。")
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        SharedWidgetStore.recordPendingAction("voice")
        NotificationCenter.default.post(name: .sunnyQuickActionRequested, object: "voice")
        return .result()
    }
}

/// Opens Sunny directly into the Remote Desktop tab.
struct OpenRemoteDesktopIntent: AppIntent {
    static let title: LocalizedStringResource = "打开 Sunny 远程桌面"
    static let description = IntentDescription("直达 Sunny 电脑远程桌面控制界面。")
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        SharedWidgetStore.recordPendingAction("desktop")
        NotificationCenter.default.post(name: .sunnyQuickActionRequested, object: "desktop")
        return .result()
    }
}

extension Notification.Name {
    static let sunnyQuickActionRequested = Notification.Name("app.maxmini.sunnyQuickActionRequested")
    static let sunnyAskPromptRequested = Notification.Name("app.maxmini.sunnyAskPromptRequested")
}
