import Foundation
import Observation
import SwiftUI

enum AppTab: Hashable {
    case workbench
    case sunny
    case workspace
    case desktop
}

@MainActor
@Observable
final class AppStore {
    let client = MaxminiClient()

    var selectedTab: AppTab = .workbench
    var routeKind: MaxminiRouteKind = .disconnected
    var hostDisplayName: String = "Windows 11 Host"
    var pairingLink: MaxminiPairingLink?
    var lanHostInput: String = "http://127.0.0.1:18788"

    var mainSessionId: String = "bunny_main_session"
    var activeSpaceId: String? = nil
    var conversationTitle: String = "Sunny · Maxmini Workbench"
    var activeModels: [String] = ["gemini-4-neon", "gemini-4-carbon"]
    var fallbackChannels: [String] = ["wechat_fallback"]
    var personaActivity: PersonaActivityState = .idle

    var workbench: WorkbenchSnapshotDTO = AppStore.previewWorkbench
    var workingState: [WorkingStateItemDTO] = AppStore.previewWorkingState
    var pendingPermissions: [PendingPermissionDTO] = []
    var pendingQuestionnaires: [PendingQuestionnaireDTO] = []
    var artifacts: [ArtifactRecordDTO] = AppStore.previewArtifacts
    var hostFiles: [HostFileEntryDTO] = []
    var terminalSessions: [TerminalSessionDTO] = []
    var utilityConfig: UtilityModelConfigDTO = .defaultLocal

    var messages: [ChatMessageItem] = AppStore.previewMessages
    var liveTranslateEnabled: Bool = false
    var liveTranslateTargetLang: String = "zh-CN"

    var screenStatus: ScreenStatusDTO = ScreenStatusDTO(
        type: "status",
        epochId: 1,
        target: .init(kind: "display", appName: "Windows 11 Desktop", title: "Primary Display"),
        sourceSize: .init(w: 1920, h: 1080, scale: 1.0),
        secureDesktop: false,
        cursorHiddenInStream: true,
        codecs: ["video/H265", "video/H264", "image/jpeg"]
    )
    var showScreenPIP: Bool = false
    var lastInputAck: ScreenInputAckDTO?
    var lastErrorBanner: String?

    var showStewardStatusCard: Bool = false
    var showSettingsSheet: Bool = false
    var showPairingSheet: Bool = false
    var activeApprovalSheet: PendingPermissionDTO?
    var activeQuestionnaireSheet: PendingQuestionnaireDTO?

    private var cursorSeq: Int = 0
    private var eventsTask: Task<Void, Never>?

    init() {
        loadSavedConnection()
    }

    private func loadSavedConnection() {
        if let raw = UserDefaults.standard.string(forKey: "maxmini.lanHostURL"), !raw.isEmpty {
            lanHostInput = raw
        }
        if let rawLink = UserDefaults.standard.string(forKey: "maxmini.pairingLink"),
           let parsed = MaxminiPairingLink.parse(rawLink) {
            pairingLink = parsed
        }
    }

    func handleIncomingURL(_ url: URL) {
        if let parsed = MaxminiPairingLink.parse(url.absoluteString) {
            applyPairingLink(parsed, rawURI: url.absoluteString)
            showPairingSheet = true
        }
    }

    func applyPairingLink(_ link: MaxminiPairingLink, rawURI: String) {
        pairingLink = link
        if let lan = link.lanBaseURL?.absoluteString {
            lanHostInput = lan
            UserDefaults.standard.set(lan, forKey: "maxmini.lanHostURL")
        }
        UserDefaults.standard.set(rawURI, forKey: "maxmini.pairingLink")
        Task { await connectAndSync() }
    }

    func connectAndSync() async {
        personaActivity = .thinking
        UserDefaults.standard.set(lanHostInput, forKey: "maxmini.lanHostURL")
        let url = URL(string: lanHostInput.trimmingCharacters(in: .whitespacesAndNewlines))
        await client.configure(lanURL: url, pairing: pairingLink)
        let route = await client.probeAndConnect()
        routeKind = route

        guard route != .disconnected else {
            personaActivity = .idle
            return
        }

        do {
            let boot = try await client.bootstrap()
            mainSessionId = boot.mainSessionId
            activeModels = boot.activeModels
            workbench = boot.workbench
            pendingPermissions = boot.pendingPermissions
            pendingQuestionnaires = boot.pendingQuestionnaires
            cursorSeq = boot.cursorSeq
            if let util = boot.utilityModel {
                utilityConfig = util
            }
            if let routes = try? await client.hostRoutes() {
                fallbackChannels = routes.fallbackChannels
            }
            if let ws = try? await client.workingState() {
                workingState = ws
            }
            if let arts = try? await client.listArtifacts() {
                artifacts = arts
            }
            if let files = try? await client.listHostFiles() {
                hostFiles = files.entries
            }
            personaActivity = pendingPermissions.isEmpty && pendingQuestionnaires.isEmpty ? .idle : .awaiting
            startEventLoop()
        } catch {
            lastErrorBanner = error.localizedDescription
            personaActivity = .attention
        }
    }

    private func startEventLoop() {
        eventsTask?.cancel()
        eventsTask = Task { [weak self] in
            guard let self else { return }
            guard let ws = await self.client.openEventsWebSocket(afterSeq: self.cursorSeq) else { return }
            while !Task.isCancelled {
                do {
                    let msg = try await ws.receive()
                    let raw: Data
                    switch msg {
                    case .string(let s): raw = Data(s.utf8)
                    case .data(let d): raw = d
                    @unknown default: continue
                    }
                    await self.processEventFrame(raw)
                } catch {
                    break
                }
            }
            ws.cancel(with: .normalClosure, reason: nil)
        }
    }

    private func processEventFrame(_ data: Data) async {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else { return }
        if let seq = obj["seq"] as? Int {
            cursorSeq = max(cursorSeq, seq)
        }
        let payload = obj["payload"] as? [String: Any] ?? [:]

        switch type {
        case "bunny.thread.title_updated":
            if let t = payload["title"] as? String, !t.isEmpty {
                conversationTitle = t
            }
        case "bunny.message.committed":
            if let md = payload["markdown"] as? String {
                let id = "sunny_\(cursorSeq)"
                var item = ChatMessageItem(
                    id: id,
                    role: "assistant",
                    stewardName: "Sunny",
                    markdown: md,
                    isStreaming: true,
                    thinkingSummary: nil,
                    toolGroupLabel: nil,
                    translatedMarkdown: nil,
                    suggestions: [],
                    createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)
                )
                if utilityConfig.features.quickSuggestions,
                   let sug = try? await client.generateSuggestions(assistantMessage: md) {
                    item.suggestions = sug.suggestions
                }
                messages.append(item)
                personaActivity = .idle
            }
        case "bunny.workbench.space_updated", "bunny.workbench.task_updated":
            if let wb = try? await client.workbench() {
                workbench = wb
            }
        case "bunny.typing":
            let active = (payload["active"] as? Bool) ?? false
            personaActivity = active ? .thinking : .idle
        case "bunny.utility.config_updated":
            if let cfg = try? await client.getUtilityConfig() {
                utilityConfig = cfg
            }
        default:
            break
        }
    }

    func sendMessageToSunny(_ text: String, spaceId: String? = nil) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        let now = Int64(Date().timeIntervalSince1970 * 1000)
        messages.append(
            ChatMessageItem(
                id: "user_\(UUID().uuidString)",
                role: "user",
                stewardName: "You",
                markdown: trimmed,
                isStreaming: false,
                thinkingSummary: nil,
                toolGroupLabel: nil,
                translatedMarkdown: nil,
                suggestions: [],
                createdAtMs: now
            )
        )
        personaActivity = .thinking

        if routeKind == .disconnected {
            if messages.count <= 2 && utilityConfig.features.autoTitle {
                conversationTitle = String(trimmed.prefix(36))
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
            messages.append(
                ChatMessageItem(
                    id: "preview_\(UUID().uuidString)",
                    role: "assistant",
                    stewardName: "Sunny",
                    markdown: "Received in offline preview mode: **\(trimmed)**\n\nPair your Windows 11 maxmini-host via LAN or dual-relay (Settings -> Pairing) to execute live tasks directly on Sunny.",
                    isStreaming: true,
                    thinkingSummary: "Evaluated message intent and checked active transport routes.",
                    toolGroupLabel: "Checked local host route status",
                    translatedMarkdown: nil,
                    suggestions: ["Open Pairing Settings", "Configure Utility Model"],
                    createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)
                )
            )
            personaActivity = .idle
            return
        }

        do {
            let res = try await client.sendMessage(
                sessionId: mainSessionId,
                text: trimmed,
                spaceId: spaceId ?? activeSpaceId
            )
            if let suggested = res.suggestedTitle, !suggested.isEmpty {
                conversationTitle = suggested
            }
        } catch {
            lastErrorBanner = error.localizedDescription
            personaActivity = .attention
        }
    }

    func regenerateConversationTitle() async {
        guard utilityConfig.features.autoTitle else { return }
        let pairs = messages.prefix(6).map { (role: $0.role, content: $0.markdown) }
        guard !pairs.isEmpty else { return }
        if routeKind == .disconnected {
            conversationTitle = String(pairs.first(where: { $0.role == "user" })?.content.prefix(32) ?? "Sunny Session")
            return
        }
        do {
            let res = try await client.generateTitle(sessionId: mainSessionId, messages: pairs)
            conversationTitle = res.title
        } catch {
            lastErrorBanner = error.localizedDescription
        }
    }

    func translateMessage(at index: Int) async {
        guard messages.indices.contains(index), utilityConfig.features.liveTranslate else { return }
        let md = messages[index].markdown
        if routeKind == .disconnected {
            messages[index].translatedMarkdown = "[\(liveTranslateTargetLang) · offline] \(md)"
            return
        }
        do {
            let res = try await client.liveTranslate(blocks: [md], targetLanguage: liveTranslateTargetLang)
            messages[index].translatedMarkdown = res.translations.first ?? nil
        } catch {
            lastErrorBanner = error.localizedDescription
        }
    }

    func decidePermission(_ req: PendingPermissionDTO, decision: String) async {
        pendingPermissions.removeAll { $0.requestId == req.requestId }
        if routeKind != .disconnected {
            try? await client.replyPermission(requestId: req.requestId, decision: decision)
        }
        personaActivity = pendingPermissions.isEmpty && pendingQuestionnaires.isEmpty ? .idle : .awaiting
    }

    func submitQuestionnaire(_ q: PendingQuestionnaireDTO, answers: [QuestionnaireReplyAnswerDTO]) async {
        pendingQuestionnaires.removeAll { $0.requestId == q.requestId }
        if routeKind != .disconnected {
            try? await client.replyQuestionnaire(requestId: q.requestId, answers: answers)
        }
        personaActivity = pendingPermissions.isEmpty && pendingQuestionnaires.isEmpty ? .idle : .awaiting
    }

    static let previewWorkbench = WorkbenchSnapshotDTO(
        inProgressSpaces: [
            SpaceWorkbenchCardDTO(
                spaceId: "space_maxmini_ios",
                name: "Bunny 与远程桌面 iOS 应用",
                goal: "融合 MiniMax Code Harness、Sunny 管家、Alma 工具模型与低延迟远程桌面。",
                uiColor: "#38BDF8",
                latestProgress: "M2 推进中：工具模型全链路已落地，iOS 26 Liquid Glass 与工作台层级卡片就绪。",
                suggestedNextSteps: "核验 GitHub Actions macos-26 IPA 构建; 联调工具模型提示词优化",
                totalTaskCount: 5,
                runningCount: 2,
                awaitingCount: 0,
                endedCount: 3,
                activeTasks: [
                    ActiveTaskNodeDTO(
                        sessionId: "task_util_suite",
                        assignerSessionId: "bunny_main_session",
                        title: "Alma 工具模型全链路补齐",
                        state: "running",
                        orbState: .working,
                        model: "gemini-4-neon",
                        workspaceDir: "D:/Projects/maxmini",
                        latestDeliverableName: "ALMA_UTILITY_MODELS_INVENTORY.md",
                        updatedAtMs: Int64(Date().timeIntervalSince1970 * 1000)
                    ),
                    ActiveTaskNodeDTO(
                        sessionId: "task_ios_m2",
                        assignerSessionId: "bunny_main_session",
                        title: "iOS 26.0+ Maxmini 原生端与 SideStore CI",
                        state: "running",
                        orbState: .composing,
                        model: "gemini-4-neon",
                        workspaceDir: "D:/Projects/maxmini/ios",
                        latestDeliverableName: "Maxmini-SideStore.ipa",
                        updatedAtMs: Int64(Date().timeIntervalSince1970 * 1000) - 60_000
                    )
                ],
                lastActivityAtMs: Int64(Date().timeIntervalSince1970 * 1000)
            )
        ],
        inactiveSpaces: [
            SpaceCompactItemDTO(
                spaceId: "space_wechat_delay",
                name: "Sunny 微信消息延迟优化",
                uiColor: nil,
                latestProgress: "send_to_user 流式直推与 main_turn_ended 去重已并入底座。",
                totalTaskCount: 1,
                endedCount: 1,
                lastActivityAtMs: Int64(Date().timeIntervalSince1970 * 1000) - 180_000
            ),
            SpaceCompactItemDTO(
                spaceId: "space_relay_vps",
                name: "东京 VPS 与 Workers 双中继部署",
                uiColor: nil,
                latestProgress: "零知识双中继健康检查与 E2E 握手全部绿灯。",
                totalTaskCount: 2,
                endedCount: 2,
                lastActivityAtMs: Int64(Date().timeIntervalSince1970 * 1000) - 3_600_000
            )
        ],
        asOfSeq: 1
    )

    static let previewWorkingState: [WorkingStateItemDTO] = [
        WorkingStateItemDTO(
            id: "ws_1",
            kind: "constraint",
            content: "对用户自称 Sunny；iOS 端使用 Maxmini 品牌与银发蓝瞳主头像。",
            status: "active",
            createdAtMs: 0,
            updatedAtMs: 0
        ),
        WorkingStateItemDTO(
            id: "ws_2",
            kind: "constraint",
            content: "原生直连 Sunny 为主通道，同时保留微信并行备用通道。",
            status: "active",
            createdAtMs: 0,
            updatedAtMs: 0
        )
    ]

    static let previewArtifacts: [ArtifactRecordDTO] = [
        ArtifactRecordDTO(
            id: "art_1",
            spaceId: "space_maxmini_ios",
            sessionId: "task_util_suite",
            turnId: "turn_1",
            name: "ALMA_UTILITY_MODELS_INVENTORY.md",
            path: "docs/ALMA_UTILITY_MODELS_INVENTORY.md",
            role: "deliverable",
            mimeType: "text/markdown",
            size: 4820,
            deliveredAtMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
    ]

    static let previewMessages: [ChatMessageItem] = [
        ChatMessageItem(
            id: "welcome_sunny",
            role: "assistant",
            stewardName: "Sunny",
            markdown: "你好，我是 **Sunny**。你现在可以通过局域网或 __maxmini_e2e__ 双中继在 Maxmini 原生端直接操作我，无需依赖微信（微信作为并行备用通道随时待命）。\n\n输入框已接入 **Prompt 一键优化/生成**、**自动标题**、**语音听写润色** 与 **实时翻译** 等全套工具模型能力。",
            isStreaming: false,
            thinkingSummary: "Connected to Maxmini workbench context & utility model registry.",
            toolGroupLabel: "Synced 2 active tasks & utility model config",
            translatedMarkdown: nil,
            suggestions: ["查看当前进行中事项", "配置独立工具模型"],
            createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
    ]
}
