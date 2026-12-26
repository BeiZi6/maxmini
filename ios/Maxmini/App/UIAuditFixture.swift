import SwiftUI
import UIKit

/// Deterministic V3 UI audit fixture activated STRICTLY by `--ui-audit-fixture` launch argument.
/// Normal production app launches NEVER execute this code path (100% zero presets).
@MainActor
enum UIAuditFixture {
    static func apply(to store: AppStore, arguments: [String]) {
        store.isUIAuditFixtureMode = true
        store.routeKind = .lanDirect
        store.hostDisplayName = "MSI"
        store.lanHostInput = "http://192.168.1.24:18788"
        store.savedVerifiedLanHostURL = "http://192.168.1.24:18788"
        store.hostVersion = "0.3.0"
        store.hostProtocolVersion = 2
        store.hostMinClientProtocolVersion = 1
        store.compatibilityStatus = .compatible(hostVersion: "0.3.0")
        store.hostCapabilities = [
            "bunny.workbench.v2",
            "magpie.bridge.v1",
            "usage.ledger.v1",
            "decision.effort.auto.v1",
            "attachments.multimodal.v1",
            "screen.h265.epoch",
        ]
        store.activeModels = ["agy-cli/gemini-4-neon"]
        store.fallbackChannels = ["wechat_fallback"]
        store.personaActivity = .idle
        store.hasCompletedOnboarding = true
        store.conversationTitle = "Sunny V3 架构与实机打磨"
        store.selectedEffort = .auto

        store.runtimeConfig = RuntimeConfigViewDTO(
            mode: "live",
            provider: "local-proxy",
            model: "agy-cli/gemini-4-neon",
            baseUrl: "http://127.0.0.1:3425/v1",
            effort: "auto",
            ready: true,
            missingReason: nil,
            effortCapability: ModelEffortCapabilityDTO(
                kind: "multi_tier",
                supportedEfforts: ["off", "minimal", "low", "medium", "high"],
                supportsEffortControl: true,
                defaultEffort: "auto"
            )
        )
        store.decisionConfig = DecisionModelConfigDTO(
            enabled: true,
            provider: "local-proxy",
            model: "opencode-zen-free/deepseek-v4.1-flash-free",
            baseUrl: "http://127.0.0.1:3425/v1",
            timeoutMs: 650
        )
        store.magpieStatus = MagpieBridgeStatusDTO(
            detected: true,
            online: true,
            configDirFound: true,
            endpoint: "http://127.0.0.1:3425",
            version: "0.1.7612",
            hostName: "MSI",
            routedPrimaryModel: "agy-cli/gemini-4-neon",
            routedUtilityModel: "opencode-zen-free/deepseek-v4.1-flash-free",
            routedDecisionModel: "opencode-zen-free/deepseek-v4.1-flash-free",
            mcpSearchReady: true,
            modelCount: 14,
            checkedAtMs: Int64(Date().timeIntervalSince1970 * 1000),
            error: nil
        )
        store.usageSummary = UsageSummaryDTO(
            sessionContext: SessionContextFillDTO(
                sessionId: "mvs_sunny_root",
                usedTokens: 42_850,
                limitTokens: 272_000,
                fillPercent: 15.8
            ),
            quotaPools: [
                QuotaPoolSummaryDTO(
                    id: "pool-ultra",
                    provider: "agy-cli",
                    label: "Google AI Ultra · Claude & GPT",
                    plan: "Ultra",
                    balance: nil,
                    remainingPercent: 60.9,
                    usedPercent: 39.1,
                    resetsAt: nil,
                    resetInSeconds: 4 * 86_400 + 13 * 3_600
                ),
                QuotaPoolSummaryDTO(
                    id: "pool-gemini",
                    provider: "gemini-app",
                    label: "Gemini App · Ultra Neon",
                    plan: "Ultra",
                    balance: nil,
                    remainingPercent: 84.5,
                    usedPercent: 15.5,
                    resetsAt: nil,
                    resetInSeconds: 86_400 + 9 * 3_600
                ),
            ],
            windows: .init(
                today: UsageWindowAggregateDTO(inputTokens: 128_400, outputTokens: 24_600, cacheReadTokens: 89_200, cacheWriteTokens: 4_800, totalTokens: 153_000, estimatedCostUsd: 0.42, turns: 19),
                week: UsageWindowAggregateDTO(inputTokens: 840_200, outputTokens: 162_500, cacheReadTokens: 610_000, cacheWriteTokens: 32_100, totalTokens: 1_002_700, estimatedCostUsd: 2.86, turns: 112),
                days30: UsageWindowAggregateDTO(inputTokens: 3_420_000, outputTokens: 685_000, cacheReadTokens: 2_480_000, cacheWriteTokens: 114_000, totalTokens: 4_105_000, estimatedCostUsd: 11.40, turns: 428)
            ),
            byModel: [
                UsageModelBreakdownDTO(model: "agy-cli/gemini-4-neon", provider: "local-proxy", totalTokens: 118_500, estimatedCostUsd: 0.36, sharePercent: 77.4),
                UsageModelBreakdownDTO(model: "deepseek-v4.1-flash-free", provider: "local-proxy", totalTokens: 34_500, estimatedCostUsd: 0.06, sharePercent: 22.6),
            ],
            updatedAtMs: Int64(Date().timeIntervalSince1970 * 1000)
        )

        store.workbench = fixtureWorkbench
        store.workingState = fixtureWorkingState
        store.artifacts = fixtureArtifacts
        store.messages = fixtureMessages
        store.hostFiles = [
            HostFileEntryDTO(name: "packages", kind: "dir"),
            HostFileEntryDTO(name: "ios", kind: "dir"),
            HostFileEntryDTO(name: "apps", kind: "dir"),
            HostFileEntryDTO(name: "protocol", kind: "dir"),
            HostFileEntryDTO(name: "README.md", kind: "file"),
        ]

        if let link = MaxminiPairingLink.parse("maxmini://connect?u=https%3A%2F%2Frelay.maxmini.example&id=msi-win11&k=fixturekey123456&lan=http%3A%2F%2F192.168.1.24%3A18788") {
            store.pairingLink = link
        }

        if let val = argValue(after: "--ui-audit-marquee-thinking", in: arguments) {
            store.marqueeOnSunnyThinking = (val != "off")
        }
        if let val = argValue(after: "--ui-audit-marquee-voice", in: arguments) {
            store.marqueeOnVoiceListening = (val != "off")
        }
        if let mode = argValue(after: "--ui-audit-appearance", in: arguments) {
            switch mode.lowercased() {
            case "light": store.appearanceMode = .light
            case "system": store.appearanceMode = .system
            default: store.appearanceMode = .dark
            }
        }
        if let tab = argValue(after: "--ui-audit-tab", in: arguments) {
            switch tab.lowercased() {
            case "workbench": store.selectedTab = .workbench
            case "sunny", "chat": store.selectedTab = .sunny
            case "workspace": store.selectedTab = .workspace
            case "desktop": store.selectedTab = .desktop
            default: break
            }
        }
        if let act = argValue(after: "--ui-audit-activity", in: arguments) {
            switch act.lowercased() {
            case "thinking":
                store.personaActivity = .thinking
                if !store.messages.isEmpty {
                    store.messages[store.messages.count - 1].isStreaming = true
                }
            case "listening":
                store.personaActivity = .listening
            default:
                store.personaActivity = .idle
            }
        }
        if arguments.contains("--ui-audit-unpaired") {
            store.auditShowUnpairedOnboarding = true
            store.pairingLink = nil
            store.savedVerifiedLanHostURL = ""
            store.routeKind = .disconnected
            store.hasCompletedOnboarding = false
        }
        if arguments.contains("--ui-audit-open-settings") {
            store.showSettingsSheet = true
        }
        if arguments.contains("--ui-audit-open-pairing") {
            store.showPairingSheet = true
        }
        if arguments.contains("--ui-audit-open-status") {
            store.showStewardStatusCard = true
        }
        if arguments.contains("--ui-audit-open-usage") {
            store.showUsageSheet = true
        }
        if arguments.contains("--ui-audit-attachments") {
            store.auditShowPendingAttachments = true
        }
        if arguments.contains("--ui-audit-open-voice") {
            store.selectedTab = .sunny
            store.auditOpenVoiceCapsule = true
        }
    }

    private static func argValue(after flag: String, in arguments: [String]) -> String? {
        guard let idx = arguments.firstIndex(of: flag), idx + 1 < arguments.count else { return nil }
        return arguments[idx + 1]
    }

    private static let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

    private static let fixtureWorkbench = WorkbenchSnapshotDTO(
        cursorSeq: 48,
        generatedAtMs: nowMs,
        inProgressSpaces: [
            SpaceWorkbenchCardDTO(
                spaceId: "sp-sunny-v3",
                name: "Sunny V3 全栈升级与原生生态",
                goal: "完成灰度头像、星盘配对、极简设置、Apple 翻译、P0 根治与灵动岛 2-App-ID 打包",
                uiColor: "#D8B98E",
                latestProgress: "已完成宿主机 Magpie 自动桥接、T3 额度账本、Decision Auto 判档与双端附件上传",
                suggestedNextSteps: "核验 iOS 26 模拟器全页截图；验证 SideStore 2-App-ID 重签",
                totalTaskCount: 3,
                runningCount: 1,
                awaitingCount: 0,
                endedCount: 2,
                activeTasks: [
                    ActiveTaskNodeDTO(
                        sessionId: "assign-ios-v3",
                        spaceId: "sp-sunny-v3",
                        title: "iOS 26 模拟器真机审图与灵动岛核验",
                        state: .running,
                        model: "gemini-4-neon",
                        verdict: nil,
                        latestArtifact: "Sunny-v3-polished.ipa",
                        updatedAtMs: nowMs - 120_000
                    ),
                ],
                lastActivityAtMs: nowMs - 120_000
            ),
            SpaceWorkbenchCardDTO(
                spaceId: "sp-remote-desktop",
                name: "低延迟远程桌面与安全锁",
                goal: "维持 H.265 远控流低延迟并支持 Face ID 保护",
                uiColor: "#7BA791",
                latestProgress: "局域网直连已就绪，支持触控板、IME 与隐私幕布",
                suggestedNextSteps: "开启面容锁保护远程桌面",
                totalTaskCount: 2,
                runningCount: 0,
                awaitingCount: 0,
                endedCount: 2,
                activeTasks: [],
                lastActivityAtMs: nowMs - 3_600_000
            ),
        ],
        inactiveSpaces: [
            SpaceCompactItemDTO(
                spaceId: "sp-relay",
                name: "直通中继与设备白名单",
                uiColor: nil,
                latestProgress: "已完成双层校验与在线吊销",
                totalTaskCount: 4,
                endedCount: 4,
                lastActivityAtMs: nowMs - 172_800_000
            ),
        ]
    )

    private static let fixtureWorkingState: [WorkingStateItemDTO] = [
        WorkingStateItemDTO(id: "ws-1", kind: "constraint", content: "SideStore 严格控制在 2 个 App ID 内，零 aps-environment 等付费证书特权", status: "active"),
        WorkingStateItemDTO(id: "ws-2", kind: "preference", content: "跑马灯静止态 100% 隐藏，仅在点击交互瞬间从手指位置起波渲染", status: "active"),
        WorkingStateItemDTO(id: "ws-3", kind: "decision", content: "翻译默认使用 Apple 原生端侧 Translation 框架（含思维链翻译）", status: "active"),
    ]

    private static let fixtureArtifacts: [ArtifactRecordDTO] = [
        ArtifactRecordDTO(
            id: "art-1",
            spaceId: "sp-sunny-v3",
            sessionId: "mvs_sunny_root",
            turnId: "turn-v3",
            name: "V3_ICON_PAIRING_SETTINGS_SPEC.md",
            path: "docs/V3_ICON_PAIRING_SETTINGS_SPEC.md",
            role: "deliverable",
            mimeType: "text/markdown",
            size: 54_200,
            deliveredAtMs: nowMs - 600_000
        ),
        ArtifactRecordDTO(
            id: "art-2",
            spaceId: "sp-sunny-v3",
            sessionId: "mvs_sunny_root",
            turnId: "turn-v3",
            name: "Sunny-v3-polished.ipa",
            path: "dist-ipa/Sunny-v3-polished.ipa",
            role: "deliverable",
            mimeType: "application/octet-stream",
            size: 6_420_000,
            deliveredAtMs: nowMs - 180_000
        ),
    ]

    private static let fixtureMessages: [ChatMessageItem] = [
        ChatMessageItem(
            id: "audit-u1",
            role: "user",
            stewardName: "你",
            markdown: "请帮我核查本机 Magpie 路由是否自动连通，并验证图片和日志附件的多模态读取。",
            isStreaming: false,
            thinkingSummary: nil,
            toolGroupLabel: nil,
            translatedMarkdown: nil,
            attachments: [
                MessageAttachmentDTO(attachmentId: "att-1", name: "pairing-preview.png", mimeType: "image/png", sizeBytes: 184_320, isImage: true),
                MessageAttachmentDTO(attachmentId: "att-2", name: "host-startup.log", mimeType: "text/plain", sizeBytes: 12_840, isImage: false),
            ],
            suggestions: [],
            createdAtMs: nowMs - 240_000
        ),
        ChatMessageItem(
            id: "audit-a1",
            turnId: "turn-audit-1",
            role: "assistant",
            stewardName: "Sunny",
            markdown: "已自动完成只读探测并接入本机 **Magpie v0.1.7612**（`127.0.0.1:3425`），多模态附件链路工作正常：\n\n| 模块 | 当前绑定 | 状态 |\n| --- | --- | --- |\n| 主推理模型 | `agy-cli/gemini-4-neon` | 已就绪 · Auto |\n| 辅助 / 决策模型 | `deepseek-v4.1-flash-free` | 在线低延迟 |\n| 端侧翻译 | Apple Native `Translation` | 正文 + 思维链 |\n\n```swift\ninputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in\n    request.append(buffer)\n}\n```",
            isStreaming: false,
            thinkingSummary: nil,
            thinkingText: "1. Read local Magpie gateway metadata on port 3425 without accessing credential files.\n2. Verified multimodal image payload and crash log preview passed into LiveBunnyHarnessRuntime.\n3. Selected high effort tier because task involves cross-module diagnostics.",
            translatedThinking: "1. 只读读取 3425 端口本机 Magpie 网关元数据，未触碰任何凭证文件。\n2. 已确认多模态图片块与日志摘要均真实传入 LiveBunnyHarnessRuntime。\n3. 因涉及跨模块排查，Decision 模型已自动判档为「高」。",
            isTranslatingThinking: false,
            effortMode: "auto",
            effortResolved: "high",
            effortReason: "智能判档 · 跨模块路由与附件核验",
            effortLatencyMs: 184,
            toolGroupLabel: "探测 Magpie 与读取附件",
            translatedMarkdown: nil,
            attachments: [],
            suggestions: ["查看当前额度池", "展开灵动岛实时状态"],
            createdAtMs: nowMs - 210_000
        ),
    ]
}
