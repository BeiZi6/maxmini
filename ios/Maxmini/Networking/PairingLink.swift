import Foundation

/// Parses `maxmini://connect?...` pairing URIs.
/// Accepts both canonical host parameters (`u`, `u2`, `id`, `k`, `lan`, `ts`, `code`)
/// and legacy shorthand aliases (`r`, `r2`, `d`, `k`, `lan`) for full forward/backward compatibility.
struct MaxminiPairingLink: Codable, Sendable, Equatable {
    let primaryRelayOrigin: String
    let backupRelayOrigin: String?
    let hostDeviceId: String
    let pairingSecretB64Url: String
    let lanAddress: String?
    let tailscaleAddress: String?
    let shortCode: String?

    init(
        primaryRelayOrigin: String,
        backupRelayOrigin: String? = nil,
        hostDeviceId: String,
        pairingSecretB64Url: String,
        lanAddress: String? = nil,
        tailscaleAddress: String? = nil,
        shortCode: String? = nil
    ) {
        self.primaryRelayOrigin = primaryRelayOrigin
        self.backupRelayOrigin = backupRelayOrigin
        self.hostDeviceId = hostDeviceId
        self.pairingSecretB64Url = pairingSecretB64Url
        self.lanAddress = lanAddress
        self.tailscaleAddress = tailscaleAddress
        self.shortCode = shortCode
    }

    var lanBaseURL: URL? {
        guard let lanAddress, !lanAddress.isEmpty else { return nil }
        if lanAddress.hasPrefix("http://") || lanAddress.hasPrefix("https://") {
            return URL(string: lanAddress)
        }
        return URL(string: "http://\(lanAddress)")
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
            backupRelayOrigin: map["u2"] ?? map["r2"],
            hostDeviceId: deviceId,
            pairingSecretB64Url: secret,
            lanAddress: map["lan"],
            tailscaleAddress: map["ts"],
            shortCode: map["code"]
        )
    }
}
