import Foundation

enum MaxminiRouteKind: String, Sendable {
    case disconnected
    case lanDirect
    case primaryVPSRelay
    case backupWorkersRelay

    var label: String {
        switch self {
        case .disconnected: return "未连接宿主机"
        case .lanDirect: return "局域网直连"
        case .primaryVPSRelay: return "云端直通中继"
        case .backupWorkersRelay: return "备用直通中继"
        }
    }
}

enum MaxminiClientError: Error, LocalizedError, Sendable {
    case notConnected
    case invalidResponse(Int, String)
    case deviceAuthRejected(String)
    case relayDisconnected
    case rpcTimeout(String)

    var errorDescription: String? {
        switch self {
        case .notConnected:
            return "No paired Sunny host is connected."
        case .invalidResponse(let code, let msg):
            return "Host HTTP \(code): \(msg)"
        case .deviceAuthRejected(let reason):
            return "设备校验未通过（令牌无效或已被宿主机吊销），请重新配对：\(reason)"
        case .relayDisconnected:
            return "中继连接已断开，请重试连接。"
        case .rpcTimeout(let path):
            return "中继请求超时：\(path)"
        }
    }
}

enum RelayScreenMessage: Sendable {
    case binaryFrame(Data)
    case controlJSON(Data)
    case closed(String?)
}

/// Direct LAN + Bare-IP Plaintext Direct Relay client with strict 2-Layer Device Authentication.
/// - Priority 1: LAN Direct HTTP REST + native WebSockets (`/ws/bunny/events`, `/ws/screen`)
/// - Priority 2: Primary VPS bare-IP Relay (`ws://<ip>:<port>/ws/client/<hostDeviceId>?clientId=...&token=...&mode=plain`)
/// - Priority 3: Backup Relay fallback
/// Once Layer-1 relay admission and Layer-2 host `device_auth` succeed, the persistent authenticated
/// WebSocket multiplexes REST (`http`/`http_response`), Sunny realtime events (`ws_event`), and
/// Remote Desktop (`screen_open`/`screen_frame`/`screen_input`/`screen_close`).
actor MaxminiClient {
    private static let clientDeviceIdKey = "maxmini.identity.clientDeviceId"
    private static let clientTokenPrefix = "maxmini.identity.clientToken."

    private var baseURL: URL?
    private var pairing: MaxminiPairingLink?
    private var clientName: String = "Sunny iPhone"
    private(set) var activeRoute: MaxminiRouteKind = .disconnected
    private var lastAuthError: String?

    private let session: URLSession
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()
    private let clientDeviceId: String

    // Persistent authenticated plain-direct relay state
    private var relayWS: URLSessionWebSocketTask?
    private var relayReceiveTask: Task<Void, Never>?
    private var relayPingTask: Task<Void, Never>?
    private var pendingHttpRpcs: [String: CheckedContinuation<(Int, Data), Error>] = [:]
    private var relayEventsContinuation: AsyncStream<Data>.Continuation?
    private var relayScreenContinuation: AsyncStream<RelayScreenMessage>.Continuation?

    init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 20
        cfg.waitsForConnectivity = false
        self.session = URLSession(configuration: cfg)

        if let existing = UserDefaults.standard.string(forKey: Self.clientDeviceIdKey), !existing.isEmpty {
            self.clientDeviceId = existing
        } else {
            let generated = "ios-\(UUID().uuidString.lowercased().prefix(12))"
            UserDefaults.standard.set(generated, forKey: Self.clientDeviceIdKey)
            self.clientDeviceId = generated
        }
    }

    func currentClientDeviceId() -> String {
        clientDeviceId
    }

    func latestAuthError() -> String? {
        lastAuthError
    }

    func savedClientToken(for hostDeviceId: String) -> String? {
        let token = UserDefaults.standard.string(forKey: Self.clientTokenPrefix + hostDeviceId)
        return (token?.isEmpty == false) ? token : nil
    }

    private func saveClientToken(_ token: String, for hostDeviceId: String) {
        guard !token.isEmpty else { return }
        UserDefaults.standard.set(token, forKey: Self.clientTokenPrefix + hostDeviceId)
    }

    func clearClientToken(for hostDeviceId: String) {
        UserDefaults.standard.removeObject(forKey: Self.clientTokenPrefix + hostDeviceId)
    }

    func configure(lanURL: URL?, pairing: MaxminiPairingLink?, clientName: String? = nil) {
        self.baseURL = lanURL ?? pairing?.lanBaseURL
        self.pairing = pairing
        if let clientName, !clientName.isEmpty {
            self.clientName = clientName
        }
        if let pairing, let preissued = pairing.preissuedClientToken, !preissued.isEmpty {
            saveClientToken(preissued, for: pairing.hostDeviceId)
        }
    }

    func disconnectRelay() {
        relayReceiveTask?.cancel()
        relayReceiveTask = nil
        relayPingTask?.cancel()
        relayPingTask = nil
        relayWS?.cancel(with: .normalClosure, reason: nil)
        relayWS = nil

        let pending = pendingHttpRpcs
        pendingHttpRpcs.removeAll()
        for (_, cont) in pending {
            cont.resume(throwing: MaxminiClientError.relayDisconnected)
        }

        relayEventsContinuation?.finish()
        relayEventsContinuation = nil
        relayScreenContinuation?.yield(.closed(nil))
        relayScreenContinuation?.finish()
        relayScreenContinuation = nil
    }

    /// Hedged dial: prefers LAN Direct `/healthz`, then falls back to Primary VPS bare-IP Relay
    /// and Backup Relay using Layer-1 relay admission + Layer-2 host `device_auth`.
    func probeAndConnect() async -> MaxminiRouteKind {
        disconnectRelay()
        lastAuthError = nil

        if let url = baseURL {
            if await probeHealth(url) {
                activeRoute = .lanDirect
                return .lanDirect
            }
        }

        if let pairing {
            switch await connectPlainRelay(relayOrigin: pairing.primaryRelayOrigin, pairing: pairing) {
            case .connected:
                activeRoute = .primaryVPSRelay
                return .primaryVPSRelay
            case .authRejected(let reason):
                lastAuthError = MaxminiClientError.deviceAuthRejected(reason).localizedDescription
                activeRoute = .disconnected
                return .disconnected
            case .unreachable:
                break
            }

            if let backup = pairing.backupRelayOrigin, !backup.isEmpty {
                switch await connectPlainRelay(relayOrigin: backup, pairing: pairing) {
                case .connected:
                    activeRoute = .backupWorkersRelay
                    return .backupWorkersRelay
                case .authRejected(let reason):
                    lastAuthError = MaxminiClientError.deviceAuthRejected(reason).localizedDescription
                    activeRoute = .disconnected
                    return .disconnected
                case .unreachable:
                    break
                }
            }
        }

        activeRoute = .disconnected
        return .disconnected
    }

    private func probeHealth(_ base: URL) async -> Bool {
        let healthURL = base.appendingPathComponent("healthz")
        var req = URLRequest(url: healthURL)
        req.timeoutInterval = 2.5
        do {
            let (_, resp) = try await session.data(for: req)
            return (resp as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    private enum RelayConnectOutcome {
        case connected
        case authRejected(String)
        case unreachable
    }

    /// Layer-1 Relay Admission + Layer-2 Host `device_auth` handshake.
    private func connectPlainRelay(relayOrigin: String, pairing: MaxminiPairingLink) async -> RelayConnectOutcome {
        let storedToken = savedClientToken(for: pairing.hostDeviceId)
        let authToken = storedToken ?? pairing.pairingSecretB64Url
        guard let wsURL = MaxminiPairingLink.plainRelayClientWebSocketURL(
            relayOrigin: relayOrigin,
            hostDeviceId: pairing.hostDeviceId,
            clientDeviceId: clientDeviceId,
            authToken: authToken
        ) else {
            return .unreachable
        }

        let ws = session.webSocketTask(with: wsURL)
        ws.resume()

        // Bounded 6s handshake watchdog so dead IPs fail fast
        let handshakeTimer = Task {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled {
                ws.cancel(with: .goingAway, reason: nil)
            }
        }
        defer { handshakeTimer.cancel() }

        do {
            let authFrame: [String: Any] = [
                "type": "device_auth",
                "hostDeviceId": pairing.hostDeviceId,
                "clientDeviceId": clientDeviceId,
                "clientName": clientName,
                "authToken": authToken,
                "pairingSecret": pairing.pairingSecretB64Url
            ]
            let authData = try JSONSerialization.data(withJSONObject: authFrame)
            guard let authText = String(data: authData, encoding: .utf8) else {
                ws.cancel(with: .goingAway, reason: nil)
                return .unreachable
            }
            try await ws.send(.string(authText))

            // Read frames until we get device_auth_ok or device_auth_error (skip relay control notices)
            for _ in 0..<8 {
                let msg = try await ws.receive()
                let rawData: Data
                switch msg {
                case .string(let s): rawData = Data(s.utf8)
                case .data(let d): rawData = d
                @unknown default: continue
                }
                guard let obj = Self.unwrapRelayJSONObject(rawData) else { continue }
                if let type = obj["type"] as? String {
                    if type == "device_auth_ok" {
                        if let issued = obj["issuedClientToken"] as? String, !issued.isEmpty {
                            saveClientToken(issued, for: pairing.hostDeviceId)
                        }
                        handshakeTimer.cancel()
                        attachAuthenticatedRelaySocket(ws, hostDeviceId: pairing.hostDeviceId)
                        return .connected
                    } else if type == "device_auth_error" {
                        let reason = (obj["reason"] as? String)
                            ?? (obj["message"] as? String)
                            ?? (obj["error"] as? String)
                            ?? "unauthorized_device"
                        if storedToken != nil {
                            clearClientToken(for: pairing.hostDeviceId)
                        }
                        ws.cancel(with: .policyViolation, reason: nil)
                        return .authRejected(reason)
                    }
                }
                // Relay-level explicit rejection (e.g. host offline or bad admission token)
                if let relayEvent = obj["relay"] as? String,
                   relayEvent == "auth_error" || relayEvent == "token_rejected" {
                    let reason = (obj["reason"] as? String) ?? relayEvent
                    ws.cancel(with: .policyViolation, reason: nil)
                    return .authRejected(reason)
                }
            }
            ws.cancel(with: .goingAway, reason: nil)
            return .unreachable
        } catch {
            ws.cancel(with: .goingAway, reason: nil)
            return .unreachable
        }
    }

    private func attachAuthenticatedRelaySocket(_ ws: URLSessionWebSocketTask, hostDeviceId: String) {
        relayWS = ws
        relayReceiveTask?.cancel()
        relayReceiveTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let msg = try await ws.receive()
                    let raw: Data
                    switch msg {
                    case .string(let s): raw = Data(s.utf8)
                    case .data(let d): raw = d
                    @unknown default: continue
                    }
                    await self?.handleAuthenticatedRelayFrame(raw, hostDeviceId: hostDeviceId)
                } catch {
                    await self?.handleRelaySocketDropped()
                    break
                }
            }
        }

        relayPingTask?.cancel()
        relayPingTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                guard !Task.isCancelled else { break }
                await self?.sendRelayKeepalivePing()
            }
        }
    }

    private func sendRelayKeepalivePing() {
        guard let ws = relayWS else { return }
        ws.sendPing { _ in }
    }

    private func handleRelaySocketDropped() {
        let pending = pendingHttpRpcs
        pendingHttpRpcs.removeAll()
        for (_, cont) in pending {
            cont.resume(throwing: MaxminiClientError.relayDisconnected)
        }
        relayEventsContinuation?.finish()
        relayEventsContinuation = nil
        relayScreenContinuation?.yield(.closed("relay_disconnected"))
        relayScreenContinuation?.finish()
        relayScreenContinuation = nil
        relayWS = nil
        if activeRoute == .primaryVPSRelay || activeRoute == .backupWorkersRelay {
            activeRoute = .disconnected
        }
    }

    private func handleAuthenticatedRelayFrame(_ rawData: Data, hostDeviceId: String) {
        guard let obj = Self.unwrapRelayJSONObject(rawData) else { return }

        // Handle mid-session revocation
        if let type = obj["type"] as? String, type == "device_auth_error" {
            let reason = (obj["reason"] as? String) ?? (obj["message"] as? String) ?? "device_revoked"
            clearClientToken(for: hostDeviceId)
            lastAuthError = MaxminiClientError.deviceAuthRejected(reason).localizedDescription
            let pending = pendingHttpRpcs
            pendingHttpRpcs.removeAll()
            for (_, cont) in pending {
                cont.resume(throwing: MaxminiClientError.deviceAuthRejected(reason))
            }
            disconnectRelay()
            activeRoute = .disconnected
            return
        }

        guard let kind = obj["kind"] as? String else { return }
        switch kind {
        case "http_response":
            guard let rpcId = obj["rpcId"] as? String,
                  let cont = pendingHttpRpcs.removeValue(forKey: rpcId) else { return }
            let status = (obj["status"] as? Int) ?? 200
            let bodyData = Self.serializeBodyToData(obj["body"])
            cont.resume(returning: (status, bodyData))

        case "ws_event":
            let streamName = (obj["stream"] as? String) ?? "bunny"
            let eventObj = obj["event"] ?? obj
            let eventData = Self.serializeBodyToData(eventObj)
            if streamName == "screen" {
                relayScreenContinuation?.yield(.controlJSON(eventData))
            } else {
                relayEventsContinuation?.yield(eventData)
            }

        case "screen_frame":
            if let b64 = (obj["frameBase64"] as? String)
                ?? (obj["mxsfBase64"] as? String)
                ?? (obj["jpegBase64"] as? String)
                ?? (obj["data"] as? String),
               let bin = Data(base64Encoded: b64) {
                relayScreenContinuation?.yield(.binaryFrame(bin))
            } else if let ctrl = obj["payload"] ?? obj["event"] {
                let data = Self.serializeBodyToData(ctrl)
                relayScreenContinuation?.yield(.controlJSON(data))
            } else if obj["type"] != nil {
                let data = Self.serializeBodyToData(obj)
                relayScreenContinuation?.yield(.controlJSON(data))
            }

        case "screen_event", "screen_status", "screen_ack":
            let ctrl = obj["payload"] ?? obj["event"] ?? obj
            let data = Self.serializeBodyToData(ctrl)
            relayScreenContinuation?.yield(.controlJSON(data))

        case "screen_close":
            let reason = obj["reason"] as? String
            relayScreenContinuation?.yield(.closed(reason))
            relayScreenContinuation?.finish()
            relayScreenContinuation = nil

        default:
            break
        }
    }

    private nonisolated static func unwrapRelayJSONObject(_ data: Data) -> [String: Any]? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        // Support relay wrapper `{ from, payload: "<json>" }` as well as direct flat JSON frames
        if let payloadStr = root["payload"] as? String,
           root["kind"] == nil,
           root["type"] == nil,
           let innerData = payloadStr.data(using: .utf8),
           let innerObj = try? JSONSerialization.jsonObject(with: innerData) as? [String: Any] {
            return innerObj
        }
        return root
    }

    private nonisolated static func serializeBodyToData(_ value: Any?) -> Data {
        guard let value, !(value is NSNull) else {
            return Data("{}".utf8)
        }
        if let s = value as? String {
            return Data(s.utf8)
        }
        if JSONSerialization.isValidJSONObject(value),
           let d = try? JSONSerialization.data(withJSONObject: value) {
            return d
        }
        return Data("\(value)".utf8)
    }

    private func sendRelayJSON(_ dict: [String: Any]) async throws {
        guard let ws = relayWS else {
            throw MaxminiClientError.relayDisconnected
        }
        let data = try JSONSerialization.data(withJSONObject: dict)
        guard let text = String(data: data, encoding: .utf8) else {
            throw MaxminiClientError.relayDisconnected
        }
        try await ws.send(.string(text))
    }

    // MARK: - Unified REST Dispatcher (LAN Direct HTTP or Plain-Direct Relay Tunnel)

    private func request<T: Decodable>(
        method: String,
        path: String,
        body: Data? = nil
    ) async throws -> T {
        if activeRoute == .primaryVPSRelay || activeRoute == .backupWorkersRelay {
            return try await requestViaRelay(method: method, path: path, body: body)
        }
        guard let baseURL else { throw MaxminiClientError.notConnected }
        guard let url = URL(string: path, relativeTo: baseURL) else {
            throw MaxminiClientError.invalidResponse(0, "Invalid path: \(path)")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue(clientDeviceId, forHTTPHeaderField: "X-Maxmini-Client-Id")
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

    private func requestViaRelay<T: Decodable>(
        method: String,
        path: String,
        body: Data? = nil
    ) async throws -> T {
        guard relayWS != nil else { throw MaxminiClientError.relayDisconnected }
        let rpcId = UUID().uuidString.lowercased()
        var headers: [String: String] = [
            "x-maxmini-client-id": clientDeviceId
        ]
        var bodyValue: Any? = nil
        if let body, !body.isEmpty {
            headers["content-type"] = "application/json"
            if let jsonObj = try? JSONSerialization.jsonObject(with: body) {
                bodyValue = jsonObj
            } else if let str = String(data: body, encoding: .utf8) {
                bodyValue = str
            }
        }
        var frame: [String: Any] = [
            "kind": "http",
            "rpcId": rpcId,
            "method": method,
            "path": path,
            "headers": headers
        ]
        if let bodyValue {
            frame["body"] = bodyValue
        }
        let frameData = try JSONSerialization.data(withJSONObject: frame)
        guard let frameText = String(data: frameData, encoding: .utf8) else {
            throw MaxminiClientError.relayDisconnected
        }

        let (status, data): (Int, Data) = try await withCheckedThrowingContinuation { cont in
            pendingHttpRpcs[rpcId] = cont
            Task { [weak self] in
                do {
                    try await self?.sendRawRelayText(frameText)
                } catch {
                    await self?.failPendingRpc(rpcId, error: error)
                }
            }
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(20))
                await self?.failPendingRpc(rpcId, error: MaxminiClientError.rpcTimeout(path))
            }
        }

        guard (200..<300).contains(status) else {
            let snippet = String(data: data.prefix(240), encoding: .utf8) ?? ""
            throw MaxminiClientError.invalidResponse(status, snippet)
        }
        return try decoder.decode(T.self, from: data)
    }

    private func sendRawRelayText(_ text: String) async throws {
        guard let ws = relayWS else { throw MaxminiClientError.relayDisconnected }
        try await ws.send(.string(text))
    }

    private func failPendingRpc(_ rpcId: String, error: Error) {
        if let cont = pendingHttpRpcs.removeValue(forKey: rpcId) {
            cont.resume(throwing: error)
        }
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

    func sendMessage(
        sessionId: String,
        text: String,
        spaceId: String?,
        effort: String? = "auto",
        attachments: [MessageAttachmentDTO] = []
    ) async throws -> (turnId: String, suggestedTitle: String?) {
        struct Payload: Encodable {
            let clientMsgId: String
            let text: String
            let spaceId: String?
            let effort: String?
            let attachments: [MessageAttachmentDTO]?
            let autoGenerateTitle: Bool
        }
        struct Resp: Decodable {
            let turnId: String
            let suggestedTitle: String?
        }
        let body = try encoder.encode(
            Payload(
                clientMsgId: "ios_\(UUID().uuidString)",
                text: text,
                spaceId: spaceId,
                effort: effort,
                attachments: attachments.isEmpty ? nil : attachments,
                autoGenerateTitle: true
            )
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

    // MARK: - WebSocket & Relay Multiplexed Streams

    func openEventsWebSocket(afterSeq: Int64) -> URLSessionWebSocketTask? {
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

    func openRelayEventsStream(afterSeq: Int64) -> AsyncStream<Data> {
        relayEventsContinuation?.finish()
        let stream = AsyncStream<Data> { continuation in
            self.relayEventsContinuation = continuation
        }
        let payload: [String: Any] = [
            "kind": "ws_subscribe",
            "stream": "bunny",
            "afterSeq": afterSeq
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let text = String(data: data, encoding: .utf8) {
            Task { [weak self] in
                try? await self?.sendRawRelayText(text)
            }
        }
        return stream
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

    func openRelayScreenStream() -> AsyncStream<RelayScreenMessage> {
        relayScreenContinuation?.finish()
        let stream = AsyncStream<RelayScreenMessage> { continuation in
            self.relayScreenContinuation = continuation
        }
        let hostId = pairing?.hostDeviceId ?? ""
        let cid = clientDeviceId
        let payload: [String: Any] = [
            "kind": "screen_open",
            "hostDeviceId": hostId,
            "clientDeviceId": cid
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let text = String(data: data, encoding: .utf8) {
            Task { [weak self] in
                try? await self?.sendRawRelayText(text)
            }
        }
        return stream
    }

    func sendRelayScreenInput(_ payloadData: Data) async {
        guard let obj = try? JSONSerialization.jsonObject(with: payloadData) else { return }
        try? await sendRelayJSON([
            "kind": "screen_input",
            "payload": obj
        ])
    }

    func closeRelayScreenStream() async {
        try? await sendRelayJSON([
            "kind": "screen_close"
        ])
        relayScreenContinuation?.finish()
        relayScreenContinuation = nil
    }

    // MARK: - V3 Real Harness Endpoints (Messages, Attachments, Magpie, Usage, Terminal, Space Context, QuickLook)

    func fetchMessages(sessionId: String) async throws -> [SessionMessageDTO] {
        struct Resp: Decodable { let messages: [SessionMessageDTO] }
        let encodedId = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let res: Resp = try await request(method: "GET", path: "/api/v1/bunny/sessions/\(encodedId)/messages")
        return res.messages
    }

    func uploadAttachment(name: String, mimeType: String, data: Data) async throws -> MessageAttachmentDTO {
        struct Payload: Encodable {
            let name: String
            let mimeType: String
            let dataBase64: String
        }
        let body = try encoder.encode(
            Payload(name: name, mimeType: mimeType, dataBase64: data.base64EncodedString())
        )
        return try await request(method: "POST", path: "/api/v1/bunny/attachments", body: body)
    }

    func fetchUsageSummary(sessionId: String?) async throws -> UsageSummaryDTO {
        let q = (sessionId ?? "").addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let path = q.isEmpty ? "/api/v1/usage/summary" : "/api/v1/usage/summary?sessionId=\(q)"
        return try await request(method: "GET", path: path)
    }

    func fetchMagpieStatus() async throws -> MagpieBridgeStatusDTO {
        try await request(method: "GET", path: "/api/v1/magpie/status")
    }

    func probeMagpie(autoBind: Bool = true, force: Bool = true) async throws -> MagpieProbeResponseDTO {
        struct Payload: Encodable { let autoBind: Bool; let force: Bool }
        let body = try encoder.encode(Payload(autoBind: autoBind, force: force))
        return try await request(method: "POST", path: "/api/v1/magpie/probe", body: body)
    }

    func execHostTerminal(command: String, cwd: String? = nil) async throws -> HostTerminalExecResultDTO {
        struct Payload: Encodable { let command: String; let cwd: String?; let timeoutMs: Int }
        let body = try encoder.encode(Payload(command: command, cwd: cwd, timeoutMs: 15_000))
        return try await request(method: "POST", path: "/api/v1/host/terminal/exec", body: body)
    }

    func stopAssignment(sessionId: String) async throws {
        struct Resp: Decodable { let state: String? }
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let _: Resp = try await request(method: "POST", path: "/api/v1/bunny/assignments/\(encoded)/stop", body: Data("{}".utf8))
    }

    func fetchSpaceContext(spaceId: String) async throws -> SpaceContextDocumentDTO {
        let encoded = spaceId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? spaceId
        return try await request(method: "GET", path: "/api/v1/bunny/spaces/\(encoded)/context")
    }

    func updateSpaceContext(spaceId: String, content: String, expectedRevision: Int) async throws -> SpaceContextDocumentDTO {
        struct Payload: Encodable { let content: String; let expectedRevision: Int }
        let encoded = spaceId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? spaceId
        let body = try encoder.encode(Payload(content: content, expectedRevision: expectedRevision))
        return try await request(method: "PUT", path: "/api/v1/bunny/spaces/\(encoded)/context", body: body)
    }

    /// Downloads raw file bytes directly over LAN when available for native QuickLook preview.
    func downloadDirectFileBytes(path: String) async throws -> Data {
        guard let base = lanBaseURL else {
            throw MaxminiClientError.notConnected
        }
        guard let url = URL(string: path, relativeTo: base) else {
            throw MaxminiClientError.invalidResponse(400, "invalid_path")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 20
        let (data, resp) = try await session.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw MaxminiClientError.invalidResponse(status, "file_download_failed")
        }
        return data
    }


    // MARK: - V3 Magpie Model Catalog & Full Usage Dashboard

    func fetchModelCatalog() async throws -> ModelCatalogSnapshotDTO {
        try await request(method: "GET", path: "/api/models/catalog")
    }

    func syncMagpieCatalog(autoBindIfEmpty: Bool = true) async throws -> ModelCatalogSnapshotDTO {
        struct Payload: Encodable { let autoBindIfEmpty: Bool }
        struct Resp: Decodable { let catalog: ModelCatalogSnapshotDTO }
        let body = try encoder.encode(Payload(autoBindIfEmpty: autoBindIfEmpty))
        let res: Resp = try await request(method: "POST", path: "/api/magpie/sync", body: body)
        return res.catalog
    }

    func setSessionModel(sessionId: String, modelRef: String, effort: String?, setAsPrimary: Bool = true) async throws {
        struct Payload: Encodable {
            let modelRef: String
            let effort: String?
            let setAsPrimary: Bool
        }
        struct Resp: Decodable { let modelRef: String? }
        let encodedId = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let body = try encoder.encode(Payload(modelRef: modelRef, effort: effort, setAsPrimary: setAsPrimary))
        let _: Resp = try await request(method: "PATCH", path: "/api/sessions/\(encodedId)/model", body: body)
    }

    func fetchFullUsageDashboard(sessionId: String?) async throws -> FullUsageDashboardDTO {
        let q = (sessionId ?? "").addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let path = q.isEmpty ? "/api/usage/dashboard" : "/api/usage/dashboard?sessionId=\(q)"
        return try await request(method: "GET", path: path)
    }

    func replyPermissionDetailed(requestId: String, decision: String) async throws -> PermissionReplyResultDTO {
        struct Payload: Encodable { let requestIds: [String]; let decision: String; let actorId: String }
        let body = try encoder.encode(Payload(requestIds: [requestId], decision: decision, actorId: "ios"))
        return try await request(method: "POST", path: "/api/v1/bunny/permissions/reply", body: body)
    }
}

