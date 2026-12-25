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
    var statusNote: String = "Scanning local Wi-Fi for Maxmini hosts…"

    private var browser: NWBrowser?
    private let queue = DispatchQueue(label: "app.maxmini.lan-discovery", qos: .userInitiated)

    func start() {
        guard browser == nil else { return }
        isScanning = true
        statusNote = "Listening for nearby _maxmini._tcp orbs…"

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
                        ? "Searching local network (_maxmini._tcp)…"
                        : "Found \(self.discoveredHosts.count) nearby host(s)"
                case .failed(let error):
                    self.isScanning = false
                    self.statusNote = "LAN discovery unavailable (\(error.localizedDescription))"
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
                    ? "Listening for nearby _maxmini._tcp orbs…"
                    : "Found \(parsed.count) nearby host orb(s)"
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
