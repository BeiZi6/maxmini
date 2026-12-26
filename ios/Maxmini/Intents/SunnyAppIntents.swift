import AppIntents
import SwiftUI

/// Sends a prompt directly to Sunny from Shortcuts / Share Sheet / Siri.
struct AskSunnyIntent: AppIntent {
    static let title: LocalizedStringResource = "向 Sunny 交办任务"
    static let description = IntentDescription("发送一条指令给电脑端 Sunny 立即开始处理。")
    static let openAppWhenRun: Bool = true

    @Parameter(title: "指令内容")
    var prompt: String

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .result(dialog: "请告诉 Sunny 需要处理的指令内容。")
        }
        NotificationCenter.default.post(name: .sunnyAskPromptRequested, object: trimmed)
        return .result(dialog: "已将指令交给 Sunny：\(String(trimmed.prefix(40)))")
    }
}

/// Reads current Sunny workbench progress & quota summary silently in Siri / Shortcuts.
struct CheckSunnyProgressIntent: AppIntent {
    static let title: LocalizedStringResource = "查看 Sunny 当前进度"
    static let description = IntentDescription("无需打开应用，快速查看 Sunny 当前推进事项与剩余额度。")
    static let openAppWhenRun: Bool = false

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
        let snap = SharedWidgetStore.load()
        let dialogText: String
        if snap.runningTaskCount > 0 {
            dialogText = "Sunny 正在推进「\(snap.topItemName)」，共 \(snap.runningTaskCount) 个活跃任务：\(snap.latestSummary)"
        } else if snap.isConnected {
            dialogText = "Sunny 已在线待命，最近事项：\(snap.topItemName)。"
        } else {
            dialogText = "打开 Sunny 连接宿主机后即可查看实时进展。"
        }
        return .result(
            dialog: IntentDialog(stringLiteral: dialogText),
            view: SunnyProgressSnippetView(snapshot: snap)
        )
    }
}

private struct SunnyProgressSnippetView: View {
    let snapshot: SunnyWidgetSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image("SunnyControlIcon")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 18, height: 18)
                Text(snapshot.topItemName)
                    .font(.headline)
                Spacer()
                if let rem = snapshot.quotaRemainingPercent {
                    Text(String(format: "余 %.0f%%", rem))
                        .font(.caption.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
            }
            Text(snapshot.latestSummary)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(3)
        }
        .padding(14)
    }
}

/// Zero-config Chinese App Shortcuts registered automatically in iOS Settings -> Action Button, Shortcuts, and Siri.
struct SunnyShortcutsProvider: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: QuickVoiceSunnyIntent(),
            phrases: [
                "用 \(.applicationName) 语音交办",
                "呼叫 \(.applicationName)",
                "对 \(.applicationName) 说话",
            ],
            shortTitle: "语音呼叫 Sunny",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: AskSunnyIntent(),
            phrases: [
                "让 \(.applicationName) 帮我处理任务",
                "向 \(.applicationName) 交办任务",
            ],
            shortTitle: "向 Sunny 交办任务",
            systemImageName: "sparkles"
        )
        AppShortcut(
            intent: OpenRemoteDesktopIntent(),
            phrases: [
                "打开 \(.applicationName) 远程桌面",
                "用 \(.applicationName) 连接电脑桌面",
            ],
            shortTitle: "打开远程桌面",
            systemImageName: "macwindow"
        )
        AppShortcut(
            intent: CheckSunnyProgressIntent(),
            phrases: [
                "查看 \(.applicationName) 当前进度",
                "\(.applicationName) 干完活了吗",
            ],
            shortTitle: "查看 Sunny 进度",
            systemImageName: "checklist"
        )
    }
}
