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
        store.magpieStatus = fixtureMagpieStatus
        store.usageSummary = fixtureUsageSummary
        store.usageDashboard = fixtureUsageDashboard
        store.modelCatalog = fixtureModelCatalog
        store.selectedModelRef = "group/bunny-astra-auto"

        store.workbench = fixtureWorkbench
        store.workingState = fixtureWorkingState
        store.artifacts = fixtureArtifacts
        if !store.artifacts.isEmpty {
            store.artifacts[0].version = "ac402cab1111eddf"
            store.artifacts[0].revision = 1
            store.artifacts[0].grantState = "active"
            store.artifacts[0].grants = [SunnyArtifactGrant(id: "audit-grant", expiresAtMs: nowMs + 3_600_000)]
        }
        if store.artifacts.count > 1 {
            store.artifacts[1].version = "34197c8613a436cb"
            store.artifacts[1].superseded = true
            store.artifacts[1].revoked = true
        }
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
            case "usage": store.selectedTab = .usage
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
        if let scenario = argValue(after: "--ui-audit-stop", in: arguments) {
            store.mainSessionId = "audit-session"
            store.messages = [turnMessage("已提交片段", streaming: false)]
            if scenario == "queued" {
                store.messages.append(ChatMessageItem(id: "queued", turnId: "queued", role: "user", stewardName: "你",
                    markdown: "排队消息", isStreaming: false, thinkingSummary: nil, toolGroupLabel: nil,
                    translatedMarkdown: nil, suggestions: [], createdAtMs: nowMs))
            } else {
                store.messages.append(turnMessage("未提交片段", streaming: true))
                Task { await store.auditTurnEvent("bunny.turn.started", session: "audit-session", turn: "owner") }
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
            store.selectedTab = .usage
        }
        if arguments.contains("--ui-audit-open-models") {
            store.selectedTab = .sunny
            store.showModelPickerSheet = true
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
                        assignerSessionId: "mvs_sunny_root",
                        title: "iOS 26 模拟器真机审图与灵动岛核验",
                        state: "running",
                        orbState: .working,
                        model: "gemini-4-neon",
                        workspaceDir: nil,
                        latestDeliverableName: "Sunny-v3-polished.ipa",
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
        ],
        asOfSeq: 48
    )

    private static let fixtureWorkingState: [WorkingStateItemDTO] = [
        WorkingStateItemDTO(id: "ws-1", kind: "constraint", content: "SideStore 严格控制在 2 个 App ID 内，零 aps-environment 等付费证书特权", status: "active", createdAtMs: nowMs, updatedAtMs: nowMs),
        WorkingStateItemDTO(id: "ws-2", kind: "preference", content: "跑马灯静止态 100% 隐藏，仅在点击交互瞬间从手指位置起波渲染", status: "active", createdAtMs: nowMs, updatedAtMs: nowMs),
        WorkingStateItemDTO(id: "ws-3", kind: "decision", content: "翻译默认使用 Apple 原生端侧 Translation 框架（含思维链翻译）", status: "active", createdAtMs: nowMs, updatedAtMs: nowMs),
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

    private static func turnMessage(_ title: String, streaming: Bool) -> ChatMessageItem {
        ChatMessageItem(id: title, turnId: "owner", role: "assistant", stewardName: "Sunny",
                        markdown: "测试回复", isStreaming: streaming, thinkingSummary: nil,
                        toolGroupLabel: title, translatedMarkdown: nil, suggestions: [], createdAtMs: nowMs)
    }

    static func requestStop(_ turn: ChatTurn, in store: AppStore) async throws {
        guard store.isUIAuditFixtureMode, turn.sessionId == "audit-session", turn.turnId == "owner" else {
            throw MaxminiClientError.notConnected
        }
        switch argValue(after: "--ui-audit-stop", in: ProcessInfo.processInfo.arguments) {
        case "expired":
            throw MaxminiClientError.invalidResponse(409, "本轮已结束")
        case "discard":
            await store.auditTurnEvent("bunny.assistant.response_discarded", session: turn.sessionId, turn: turn.turnId)
            store.messages.append(turnMessage("本轮新回复", streaming: true))
        case "cancelled", "successor":
            await store.auditTurnEvent("bunny.turn.ended", session: turn.sessionId, turn: turn.turnId, status: "cancelled")
            if ProcessInfo.processInfo.arguments.contains("successor") {
                await store.auditTurnEvent("bunny.turn.started", session: turn.sessionId, turn: "successor")
                var next = turnMessage("后续回复", streaming: true)
                next.turnId = "successor"
                store.messages.append(next)
                await store.auditTurnEvent("bunny.turn.ended", session: turn.sessionId, turn: turn.turnId, status: "cancelled")
                await store.auditTurnEvent("bunny.assistant.response_discarded", session: "other", turn: "successor")
                throw MaxminiClientError.invalidResponse(409, "旧请求已过期")
            }
        default:
            await store.auditTurnEvent("bunny.assistant.response_discarded", session: "other", turn: turn.turnId)
            await store.auditTurnEvent("bunny.turn.ended", session: turn.sessionId, turn: "other", status: "cancelled")
        }
    }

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

    private static let fixtureMagpieStatus = MagpieBridgeStatusDTO(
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
    private static let fixtureUsageSummary = UsageSummaryDTO(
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

    private static let fixtureModelCatalog: ModelCatalogSnapshotDTO = ModelCatalogSnapshotDTO(
        magpieStatus: fixtureMagpieStatus,
        providers: [
            ModelProviderDTO(id: "magpie-local", name: "本机 Magpie 网关", preset: "magpie-local", protocolKind: "openai-chat", baseUrl: "http://127.0.0.1:3425/v1", authMode: "magpie-bridge", credentialConfigured: true, maskedTail: nil, enabled: true, builtin: true, pickedFromCount: 29, enabledModels: ["group/bunny-astra-auto", "agy-cli/gemini-4-neon", "claude/claude-opus-5.5"], lastLatencyMs: 42),
            ModelProviderDTO(id: "xyu-relay", name: "XYU Responses 中继", preset: "openai-responses", protocolKind: "openai-responses", baseUrl: "https://relay.example.com/v1", authMode: "os-vault", credentialConfigured: true, maskedTail: "••••8f2a", enabled: true, builtin: false, pickedFromCount: 12, enabledModels: ["gpt-6.3-astra"], lastLatencyMs: 138),
        ],
        models: [
            ModelCatalogEntryDTO(ref: "group/bunny-astra-auto", providerId: "magpie-local", providerName: "智能路由组", subProvider: "group", modelId: "group/bunny-astra-auto", displayName: "bunny-astra-auto", isGroup: true, enabled: true, protocolKind: "openai-responses", contextWindow: 922_000, maxOutputTokens: 128_000, modalities: ["text", "image", "pdf"], reasoning: true, supportedEfforts: ["low", "medium", "high", "xhigh"], quotaRemainingPercent: 92.0, latencyMs: 42),
            ModelCatalogEntryDTO(ref: "agy-cli/gemini-4-neon", providerId: "magpie-local", providerName: "本机 Magpie · agy-cli", subProvider: "agy-cli", modelId: "agy-cli/gemini-4-neon", displayName: "Gemini 4 Neon", isGroup: false, enabled: true, protocolKind: "openai-chat", contextWindow: 1_000_000, maxOutputTokens: 65_536, modalities: ["text", "image", "pdf"], reasoning: true, supportedEfforts: ["low", "medium", "high", "xhigh"], quotaRemainingPercent: 84.0, latencyMs: 42),
            ModelCatalogEntryDTO(ref: "claude/claude-opus-5.5", providerId: "magpie-local", providerName: "本机 Magpie · claude", subProvider: "claude", modelId: "claude/claude-opus-5.5", displayName: "Claude Opus 5.5", isGroup: false, enabled: true, protocolKind: "anthropic-messages", contextWindow: 1_000_000, maxOutputTokens: 32_000, modalities: ["text", "image"], reasoning: true, supportedEfforts: ["low", "medium", "high"], quotaRemainingPercent: 71.0, latencyMs: 56),
            ModelCatalogEntryDTO(ref: "gemini-app/gemini-flash-lite", providerId: "magpie-local", providerName: "本机 Magpie · gemini-app", subProvider: "gemini-app", modelId: "gemini-app/gemini-flash-lite", displayName: "Gemini Flash Lite", isGroup: false, enabled: true, protocolKind: "openai-chat", contextWindow: 128_000, maxOutputTokens: 16_384, modalities: ["text"], reasoning: false, supportedEfforts: [], quotaRemainingPercent: 96.0, latencyMs: 18),
        ],
        groups: [
            ModelRoutingGroupDTO(id: "bunny-astra-auto", ref: "group/bunny-astra-auto", name: "Bunny Astra 智能路由", source: "magpie", members: ["codex/gpt-6.3-astra", "xyu/gpt-6.3-astra"], routing: "order", sinkOnRateLimit: true, defaultEffort: "auto"),
        ],
        roleBindings: RoleModelBindingsDTO(primary: "group/bunny-astra-auto", subtask: "agy-cli/gemini-4-neon", utility: "gemini-app/gemini-flash-lite", decision: "gemini-app/gemini-flash-lite", defaultEffort: "auto"),
        quotaPools: fixtureUsageSummary.quotaPools,
        updatedAtMs: nowMs
    )

    private static let fixtureUsageDashboard: FullUsageDashboardDTO = FullUsageDashboardDTO(
        sessionContext: fixtureUsageSummary.sessionContext,
        quotaPools: fixtureUsageSummary.quotaPools,
        windows: .init(
            today: ExtendedUsageWindowDTO(inputTokens: 284_000, outputTokens: 118_000, cacheReadTokens: 1_010_000, cacheWriteTokens: 0, totalTokens: 1_473_600, estimatedCostUsd: 0.42, turns: 42, reasoningTokens: 61_600, decisionTokens: 6_400, cacheHitRatePercent: 68.4),
            week: ExtendedUsageWindowDTO(inputTokens: 1_480_000, outputTokens: 540_000, cacheReadTokens: 5_610_000, cacheWriteTokens: 0, totalTokens: 7_850_000, estimatedCostUsd: 2.18, turns: 196, reasoningTokens: 268_000, decisionTokens: 24_200, cacheHitRatePercent: 70.6),
            days30: ExtendedUsageWindowDTO(inputTokens: 3_420_000, outputTokens: 1_180_000, cacheReadTokens: 13_270_000, cacheWriteTokens: 0, totalTokens: 18_640_000, estimatedCostUsd: 5.40, turns: 518, reasoningTokens: 714_000, decisionTokens: 56_800, cacheHitRatePercent: 71.2)
        ),
        byModel: fixtureUsageSummary.byModel,
        dailySeries: [
            UsageDailyPointDTO(dayKey: "12-18", inputTokens: 240_000, outputTokens: 110_000, cacheReadTokens: 780_000, reasoningTokens: 48_000, totalTokens: 1_178_000),
            UsageDailyPointDTO(dayKey: "12-19", inputTokens: 290_000, outputTokens: 132_000, cacheReadTokens: 910_000, reasoningTokens: 56_000, totalTokens: 1_388_000),
            UsageDailyPointDTO(dayKey: "12-20", inputTokens: 195_000, outputTokens: 92_000, cacheReadTokens: 640_000, reasoningTokens: 39_000, totalTokens: 966_000),
            UsageDailyPointDTO(dayKey: "12-21", inputTokens: 315_000, outputTokens: 148_000, cacheReadTokens: 980_000, reasoningTokens: 68_000, totalTokens: 1_511_000),
            UsageDailyPointDTO(dayKey: "12-22", inputTokens: 360_000, outputTokens: 168_000, cacheReadTokens: 1_120_000, reasoningTokens: 74_000, totalTokens: 1_722_000),
            UsageDailyPointDTO(dayKey: "12-23", inputTokens: 270_000, outputTokens: 124_000, cacheReadTokens: 880_000, reasoningTokens: 52_000, totalTokens: 1_326_000),
            UsageDailyPointDTO(dayKey: "12-24", inputTokens: 325_000, outputTokens: 150_000, cacheReadTokens: 1_040_000, reasoningTokens: 66_000, totalTokens: 1_581_000),
            UsageDailyPointDTO(dayKey: "12-25", inputTokens: 284_000, outputTokens: 118_000, cacheReadTokens: 1_010_000, reasoningTokens: 61_600, totalTokens: 1_473_600),
        ],
        byProvider: [
            UsageProviderBreakdownDTO(providerId: "magpie-local", providerName: "本机 Magpie 网关", totalTokens: 15_420_000, cacheHitRatePercent: 72.4, sharePercent: 82.7),
            UsageProviderBreakdownDTO(providerId: "xyu-relay", providerName: "XYU Responses 中继", totalTokens: 3_220_000, cacheHitRatePercent: 64.1, sharePercent: 17.3),
        ],
        bySource: [
            UsageSourceBreakdownDTO(sourceKind: "chat", label: "主对话 (Chat)", totalTokens: 11_930_000, turns: 312, sharePercent: 64.0),
            UsageSourceBreakdownDTO(sourceKind: "subtask", label: "子任务 (Subtask)", totalTokens: 4_470_000, turns: 118, sharePercent: 24.0),
            UsageSourceBreakdownDTO(sourceKind: "utility", label: "轻量工具 (Utility)", totalTokens: 2_180_000, turns: 74, sharePercent: 11.7),
            UsageSourceBreakdownDTO(sourceKind: "decision", label: "思考判档 (Decision)", totalTokens: 56_800, turns: 410, sharePercent: 0.3),
        ],
        updatedAtMs: nowMs
    )

}
