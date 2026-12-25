import Foundation
import Observation
import SwiftUI
import UIKit

enum AppTab: Hashable {
    case workbench
    case sunny
    case workspace
    case desktop
}

enum AppAppearanceMode: String, CaseIterable, Sendable {
    case dark
    case light
    case system

    var label: String {
        switch self {
        case .dark: return "Dark"
        case .light: return "Light"
        case .system: return "System"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .dark: return .dark
        case .light: return .light
        case .system: return nil
        }
    }
}

@MainActor
@Observable
final class AppStore {
    static let marqueeSunnyThinkingKey = "maxmini.effects.marqueeSunnyThinking"
    static let marqueeVoiceListeningKey = "maxmini.effects.marqueeVoiceListening"
    static let appearanceModeKey = "maxmini.appearance.mode"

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

    // Independent persisted MarqueeGlow switches & appearance mode
    var marqueeOnSunnyThinking: Bool = AppStore.readBoolDefault(AppStore.marqueeSunnyThinkingKey, defaultValue: true) {
        didSet {
            UserDefaults.standard.set(marqueeOnSunnyThinking, forKey: AppStore.marqueeSunnyThinkingKey)
        }
    }
    var marqueeOnVoiceListening: Bool = AppStore.readBoolDefault(AppStore.marqueeVoiceListeningKey, defaultValue: true) {
        didSet {
            UserDefaults.standard.set(marqueeOnVoiceListening, forKey: AppStore.marqueeVoiceListeningKey)
        }
    }
    var appearanceMode: AppAppearanceMode = AppAppearanceMode(
        rawValue: UserDefaults.standard.string(forKey: AppStore.appearanceModeKey) ?? AppAppearanceMode.dark.rawValue
    ) ?? .dark {
        didSet {
            UserDefaults.standard.set(appearanceMode.rawValue, forKey: AppStore.appearanceModeKey)
        }
    }

    var resolvedColorScheme: ColorScheme? {
        appearanceMode.colorScheme
    }

    /// True strictly during transient active Sunny thinking or assistant streaming output.
    var isSunnyActivelyThinkingOrStreaming: Bool {
        personaActivity == .thinking || personaActivity == .executing || messages.contains(where: { $0.isStreaming })
    }

    var workbench: WorkbenchSnapshotDTO = AppStore.previewWorkbench
    var workingState: [WorkingStateItemDTO] = AppStore.previewWorkingState
    var pendingPermissions: [PendingPermissionDTO] = []
    var pendingQuestionnaires: [PendingQuestionnaireDTO] = []
    var artifacts: [ArtifactRecordDTO] = AppStore.previewArtifacts
    var hostFiles: [HostFileEntryDTO] = []
    var terminalSessions: [TerminalSessionDTO] = []
    var utilityConfig: UtilityModelConfigDTO = .defaultLocal
    var hostVersion: String = "0.2.5"
    var hostProtocolVersion: Int = MaxminiProtocolConstants.clientProtocolVersion
    var hostMinClientProtocolVersion: Int = 1
    var hostCapabilities: [String] = []
    var releaseTracks: ReleaseTracksDTO = ReleaseTracksDTO()
    var compatibilityStatus: HostCompatibilityStatus = .unknown
    var dynamicModules: [DynamicModuleDTO] = AppStore.previewDynamicModules
    var agentSetupPromptText: String = AgentSetupPromptTemplate.canonicalPrompt
    var hasCompletedOnboarding: Bool = UserDefaults.standard.bool(forKey: "maxmini.hasCompletedOnboarding") {
        didSet {
            UserDefaults.standard.set(hasCompletedOnboarding, forKey: "maxmini.hasCompletedOnboarding")
        }
    }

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
    let screenController = ScreenSessionController()
    var pendingDesktopTargetHint: String?
    var showScreenPIP: Bool = false
    var lastInputAck: ScreenInputAckDTO?

    func openRemoteDesktop(targetHint: String? = nil) {
        pendingDesktopTargetHint = targetHint
        showScreenPIP = false
        selectedTab = .desktop
        if !screenController.isConnected && routeKind != .disconnected && !isUIAuditFixtureMode {
            screenController.connect(store: self)
        } else if let targetHint {
            screenController.selectWindowMatching(hint: targetHint)
            pendingDesktopTargetHint = nil
        }
    }
    var lastErrorBanner: String?

    var showStewardStatusCard: Bool = false
    var showSettingsSheet: Bool = false
    var showPairingSheet: Bool = false
    var showVoiceInputSheet: Bool = false
    var activeApprovalSheet: PendingPermissionDTO?
    var activeQuestionnaireSheet: PendingQuestionnaireDTO?

    // UI Audit Fixture-only state (strictly inactive in normal production launches)
    var isUIAuditFixtureMode: Bool = false
    var auditSimulatedLanHosts: [DiscoveredLanHost] = []
    var auditInitialShortCode: String = ""
    var auditExpandManualPairing: Bool = false
    var auditPromptOptimizerPreview: Bool = false
    var auditVoiceListeningActive: Bool = false
    var auditDesktopMagnifierDemo: Bool = false
    var auditDesktopIMEDemo: Bool = false

    private var cursorSeq: Int = 0
    private var eventsTask: Task<Void, Never>?

    private static func readBoolDefault(_ key: String, defaultValue: Bool) -> Bool {
        if UserDefaults.standard.object(forKey: key) == nil {
            return defaultValue
        }
        return UserDefaults.standard.bool(forKey: key)
    }

    init() {
        loadSavedConnection()
        if ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") {
            UIAuditFixture.apply(to: self, arguments: ProcessInfo.processInfo.arguments)
        }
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

    func copyAgentSetupPrompt() {
        UIPasteboard.general.string = agentSetupPromptText
    }

    func applyPairingLinkAndWait(_ link: MaxminiPairingLink, rawURI: String) async -> Bool {
        pairingLink = link
        if let lan = link.lanBaseURL?.absoluteString {
            lanHostInput = lan
            UserDefaults.standard.set(lan, forKey: "maxmini.lanHostURL")
        }
        UserDefaults.standard.set(rawURI, forKey: "maxmini.pairingLink")
        await connectAndSync()
        return routeKind != .disconnected
    }

    func connectDiscoveredLanHost(_ host: DiscoveredLanHost) async -> Bool {
        guard let url = host.baseURL else { return false }
        lanHostInput = url.absoluteString
        hostDisplayName = host.name
        UserDefaults.standard.set(url.absoluteString, forKey: "maxmini.lanHostURL")
        await connectAndSync()
        return routeKind != .disconnected
    }

    func redeemShortCodeAndConnect(code: String, hostBaseURL: URL) async -> (ok: Bool, hostLabel: String, errorMessage: String?) {
        do {
            let redeemed = try await client.redeemShortCode(code, at: hostBaseURL)
            let link = MaxminiPairingLink(
                primaryRelayOrigin: redeemed.primaryRelayOrigin,
                backupRelayOrigin: redeemed.backupRelayOrigin,
                hostDeviceId: redeemed.hostDeviceId,
                pairingSecretB64Url: redeemed.pairingSecretB64Url,
                lanAddress: redeemed.lanAddress ?? hostBaseURL.absoluteString
            )
            hostDisplayName = redeemed.hostName
            let ok = await applyPairingLinkAndWait(link, rawURI: redeemed.pairingUri)
            return (ok, redeemed.hostName, ok ? nil : "Short code redeemed, but host handshake did not complete.")
        } catch {
            return (false, "", error.localizedDescription)
        }
    }

    func refreshDynamicModules() async {
        guard routeKind != .disconnected else { return }
        if let res = try? await client.listDynamicModules() {
            dynamicModules = res.modules
            hostVersion = res.hostVersion
            hostProtocolVersion = res.protocolVersion
            hostMinClientProtocolVersion = res.minClientProtocolVersion
            compatibilityStatus = HostCompatibilityStatus.evaluate(
                hostProtocol: res.protocolVersion,
                minClientProtocol: res.minClientProtocolVersion,
                hostVersion: res.hostVersion
            )
        }
    }

    func updateDynamicField(moduleId: String, key: String, value: DynamicValueDTO) async {
        // Optimistic local update for responsive UI (including offline preview)
        if let mIdx = dynamicModules.firstIndex(where: { $0.moduleId == moduleId }),
           let fIdx = dynamicModules[mIdx].fields.firstIndex(where: { $0.key == key }) {
            dynamicModules[mIdx].fields[fIdx].value = value
        }
        guard routeKind != .disconnected else { return }
        do {
            let updated = try await client.updateDynamicModule(moduleId: moduleId, values: [key: value])
            if let mIdx = dynamicModules.firstIndex(where: { $0.moduleId == moduleId }) {
                dynamicModules[mIdx] = updated
            }
        } catch {
            lastErrorBanner = error.localizedDescription
        }
    }

    func runDynamicAction(_ actionId: String) async -> DynamicActionResultDTO {
        guard routeKind != .disconnected else {
            return DynamicActionResultDTO(
                ok: true,
                actionId: actionId,
                moduleId: "preview",
                message: "Offline preview mode: pair your host to run '\(actionId)' live.",
                executedAtMs: Int64(Date().timeIntervalSince1970 * 1000)
            )
        }
        do {
            return try await client.executeDynamicAction(actionId: actionId)
        } catch {
            return DynamicActionResultDTO(
                ok: false,
                actionId: actionId,
                moduleId: "unknown",
                message: error.localizedDescription,
                executedAtMs: Int64(Date().timeIntervalSince1970 * 1000)
            )
        }
    }

    func connectPlainRelay(relayOrigin: String, hostDeviceId: String, secretOrToken: String) async -> (ok: Bool, errorMessage: String?) {
        let normalizedOrigin = MaxminiPairingLink.normalizeRelayOrigin(relayOrigin)
        let cleanHostId = hostDeviceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanSecret = secretOrToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedOrigin.isEmpty, !cleanHostId.isEmpty, !cleanSecret.isEmpty else {
            return (false, "请填写完整的中继地址、宿主机 ID 与配对密钥/令牌。")
        }
        let link = MaxminiPairingLink(
            primaryRelayOrigin: normalizedOrigin,
            backupRelayOrigin: pairingLink?.backupRelayOrigin,
            hostDeviceId: cleanHostId,
            pairingSecretB64Url: cleanSecret,
            lanAddress: pairingLink?.lanAddress ?? (lanHostInput.isEmpty ? nil : lanHostInput),
            tailscaleAddress: pairingLink?.tailscaleAddress,
            shortCode: pairingLink?.shortCode
        )
        pairingLink = link
        UserDefaults.standard.set(link.toConnectURI(), forKey: "maxmini.pairingLink")
        await connectAndSync()
        if routeKind != .disconnected {
            return (true, nil)
        }
        return (false, lastErrorBanner ?? "无法连通裸 IP 中继或设备校验未通过。")
    }

    func connectAndSync() async {
        personaActivity = .thinking
        lastErrorBanner = nil
        UserDefaults.standard.set(lanHostInput, forKey: "maxmini.lanHostURL")
        let url = URL(string: lanHostInput.trimmingCharacters(in: .whitespacesAndNewlines))
        let deviceName = UIDevice.current.name
        await client.configure(lanURL: url, pairing: pairingLink, clientName: deviceName)
        let route = await client.probeAndConnect()
        routeKind = route

        guard route != .disconnected else {
            if let authErr = await client.latestAuthError() {
                lastErrorBanner = authErr
                personaActivity = .attention
            } else {
                personaActivity = .idle
            }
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
            if let hn = boot.hostName, !hn.isEmpty {
                hostDisplayName = hn
            }
            hostVersion = boot.hostVersion
            hostProtocolVersion = boot.protocolVersion
            hostMinClientProtocolVersion = boot.minClientProtocolVersion
            hostCapabilities = boot.capabilities
            releaseTracks = boot.releaseTracks
            compatibilityStatus = HostCompatibilityStatus.evaluate(
                hostProtocol: boot.protocolVersion,
                minClientProtocol: boot.minClientProtocolVersion,
                hostVersion: boot.hostVersion
            )
            if !boot.dynamicModules.isEmpty {
                dynamicModules = boot.dynamicModules
            }
            if let util = boot.utilityModel {
                utilityConfig = util
            }
            if let promptResp = try? await client.fetchAgentSetupPrompt(), !promptResp.promptText.isEmpty {
                agentSetupPromptText = promptResp.promptText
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
        let currentRoute = routeKind
        eventsTask = Task { [weak self] in
            guard let self else { return }
            if currentRoute == .primaryVPSRelay || currentRoute == .backupWorkersRelay {
                let stream = await self.client.openRelayEventsStream(afterSeq: self.cursorSeq)
                for await raw in stream {
                    guard !Task.isCancelled else { break }
                    await self.processEventFrame(raw)
                }
                return
            }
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

        // Forward-compatible event dispatch: unknown future WS event types are silently ignored
        // so upgrading maxmini-host never crashes or disconnects older iOS builds.
        switch BunnyEventKind(rawValue: type) {
        case .threadTitleUpdated:
            if let t = payload["title"] as? String, !t.isEmpty {
                conversationTitle = t
            }
        case .messageCommitted:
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
        case .workbenchSpaceUpdated, .workbenchTaskUpdated:
            if let wb = try? await client.workbench() {
                workbench = wb
            }
        case .typing:
            let active = (payload["active"] as? Bool) ?? false
            personaActivity = active ? .thinking : .idle
        case .utilityConfigUpdated:
            if let cfg = try? await client.getUtilityConfig() {
                utilityConfig = cfg
            }
        case .dynamicModulesUpdated:
            await refreshDynamicModules()
        case .messageDelta, .deliverablesAttached, .permissionAsk, .permissionResolved, .questionnaireAsk, .questionnaireState, .seqExpired:
            break
        case .unknown:
            // Silently ignore future host event frames without disconnecting WebSocket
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

    static let previewDynamicModules: [DynamicModuleDTO] = [
        DynamicModuleDTO(
            moduleId: "host-ops-doctor",
            title: "Host Diagnostics & Maintenance",
            subtitle: "Run live host health checks, toggle LAN discovery, and mint pairing short codes.",
            category: "Operations",
            icon: "stethoscope",
            version: "1.0.0",
            fields: [
                DynamicFieldDTO(key: "autoReconnectRelay", label: "Auto-Reconnect Dual Relays", kind: .boolean, value: .bool(true)),
                DynamicFieldDTO(key: "lanDiscoveryBroadcast", label: "LAN Orb Discovery (_maxmini._tcp)", kind: .boolean, value: .bool(true)),
                DynamicFieldDTO(
                    key: "logLevel",
                    label: "Host Diagnostic Verbosity",
                    kind: .enumField,
                    value: .string("info"),
                    options: [
                        DynamicFieldOptionDTO(value: "warn", label: "Minimal (Warn)"),
                        DynamicFieldOptionDTO(value: "info", label: "Standard (Info)"),
                        DynamicFieldOptionDTO(value: "debug", label: "Verbose (Debug)")
                    ]
                )
            ],
            actions: [
                DynamicActionDTO(actionId: "run-host-doctor", label: "Run Host Self-Check", icon: "checkmark.shield", style: .primary),
                DynamicActionDTO(actionId: "mint-pairing-code", label: "Mint 6-Digit Pairing Code", icon: "sparkles", style: .secondary)
            ]
        ),
        DynamicModuleDTO(
            moduleId: "sunny-quick-automation",
            title: "Sunny Shortcuts & Guardrails",
            subtitle: "Server-driven host controls rendered automatically without updating iOS.",
            category: "Automation",
            icon: "wand.and.stars",
            version: "1.0.0",
            fields: [
                DynamicFieldDTO(key: "autoTitleNewThreads", label: "Auto-Title New Threads", kind: .boolean, value: .bool(true)),
                DynamicFieldDTO(key: "streamWeChatParallel", label: "WeChat Parallel Fallback Delivery", kind: .boolean, value: .bool(true)),
                DynamicFieldDTO(key: "defaultWorkspaceSubdir", label: "Default Workspace Subfolder", kind: .string, value: .string("."), placeholder: ".")
            ],
            actions: [
                DynamicActionDTO(actionId: "preview-agent-setup-prompt", label: "Check Agent Setup Prompt Version", icon: "doc.text.magnifyingglass", style: .secondary)
            ]
        )
    ]
}
