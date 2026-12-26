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
        case .light: return "明"
        case .dark: return "暗"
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

    var mainSessionId: String = "mvs_sunny_root"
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

    var utilityConfig: UtilityModelConfigViewDTO = UtilityModelConfigViewDTO.defaultFallback
    var dynamicModules: [DynamicModuleSchemaDTO] = []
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
        screenController.attach(store: self)
        if args.contains("--ui-audit-fixture") {
            UIAuditFixture.apply(to: self, arguments: args)
            return
        }

        if let savedURI = UserDefaults.standard.string(forKey: Self.pairingURIKey),
           let parsed = MaxminiPairingLink.parse(savedURI) {
            self.pairingLink = parsed
            self.hostDisplayName = parsed.hostName ?? parsed.hostDeviceId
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
        switch host {
        case "voice":
            handleQuickAction("voice")
        case "desktop":
            handleQuickAction("desktop")
        case "workbench":
            selectedTab = .workbench
        case "space":
            if !pathId.isEmpty {
                selectedTab = .sunny
                Task { await switchSession(spaceId: pathId, sessionId: mainSessionId) }
            }
        case "session":
            if !pathId.isEmpty {
                selectedTab = .sunny
                Task { await switchSession(spaceId: activeSpaceId, sessionId: pathId) }
            }
        case "artifact":
            if let art = artifacts.first(where: { $0.id == pathId }) {
                selectedTab = .workspace
                Task { await openQuickLook(forArtifact: art) }
            }
        default:
            break
        }
    }

    func handleSpotlightActivity(_ userActivity: NSUserActivity) {
        guard let idStr = userActivity.userInfo?["kCSSearchableItemActivityIdentifier"] as? String,
              let url = URL(string: idStr) else { return }
        handleIncomingURL(url)
    }

    func applyPairingLink(_ link: MaxminiPairingLink, rawURI: String) {
        pairingLink = link
        UserDefaults.standard.set(rawURI, forKey: Self.pairingURIKey)
        if let lan = link.lanAddress, !lan.isEmpty {
            let normalized = lan.hasPrefix("http") ? lan : "http://\(lan)"
            lanHostInput = normalized
            savedVerifiedLanHostURL = normalized
            UserDefaults.standard.set(normalized, forKey: Self.verifiedLanHostKey)
        }
        hostDisplayName = link.hostName ?? link.hostDeviceId
        hasCompletedOnboarding = true
        showPairingSheet = false
        Task { await connectAndSync() }
    }

    func unpairCurrentHost() {
        eventStreamTask?.cancel()
        eventStreamTask = nil
        Task { await client.disconnectRelay() }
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
        pairingLink = link
        UserDefaults.standard.set(rawURI, forKey: Self.pairingURIKey)
        if let lan = link.lanAddress, !lan.isEmpty {
            let normalized = lan.hasPrefix("http") ? lan : "http://\(lan)"
            lanHostInput = normalized
            savedVerifiedLanHostURL = normalized
            UserDefaults.standard.set(normalized, forKey: Self.verifiedLanHostKey)
        }
        hostDisplayName = link.hostName ?? link.hostDeviceId
        hasCompletedOnboarding = true
        await connectAndSync()
        return routeKind != .disconnected
    }

    @discardableResult
    func connectDiscoveredLanHost(_ host: DiscoveredLanHost) async -> Bool {
        guard let url = host.baseURL else { return false }
        let normalized = url.absoluteString
        lanHostInput = normalized
        hostDisplayName = host.name
        let ok = await connectAndSync(verifyLanURL: url)
        if ok {
            savedVerifiedLanHostURL = normalized
            UserDefaults.standard.set(normalized, forKey: Self.verifiedLanHostKey)
            hasCompletedOnboarding = true
            SunnyNotificationManager.shared.requestAuthorizationIfNeeded()
        }
        return ok
    }

    func redeemShortCodeAndConnect(code: String, hostBaseURL: URL) async -> (ok: Bool, hostLabel: String, errorMessage: String?) {
        do {
            let redeemed = try await client.redeemShortCode(code: code, baseURL: hostBaseURL)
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
    func connectAndSync(verifyLanURL: URL? = nil) async -> Bool {
        guard !isUIAuditFixtureMode else { return true }
        let candidateLan = verifyLanURL ?? URL(string: lanHostInput.trimmingCharacters(in: .whitespacesAndNewlines))
        guard candidateLan != nil || pairingLink != nil else {
            routeKind = .disconnected
            return false
        }

        isConnecting = true
        defer { isConnecting = false }

        await client.configure(lanURL: candidateLan, pairing: pairingLink)
        let route = await client.probeAndConnect()
        routeKind = route

        guard route != .disconnected else {
            if let authErr = await client.latestAuthError(), !authErr.isEmpty {
                showToast("设备授权已失效：\(authErr)")
            }
            return false
        }

        isSyncing = true
        defer { isSyncing = false }

        do {
            let boot = try await client.bootstrap()
            if !boot.hostName.isEmpty {
                hostDisplayName = boot.hostName
            }
            if route == .lanDirect, let verified = candidateLan {
                savedVerifiedLanHostURL = verified.absoluteString
                UserDefaults.standard.set(verified.absoluteString, forKey: Self.verifiedLanHostKey)
            }
            mainSessionId = boot.mainSessionId.isEmpty ? "mvs_sunny_root" : boot.mainSessionId
            activeModels = boot.activeModels
            runtimeConfig = boot.runtime
            decisionConfig = boot.decision
            magpieStatus = boot.magpie
            if let cat = boot.modelCatalog {
                modelCatalog = cat
                if selectedModelRef.isEmpty { selectedModelRef = cat.roleBindings.primary }
            }
            usageSummary = boot.usageSummary
            if let d = boot.usageDashboard { usageDashboard = d }
            if let effRaw = boot.runtime?.effort, let parsedEff = ThinkingEffortPreference(rawValue: effRaw) {
                selectedEffort = parsedEff
            }
            workbench = boot.workbench
            pendingPermissions = boot.pendingPermissions
            pendingQuestionnaires = boot.pendingQuestionnaires
            lastSeq = boot.cursorSeq

            if let ver = boot.hostVersion { hostVersion = ver }
            if let pv = boot.protocolVersion { hostProtocolVersion = pv }
            if let minPv = boot.minClientProtocolVersion { hostMinClientProtocolVersion = minPv }
            if let caps = boot.capabilities { hostCapabilities = caps }
            if let mods = boot.dynamicModules { dynamicModules = mods }
            if let uCfg = boot.utilityModel { utilityConfig = uCfg }
            compatibilityStatus = HostCompatibilityStatus.evaluate(
                hostProtocol: hostProtocolVersion,
                minClientProtocol: hostMinClientProtocolVersion,
                hostVersion: hostVersion
            )

            async let wsTask = client.workingState()
            async let artTask = client.listArtifacts()
            async let filesTask = client.listHostFiles(dir: currentHostDir)
            async let promptTask = client.fetchAgentSetupPrompt()
            async let msgsTask = client.fetchMessages(sessionId: mainSessionId)

            if let ws = try? await wsTask { workingState = ws }
            if let art = try? await artTask { artifacts = art }
            if let files = try? await filesTask { hostFiles = files.entries }
            if let prompt = try? await promptTask, !prompt.promptText.isEmpty {
                agentSetupPromptText = prompt.promptText
            }
            if let fetchedMsgs = try? await msgsTask {
                messages = fetchedMsgs.map { dto in
                    ChatMessageItem(
                        id: dto.id,
                        turnId: dto.turnId,
                        role: dto.role,
                        stewardName: dto.stewardName ?? "Sunny",
                        markdown: dto.markdown ?? dto.text ?? "",
                        isStreaming: false,
                        thinkingSummary: nil,
                        toolGroupLabel: nil,
                        translatedMarkdown: nil,
                        attachments: dto.attachments ?? [],
                        suggestions: [],
                        createdAtMs: dto.createdAtMs ?? Int64(Date().timeIntervalSince1970 * 1000)
                    )
                }
            }

            syncEcosystemSnapshots()
            startEventStream(route: route)
            SunnyNotificationManager.shared.requestAuthorizationIfNeeded()
            return true
        } catch {
            routeKind = .disconnected
            showToast("宿主机同步失败：\(error.localizedDescription)")
            return false
        }
    }

    func switchSession(spaceId: String?, sessionId: String) async {
        activeSpaceId = spaceId
        mainSessionId = sessionId.isEmpty ? "mvs_sunny_root" : sessionId
        if let sp = workbench.inProgressSpaces.first(where: { $0.spaceId == spaceId }) {
            conversationTitle = sp.name
        } else if let sp = workbench.inactiveSpaces.first(where: { $0.spaceId == spaceId }) {
            conversationTitle = sp.name
        } else {
            conversationTitle = "Sunny"
        }
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        if let fetched = try? await client.fetchMessages(sessionId: mainSessionId) {
            messages = fetched.map { dto in
                ChatMessageItem(
                    id: dto.id,
                    turnId: dto.turnId,
                    role: dto.role,
                    stewardName: dto.stewardName ?? "Sunny",
                    markdown: dto.markdown ?? dto.text ?? "",
                    isStreaming: false,
                    thinkingSummary: nil,
                    toolGroupLabel: nil,
                    translatedMarkdown: nil,
                    attachments: dto.attachments ?? [],
                    suggestions: [],
                    createdAtMs: dto.createdAtMs ?? Int64(Date().timeIntervalSince1970 * 1000)
                )
            }
        }
        await refreshUsageSummary()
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
        if let summary = try? await client.fetchUsageSummary(sessionId: mainSessionId) {
            usageSummary = summary
            syncEcosystemSnapshots()
        }
    }

    func stopAssignment(_ sessionId: String) async {
        guard routeKind != .disconnected else { return }
        do {
            try await client.stopAssignment(sessionId: sessionId)
            SunnyHaptics.crystallineTick()
            if let wb = try? await client.workbench() {
                workbench = wb
                syncEcosystemSnapshots()
            }
            showToast("已停止子任务")
        } catch {
            showToast("停止失败：\(error.localizedDescription)")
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
        let encoded = artifact.path.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? artifact.path
        if let bytes = try? await client.downloadDirectFileBytes(path: "/api/v1/host/file?path=\(encoded)") {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(artifact.name)
            try? bytes.write(to: tmp)
            quickLookPreviewURL = tmp
        } else {
            showToast("暂无法获取该文件预览（需局域网直连）")
        }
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
        let encoded = attachment.attachmentId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? attachment.attachmentId
        if let bytes = try? await client.downloadDirectFileBytes(path: "/api/v1/bunny/attachments/\(encoded)") {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(attachment.name)
            try? bytes.write(to: tmp)
            quickLookPreviewURL = tmp
        } else {
            showToast("暂无法加载附件预览")
        }
    }

    private func syncEcosystemSnapshots() {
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

    private func startEventStream(route: MaxminiRouteKind) {
        eventStreamTask?.cancel()
        eventStreamTask = Task { [weak self] in
            guard let self else { return }
            if route == .primaryVPSRelay || route == .backupWorkersRelay {
                let stream = await self.client.openRelayEventsStream(afterSeq: self.lastSeq)
                for await frameData in stream {
                    if Task.isCancelled { break }
                    await self.handleEventPayloadData(frameData)
                }
                return
            }

            guard let ws = await self.client.openEventsWebSocket(afterSeq: self.lastSeq) else { return }
            while !Task.isCancelled {
                do {
                    let msg = try await ws.receive()
                    let raw: Data
                    switch msg {
                    case .string(let s): raw = Data(s.utf8)
                    case .data(let d): raw = d
                    @unknown default: continue
                    }
                    await self.handleEventPayloadData(raw)
                } catch {
                    try? await Task.sleep(for: .seconds(2))
                    break
                }
            }
        }
    }

    private func handleEventPayloadData(_ raw: Data) async {
        guard let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let typeStr = obj["type"] as? String else { return }
        if let seq = obj["seq"] as? Int64 {
            lastSeq = max(lastSeq, seq)
        } else if let seqInt = obj["seq"] as? Int {
            lastSeq = max(lastSeq, Int64(seqInt))
        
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
}

        let payload = obj["payload"] as? [String: Any] ?? [:]
        let event = BunnyEventKind(rawValue: typeStr)

        switch event {
        case .threadTitleUpdated:
            if let newTitle = payload["title"] as? String, !newTitle.isEmpty {
                conversationTitle = newTitle
            }

        case .effortDecided:
            let turnId = payload["turnId"] as? String ?? ""
            let mode = payload["mode"] as? String ?? "auto"
            let resolved = payload["resolvedEffort"] as? String ?? ""
            let reason = payload["reason"] as? String ?? ""
            let latencyMs = payload["latencyMs"] as? Int ?? 0
            if !turnId.isEmpty {
                pendingEffortByTurn[turnId] = (mode, resolved, reason, latencyMs)
            }
            if let idx = messages.lastIndex(where: { $0.role == "assistant" && ($0.turnId == turnId || $0.isStreaming) }) {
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
            let sessionId = payload["sessionId"] as? String ?? ""
            guard sessionId.isEmpty || sessionId == mainSessionId else { return }
            let turnId = payload["turnId"] as? String ?? ""
            let md = payload["markdown"] as? String ?? ""
            let finalSummary: String
            if let idx = messages.lastIndex(where: { $0.role == "assistant" && ($0.turnId == turnId || $0.isStreaming) }) {
                if !md.isEmpty { messages[idx].markdown = md }
                messages[idx].isStreaming = false
                finalSummary = messages[idx].markdown.split(separator: "\n").first.map(String.init) ?? "回复已完成"
            } else if !md.isEmpty {
                let pendingEff = pendingEffortByTurn.removeValue(forKey: turnId)
                let item = ChatMessageItem(
                    id: payload["segmentId"] as? String ?? UUID().uuidString,
                    turnId: turnId.isEmpty ? nil : turnId,
                    role: "assistant",
                    stewardName: "Sunny",
                    markdown: md,
                    isStreaming: false,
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
                messages.append(item)
                finalSummary = md.split(separator: "\n").first.map(String.init) ?? "回复已完成"
            } else {
                finalSummary = "已完成"
            }
            personaActivity = .idle
            SunnyNotificationManager.shared.finishLiveActivity(summary: finalSummary)
            SunnyNotificationManager.shared.postTaskCompletedNotification(
                sessionId: mainSessionId,
                spaceId: activeSpaceId,
                itemName: conversationTitle,
                summary: finalSummary
            )
            Task { await refreshUsageSummary() }

        case .workbenchSpaceUpdated, .workbenchTaskUpdated:
            if let wb = try? await client.workbench() {
                workbench = wb
                syncEcosystemSnapshots()
            }

        case .deliverablesAttached:
            if let art = try? await client.listArtifacts() {
                artifacts = art
                syncEcosystemSnapshots()
            }

        case .permissionAsk:
            if let data = try? JSONSerialization.data(withJSONObject: payload),
               let req = try? JSONDecoder().decode(PendingPermissionDTO.self, from: data),
               !pendingPermissions.contains(where: { $0.requestId == req.requestId }) {
                pendingPermissions.append(req)
                personaActivity = .awaiting
                SunnyHaptics.gentleWarning()
                SunnyNotificationManager.shared.postApprovalNotification(req, itemName: conversationTitle)
                SunnyNotificationManager.shared.startOrUpdateLiveActivity(
                    spaceId: req.spaceId ?? activeSpaceId,
                    sessionId: req.sessionId.isEmpty ? mainSessionId : req.sessionId,
                    itemName: conversationTitle,
                    phase: .awaitingApproval,
                    statusTitle: "等待你的审批",
                    latestSummary: "\(req.toolName)：\(req.summary)",
                    forceImmediate: true
                )
            }

        case .permissionResolved:
            if let ids = payload["requestIds"] as? [String] {
                let idSet = Set(ids)
                pendingPermissions.removeAll { idSet.contains($0.requestId) }
            } else if let resolvedIds = payload["resolvedIds"] as? [String] {
                let idSet = Set(resolvedIds)
                pendingPermissions.removeAll { idSet.contains($0.requestId) }
            }
            if pendingPermissions.isEmpty && personaActivity == .awaiting {
                personaActivity = .idle
            }

        case .questionnaireAsk:
            if let data = try? JSONSerialization.data(withJSONObject: payload),
               let q = try? JSONDecoder().decode(PendingQuestionnaireDTO.self, from: data),
               !pendingQuestionnaires.contains(where: { $0.requestId == q.requestId }) {
                pendingQuestionnaires.append(q)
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
            if let reqId = payload["requestId"] as? String {
                pendingQuestionnaires.removeAll { $0.requestId == reqId }
            }

        case .usageUpdated:
            Task { await refreshUsageSummary() }

        case .magpieStatus:
            if let statusObj = payload["status"],
               let data = try? JSONSerialization.data(withJSONObject: statusObj),
               let st = try? JSONDecoder().decode(MagpieBridgeStatusDTO.self, from: data) {
                magpieStatus = st
            }

        case .typing:
            let active = payload["active"] as? Bool ?? false
            personaActivity = active ? .thinking : .idle

        case .utilityConfigUpdated:
            if let cfg = try? await client.getUtilityConfig() {
                utilityConfig = cfg
            }

        case .dynamicModulesUpdated:
            if let resp = try? await client.listDynamicModules() {
                dynamicModules = resp.modules
            }

        case .seqExpired:
            await connectAndSync()

        case .modelsUpdated:
            if let cat = try? await client.fetchModelCatalog() { modelCatalog = cat }
        case .failoverNotice:
            if let toRef = payload["toRef"] as? String, !toRef.isEmpty {
                showToast("已自动切至备用线路：\(toRef)")
            }
        case .sessionsUpdated, .unknown:
            break
        }
    }

    private func ensureStreamingAssistantIndex(turnId: String) -> Int {
        if let idx = messages.lastIndex(where: { $0.role == "assistant" && ($0.isStreaming || (!turnId.isEmpty && $0.turnId == turnId)) }) {
            if !turnId.isEmpty && messages[idx].turnId == nil {
                messages[idx].turnId = turnId
            }
            return idx
        }
        let pendingEff = pendingEffortByTurn.removeValue(forKey: turnId)
        let msg = ChatMessageItem(
            id: turnId.isEmpty ? "stream-\(UUID().uuidString.prefix(8))" : "stream-\(turnId)",
            turnId: turnId.isEmpty ? nil : turnId,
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
            return "Auto · \(label)"
        }
        return label
    }

    func sendMessageToSunny(
        _ text: String,
        spaceId: String? = nil,
        pendingAttachments: [PendingAttachmentDraft] = []
    ) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !pendingAttachments.isEmpty else { return }

        guard routeKind != .disconnected else {
            SunnyHaptics.gentleWarning()
            showToast("宿主机未连接，请先在设置中配对或重连")
            return
        }

        var uploaded: [MessageAttachmentDTO] = []
        if !pendingAttachments.isEmpty {
            if isUIAuditFixtureMode {
                uploaded = pendingAttachments.map {
                    MessageAttachmentDTO(name: $0.name, mimeType: $0.mimeType, sizeBytes: $0.data.count, isImage: $0.isImage)
                }
            } else {
                for draft in pendingAttachments {
                    do {
                        let rec = try await client.uploadAttachment(
                            name: draft.name,
                            mimeType: draft.mimeType,
                            data: draft.data
                        )
                        uploaded.append(rec)
                    } catch {
                        SunnyHaptics.gentleWarning()
                        showToast("附件上传失败（\(draft.name)）：\(error.localizedDescription)")
                        return
                    }
                }
            }
        }

        let userMsg = ChatMessageItem(
            id: UUID().uuidString,
            role: "user",
            stewardName: "你",
            markdown: trimmed,
            isStreaming: false,
            thinkingSummary: nil,
            toolGroupLabel: nil,
            translatedMarkdown: nil,
            attachments: uploaded,
            suggestions: [],
            createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
        messages.append(userMsg)
        personaActivity = .thinking

        SunnyNotificationManager.shared.startOrUpdateLiveActivity(
            spaceId: spaceId ?? activeSpaceId,
            sessionId: mainSessionId,
            itemName: conversationTitle,
            phase: .thinking,
            statusTitle: "正在思考",
            latestSummary: trimmed.isEmpty ? "正在分析发送的 \(uploaded.count) 个附件…" : trimmed,
            effortBadge: selectedEffort == .auto ? "Auto" : selectedEffort.shortBadge,
            forceImmediate: true
        )

        if isUIAuditFixtureMode {
            personaActivity = .idle
            return
        }

        do {
            let res = try await client.sendMessage(
                sessionId: mainSessionId,
                text: trimmed,
                spaceId: spaceId ?? activeSpaceId,
                effort: selectedEffort.rawValue,
                attachments: uploaded
            )
            if let suggested = res.suggestedTitle, !suggested.isEmpty {
                conversationTitle = suggested
            }
            if !res.turnId.isEmpty {
                _ = ensureStreamingAssistantIndex(turnId: res.turnId)
            }
        } catch {
            personaActivity = .idle
            SunnyHaptics.gentleWarning()
            SunnyNotificationManager.shared.reconcileOrphanActivities(hasActiveWork: false)
            showToast("发送失败：\(error.localizedDescription)")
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

    func selectChatModel(_ item: ModelCatalogEntryDTO) async {
        selectedModelRef = item.ref
        if selectedEffort != .auto {
            if !item.reasoning || item.supportedEfforts.isEmpty {
                selectedEffort = .auto
            } else if !item.supportedEfforts.contains(where: { $0.caseInsensitiveCompare(selectedEffort.rawValue) == .orderedSame }) {
                selectedEffort = .auto
            }
        }
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        do {
            try await client.setSessionModel(
                sessionId: mainSessionId,
                modelRef: item.ref,
                effort: selectedEffort.rawValue,
                setAsPrimary: true
            )
            if let cat = try? await client.fetchModelCatalog() {
                modelCatalog = cat
            }
            showToast("已切换模型为 \(item.displayName)")
        } catch {
            SunnyHaptics.gentleWarning()
            showToast("切换模型失败：\(error.localizedDescription)")
        }
    }

    func syncModelCatalog() async {
        guard routeKind != .disconnected, !isUIAuditFixtureMode else { return }
        do {
            let cat = try await client.syncMagpieCatalog(autoBindIfEmpty: true)
            modelCatalog = cat
            magpieStatus = cat.magpieStatus
            if selectedModelRef.isEmpty { selectedModelRef = cat.roleBindings.primary }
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
        if let dash = try? await client.fetchFullUsageDashboard(sessionId: mainSessionId) {
            usageDashboard = dash
        }
        if let sum = try? await client.fetchUsageSummary(sessionId: mainSessionId) {
            usageSummary = sum
        }
    }

    func decidePermission(_ req: PendingPermissionDTO, decision: String) async {
        if faceIDGuardEnabled && decision != "deny" && req.riskLevel.lowercased() == "high" {
            let passed = await SunnyBiometricGuard.authenticate(reason: "验证面容 ID 以批准电脑端高危操作：\(req.toolName)")
            guard passed else {
                SunnyHaptics.gentleWarning()
                showToast("面容验证未通过，已取消放行")
                return
            }
        }
        if isUIAuditFixtureMode {
            pendingPermissions.removeAll { $0.requestId == req.requestId }
            SunnyHaptics.messageLaunch()
            return
        }
        guard routeKind != .disconnected else {
            SunnyHaptics.gentleWarning()
            showToast("宿主机未连接，无法提交审批")
            return
        }
        do {
            let res = try await client.replyPermissionDetailed(requestId: req.requestId, decision: decision)
            if let rej = res.rejectedReason, !rej.isEmpty {
                SunnyHaptics.gentleWarning()
                showToast("服务端拒绝扩大授权：\(rej)")
                return
            }
            let removed = Set(res.resolvedIds + [req.requestId])
            pendingPermissions.removeAll { removed.contains($0.requestId) }
            if res.conflict == true, let auth = res.authoritativeDecision {
                showToast("该请求已由其他设备决策：\(auth)")
            } else {
                SunnyHaptics.messageLaunch()
            }
        } catch {
            SunnyHaptics.gentleWarning()
            showToast("审批提交失败，请重试：\(error.localizedDescription)")
        }
    }

    func submitQuestionnaire(_ q: PendingQuestionnaireDTO, answers: [QuestionnaireReplyAnswerDTO]) async -> Bool {
        if isUIAuditFixtureMode {
            pendingQuestionnaires.removeAll { $0.requestId == q.requestId }
            SunnyHaptics.messageLaunch()
            return true
        }
        guard routeKind != .disconnected else {
            SunnyHaptics.gentleWarning()
            showToast("宿主机未连接，无法提交回答")
            return false
        }
        do {
            try await client.replyQuestionnaire(requestId: q.requestId, answers: answers)
            pendingQuestionnaires.removeAll { $0.requestId == q.requestId }
            SunnyHaptics.messageLaunch()
            return true
        } catch {
            SunnyHaptics.gentleWarning()
            showToast("提交问卷失败，请检查各题后重试：\(error.localizedDescription)")
            return false
        }
    }
}
