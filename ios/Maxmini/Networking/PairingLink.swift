import Foundation

/// Parses and represents a Maxmini pairing deep link:
/// maxmini://connect?r=<primaryRelay>&r2=<backupRelay>&d=<hostDeviceId>&k=<base64urlSecret>&lan=<host:port>
struct MaxminiPairingLink: Codable, Sendable, Equatable {
    let primaryRelayOrigin: String
    let backupRelayOrigin: String?
    let hostDeviceId: String
    let pairingSecretB64Url: String
    let lanAddress: String?

    var lanBaseURL: URL? {
        guard let lanAddress, !lanAddress.isEmpty else { return nil }
        if lanAddress.hasPrefix("http://") || lanAddress.hasPrefix("https://") {
            return URL(string: lanAddress)
        }
        return URL(string: "http://\(lanAddress)")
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
        guard let r = map["r"], let d = map["d"], let k = map["k"] else {
            return nil
        }
        return MaxminiPairingLink(
            primaryRelayOrigin: r,
            backupRelayOrigin: map["r2"],
            hostDeviceId: d,
            pairingSecretB64Url: k,
            lanAddress: map["lan"]
        )
    }
}
