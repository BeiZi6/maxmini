import Foundation
import Network
import Observation

struct DiscoveredLanHost: Identifiable, Sendable, Equatable {
    let id: String
    let name: String
    let hostAddress: String
    let port: Int
    let hostVersion: String
    let protocolVersion: Int
    let deviceId: String?

    var baseURL: URL? {
        URL(string: "http://\(hostAddress):\(port)")
    }
}

/// Discovers nearby running Maxmini hosts over local Wi-Fi via Bonjour (`_maxmini._tcp`).
/// Discovered hosts appear as luminous orbiting stars inside OrbitalPairingView.
@Observable
@MainActor
final class LanHostDiscovery {
    var discoveredHosts: [DiscoveredLanHost] = []
    var isScanning: Bool = false
    var statusNote: String = "正在扫描局域网宿主机…"

    private var browser: NWBrowser?
    private let queue = DispatchQueue(label: "app.maxmini.lan-discovery", qos: .userInitiated)

    func start() {
        guard browser == nil else { return }
        isScanning = true
        statusNote = "正在搜寻同一局域网内的 Sunny 宿主机…"

        let params = NWParameters.tcp
        params.includePeerToPeer = true
        let descriptor = NWBrowser.Descriptor.bonjourWithTXTRecord(
            type: MaxminiProtocolConstants.bonjourServiceType,
            domain: nil
        )
        let newBrowser = NWBrowser(for: descriptor, using: params)

        newBrowser.stateUpdateHandler = { [weak self] state in
            Task { @MainActor [weak self] in
                guard let self else { return }
                switch state {
                case .ready:
                    self.isScanning = true
                    self.statusNote = self.discoveredHosts.isEmpty
                        ? "正在搜寻同一局域网内的 Sunny 宿主机…"
                        : "已发现 \(self.discoveredHosts.count) 台局域网宿主机"
                case .failed(let error):
                    self.isScanning = false
                    self.statusNote = "局域网发现暂不可用，可使用扫码或 6 位短码"
                case .cancelled:
                    self.isScanning = false
                default:
                    break
                }
            }
        }

        newBrowser.browseResultsChangedHandler = { [weak self] results, _ in
            let parsed = results.compactMap { Self.parseBrowseResult($0) }
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.discoveredHosts = parsed
                self.statusNote = parsed.isEmpty
                    ? "正在搜寻同一局域网内的 Sunny 宿主机…"
                    : "已发现 \(parsed.count) 台局域网宿主机"
            }
        }

        self.browser = newBrowser
        newBrowser.start(queue: queue)
    }

    func stop() {
        browser?.cancel()
        browser = nil
        isScanning = false
    }

    nonisolated private static func parseBrowseResult(_ result: NWBrowser.Result) -> DiscoveredLanHost? {
        guard case .service(let name, _, let domain, _) = result.endpoint else {
            return nil
        }
        var txtMap: [String: String] = [:]
        if case .bonjour(let txt) = result.metadata {
            for key in ["id", "name", "ver", "proto", "port", "ip"] {
                if let val = txt[key] {
                    txtMap[key] = val
                }
            }
        }
        let displayName = txtMap["name"] ?? name
        let port = Int(txtMap["port"] ?? "18788") ?? 18788
        let hostAddr: String
        if let ip = txtMap["ip"], !ip.isEmpty {
            hostAddr = ip
        } else {
            let cleanHost = name.lowercased().replacingOccurrences(of: " ", with: "-")
            let cleanDomain = domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))
            hostAddr = "\(cleanHost).\(cleanDomain.isEmpty ? "local" : cleanDomain)"
        }
        let ver = txtMap["ver"] ?? "0.2.5"
        let proto = Int(txtMap["proto"] ?? "2") ?? 2
        let devId = txtMap["id"]
        return DiscoveredLanHost(
            id: devId ?? "\(name):\(port)",
            name: displayName,
            hostAddress: hostAddr,
            port: port,
            hostVersion: ver,
            protocolVersion: proto,
            deviceId: devId
        )
    }
}
