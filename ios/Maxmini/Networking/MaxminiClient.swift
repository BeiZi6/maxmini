import Foundation

enum MaxminiRouteKind: String, Sendable {
    case disconnected
    case lanDirect
    case primaryVPSRelay
    case backupWorkersRelay

    var label: String {
        switch self {
        case .disconnected: return "Offline (Preview Mode)"
        case .lanDirect: return "LAN Direct"
        case .primaryVPSRelay: return "VPS Relay (__maxmini_e2e__)"
        case .backupWorkersRelay: return "Cloudflare Relay (__maxmini_e2e__)"
        }
    }
}

enum MaxminiClientError: Error, LocalizedError {
    case notConnected
    case invalidResponse(Int, String)

    var errorDescription: String? {
        switch self {
        case .notConnected: return "No paired Maxmini host is connected."
        case .invalidResponse(let code, let msg): return "Host HTTP \(code): \(msg)"
        }
    }
}

/// Direct LAN + Hedged Dual-Relay client for maxmini-host HTTP REST & WebSockets.
actor MaxminiClient {
    private var baseURL: URL?
    private var pairing: MaxminiPairingLink?
    private(set) var activeRoute: MaxminiRouteKind = .disconnected

    private let session: URLSession
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 20
        cfg.waitsForConnectivity = false
        self.session = URLSession(configuration: cfg)
    }

    func configure(lanURL: URL?, pairing: MaxminiPairingLink?) {
        self.baseURL = lanURL ?? pairing?.lanBaseURL
        self.pairing = pairing
    }

    /// Hedged dial: races LAN direct /healthz first, then falls back to Primary VPS Relay
    /// and Backup Cloudflare Workers Relay via __maxmini_e2e__ handshake.
    func probeAndConnect() async -> MaxminiRouteKind {
        if let url = baseURL {
            if await probeHealth(url) {
                activeRoute = .lanDirect
                return .lanDirect
            }
        }
        if let pairing {
            if await probeRelayHandshake(relayOrigin: pairing.primaryRelayOrigin, pairing: pairing) {
                activeRoute = .primaryVPSRelay
                return .primaryVPSRelay
            }
            if let backup = pairing.backupRelayOrigin,
               await probeRelayHandshake(relayOrigin: backup, pairing: pairing) {
                activeRoute = .backupWorkersRelay
                return .backupWorkersRelay
            }
        }
        activeRoute = .disconnected
        return .disconnected
    }

    private func probeHealth(_ base: URL) async -> Bool {
        let healthURL = base.appendingPathComponent("healthz")
        var req = URLRequest(url: healthURL)
        req.timeoutInterval = 3.0
        do {
            let (_, resp) = try await session.data(for: req)
            return (resp as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    private func probeRelayHandshake(relayOrigin: String, pairing: MaxminiPairingLink) async -> Bool {
        guard let wsURL = URL(string: "\(relayOrigin.trimmingCharacters(in: CharacterSet(charactersIn: "/")))/client/\(pairing.hostDeviceId)") else {
            return false
        }
        let ws = session.webSocketTask(with: wsURL)
        ws.resume()
        defer { ws.cancel(with: .normalClosure, reason: nil) }
        do {
            let hs = MaxminiE2EClientHandshake(
                deviceId: "ios-\(UUID().uuidString.prefix(8))",
                pairingSecretB64Url: pairing.pairingSecretB64Url
            )
            let hiData = try encoder.encode(hs.makeInitiatorHi())
            if let text = String(data: hiData, encoding: .utf8) {
                try await ws.send(.string(text))
            }
            let message = try await ws.receive()
            let data: Data
            switch message {
            case .string(let s): data = Data(s.utf8)
            case .data(let d): data = d
            @unknown default: return false
            }
            let resp = try decoder.decode(E2EResponderHiFrame.self, from: data)
            let (okFrame, _) = try hs.acceptResponderHi(resp)
            let okData = try encoder.encode(okFrame)
            if let okText = String(data: okData, encoding: .utf8) {
                try await ws.send(.string(okText))
            }
            return true
        } catch {
            return false
        }
    }

    private func request<T: Decodable>(
        method: String,
        path: String,
        body: Data? = nil
    ) async throws -> T {
        guard let baseURL else { throw MaxminiClientError.notConnected }
        guard let url = URL(string: path, relativeTo: baseURL) else {
            throw MaxminiClientError.invalidResponse(0, "Invalid path \(path)")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            let snippet = String(data: data.prefix(240), encoding: .utf8) ?? ""
            throw MaxminiClientError.invalidResponse(code, snippet)
        }
        return try decoder.decode(T.self, from: data)
    }

    // MARK: - Sunny & Workbench Endpoints

    func bootstrap() async throws -> BootstrapResponseDTO {
        try await request(method: "GET", path: "/api/v1/bunny/bootstrap")
    }

    func workbench() async throws -> WorkbenchSnapshotDTO {
        try await request(method: "GET", path: "/api/v1/bunny/workbench")
    }

    func hostRoutes() async throws -> HostRoutesResponseDTO {
        try await request(method: "GET", path: "/api/v1/host/routes")
    }

    func workingState() async throws -> [WorkingStateItemDTO] {
        struct Wrap: Decodable { let entries: [WorkingStateItemDTO] }
        let res: Wrap = try await request(method: "GET", path: "/api/v1/bunny/working-state")
        return res.entries
    }

    func sendMessage(sessionId: String, text: String, spaceId: String?) async throws -> (turnId: String, suggestedTitle: String?) {
        struct Payload: Encodable {
            let clientMsgId: String
            let text: String
            let spaceId: String?
            let autoGenerateTitle: Bool
        }
        struct Resp: Decodable {
            let turnId: String
            let suggestedTitle: String?
        }
        let body = try encoder.encode(
            Payload(clientMsgId: "ios_\(UUID().uuidString)", text: text, spaceId: spaceId, autoGenerateTitle: true)
        )
        let encodedId = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let r: Resp = try await request(method: "POST", path: "/api/v1/bunny/sessions/\(encodedId)/messages", body: body)
        return (r.turnId, r.suggestedTitle)
    }

    func replyPermission(requestId: String, decision: String) async throws {
        struct Payload: Encodable { let requestIds: [String]; let decision: String }
        struct Resp: Decodable { let updated: Int? }
        let body = try encoder.encode(Payload(requestIds: [requestId], decision: decision))
        let _: Resp = try await request(method: "POST", path: "/api/v1/bunny/permissions/reply", body: body)
    }

    func replyQuestionnaire(requestId: String, answers: [QuestionnaireReplyAnswerDTO]) async throws {
        struct Payload: Encodable { let answers: [QuestionnaireReplyAnswerDTO]; let submittedAt: Int64 }
        struct Resp: Decodable { let ok: Bool }
        let body = try encoder.encode(Payload(answers: answers, submittedAt: Int64(Date().timeIntervalSince1970 * 1000)))
        let _: Resp = try await request(method: "POST", path: "/api/v1/bunny/questionnaires/\(requestId)/reply", body: body)
    }

    func listArtifacts() async throws -> [ArtifactRecordDTO] {
        struct Wrap: Decodable { let artifacts: [ArtifactRecordDTO] }
        let r: Wrap = try await request(method: "GET", path: "/api/v1/bunny/artifacts")
        return r.artifacts
    }

    func listHostFiles(dir: String = "") async throws -> HostFilesResponseDTO {
        let q = dir.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        return try await request(method: "GET", path: "/api/v1/host/files?dir=\(q)")
    }

    func createTerminalSession(cwd: String? = nil) async throws -> TerminalSessionDTO {
        struct Payload: Encodable { let cwd: String? }
        let body = try encoder.encode(Payload(cwd: cwd))
        return try await request(method: "POST", path: "/api/v1/host/terminal/sessions", body: body)
    }

    // MARK: - M2 Utility / Helper Model Endpoints

    func getUtilityConfig() async throws -> UtilityModelConfigDTO {
        try await request(method: "GET", path: "/api/v1/utility/config")
    }

    func updateUtilityConfig(_ config: UtilityModelConfigDTO) async throws -> UtilityModelConfigDTO {
        let body = try encoder.encode(config)
        return try await request(method: "PUT", path: "/api/v1/utility/config", body: body)
    }

    func testUtilityModel() async throws -> UtilityTestResultDTO {
        try await request(method: "POST", path: "/api/v1/utility/test", body: Data("{}".utf8))
    }

    func generateTitle(sessionId: String?, messages: [(role: String, content: String)]) async throws -> UtilityTitleResultDTO {
        struct Msg: Encodable { let role: String; let content: String }
        struct Payload: Encodable { let sessionId: String?; let messages: [Msg] }
        let body = try encoder.encode(Payload(sessionId: sessionId, messages: messages.map { Msg(role: $0.role, content: $0.content) }))
        return try await request(method: "POST", path: "/api/v1/utility/title", body: body)
    }

    func optimizePrompt(draft: String, mode: String = "chat") async throws -> UtilityPromptOptimizeResultDTO {
        struct Payload: Encodable { let draft: String; let mode: String }
        let body = try encoder.encode(Payload(draft: draft, mode: mode))
        return try await request(method: "POST", path: "/api/v1/utility/prompt/optimize", body: body)
    }

    func generatePrompt(goal: String, kind: String = "task", constraints: [String] = []) async throws -> UtilityPromptGenerateResultDTO {
        struct Payload: Encodable { let goal: String; let kind: String; let constraints: [String] }
        let body = try encoder.encode(Payload(goal: goal, kind: kind, constraints: constraints))
        return try await request(method: "POST", path: "/api/v1/utility/prompt/generate", body: body)
    }

    func generateSuggestions(assistantMessage: String) async throws -> UtilitySuggestionsResultDTO {
        struct Payload: Encodable { let assistantMessage: String }
        let body = try encoder.encode(Payload(assistantMessage: assistantMessage))
        return try await request(method: "POST", path: "/api/v1/utility/suggestions", body: body)
    }

    func summarizeSession(sessionId: String?, messages: [(role: String, content: String)], mode: String = "compact") async throws -> UtilitySummarizeResultDTO {
        struct Msg: Encodable { let role: String; let content: String }
        struct Payload: Encodable { let sessionId: String?; let messages: [Msg]; let mode: String }
        let body = try encoder.encode(Payload(sessionId: sessionId, messages: messages.map { Msg(role: $0.role, content: $0.content) }, mode: mode))
        return try await request(method: "POST", path: "/api/v1/utility/summarize", body: body)
    }

    func polishDictation(transcript: String) async throws -> UtilityDictationPolishResultDTO {
        struct Payload: Encodable { let transcript: String }
        let body = try encoder.encode(Payload(transcript: transcript))
        return try await request(method: "POST", path: "/api/v1/utility/dictation/polish", body: body)
    }

    func liveTranslate(blocks: [String], targetLanguage: String) async throws -> UtilityTranslateResultDTO {
        struct Payload: Encodable { let blocks: [String]; let targetLanguage: String }
        let body = try encoder.encode(Payload(blocks: blocks, targetLanguage: targetLanguage))
        return try await request(method: "POST", path: "/api/v1/utility/translate", body: body)
    }

    func summarizeToolGroup(tools: [(name: String, target: String?)], language: String = "zh") async throws -> UtilityToolGroupSummaryResultDTO {
        struct ToolItem: Encodable { let name: String; let target: String? }
        struct Payload: Encodable { let tools: [ToolItem]; let language: String }
        let body = try encoder.encode(Payload(tools: tools.map { ToolItem(name: $0.name, target: $0.target) }, language: language))
        return try await request(method: "POST", path: "/api/v1/utility/tool-group-summary", body: body)
    }

    func generateGitCommit(diffSummary: String, files: [String], language: String = "en") async throws -> UtilityGitCommitResultDTO {
        struct Payload: Encodable { let diffSummary: String; let files: [String]; let language: String; let conventional: Bool }
        let body = try encoder.encode(Payload(diffSummary: diffSummary, files: files, language: language, conventional: true))
        return try await request(method: "POST", path: "/api/v1/utility/git-commit", body: body)
    }

    func generateSlug(text: String, prefix: String = "feat") async throws -> UtilitySlugResultDTO {
        struct Payload: Encodable { let text: String; let prefix: String }
        let body = try encoder.encode(Payload(text: text, prefix: prefix))
        return try await request(method: "POST", path: "/api/v1/utility/slug", body: body)
    }

    func extractMemoryAndSkills(messages: [(role: String, content: String)], bashCommand: String?) async throws -> UtilityExtractResultDTO {
        struct Msg: Encodable { let role: String; let content: String }
        struct Payload: Encodable { let messages: [Msg]; let bashCommand: String? }
        let body = try encoder.encode(Payload(messages: messages.map { Msg(role: $0.role, content: $0.content) }, bashCommand: bashCommand))
        return try await request(method: "POST", path: "/api/v1/utility/extract", body: body)
    }

    // MARK: - M2.5 Decoupled Updates, Dynamic Modules & Short-Code Pairing

    func hostVersionStatus() async throws -> HostVersionStatusDTO {
        try await request(method: "GET", path: "/api/v1/host/version")
    }

    func fetchAgentSetupPrompt() async throws -> AgentSetupPromptResponseDTO {
        try await request(method: "GET", path: "/api/v1/host/setup-prompt")
    }

    func listDynamicModules() async throws -> DynamicModulesResponseDTO {
        try await request(method: "GET", path: "/api/v1/dynamic/modules")
    }

    func updateDynamicModule(moduleId: String, values: [String: DynamicValueDTO]) async throws -> DynamicModuleDTO {
        struct Payload: Encodable { let values: [String: DynamicValueDTO] }
        let body = try encoder.encode(Payload(values: values))
        let encodedId = moduleId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? moduleId
        return try await request(method: "PUT", path: "/api/v1/dynamic/config/\(encodedId)", body: body)
    }

    func executeDynamicAction(actionId: String) async throws -> DynamicActionResultDTO {
        let encodedId = actionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionId
        return try await request(method: "POST", path: "/api/v1/dynamic/actions/\(encodedId)", body: Data("{}".utf8))
    }

    func probeBeacon(at hostBaseURL: URL) async throws -> DiscoveryBeaconDTO {
        guard let url = URL(string: "/api/v1/discovery/beacon", relativeTo: hostBaseURL) else {
            throw MaxminiClientError.invalidResponse(0, "Invalid beacon URL")
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 4.0
        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            throw MaxminiClientError.invalidResponse(code, "Beacon unavailable")
        }
        return try decoder.decode(DiscoveryBeaconDTO.self, from: data)
    }

    func redeemShortCode(_ rawCode: String, at hostBaseURL: URL) async throws -> PairingRedeemResponseDTO {
        struct Payload: Encodable { let code: String }
        guard let url = URL(string: "/api/v1/pairing/redeem", relativeTo: hostBaseURL) else {
            throw MaxminiClientError.invalidResponse(0, "Invalid redeem URL")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try encoder.encode(Payload(code: MaxminiPairingLink.normalizeShortCode(rawCode)))
        let (data, resp) = try await session.data(for: req)
        let statusCode = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(statusCode) else {
            let snippet = String(data: data.prefix(240), encoding: .utf8) ?? "Invalid or expired short code"
            throw MaxminiClientError.invalidResponse(statusCode, snippet)
        }
        return try decoder.decode(PairingRedeemResponseDTO.self, from: data)
    }

    // MARK: - WebSocket Streams

    func openEventsWebSocket(afterSeq: Int) -> URLSessionWebSocketTask? {
        guard let baseURL, var comps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            return nil
        }
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        comps.path = "/ws/bunny/events"
        comps.queryItems = [URLQueryItem(name: "afterSeq", value: String(afterSeq))]
        guard let wsURL = comps.url else { return nil }
        let task = session.webSocketTask(with: wsURL)
        task.resume()
        return task
    }

    func fetchScreenTargets() async throws -> ScreenTargetsResponseDTO {
        try await request(method: "GET", path: "/api/v1/screen/targets")
    }

    func setScreenCurtain(enabled: Bool) async throws {
        struct Payload: Encodable { let enabled: Bool }
        struct Ack: Decodable { let ok: Bool? }
        let body = try encoder.encode(Payload(enabled: enabled))
        let _: Ack = try await request(method: "POST", path: "/api/v1/screen/curtain", body: body)
    }

    func openScreenWebSocket() -> URLSessionWebSocketTask? {
        guard let baseURL, var comps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            return nil
        }
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        comps.path = "/ws/screen"
        guard let wsURL = comps.url else { return nil }
        let task = session.webSocketTask(with: wsURL)
        task.resume()
        return task
    }
}
