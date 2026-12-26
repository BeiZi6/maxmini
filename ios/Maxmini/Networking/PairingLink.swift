import Foundation

/// Parses `maxmini://connect?...` pairing URIs and constructs Layer-1 plain-direct relay WebSocket URLs.
/// Accepts both canonical host parameters (`u`, `u2`, `id`, `k`, `lan`, `ts`, `code`, `t`)
/// and legacy shorthand aliases (`r`, `r2`, `d`, `k`, `lan`) for full forward/backward compatibility.
struct MaxminiPairingLink: Codable, Sendable, Equatable {
    let primaryRelayOrigin: String
    let backupRelayOrigin: String?
    let hostDeviceId: String
    let pairingSecretB64Url: String
    let lanAddress: String?
    let tailscaleAddress: String?
    let shortCode: String?
    let preissuedClientToken: String?

    init(
        primaryRelayOrigin: String,
        backupRelayOrigin: String? = nil,
        hostDeviceId: String,
        pairingSecretB64Url: String,
        lanAddress: String? = nil,
        tailscaleAddress: String? = nil,
        shortCode: String? = nil,
        preissuedClientToken: String? = nil
    ) {
        self.primaryRelayOrigin = primaryRelayOrigin
        self.backupRelayOrigin = backupRelayOrigin
        self.hostDeviceId = hostDeviceId
        self.pairingSecretB64Url = pairingSecretB64Url
        self.lanAddress = lanAddress
        self.tailscaleAddress = tailscaleAddress
        self.shortCode = shortCode
        self.preissuedClientToken = preissuedClientToken
    }

    var lanBaseURL: URL? { Self.lanURL(lanAddress ?? "") }

    static func lanURL(_ input: String) -> URL? {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty,
              let parts = URLComponents(string: raw.contains("://") ? raw : "http://\(raw)"),
              ["http", "https"].contains(parts.scheme?.lowercased() ?? ""),
              parts.host?.isEmpty == false, parts.user == nil, parts.password == nil,
              parts.path.isEmpty || parts.path == "/", parts.query == nil, parts.fragment == nil,
              (1...65535).contains(parts.port ?? 80) else { return nil }
        return parts.url
    }

    /// Normalizes a user-provided relay origin (`ws://ip:18787`, `http://ip:18787`, `https://...`, or bare `ip:18787`)
    /// into a clean WebSocket origin (`ws://...` or `wss://...`) with no trailing slash or path.
    static func normalizeRelayOrigin(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        if s.hasPrefix("http://") {
            s = "ws://" + s.dropFirst("http://".count)
        } else if s.hasPrefix("https://") {
            s = "wss://" + s.dropFirst("https://".count)
        } else if !s.hasPrefix("ws://") && !s.hasPrefix("wss://") {
            s = "ws://" + s
        }
        if var comps = URLComponents(string: s), let host = comps.host, !host.isEmpty {
            comps.path = ""
            comps.query = nil
            comps.fragment = nil
            if let normalized = comps.url?.absoluteString {
                return normalized.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            }
        }
        return s.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    /// Layer-1 Relay Admission WebSocket URL:
    /// `ws://<relayOrigin>/ws/client/<hostDeviceId>?clientId=<clientDeviceId>&token=<authToken>&mode=plain`
    static func plainRelayClientWebSocketURL(
        relayOrigin: String,
        hostDeviceId: String,
        clientDeviceId: String,
        authToken: String
    ) -> URL? {
        let normalized = normalizeRelayOrigin(relayOrigin)
        guard !normalized.isEmpty, var comps = URLComponents(string: normalized) else {
            return nil
        }
        guard let safeHostId = hostDeviceId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))), !safeHostId.isEmpty else { return nil }
        comps.percentEncodedPath = "/ws/client/\(safeHostId)"
        comps.queryItems = [
            URLQueryItem(name: "clientId", value: clientDeviceId),
            URLQueryItem(name: "token", value: authToken),
            URLQueryItem(name: "mode", value: "plain")
        ]
        return comps.url
    }

    func toConnectURI() -> String {
        var comps = URLComponents()
        comps.scheme = "maxmini"
        comps.host = "connect"
        var items: [URLQueryItem] = [
            URLQueryItem(name: "u", value: primaryRelayOrigin),
            URLQueryItem(name: "id", value: hostDeviceId),
            URLQueryItem(name: "k", value: pairingSecretB64Url)
        ]
        if let backupRelayOrigin, !backupRelayOrigin.isEmpty {
            items.append(URLQueryItem(name: "u2", value: backupRelayOrigin))
        }
        if let lanAddress, !lanAddress.isEmpty {
            items.append(URLQueryItem(name: "lan", value: lanAddress))
        }
        if let tailscaleAddress, !tailscaleAddress.isEmpty {
            items.append(URLQueryItem(name: "ts", value: tailscaleAddress))
        }
        if let shortCode, !shortCode.isEmpty {
            items.append(URLQueryItem(name: "code", value: shortCode))
        }
        if let preissuedClientToken, !preissuedClientToken.isEmpty {
            items.append(URLQueryItem(name: "t", value: preissuedClientToken))
        }
        comps.queryItems = items
        return comps.url?.absoluteString ?? "maxmini://connect"
    }

    static func normalizeShortCode(_ raw: String) -> String {
        raw.uppercased().filter { $0.isASCII && ($0.isNumber || $0.isLetter) }
    }

    static func formatShortCode(_ raw: String) -> String {
        let clean = normalizeShortCode(raw)
        if clean.count == 6 {
            return "\(clean.prefix(3))-\(clean.suffix(3))"
        }
        return clean
    }

    static func parse(_ raw: String) -> MaxminiPairingLink? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "maxmini",
              components.host?.lowercased() == "connect" else {
            return nil
        }
        let map = Dictionary(
            (components.queryItems ?? []).compactMap { item -> (String, String)? in
                guard let v = item.value, !v.isEmpty else { return nil }
                return (item.name, v)
            },
            uniquingKeysWith: { first, _ in first }
        )
        guard let primary = map["u"] ?? map["r"],
              let deviceId = map["id"] ?? map["d"],
              let secret = map["k"] else {
            return nil
        }
        return MaxminiPairingLink(
            primaryRelayOrigin: primary,
            backupRelayOrigin: map["u2"] ?? map["r2"] ?? map["b"],
            hostDeviceId: deviceId,
            pairingSecretB64Url: secret,
            lanAddress: map["lan"],
            tailscaleAddress: map["ts"],
            shortCode: map["code"],
            preissuedClientToken: map["t"] ?? map["token"]
        )
    }
}
