import CoreSpotlight
import Foundation
import Observation
import SwiftUI
import UIKit

enum AppTab: Hashable {
    case workbench
    case sunny
    case usage
    case workspace
    case desktop
}

enum AppAppearanceMode: String, CaseIterable, Sendable {
    case system
    case light
    case dark

    var label: String {
        switch self {
        case .system: return "跟随系统"
        case .light: return "浅色"
        case .dark: return "深色"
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
    static let faceIDGuardKey = "maxmini.security.faceIDGuard"
    static let verifiedLanHostKey = "maxmini.verifiedLanHostURL"
    static let pairingURIKey = "maxmini.pairingURI"

    let client = MaxminiClient()
    let screenController = ScreenSessionController()

    var selectedTab: AppTab = .workbench
    var routeKind: MaxminiRouteKind = .disconnected
    var hostDisplayName: String = ""
    var pairingLink: MaxminiPairingLink?
    var savedVerifiedLanHostURL: String = ""
    var lanHostInput: String = ""

    var mainSessionId: String = ""
    var activeSpaceId: String? = nil
    var conversationTitle: String = "Sunny"
    var activeModels: [String] = []
    var fallbackChannels: [String] = []
    var personaActivity: PersonaActivityState = .idle

    // V3 Host-hosted runtime, Magpie bridge, Decision auto-effort, and T3 Usage summary
    var runtimeConfig: RuntimeConfigViewDTO? = nil
    var decisionConfig: DecisionModelConfigDTO? = nil
    var magpieStatus: MagpieBridgeStatusDTO? = nil
    var isProbingMagpie: Bool = false
    var modelCatalog: ModelCatalogSnapshotDTO? = nil
    var selectedModelRef: String = ""
    var usageSummary: UsageSummaryDTO? = nil
    var usageDashboard: FullUsageDashboardDTO? = nil
    var selectedEffort: ThinkingEffortPreference = .auto
    var showModelPickerSheet: Bool = false

    // Independent persisted MarqueeGlow toggles, appearance mode & optional Face ID lock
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
    var faceIDGuardEnabled: Bool = AppStore.readBoolDefault(AppStore.faceIDGuardKey, defaultValue: false) {
        didSet {
            UserDefaults.standard.set(faceIDGuardEnabled, forKey: AppStore.faceIDGuardKey)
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

    /// True ONLY when user has paired a real host (QR / 6-digit code / verified LAN orb handshake).
    var hasPairedHost: Bool {
        pairingLink != nil || !savedVerifiedLanHostURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// True strictly during transient active Sunny thinking or assistant streaming output.
    var isSunnyActivelyThinkingOrStreaming: Bool {
        personaActivity == .thinking || personaActivity == .executing || messages.contains(where: { $0.isStreaming })
    }

    /// Zero-preset clean production state (UIAuditFixture populates only when --ui-audit-fixture is passed).
    var workbench: WorkbenchSnapshotDTO = .empty
    var workingState: [WorkingStateItemDTO] = []
    var pendingPermissions: [PendingPermissionDTO] = []
    var pendingQuestionnaires: [PendingQuestionnaireDTO] = []
    private var artifactFetchID = UUID()
    private var previewedArtifactID: String?
    var artifacts: [ArtifactRecordDTO] = []
    var hostFiles: [HostFileEntryDTO] = []
    var currentHostDir: String = ""
    var terminalSessions: [TerminalSessionDTO] = []
    var messages: [ChatMessageItem] = []
    var screenStatus: ScreenStatusDTO = ScreenStatusDTO(
        type: "status",
        epochId: 1,
        target: .init(kind: "display", id: 0, appName: "桌面", title: "主显示器"),
        sourceSize: .init(w: 1920, h: 1080, scale: 1.0),
        secureDesktop: false,
        cursorHiddenInStream: true,
        codecs: ["video/H265", "video/H264", "image/jpeg"]
    )
    var lastInputAck: ScreenInputAckDTO? = nil
    var showScreenPIP: Bool = false
    var pendingDesktopTargetHint: String? = nil
    var activeApprovalSheet: PendingPermissionDTO? = nil
    var activeQuestionnaireSheet: PendingQuestionnaireDTO? = nil
    var auditDesktopIMEDemo: Bool = false
    var auditDesktopMagnifierDemo: Bool = false
    var releaseTracks: ReleaseTracksDTO = ReleaseTracksDTO(
        hostTrack: "host-v*",
        iosTrack: "ios-v*",
        hostVersion: "0.3.0",
        iosMinVersion: "0.3.0",
        decoupledUpdates: true
    )

    var utilityConfig: UtilityModelConfigDTO = .defaultLocal
    var dynamicModules: [DynamicModuleDTO] = []
    var hostVersion: String = "0.3.0"
    var hostProtocolVersion: Int = 2
    var hostMinClientProtocolVersion: Int = 1
    var hostCapabilities: [String] = []
    var compatibilityStatus: HostCompatibilityStatus = .unknown
    var agentSetupPromptText: String = AgentSetupPromptTemplate.fallbackPrompt
    var hasCompletedOnboarding: Bool = false

    // Global modal / sheet / deep-link / QuickLook states
    var showPairingSheet = false
    var showSettingsSheet = false
    var showStewardStatusCard = false
    var showUsageSheet = false
    var pendingVoiceAutoLaunch = false
    var quickLookPreviewURL: URL? = nil
    var auditShowPendingAttachments = false
    var showVoiceInputSheet = false
    var auditOpenVoiceCapsule = false
    var auditVoiceListeningActive = false
    var auditStatusCardShowBack = false
    var auditShowUnpairedOnboarding = false
    var isConnecting = false
    var isSyncing = false
    var toastMessage: String?
    var isUIAuditFixtureMode = false

    private(set) var sessions: [ChatSessionDTO] = []
    private(set) var rootSessionId = ""
    private(set) var submitting: Set<String> = []
    enum StopState { case requesting, accepted, expired }
    private var activeTurns: [String: ChatTurn] = [:]
    private var stopStates: [ChatTurn: StopState] = [:]
    private var lastEndedTurns: [String: ChatTurn] = [:]
    var activeTurn: ChatTurn? { activeTurns[mainSessionId] }
    var stopState: StopState? { activeTurn.flatMap { stopStates[$0] } }
    private(set) var isSending = false
    private(set) var isSwitchingModel = false
    private var sessionModels: [String: String] = [:]
    private var sessionEfforts: [String: ThinkingEffortPreference] = [:]
    private var generation = UUID()
    var connectionGeneration: UUID { generation }
    private var serverEpoch: String?
    private var reconnectTask: Task<Void, Never>?
    private var retrySeconds = 1
    private var sessionLoad = UUID()
    private var failedSend: (session: String, text: String, ids: [UUID], mode: String, key: String)?
    private var deferredPrompt: String?
    private var deferredNavigation: URL?
    @ObservationIgnored private var syncWaiters: [CheckedContinuation<Bool, Never>] = []

    private func finishSyncWaiters(_ connected: Bool) {
        let waiting = syncWaiters
        syncWaiters.removeAll()
        for waiter in waiting { waiter.resume(returning: connected) }
    }

    private var lastSeq: Int64 = 0
    private var eventStreamTask: Task<Void, Never>?
    private var pendingEffortByTurn: [String: (mode: String, resolved: String, reason: String, latencyMs: Int)] = [:]

    private static func readBoolDefault(_ key: String, defaultValue: Bool) -> Bool {
        if UserDefaults.standard.object(forKey: key) == nil {
            return defaultValue
        }
        return UserDefaults.standard.bool(forKey: key)
    }

    init() {
        let args = ProcessInfo.processInfo.arguments
        if args.contains("--ui-audit-fixture") {
            UIAuditFixture.apply(to: self, arguments: args)
            return
        }

        if let savedURI = UserDefaults.standard.string(forKey: Self.pairingURIKey),
           let parsed = MaxminiPairingLink.parse(savedURI) {
            self.pairingLink = parsed
            self.hostDisplayName = parsed.hostDeviceId
            if let lan = parsed.lanAddress, !lan.isEmpty {
                self.lanHostInput = lan.hasPrefix("http") ? lan : "http://\(lan)"
            }
            self.hasCompletedOnboarding = true
        }

        if let verifiedLan = UserDefaults.standard.string(forKey: Self.verifiedLanHostKey),
           !verifiedLan.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            self.savedVerifiedLanHostURL = verifiedLan
            if self.lanHostInput.isEmpty {
                self.lanHostInput = verifiedLan
            }
            self.hasCompletedOnboarding = true
        }

        SunnyNotificationManager.shared.configure(store: self)
        observeIntentNotifications()
    }

    private func observeIntentNotifications() {
        NotificationCenter.default.addObserver(
            forName: .sunnyQuickActionRequested,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let action = note.object as? String ?? ""
            Task { @MainActor in
                self?.handleQuickAction(action)
            }
        }
        NotificationCenter.default.addObserver(
            forName: .sunnyAskPromptRequested,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let prompt = note.object as? String ?? ""
            Task { @MainActor in
                guard let self, !prompt.isEmpty else { return }
                self.selectedTab = .sunny
                if self.routeKind == .disconnected { self.deferredPrompt = prompt; return }
                await self.sendMessageToSunny(prompt, spaceId: self.activeSpaceId)
            }
        }
    }

    func consumeAnyPendingIntentAction() {
        guard let action = SharedWidgetStore.consumePendingAction() else { return }
        handleQuickAction(action)
    }

    func handleQuickAction(_ action: String) {
        switch action {
        case "voice":
            selectedTab = .sunny
            pendingVoiceAutoLaunch = true
        case "desktop":
            selectedTab = .desktop
        case "workbench":
            selectedTab = .workbench
        default:
            break
        }
    }

    func showToast(_ message: String) {
        toastMessage = message
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2.4))
            if self.toastMessage == message {
                self.toastMessage = nil
            }
        }
    }

    func handleIncomingURL(_ url: URL) {
        if let parsed = MaxminiPairingLink.parse(url.absoluteString) {
            applyPairingLink(parsed, rawURI: url.absoluteString)
            return
        }
        guard url.scheme?.lowercased() == "maxmini" else { return }
        let host = (url.host ?? "").lowercased()
        let pathId = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if ["session", "space", "artifact"].contains(host), !pathId.isEmpty, routeKind == .disconnected {
            guard hasPairedHost, !isUIAuditFixtureMode else { return }
            deferredNavigation = url
            return
        }
        deferredNavigation = nil
        switch host {
        case "voice":
            handleQuickAction("voice")
        case "desktop":
            handleQuickAction("desktop")
        case "workbench":
            selectedTab = .workbench
        case "space":
            guard !pathId.isEmpty else { return }
            selectedTab = .sunny
            Task {
                let token = generation
                if !sessions.contains(where: { $0.spaceId == pathId }) { await refreshSessions() }
                guard generation == token else { return }
                guard let session = sessions.first(where: { $0.spaceId == pathId }) else {
                    selectedTab = .workbench
                    showToast("未找到该事项的对话，请从工作台打开")
                    return
                }
                await switchSession(spaceId: pathId, sessionId: session.id)
            }
        case "session":
            guard !pathId.isEmpty else { return }
            selectedTab = .sunny
            Task {
                let token = generation
                if !sessions.contains(where: { $0.id == pathId }) { await refreshSessions() }
                guard generation == token else { return }
                let space = sessions.first { $0.id == pathId }?.spaceId
                    ?? workbench.inProgressSpaces.first { card in
                        (card.activeTasks + card.endedTasks).contains { $0.id == pathId }
                    }?.spaceId
                await switchSession(spaceId: space, sessionId: pathId)
            }
        case "artifact":
            selectedTab = .workspace
            if let art = artifacts.first(where: { $0.id == pathId }) {
                Task { await openQuickLook(forArtifact: art) }
            } else { showToast("文件已移除或尚未同步") }
        default:
            break
        }
    }

    func handleSpotlightActivity(_ userActivity: NSUserActivity) {
        guard let idStr = userActivity.userInfo?[CSSearchableItemActivityIdentifier] as? String,
              let url = URL(string: idStr) else { return }
        handleIncomingURL(url)
    }

    func applyPairingLink(_ link: MaxminiPairingLink, rawURI: String) {
        Task {
            if await applyPairingLinkAndWait(link, rawURI: rawURI) { showPairingSheet = false }
        }
    }

    func unpairCurrentHost() {
        eventStreamTask?.cancel()
        eventStreamTask = nil
        screenController.disconnect()
        Task { await client.disconnectRelay() }
        generation = UUID()
        resetTurns()
        deferredNavigation = nil
        finishSyncWaiters(false)
        sessionLoad = UUID()
        reconnectTask?.cancel()
        reconnectTask = nil
        sessions = []
        rootSessionId = ""
        mainSessionId = ""
        activeSpaceId = nil
        sessionModels = [:]
        sessionEfforts = [:]
        selectedModelRef = ""
        selectedEffort = .auto
        modelCatalog = nil
        usageDashboard = nil
        quickLookPreviewURL = nil
        pendingEffortByTurn.removeAll()
        failedSend = nil
        deferredPrompt = nil
        personaActivity = .idle
        serverEpoch = nil
        lastSeq = 0
        isConnecting = false
        isSyncing = false
        isSending = false
        if let id = pairingLink?.hostDeviceId { Task { await client.clearClientToken(for: id) } }
        pairingLink = nil
        savedVerifiedLanHostURL = ""
        lanHostInput = ""
        hostDisplayName = ""
        routeKind = .disconnected
        activeModels = []
        fallbackChannels = []
        runtimeConfig = nil
        decisionConfig = nil
        magpieStatus = nil
        usageSummary = nil
        workbench = .empty
        workingState = []
        SunnyNotificationManager.shared.removeApprovals(Set(pendingPermissions.map(\.id)))
        pendingPermissions = []
        pendingQuestionnaires = []
        artifacts = []
        hostFiles = []
        messages = []
        conversationTitle = "Sunny"
        hasCompletedOnboarding = false
        showSettingsSheet = false
        showPairingSheet = false
        UserDefaults.standard.removeObject(forKey: Self.pairingURIKey)
        UserDefaults.standard.removeObject(forKey: Self.verifiedLanHostKey)
        SharedWidgetStore.clear()
        SunnySpotlightIndexer.clearAll()
        SunnyNotificationManager.shared.reconcileOrphanActivities(hasActiveWork: false)
    }

    func copyAgentSetupPrompt() {
        UIPasteboard.general.string = agentSetupPromptText
        SunnyHaptics.messageLaunch()
        showToast("已复制配置指令，贴给电脑端 Agent 即可自动配好")
    }

    @discardableResult
    func applyPairingLinkAndWait(_ link: MaxminiPairingLink, rawURI: String) async -> Bool {
        guard MaxminiPairingLink.parse(rawURI) == link else { return false }
        return await connectAndSync(candidate: link)
    }

    @discardableResult
    func connectDiscoveredLanHost(_ host: DiscoveredLanHost) async -> Bool {
        guard let url = host.baseURL else { return false }
        return await connectAndSync(verifyLanURL: url)
    }

    func redeemShortCodeAndConnect(code: String, hostBaseURL: URL) async -> (ok: Bool, hostLabel: String, errorMessage: String?) {
        do {
            let redeemed = try await client.redeemShortCode(code, at: hostBaseURL)
            if let parsed = MaxminiPairingLink.parse(redeemed.pairingUri) {
                let connected = await applyPairingLinkAndWait(parsed, rawURI: redeemed.pairingUri)
                let label = redeemed.hostName.isEmpty ? redeemed.hostDeviceId : redeemed.hostName
                return (connected, label, connected ? nil : "宿主机已完成短码兑换，但当前网络暂不可达")
            }
            return (false, redeemed.hostName, "配对链接解析失败")
        } catch {
            return (false, "", error.localizedDescription)
        }
    }

    func connectPlainRelay(relayOrigin: String, hostDeviceId: String, secretOrToken: String) async -> (ok: Bool, errorMessage: String?) {
        let trimmedOrigin = relayOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedHost = hostDeviceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedSecret = secretOrToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedOrigin.isEmpty, !trimmedHost.isEmpty, !trimmedSecret.isEmpty else {
            return (false, "请完整填写中继地址、宿主机设备 ID 和配对密钥")
        }
        var comps = URLComponents()
        comps.scheme = "maxmini"
        comps.host = "connect"
        comps.queryItems = [
            URLQueryItem(name: "u", value: trimmedOrigin),
            URLQueryItem(name: "id", value: trimmedHost),
            URLQueryItem(name: "k", value: trimmedSecret),
        ]
        guard let uri = comps.url?.absoluteString, let link = MaxminiPairingLink.parse(uri) else {
            return (false, "中继地址格式无效，请使用 http://IP:端口 或 https://域名")
        }
        let ok = await applyPairingLinkAndWait(link, rawURI: uri)
        if !ok {
            let authErr = await client.latestAuthError()
            return (false, authErr ?? "无法连接到直通中继，请确认宿主机已启动")
        }
        return (true, nil)
    }

    @discardableResult
    func connectAndSync(verifyLanURL: URL? = nil, candidate: MaxminiPairingLink? = nil) async -> Bool {
        guard !isUIAuditFixtureMode else { return true }
        let replacing = candidate != nil || verifyLanURL != nil
        if isConnecting {
            guard !replacing else { return false }
            return await withCheckedContinuation { syncWaiters.append($0) }
        }
        let link = replacing ? candidate : pairingLink
        let lan = replacing ? (verifyLanURL ?? candidate?.lanBaseURL) : (URL(string: savedVerifiedLanHostURL).flatMap { $0.host == nil ? nil : $0 } ?? link?.lanBaseURL)
        guard lan != nil || link != nil else { return false }
        eventStreamTask?.cancel()
        reconnectTask?.cancel()
        reconnectTask = nil
        let token = UUID()
        generation = token
        resetTurns()
        isSending = false
        pendingEffortByTurn.removeAll()
        sessionLoad = UUID()
        isConnecting = true
        routeKind = .disconnected
        defer {
            if token == generation {
                isConnecting = false
                isSyncing = false
                finishSyncWaiters(routeKind != .disconnected)
            }
        }
        await client.configure(lanURL: lan, pairing: link)
        let route = await client.probeAndConnect()
        guard token == generation else { return false }
        guard route != .disconnected else {
            if let reason = await client.latestAuthError() { showToast(reason) }
            else { scheduleReconnect() }
            return false
        }
        isSyncing = true
        do {
            let boot = try await client.bootstrap()
            guard token == generation else { return false }
            compatibilityStatus = .evaluate(hostProtocol: boot.protocolVersion, minClientProtocol: boot.minClientProtocolVersion, hostVersion: boot.hostVersion)
            guard !compatibilityStatus.requiresSideStoreUpgrade, !boot.mainSessionId.isEmpty else {
                showToast("当前宿主机需要更新版本的 Sunny")
                return false
            }
            let canResume = !replacing && (boot.sessions?.contains { $0.id == mainSessionId } == true || boot.workbench.inProgressSpaces.contains { space in
                (space.activeTasks + space.endedTasks).contains { $0.id == mainSessionId }
            })
            let current = canResume ? mainSessionId : boot.mainSessionId
            let history = try await client.fetchMessages(sessionId: current)
            guard generation == token else { return false }
            if replacing {
                deferredNavigation = nil
                SunnyNotificationManager.shared.reconcileOrphanActivities(hasActiveWork: false)
                pairingLink = link
                savedVerifiedLanHostURL = route == .lanDirect ? (lan?.absoluteString ?? "") : ""
                lanHostInput = savedVerifiedLanHostURL
                UserDefaults.standard.set(savedVerifiedLanHostURL, forKey: Self.verifiedLanHostKey)
                UserDefaults.standard.set(link?.toConnectURI(), forKey: Self.pairingURIKey)
                activeSpaceId = nil
                sessionModels = [:]
                sessionEfforts = [:]
                selectedModelRef = ""
                messages = []
                artifacts = []
                hostFiles = []
                currentHostDir = ""
                workingState = []
                failedSend = nil
                hasCompletedOnboarding = true
            }
            hostDisplayName = boot.hostName ?? link?.hostDeviceId ?? "电脑"
            hostVersion = boot.hostVersion
            hostProtocolVersion = boot.protocolVersion
            hostMinClientProtocolVersion = boot.minClientProtocolVersion
            hostCapabilities = boot.capabilities
            dynamicModules = boot.dynamicModules ?? []
            utilityConfig = boot.utilityModel ?? .defaultLocal
            runtimeConfig = boot.runtime
            activeModels = boot.activeModels
            magpieStatus = boot.magpie
            decisionConfig = boot.decision
            modelCatalog = boot.modelCatalog
            workbenchRequest = UUID()
            workbench = boot.workbench
            let stale = Set(pendingPermissions.map(\.id)).subtracting(boot.pendingPermissions.map(\.id))
            SunnyNotificationManager.shared.removeApprovals(stale)
            pendingPermissions = boot.pendingPermissions
            pendingQuestionnaires = boot.pendingQuestionnaires
            serverEpoch = boot.serverEpoch
            lastSeq = boot.cursorSeq
            sessions = boot.sessions ?? []
            rootSessionId = boot.mainSessionId
            mainSessionId = current
            if !canResume { activeSpaceId = nil }
            applySessionPreferences()
            usageSummary = current == rootSessionId ? boot.usageSummary : nil
            usageDashboard = current == rootSessionId ? boot.usageDashboard : nil
            async let wsTask = client.workingState()
            let artID = UUID()
            artifactFetchID = artID
            async let artTask = client.listArtifacts()
            async let filesTask = client.listHostFiles(dir: currentHostDir)
            async let promptTask = client.fetchAgentSetupPrompt()
            let extras = await (try? wsTask, try? artTask, try? filesTask, try? promptTask)
            guard generation == token else { return false }
            if current == mainSessionId { messages = history.map(Self.message) }
            workingState = extras.0 ?? []
            if artID == artifactFetchID { artifacts = extras.1 ?? [] }
            hostFiles = extras.2?.entries ?? []
            if let prompt = extras.3, !prompt.promptText.isEmpty { agentSetupPromptText = prompt.promptText }
            routeKind = route
            retrySeconds = 1
            personaActivity = pendingPermissions.isEmpty && pendingQuestionnaires.isEmpty ? .idle : .awaiting
            syncEcosystemSnapshots()
            startEventStream(route: route)
            SunnyNotificationManager.shared.requestAuthorizationIfNeeded()
            if current != rootSessionId { Task { await refreshUsageDashboard() } }
            if let navigation = deferredNavigation { handleIncomingURL(navigation) }
            if let prompt = deferredPrompt {
                deferredPrompt = nil
                Task { await sendMessageToSunny(prompt, spaceId: activeSpaceId) }
            }
            return true
        } catch {
            guard generation == token else { return false }
            showToast("宿主机同步失败：\(error.localizedDescription)")
            scheduleReconnect()
            return false
        }
    }

    private func scheduleReconnect() {
        guard hasPairedHost, !isUIAuditFixtureMode else { return }
        routeKind = .disconnected
        syncEcosystemSnapshots()
        reconnectTask?.cancel()
        let delay = retrySeconds
        retrySeconds = min(30, delay * 2)
        reconnectTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            self?.reconnectTask = nil
            _ = await self?.connectAndSync()
        }
    }

    nonisolated private static func message(_ dto: SessionMessageDTO) -> ChatMessageItem {
        ChatMessageItem(id: dto.id, turnId: dto.turnId, role: dto.role,
                        stewardName: dto.stewardName ?? (dto.role == "user" ? "你" : "Sunny"),
                        markdown: dto.markdown ?? dto.text ?? "", isStreaming: false,
                        thinkingSummary: nil, toolGroupLabel: nil, translatedMarkdown: nil,
                        attachments: dto.attachments ?? [], suggestions: [], createdAtMs: dto.createdAtMs ?? 0)
    }

    private func applySessionPreferences() {
        let session = sessions.first { $0.sessionId == mainSessionId }
        selectedModelRef = sessionModels[mainSessionId] ?? session?.modelRef ?? ""
        selectedEffort = sessionEfforts[mainSessionId] ?? ThinkingEffortPreference(rawValue: session?.effort ?? runtimeConfig?.effort ?? "auto") ?? .auto
        if let model = activeCatalogModel { selectedEffort = model.clamp(selectedEffort) }
        conversationTitle = session?.title ?? workbench.inProgressSpaces.first(where: { $0.id == activeSpaceId })?.name ?? "Sunny"
    }

    @discardableResult
    func switchSession(spaceId: String?, sessionId: String) async -> Bool {
        guard !sessionId.isEmpty, routeKind != .disconnected, !isSending, !isSwitchingModel else { return false }
        if isUIAuditFixtureMode { selectedTab = .sunny; return true }
        let token = UUID()
        sessionLoad = token
        do {
            let history = try await client.fetchMessages(sessionId: sessionId)
            guard sessionLoad == token, !isSending else { return false }
            sessionEfforts[mainSessionId] = selectedEffort
            mainSessionId = sessionId
            activeSpaceId = spaceId
            pendingEffortByTurn = [:]
            personaActivity = activeTurn == nil ? .idle : .thinking
            messages = history.map(Self.message)
            applySessionPreferences()
            usageSummary = nil
            usageDashboard = nil
            selectedTab = .sunny
            await refreshUsageDashboard()
            return sessionLoad == token
        } catch { showToast("无法读取对话，请重试"); return false }
    }

    @discardableResult
    func openSpaceChat(_ id: String?, create: Bool = false) async -> Bool {
        guard routeKind != .disconnected, !isSending else { return false }
        if isUIAuditFixtureMode { selectedTab = .sunny; return true }
        if !create, let existing = sessions.first(where: { id == nil ? $0.isPrimary : $0.spaceId == id }) {
            return await switchSession(spaceId: id, sessionId: existing.id)
        }
        do {
            let title = workbench.inProgressSpaces.first(where: { $0.id == id })?.name ?? workbench.inactiveSpaces.first(where: { $0.id == id })?.name ?? ""
            let session = try await client.createSession(title: title, spaceId: id)
            sessions = try await client.sessions()
            return await switchSession(spaceId: id, sessionId: session.id)
        } catch { showToast("新建对话失败，请刷新后重试"); return false }
    }

    func refreshSessions() async {
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        let token = generation
        do {
            let list = try await client.sessions()
            if generation == token { sessions = list }
        } catch { showToast("对话列表同步失败，请重试") }
    }

    func removeSession(_ session: ChatSessionDTO) async {
        guard !session.isPrimary, !isSending, !isUIAuditFixtureMode else { return }
        do {
            try await client.deleteSession(session.id)
            sessions.removeAll { $0.id == session.id }
            sessionModels[session.id] = nil
            sessionEfforts[session.id] = nil
            if session.id == mainSessionId { await switchSession(spaceId: nil, sessionId: rootSessionId) }
        } catch { showToast("删除对话失败，请刷新后重试") }
    }

    func probeMagpie() async {
        guard routeKind != .disconnected else {
            showToast("请先连接宿主机")
            return
        }
        isProbingMagpie = true
        defer { isProbingMagpie = false }
        do {
            let res = try await client.probeMagpie(autoBind: true, force: true)
            magpieStatus = res.status
            if let rt = res.runtime { runtimeConfig = rt }
            if let dec = res.decision { decisionConfig = dec }
            if res.status.online {
                SunnyHaptics.messageLaunch()
                showToast("已自动接入本机 Magpie (\(res.status.endpoint ?? "3425"))")
                await refreshUsageSummary()
            } else {
                SunnyHaptics.gentleWarning()
                showToast("未检测到在线的本机 Magpie")
            }
        } catch {
            SunnyHaptics.gentleWarning()
            showToast("探测失败：\(error.localizedDescription)")
        }
    }

    func refreshUsageSummary() async {
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        let id = mainSessionId
        if let summary = try? await client.fetchUsageSummary(sessionId: id), mainSessionId == id {
            usageSummary = summary
            syncEcosystemSnapshots()
        }
    }

    private var workbenchRequest = UUID()

    func refreshWorkbench() async {
        guard !isUIAuditFixtureMode, routeKind != .disconnected else { return }
        let token = generation
        let job = UUID()
        workbenchRequest = job
        do {
            let snapshot = try await client.workbench()
            guard token == generation, job == workbenchRequest, snapshot.asOfSeq >= workbench.asOfSeq else { return }
            workbench = snapshot
            syncEcosystemSnapshots()
        } catch {
            guard token == generation, job == workbenchRequest, !Task.isCancelled else { return }
            workbench.stale = true
            workbench.partial = (workbench.asOfMs ?? 0) == 0 && workbench.inProgressSpaces.isEmpty && workbench.inactiveSpaces.isEmpty
            showToast("事项更新失败，请下拉刷新")
        }
    }

    func openQuickLook(forArtifact artifact: ArtifactRecordDTO) async {
        if isUIAuditFixtureMode {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(artifact.name)
            try? Data("# \(artifact.name)\n\nSunny V3 交付物预览。".utf8).write(to: tmp)
            quickLookPreviewURL = tmp
            return
        }
        guard routeKind != .disconnected else {
            showToast("请先连接宿主机以预览文件")
            return
        }
        do {
            quickLookPreviewURL = try await artifactPreviewURL(artifact)
            previewedArtifactID = artifact.id
        }
        catch { showToast(error.localizedDescription) }
    }

    func refreshArtifacts() async {
        guard !isUIAuditFixtureMode, routeKind != .disconnected else { return }
        let token = generation
        let id = UUID()
        artifactFetchID = id
        do {
            let items = try await client.listArtifacts()
            guard !Task.isCancelled, token == generation, id == artifactFetchID else { return }
            artifacts = items
            if let active = previewedArtifactID, !items.contains(where: { $0.id == active && $0.available }) {
                quickLookPreviewURL = nil
                previewedArtifactID = nil
            }
            syncEcosystemSnapshots()
        } catch { if token == generation && id == artifactFetchID { showToast("交付物同步失败，请刷新") } }
    }

    func artifactPreviewURL(_ artifact: ArtifactRecordDTO, grantID: String? = nil, download: Bool = false) async throws -> URL {
        let token = generation
        let bytes = try await client.artifactBytes(artifact, grantID: grantID, download: download)
        guard token == generation, !Task.isCancelled, artifacts.contains(where: { $0.id == artifact.id && $0.version == artifact.version && $0.available }) else {
            throw MaxminiClientError.invalidResponse(410, "当前文件已失效")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let name = (artifact.name as NSString).lastPathComponent
        guard !["", ".", "..", "/"].contains(name) else { throw MaxminiClientError.invalidResponse(400, "文件名无效") }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name)
        try bytes.write(to: file, options: [.atomic, .completeFileProtection])
        return file
    }

    func openQuickLook(forAttachment attachment: MessageAttachmentDTO) async {
        if isUIAuditFixtureMode {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(attachment.name)
            try? Data("Sunny 附件预览：\(attachment.name)".utf8).write(to: tmp)
            quickLookPreviewURL = tmp
            return
        }
        guard routeKind != .disconnected else {
            showToast("请先连接宿主机以预览附件")
            return
        }
        previewedArtifactID = nil
        do { quickLookPreviewURL = try await preview(path: "/api/v1/bunny/attachments/\(MaxminiClient.component(attachment.attachmentId))", name: attachment.name) }
        catch { showToast(error.localizedDescription) }
    }

    private func preview(path: String, name: String) async throws -> URL {
        let token = generation
        let bytes = try await client.downloadDirectFileBytes(path: path)
        guard generation == token else { throw MaxminiClientError.notConnected }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent((name as NSString).lastPathComponent)
        guard file.deletingLastPathComponent().standardizedFileURL.path == directory.standardizedFileURL.path else {
            throw MaxminiClientError.invalidResponse(400, "文件名无效")
        }
        try bytes.write(to: file, options: [.atomic, .completeFileProtection])
        return file
    }

    private func syncEcosystemSnapshots() {
        guard !workbench.stale && !workbench.partial else { return }
        let topSpace = workbench.inProgressSpaces.first
        let runningTotal = workbench.inProgressSpaces.reduce(0) { $0 + $1.runningCount }
        let awaitingTotal = pendingPermissions.count + pendingQuestionnaires.count
        let snap = SunnyWidgetSnapshot(
            hostName: hostDisplayName,
            isConnected: routeKind != .disconnected,
            topItemName: topSpace?.name ?? conversationTitle,
            latestSummary: topSpace?.latestProgress ?? (routeKind == .disconnected ? "轻点连接宿主机" : "Sunny 已在线待命"),
            runningTaskCount: runningTotal,
            awaitingCount: awaitingTotal,
            quotaRemainingPercent: usageSummary?.quotaPools.first?.remainingPercent,
            todayTokensLabel: usageSummary.map { "今日 \(UsageFormatters.compactTokens($0.windows.today.totalTokens))" },
            deepLinkURL: topSpace != nil ? "maxmini://space/\(topSpace!.spaceId)" : "maxmini://workbench",
            updatedAt: .now
        )
        SharedWidgetStore.save(snap)
        SunnySpotlightIndexer.index(workbench: workbench, artifacts: artifacts)
        if !isSunnyActivelyThinkingOrStreaming && runningTotal == 0 && awaitingTotal == 0 {
            SunnyNotificationManager.shared.reconcileOrphanActivities(hasActiveWork: false)
        }
    }

    func openRemoteDesktop(targetHint: String? = nil) {
        pendingDesktopTargetHint = targetHint
        selectedTab = .desktop
    }

    func refreshDynamicModules() async {
        guard routeKind != .disconnected else { return }
        if let resp = try? await client.listDynamicModules() {
            dynamicModules = resp.modules
        }
    }

    func updateDynamicField(moduleId: String, key: String, value: DynamicValueDTO) async {
        guard routeKind != .disconnected else { return }
        if let updated = try? await client.updateDynamicModule(moduleId: moduleId, values: [key: value]),
           let idx = dynamicModules.firstIndex(where: { $0.moduleId == moduleId }) {
            dynamicModules[idx] = updated
        }
    }

    func runDynamicAction(_ actionId: String) async -> DynamicActionResultDTO {
        guard routeKind != .disconnected else {
            return DynamicActionResultDTO(ok: false, actionId: actionId, moduleId: "", message: "宿主机未连接", executedAtMs: Int64(Date().timeIntervalSince1970 * 1000))
        }
        return (try? await client.executeDynamicAction(actionId: actionId))
            ?? DynamicActionResultDTO(ok: false, actionId: actionId, moduleId: "", message: "执行失败", executedAtMs: Int64(Date().timeIntervalSince1970 * 1000))
    }

    private func startEventStream(route: MaxminiRouteKind) {
        eventStreamTask?.cancel()
        let token = generation
        eventStreamTask = Task { [weak self] in
            guard let self else { return }
            if route == .lanDirect {
                if let socket = await client.openEventsWebSocket(afterSeq: lastSeq, epoch: serverEpoch) {
                    defer { socket.cancel(with: .goingAway, reason: nil) }
                    do {
                        while !Task.isCancelled {
                            let data: Data
                            switch try await socket.receive() {
                            case .data(let bytes): data = bytes
                            case .string(let text): data = Data(text.utf8)
                            @unknown default: continue
                            }
                            guard await consumeEvent(data, token: token) else { break }
                        }
                    } catch { /* Reconcile a fresh snapshot before replay. */ }
                }
            } else {
                let stream = await client.openRelayEventsStream(afterSeq: lastSeq)
                for await data in stream {
                    guard await consumeEvent(data, token: token) else { break }
                }
            }
            guard !Task.isCancelled, generation == token else { return }
            scheduleReconnect()
        }
    }

    private func consumeEvent(_ data: Data, token: UUID) async -> Bool {
        guard !Task.isCancelled, token == generation,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let typeStr = obj["type"] as? String, typeStr != "bunny.seq_expired",
              let seq = WireNumber.integer(obj["seq"]), seq >= 0, let payload = obj["payload"] as? [String: Any] else { return false }
        if let epoch = (obj["serverEpoch"] ?? obj["epoch"]) as? String, let serverEpoch, epoch != serverEpoch { return false }
        if seq <= lastSeq { return true }
        guard lastSeq < Int64.max, seq == lastSeq + 1 else { return false }
        let kind = BunnyEventKind(rawValue: typeStr)
        switch kind {
        case .messageDelta, .messageCommitted, .thinkingDelta, .typing, .effortDecided, .toolProgress, .threadTitleUpdated, .failoverNotice:
            guard let sid = payload["sessionId"] as? String else { return false }
            if sid != mainSessionId { lastSeq = seq; return true }
        case .permissionAsk, .questionnaireAsk:
            guard let bytes = try? JSONSerialization.data(withJSONObject: payload) else { return false }
            if kind == .permissionAsk && (try? JSONDecoder().decode(PendingPermissionDTO.self, from: bytes)) == nil { return false }
            if kind == .questionnaireAsk && (try? JSONDecoder().decode(PendingQuestionnaireDTO.self, from: bytes)) == nil { return false }
        default: break
        }
        await processEventFrame(obj, typeStr: typeStr)
        guard token == generation else { return false }
        lastSeq = seq
        return true
    }

    private func processEventFrame(_ obj: [String: Any], typeStr: String) async {
        let payload = obj["payload"] as? [String: Any] ?? [:]
        let event = BunnyEventKind(rawValue: typeStr)

        let turn = ChatTurn(sessionId: payload["sessionId"] as? String ?? "", turnId: payload["turnId"] as? String ?? "")
        switch event {
        case .turnStarted:
            if let turn { beginTurn(turn) }
            return
        case .turnEnded:
            guard let turn, let status = payload["status"] as? String else { return }
            endTurn(turn, status: status)
            return
        case .responseDiscarded:
            guard let turn, turn.sessionId == mainSessionId else { return }
            discardStream(turn)
            if activeTurn == turn {
                personaActivity = .thinking
                guard !isUIAuditFixtureMode else { return }
                SunnyNotificationManager.shared.startOrUpdateLiveActivity(spaceId: activeSpaceId, sessionId: turn.sessionId,
                    itemName: conversationTitle, phase: .thinking, statusTitle: "正在思考", latestSummary: "正在重新生成", forceImmediate: true)
            }
            return
        case .thinkingDelta, .messageDelta, .toolProgress, .effortDecided:
            // 恢复连接可能已错过 started；排队回执和输入状态都不能证明回合所有权。
            guard let turn, turn.sessionId == mainSessionId, turn != lastEndedTurns[turn.sessionId],
                  activeTurn == nil || activeTurn == turn else { return }
            if activeTurn == nil { beginTurn(turn) }
        case .typing, .messageCommitted:
            guard let turn, turn.sessionId == mainSessionId, turn != lastEndedTurns[turn.sessionId],
                  activeTurn == nil || activeTurn == turn else { return }
        default: break
        }

        switch event {
        case .turnStarted, .turnEnded, .responseDiscarded: return
        case .threadTitleUpdated:
            if let newTitle = payload["title"] as? String, !newTitle.isEmpty {
                conversationTitle = newTitle
            }

        case .effortDecided:
            let turnId = payload["turnId"] as? String ?? ""
            let mode = payload["mode"] as? String ?? "auto"
            let resolved = payload["resolvedEffort"] as? String ?? ""
            let reason = payload["reason"] as? String ?? ""
            let latencyMs = WireNumber.integer(payload["latencyMs"]).flatMap { Int(exactly: $0) } ?? 0
            if !turnId.isEmpty {
                pendingEffortByTurn[turnId] = (mode, resolved, reason, latencyMs)
            }
            if let idx = messages.lastIndex(where: { $0.role == "assistant" && $0.turnId == turnId }) {
                messages[idx].effortMode = mode
                messages[idx].effortResolved = resolved
                messages[idx].effortReason = reason
                messages[idx].effortLatencyMs = latencyMs
            }
            let badge = effortBadgeText(mode: mode, resolved: resolved)
            SunnyNotificationManager.shared.startOrUpdateLiveActivity(
                spaceId: activeSpaceId,
                sessionId: mainSessionId,
                itemName: conversationTitle,
                phase: .thinking,
                statusTitle: "正在思考",
                latestSummary: reason.isEmpty ? "已自适应选定推理深度" : reason,
                effortBadge: badge
            )

        case .thinkingDelta:
            let sessionId = payload["sessionId"] as? String ?? ""
            guard sessionId.isEmpty || sessionId == mainSessionId else { return }
            let turnId = payload["turnId"] as? String ?? ""
            let delta = payload["delta"] as? String ?? (payload["deltaText"] as? String ?? "")
            guard !delta.isEmpty else { return }
            personaActivity = .thinking
            let idx = ensureStreamingAssistantIndex(turnId: turnId)
            messages[idx].thinkingText = (messages[idx].thinkingText ?? "") + delta
            messages[idx].isStreaming = true
            let latestLine = messages[idx].thinkingText?.split(separator: "\n").last.map(String.init) ?? delta
            SunnyNotificationManager.shared.startOrUpdateLiveActivity(
                spaceId: activeSpaceId,
                sessionId: mainSessionId,
                itemName: conversationTitle,
                phase: .thinking,
                statusTitle: "正在思考",
                latestSummary: latestLine,
                effortBadge: effortBadgeText(mode: messages[idx].effortMode, resolved: messages[idx].effortResolved)
            )

        case .toolProgress:
            let sessionId = payload["sessionId"] as? String ?? ""
            guard sessionId.isEmpty || sessionId == mainSessionId else { return }
            let turnId = payload["turnId"] as? String ?? ""
            let summary = payload["summary"] as? String ?? (payload["toolName"] as? String ?? "正在调用工具")
            personaActivity = .executing
            let idx = ensureStreamingAssistantIndex(turnId: turnId)
            messages[idx].toolGroupLabel = summary
            messages[idx].isStreaming = true
            SunnyNotificationManager.shared.startOrUpdateLiveActivity(
                spaceId: activeSpaceId,
                sessionId: mainSessionId,
                itemName: conversationTitle,
                phase: .executingTool,
                statusTitle: "正在执行工具",
                latestSummary: summary,
                effortBadge: effortBadgeText(mode: messages[idx].effortMode, resolved: messages[idx].effortResolved)
            )

        case .messageDelta:
            let sessionId = payload["sessionId"] as? String ?? ""
            guard sessionId.isEmpty || sessionId == mainSessionId else { return }
            let turnId = payload["turnId"] as? String ?? ""
            let delta = payload["deltaText"] as? String ?? ""
            guard !delta.isEmpty else { return }
            personaActivity = .thinking
            let idx = ensureStreamingAssistantIndex(turnId: turnId)
            messages[idx].markdown += delta
            messages[idx].isStreaming = true
            let snippet = messages[idx].markdown.split(separator: "\n").last.map(String.init) ?? delta
            SunnyNotificationManager.shared.startOrUpdateLiveActivity(
                spaceId: activeSpaceId,
                sessionId: mainSessionId,
                itemName: conversationTitle,
                phase: .thinking,
                statusTitle: "正在回复",
                latestSummary: snippet,
                effortBadge: effortBadgeText(mode: messages[idx].effortMode, resolved: messages[idx].effortResolved)
            )

        case .messageCommitted:
            guard let turnId = payload["turnId"] as? String else { return }
            let md = payload["markdown"] as? String ?? ""
            let final = payload["endTurn"] as? Bool ?? true
            let segment = obj["idempotencyKey"] as? String ?? "\(turnId)-\(WireNumber.integer(payload["segmentIndex"]) ?? 0)"
            if messages.contains(where: { $0.id == segment }) { return }
            if let idx = messages.lastIndex(where: { $0.turnId == turnId && $0.isStreaming }) {
                if !md.isEmpty { messages[idx].markdown = md }
                messages[idx].isStreaming = false
            } else if !md.isEmpty && !messages.contains(where: { $0.turnId == turnId && $0.markdown == md && $0.role == "assistant" }) {
                messages.append(ChatMessageItem(id: segment, turnId: turnId, role: "assistant", stewardName: "Sunny", markdown: md, isStreaming: false, thinkingSummary: nil, toolGroupLabel: nil, translatedMarkdown: nil, suggestions: [], createdAtMs: WireNumber.integer(obj["ts"]) ?? 0))
            }
            pendingEffortByTurn[turnId] = nil
            guard final else { return }
            personaActivity = messages.contains(where: \.isStreaming) ? .thinking : .idle
            let summary = md.split(separator: "\n").first.map(String.init) ?? "回复已完成"
            if personaActivity == .idle { SunnyNotificationManager.shared.finishLiveActivity(sessionId: mainSessionId, summary: summary) }
            SunnyNotificationManager.shared.postReplyNotification(sessionId: mainSessionId, spaceId: activeSpaceId, itemName: conversationTitle, summary: summary)
            Task { await refreshUsageDashboard() }

        case .workbenchSpaceUpdated, .workbenchTaskUpdated:
            await refreshWorkbench()

        case .deliverablesAttached:
            await refreshArtifacts()

        case .permissionAsk:
            if let data = try? JSONSerialization.data(withJSONObject: payload),
               let req = try? JSONDecoder().decode(PendingPermissionDTO.self, from: data),
               !pendingPermissions.contains(where: { $0.requestId == req.requestId }) {
                pendingPermissions.append(req)
                syncEcosystemSnapshots()
                personaActivity = .awaiting
                SunnyHaptics.gentleWarning()
                let owner = sessions.first { $0.id == req.sessionId }
                let title = req.sessionId == mainSessionId ? conversationTitle : (owner?.title ?? "Sunny")
                SunnyNotificationManager.shared.postApprovalNotification(req, itemName: title)
                SunnyNotificationManager.shared.startOrUpdateLiveActivity(
                    spaceId: req.spaceId ?? owner?.spaceId,
                    sessionId: req.sessionId,
                    itemName: title,
                    phase: .awaitingApproval,
                    statusTitle: "等待你的审批",
                    latestSummary: "\(req.toolName)：\(req.summary)",
                    forceImmediate: true
                )
            }

        case .permissionResolved:
            if let ids = payload["resolvedIds"] as? [String] { resolvePermissions(Set(ids)) }

        case .questionnaireAsk:
            if let data = try? JSONSerialization.data(withJSONObject: payload),
               let q = try? JSONDecoder().decode(PendingQuestionnaireDTO.self, from: data),
               !pendingQuestionnaires.contains(where: { $0.requestId == q.requestId }) {
                pendingQuestionnaires.append(q)
                syncEcosystemSnapshots()
                personaActivity = .awaiting
                SunnyHaptics.gentleWarning()
                SunnyNotificationManager.shared.postAttentionNotification(
                    sessionId: q.sessionId,
                    spaceId: q.spaceId,
                    title: "Sunny 需要你的决策",
                    body: q.title
                )
            }

        case .questionnaireState:
            if let id = payload["requestId"] as? String, let status = payload["status"] as? String,
               ["answered", "dismissed", "expired"].contains(status) {
                pendingQuestionnaires.removeAll { $0.requestId == id }
                syncWaitingState()
            }
        case .usageUpdated:
            Task { await refreshUsageDashboard() }

        case .magpieStatus:
            if let statusObj = payload["status"],
               let data = try? JSONSerialization.data(withJSONObject: statusObj),
               let st = try? JSONDecoder().decode(MagpieBridgeStatusDTO.self, from: data) {
                magpieStatus = st
            }

        case .typing:
            let active = payload["active"] as? Bool ?? false
            if active || activeTurn == nil { personaActivity = active ? .thinking : .idle }

        case .utilityConfigUpdated:
            if let cfg = try? await client.getUtilityConfig() {
                utilityConfig = cfg
            }

        case .dynamicModulesUpdated:
            if let resp = try? await client.listDynamicModules() {
                dynamicModules = resp.modules
            }

        case .seqExpired: return
        case .modelsUpdated:
            if let id = payload["sessionId"] as? String, let ref = payload["modelRef"] as? String {
                sessionModels[id] = ref
                if id == mainSessionId { selectedModelRef = ref }
                if let raw = payload["effort"] as? String, let effort = ThinkingEffortPreference(rawValue: raw) {
                    sessionEfforts[id] = effort
                    if id == mainSessionId { selectedEffort = effort }
                }
            }
            if let cat = try? await client.fetchModelCatalog(), !Task.isCancelled {
                modelCatalog = cat
                if let model = activeCatalogModel { selectedEffort = model.clamp(selectedEffort) }
            }
        case .failoverNotice:
            if let toRef = payload["toRef"] as? String, !toRef.isEmpty {
                showToast("已自动切至备用线路：\(toRef)")
            }
        case .sessionsUpdated:
            if let refreshed = try? await client.sessions(), !Task.isCancelled {
                sessions = refreshed
                if !sessions.contains(where: { $0.id == mainSessionId }), mainSessionId != rootSessionId,
                   !workbench.inProgressSpaces.contains(where: { ($0.activeTasks + $0.endedTasks).contains { $0.id == mainSessionId } }) {
                    await switchSession(spaceId: nil, sessionId: rootSessionId)
                }
            }
        case .unknown: break
        }
    }

    func auditTurnEvent(_ type: String, session: String, turn: String, status: String = "") async {
        guard isUIAuditFixtureMode else { return }
        let payload = ["sessionId": session, "turnId": turn, "status": status]
        await processEventFrame(["payload": payload], typeStr: type)
    }

    private func resetTurns() {
        activeTurns.removeAll()
        stopStates.removeAll()
        lastEndedTurns.removeAll()
    }

    private func beginTurn(_ turn: ChatTurn) {
        let previous = activeTurns[turn.sessionId]
        guard previous != turn, lastEndedTurns[turn.sessionId] != turn else { return }
        if let previous {
            stopStates[previous] = nil
            discardStream(previous)
        }
        activeTurns[turn.sessionId] = turn
        guard turn.sessionId == mainSessionId else { return }
        personaActivity = .thinking
        if !isUIAuditFixtureMode {
            SunnyNotificationManager.shared.startOrUpdateLiveActivity(spaceId: activeSpaceId, sessionId: turn.sessionId,
                itemName: conversationTitle, phase: .thinking, statusTitle: "正在思考", latestSummary: "正在生成回复", forceImmediate: true)
        }
    }

    private func discardStream(_ turn: ChatTurn) {
        guard turn.sessionId == mainSessionId else { return }
        pendingEffortByTurn[turn.turnId] = nil
        messages.removeAll { $0.role == "assistant" && $0.isStreaming && $0.turnId == turn.turnId }
    }

    private func endTurn(_ turn: ChatTurn, status: String) {
        guard ["cancelled", "completed", "failed"].contains(status) else { return }
        discardStream(turn)
        guard activeTurns[turn.sessionId] == turn else { return }
        activeTurns[turn.sessionId] = nil
        stopStates[turn] = nil
        lastEndedTurns[turn.sessionId] = turn
        let cancelled = status == "cancelled"
        if !isUIAuditFixtureMode {
            let title = cancelled ? "已停止生成" : (status == "failed" ? "本轮生成失败" : "本轮已结束")
            SunnyNotificationManager.shared.finishLiveActivity(sessionId: turn.sessionId, summary: title, statusTitle: title)
        }
        guard turn.sessionId == mainSessionId else { return }
        personaActivity = pendingPermissions.isEmpty && pendingQuestionnaires.isEmpty ? .idle : .awaiting
        if cancelled { showToast("已停止生成") }
    }

    func stopGeneration(_ turn: ChatTurn) async {
        guard routeKind != .disconnected, activeTurn == turn, stopStates[turn] == nil else { return }
        let token = generation
        stopStates[turn] = .requesting
        do {
            if isUIAuditFixtureMode {
                try await UIAuditFixture.requestStop(turn, in: self)
            } else {
                try await client.cancelTurn(turn)
            }
            guard token == generation, activeTurns[turn.sessionId] == turn else { return }
            // 202 仅为受理，直到该回合的 ended 到达才结束生成。
            stopStates[turn] = .accepted
        } catch MaxminiClientError.invalidResponse(409, _) {
            guard token == generation, activeTurns[turn.sessionId] == turn else { return }
            stopStates[turn] = .expired
            if activeTurn == turn { showToast("本轮已结束或已请求停止") }
        } catch {
            guard token == generation, activeTurns[turn.sessionId] == turn else { return }
            stopStates[turn] = nil
            if activeTurn == turn { showToast("停止请求未确认，请重试") }
        }
    }

    private func ensureStreamingAssistantIndex(turnId: String) -> Int {
        if let idx = messages.lastIndex(where: { $0.role == "assistant" && $0.isStreaming && $0.turnId == turnId }) {
            return idx
        }
        let pendingEff = pendingEffortByTurn.removeValue(forKey: turnId)
        let msg = ChatMessageItem(
            id: "stream-\(turnId)-\(UUID().uuidString)",
            turnId: turnId,
            role: "assistant",
            stewardName: "Sunny",
            markdown: "",
            isStreaming: true,
            thinkingSummary: nil,
            effortMode: pendingEff?.mode,
            effortResolved: pendingEff?.resolved,
            effortReason: pendingEff?.reason,
            effortLatencyMs: pendingEff?.latencyMs,
            toolGroupLabel: nil,
            translatedMarkdown: nil,
            attachments: [],
            suggestions: [],
            createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
        messages.append(msg)
        return messages.count - 1
    }

    private func effortBadgeText(mode: String?, resolved: String?) -> String? {
        guard let resolved, !resolved.isEmpty else { return nil }
        let label = ThinkingEffortPreference.chineseLabel(forResolved: resolved)
        if mode == "auto" {
            return "自动 · \(label)"
        }
        return label
    }

    @discardableResult
    func sendMessageToSunny(_ text: String, spaceId: String? = nil, pendingAttachments: [PendingAttachmentDraft] = [], mode: String = "preempt") async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !pendingAttachments.isEmpty else { return false }
        guard routeKind != .disconnected, !isSending, !isSwitchingModel else { showToast("连接或发送尚未就绪"); return false }
        if isUIAuditFixtureMode { return true }
        guard pendingAttachments.allSatisfy({ !$0.data.isEmpty && $0.data.count <= 20 * 1024 * 1024 }) else { showToast("单个附件必须非空且不超过 20 MB"); return false }
        let sid = mainSessionId
        let token = generation
        let target = spaceId ?? activeSpaceId
        let effort = activeCatalogModel?.clamp(selectedEffort).rawValue ?? selectedEffort.rawValue
        let ids = pendingAttachments.map(\.id)
        var key = "ios_\(UUID().uuidString)"
        if let old = failedSend, old.session == sid, old.text == trimmed, old.ids == ids, old.mode == mode { key = old.key }
        isSending = true
        defer { if generation == token { isSending = false } }
        do {
            var uploaded: [MessageAttachmentDTO] = []
            for draft in pendingAttachments {
                guard generation == token else { return false }
                uploaded.append(try await client.uploadAttachment(name: draft.name, mimeType: draft.mimeType, data: draft.data))
            }
            guard token == generation, sid == mainSessionId else { return false }
            failedSend = (sid, trimmed, ids, mode, key)
            let result = try await client.sendMessage(sessionId: sid, text: trimmed, spaceId: target, clientMsgId: key, mode: mode, effort: effort, attachments: uploaded)
            guard token == generation, sid == mainSessionId, result.accepted else { return false }
            failedSend = nil
            if let title = result.suggestedTitle, !title.isEmpty { conversationTitle = title }
            let item = Self.message(result.userMessage)
            if !messages.contains(where: { $0.id == item.id }) {
                messages.insert(item, at: messages.firstIndex { $0.turnId == result.turnId } ?? messages.endIndex)
            }
            if result.runtimeStatus != "running" {
                showToast("消息已保存，宿主机未启动模型，请检查配置")
            } else if result.deduplicated != true, result.steerOutcome == "waited", activeTurn?.turnId != result.turnId,
                      lastEndedTurns[sid]?.turnId != result.turnId {
                showToast(mode == "next_turn" ? "消息已排队，将在下一轮发送" : "消息已排队，等待当前操作完成")
            }
            return true
        } catch {
            SunnyHaptics.gentleWarning()
            showToast("未确认发送，已保留草稿：\(error.localizedDescription)")
            return false
        }
    }

    func regenerateConversationTitle() async {
        guard routeKind != .disconnected, !messages.isEmpty else { return }
        let payloadMsgs = messages.suffix(6).map { (role: $0.role, content: $0.markdown) }
        if let res = try? await client.generateTitle(sessionId: mainSessionId, messages: payloadMsgs) {
            conversationTitle = res.title
            SunnyHaptics.crystallineTick()
        }
    }

    var activeModelRef: String {
        if !selectedModelRef.isEmpty { return selectedModelRef }
        if let p = modelCatalog?.roleBindings.primary, !p.isEmpty { return p }
        if let m = runtimeConfig?.model, !m.isEmpty { return m }
        return activeModels.first ?? "未配置模型"
    }

    var activeModelShortName: String {
        let ref = activeModelRef
        if let found = modelCatalog?.models.first(where: { $0.ref == ref || $0.modelId == ref }) {
            return found.displayName.replacingOccurrences(of: "group/", with: "")
        }
        if let slash = ref.lastIndex(of: "/") {
            return String(ref[ref.index(after: slash)...])
        }
        return ref
    }

    var activeCatalogModel: ModelCatalogEntryDTO? {
        let ref = activeModelRef
        return modelCatalog?.models.first(where: { $0.ref == ref || $0.modelId == ref })
    }

    func selectChatModel(_ item: ModelCatalogEntryDTO, role: ModelRole? = nil) async -> Bool {
        guard item.enabled, !isSwitchingModel, !isSending, routeKind != .disconnected else { return false }
        let id = mainSessionId
        let token = generation
        isSwitchingModel = true
        defer { isSwitchingModel = false }
        do {
            if let role {
                guard !isUIAuditFixtureMode else { return true }
                let catalog = try await client.setRoleModel(role: role.rawValue, ref: item.ref)
                guard generation == token, catalog.roleBindings.ref(for: role) == item.ref else { return false }
                modelCatalog = catalog
                if let model = activeCatalogModel { selectedEffort = model.clamp(selectedEffort) }
                showToast("已更新\(role.label)")
                return true
            }
            var effort = item.clamp(selectedEffort)
            if !isUIAuditFixtureMode {
                effort = try await client.setSessionModel(sessionId: id, modelRef: item.ref, effort: effort)
            }
            guard generation == token else { return false }
            sessionModels[id] = item.ref
            sessionEfforts[id] = effort
            guard mainSessionId == id else { return false }
            selectedModelRef = item.ref
            selectedEffort = effort
            showToast("已切换为 \(item.displayName)，下一轮生效")
            return true
        } catch {
            showToast("切换失败：\(error.localizedDescription)")
            return false
        }
    }

    func syncModelCatalog() async {
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        let token = generation
        do {
            let cat = try await client.syncMagpieCatalog(autoBindIfEmpty: true)
            guard generation == token else { return }
            modelCatalog = cat
            magpieStatus = cat.magpieStatus
            if let model = activeCatalogModel { selectedEffort = model.clamp(selectedEffort) }
            await refreshUsageDashboard()
            SunnyHaptics.messageLaunch()
            showToast("已同步 \(cat.models.count) 个模型与 \(cat.groups.count) 个路由组")
        } catch {
            SunnyHaptics.gentleWarning()
            showToast("同步模型目录失败：\(error.localizedDescription)")
        }
    }

    func refreshUsageDashboard() async {
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        let id = mainSessionId
        let token = generation
        async let dashboard = client.fetchFullUsageDashboard(sessionId: id)
        async let summary = client.fetchUsageSummary(sessionId: id)
        let (dash, sum) = await (try? dashboard, try? summary)
        guard token == generation, id == mainSessionId else { return }
        if let dash { usageDashboard = dash }
        if let sum { usageSummary = sum }
        if dash == nil && sum == nil { showToast("用量同步失败，请下拉刷新") }
        syncEcosystemSnapshots()
    }

    private func syncWaitingState() {
        if personaActivity == .awaiting && pendingPermissions.isEmpty && pendingQuestionnaires.isEmpty { personaActivity = .idle }
        syncEcosystemSnapshots()
    }

    private func resolvePermissions(_ ids: Set<String>) {
        pendingPermissions.removeAll { ids.contains($0.requestId) }
        SunnyNotificationManager.shared.removeApprovals(ids)
        syncWaitingState()
    }

    func decidePermission(_ req: PendingPermissionDTO, decision: String) async {
        guard routeKind != .disconnected, pendingPermissions.contains(req), !req.requestId.isEmpty, !req.sessionId.isEmpty,
              ["allowOnce", "allowAlways", "deny"].contains(decision), submitting.insert(req.id).inserted else { return }
        defer { submitting.remove(req.id) }
        if decision == "allowAlways" && !req.canAllowAlways { showToast("此操作不支持本会话授权"); return }
        if decision != "deny" {
            if case .unknown = req.riskKind { showToast("风险等级未知，请升级后处理"); return }
            if faceIDGuardEnabled && req.riskKind == .high {
                guard await SunnyBiometricGuard.authenticate(reason: "批准高危操作：\(req.toolName)") else { showToast("验证未通过，未批准操作"); return }
            }
        }
        guard routeKind != .disconnected, pendingPermissions.contains(req), req.expiresAtMs.map({ $0 > Int64(Date().timeIntervalSince1970 * 1000) }) ?? true else { showToast("该请求已失效"); return }
        if isUIAuditFixtureMode { pendingPermissions.removeAll { $0.id == req.id }; return }
        do {
            let token = generation
            let result = try await client.replyPermissionDetailed(req, decision: decision)
            guard generation == token else { return }
            var ids = Set(result.resolvedIds)
            if (result.conflict == true || result.deduplicated == true), let settled = result.authoritativeDecision {
                ids.insert(req.id)
                showToast("其他设备已处理：\(settled == "deny" ? "拒绝" : "批准")")
            } else if let reason = result.rejectedReason {
                showToast(reason.hasPrefix("allow_always") ? "此操作仅支持单次批准或拒绝" : "审批状态已变化，请刷新待办")
                return
            } else if !ids.contains(req.id) || result.decision != decision { showToast("审批未确认，请刷新待办"); return }
            resolvePermissions(ids)
            SunnyHaptics.messageLaunch()
        } catch { showToast("审批未确认，请重试：\(error.localizedDescription)") }
    }

    func submitQuestionnaire(_ q: PendingQuestionnaireDTO, answers: [QuestionnaireReplyAnswerDTO]) async -> Bool {
        guard routeKind != .disconnected, pendingQuestionnaires.contains(q), q.accepts(answers),
              q.expiresAtMs.map({ $0 > Int64(Date().timeIntervalSince1970 * 1000) }) ?? true,
              submitting.insert(q.id).inserted else { showToast("请检查问题和答案，或刷新待办"); return false }
        defer { submitting.remove(q.id) }
        do {
            if !isUIAuditFixtureMode {
                let token = generation
                let result = try await client.replyQuestionnaire(q, answers: answers)
                guard generation == token else { return false }
                guard result.ok || (result.alreadyAnswered == true && result.error == "questionnaire_already_answered") else {
                    showToast("问卷版本或所属对话已变化，答案已保留，请刷新待办")
                    return false
                }
                if result.alreadyAnswered == true { showToast("其他设备已回答，本次答案未覆盖原答复") }
            }
            pendingQuestionnaires.removeAll { $0.requestId == q.requestId }
            syncWaitingState()
            SunnyHaptics.messageLaunch()
            return true
        } catch { showToast("提交未确认，答案已保留：\(error.localizedDescription)"); return false }
    }
}
