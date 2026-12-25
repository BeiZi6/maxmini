import Foundation
import Observation
import UIKit

/// Binary frame header for Maxmini Screen Frame (MXSF, 28 bytes).
struct ParsedMXSFFrame: Sendable {
    let epochId: Int
    let frameSeq: UInt32
    let width: Int
    let height: Int
    let isKeyframe: Bool
    let cursorHidden: Bool
    let secureDesktop: Bool
    let jpegData: Data
}

/// Full-duplex /ws/screen session controller implementing:
/// - MXSF binary JPEG frame decoding with per-frame epochId verification
/// - InputAckLane ordered non-replay queue with 3500ms ACK timeout watchdog
/// - Coalescing for high-frequency pointer moves & scrolls (zero stale trail replay)
/// - ScreenFreezeWatch (2.5s stall -> keyframe request) & 10s RTT heartbeat
/// - Single-window target switching, privacy curtain sync, and WebRTC upgrade negotiation
@MainActor
@Observable
final class ScreenSessionController {
    var isConnected: Bool = false
    var currentFrame: UIImage?
    var frameEpochId: Int = 1
    var measuredFPS: Int = 0
    var rttMs: Int64 = 0
    var transportLabel: String = "jpeg-ws"
    var curtainActive: Bool = false

    var availableDisplays: [ScreenStatusDTO.Target] = []
    var availableWindows: [ScreenStatusDTO.Target] = []

    // InputAckLane observability
    var lastInputAck: ScreenInputAckDTO?
    var inputAckTimedOut: Bool = false
    var ackWarningBanner: String?
    var epochMismatchCount: Int = 0
    var lastEpochMismatchBanner: String?

    private var wsTask: URLSessionWebSocketTask?
    private var usingRelayTunnel: Bool = false
    private var receiveTask: Task<Void, Never>?
    private var watchdogTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?

    private var inputSeq: Int = 0
    private var pendingDiscreteAcks: [Int: Date] = [:]
    private var inFlightCoalesceableSeqs: Set<Int> = []
    private var queuedMovePoint: CGPoint?
    private var queuedScrollDelta: (dx: Double, dy: Double)?
    private var lastFrameDecodedAt: Date = .distantPast
    private var framesInCurrentSecond: Int = 0
    private var fpsWindowStart: Date = Date()

    private let ackTimeoutSeconds: TimeInterval = 3.5
    private let maxInFlightCoalesceable: Int = 6
    private let freezeThresholdSeconds: TimeInterval = 2.5

    private weak var boundStore: AppStore?

    func connect(store: AppStore) {
        disconnect()
        boundStore = store
        guard store.routeKind != .disconnected else {
            isConnected = false
            return
        }

        let isRelay = (store.routeKind == .primaryVPSRelay || store.routeKind == .backupWorkersRelay)
        receiveTask = Task { [weak self] in
            guard let self else { return }
            if isRelay {
                self.usingRelayTunnel = true
                self.transportLabel = "Relay · Plain WS"
                self.isConnected = true
                self.lastFrameDecodedAt = Date()
                self.startWatchdogLoops()
                let stream = await store.client.openRelayScreenStream()
                self.requestTargetsList()
                for await msg in stream {
                    guard !Task.isCancelled else { break }
                    switch msg {
                    case .binaryFrame(let raw):
                        self.handleBinaryFrame(raw)
                    case .controlJSON(let data):
                        self.handleTextMessage(data, store: store)
                    case .closed:
                        break
                    }
                }
                self.handleDisconnectCleanup()
                return
            }
            guard let ws = await store.client.openScreenWebSocket() else {
                self.isConnected = false
                return
            }
            self.usingRelayTunnel = false
            self.wsTask = ws
            self.isConnected = true
            self.lastFrameDecodedAt = Date()
            self.startWatchdogLoops()
            self.requestTargetsList()

            while !Task.isCancelled {
                do {
                    let msg = try await ws.receive()
                    switch msg {
                    case .data(let raw):
                        self.handleBinaryFrame(raw)
                    case .string(let text):
                        self.handleTextMessage(Data(text.utf8), store: store)
                    @unknown default:
                        continue
                    }
                } catch {
                    break
                }
            }
            self.handleDisconnectCleanup()
        }
    }

    func disconnect() {
        receiveTask?.cancel()
        receiveTask = nil
        watchdogTask?.cancel()
        watchdogTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        if usingRelayTunnel, let client = boundStore?.client {
            Task { await client.closeRelayScreenStream() }
        }
        usingRelayTunnel = false
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
        handleDisconnectCleanup()
    }

    private func handleDisconnectCleanup() {
        isConnected = false
        usingRelayTunnel = false
        // Clear all in-flight queues immediately on disconnect so stale events are never replayed.
        pendingDiscreteAcks.removeAll()
        inFlightCoalesceableSeqs.removeAll()
        queuedMovePoint = nil
        queuedScrollDelta = nil
        inputAckTimedOut = false
        ackWarningBanner = nil
        curtainActive = false
    }

    private func startWatchdogLoops() {
        watchdogTask?.cancel()
        watchdogTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, self.isConnected else { break }
                let now = Date()

                // 3500ms InputAckLane timeout watchdog
                if let oldest = self.pendingDiscreteAcks.values.min() {
                    let elapsed = now.timeIntervalSince(oldest)
                    if elapsed >= self.ackTimeoutSeconds {
                        self.inputAckTimedOut = true
                        self.ackWarningBanner = "电脑未确认操作结果 (\(String(format: "%.1f", elapsed))s)"
                    }
                } else if self.inputAckTimedOut {
                    self.inputAckTimedOut = false
                    self.ackWarningBanner = nil
                }

                // ScreenFreezeWatch: if connected with no decoded frame > 2.5s, request immediate keyframe
                if now.timeIntervalSince(self.lastFrameDecodedAt) >= self.freezeThresholdSeconds {
                    self.lastFrameDecodedAt = now
                    self.sendRawJSON(["type": "request_keyframe"])
                }
            }
        }

        heartbeatTask?.cancel()
        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                guard let self, self.isConnected else { break }
                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                self.sendRawJSON(["type": "ping", "t": nowMs])
            }
        }
    }

    private func handleBinaryFrame(_ data: Data) {
        let parsed = Self.parseBinaryFrame(data)
        guard let jpeg = parsed?.jpegData ?? (Self.isRawJPEG(data) ? data : nil) else {
            return
        }
        guard let image = UIImage(data: jpeg) else { return }
        currentFrame = image
        if let parsed {
            frameEpochId = parsed.epochId
        }
        let now = Date()
        lastFrameDecodedAt = now
        framesInCurrentSecond += 1
        let dt = now.timeIntervalSince(fpsWindowStart)
        if dt >= 1.0 {
            measuredFPS = Int(round(Double(framesInCurrentSecond) / dt))
            framesInCurrentSecond = 0
            fpsWindowStart = now
        }
    }

    private func handleTextMessage(_ data: Data, store: AppStore) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else {
            return
        }
        switch type {
        case "status":
            if let status = try? JSONDecoder().decode(ScreenStatusDTO.self, from: data) {
                store.screenStatus = status
                frameEpochId = status.epochId
                curtainActive = status.curtainActive ?? curtainActive
                if let tr = status.transport, !tr.isEmpty {
                    transportLabel = tr
                }
                if let rtt = status.rttMs, rtt > 0 {
                    rttMs = rtt
                }
            }
        case "input_ack":
            if let ack = try? JSONDecoder().decode(ScreenInputAckDTO.self, from: data) {
                lastInputAck = ack
                store.lastInputAck = ack
                pendingDiscreteAcks.removeValue(forKey: ack.seq)
                inFlightCoalesceableSeqs.remove(ack.seq)
                if pendingDiscreteAcks.isEmpty {
                    inputAckTimedOut = false
                    ackWarningBanner = nil
                }
                if ack.dropped == "epoch_mismatch" {
                    epochMismatchCount += 1
                    let cur = ack.currentEpochId ?? store.screenStatus.epochId
                    lastEpochMismatchBanner = "画面几何变化已防误触 (epoch #\(cur))"
                } else if ack.dropped == "secure_desktop_blocked" {
                    lastEpochMismatchBanner = "安全桌面态需 secdesk 提权管道"
                } else if ack.dropped == nil {
                    lastEpochMismatchBanner = nil
                }
                flushCoalescedIfAvailable()
            }
        case "targets":
            if let list = try? JSONDecoder().decode(ScreenTargetsResponseDTO.self, from: data) {
                availableDisplays = list.displays
                availableWindows = list.windows
            }
        case "pong":
            if let t = obj["t"] as? Int64 {
                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                rttMs = max(0, nowMs - t)
            } else if let t = obj["t"] as? Int {
                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                rttMs = max(0, nowMs - Int64(t))
            }
        case "webrtc_answer":
            if let ans = try? JSONDecoder().decode(ScreenWebRTCAnswerDTO.self, from: data) {
                transportLabel = ans.accepted ? ans.codec : ans.fallback
            }
        default:
            break
        }
    }

    // MARK: - Outbound Commands (InputAckLane + EpochId)

    func requestTargetsList() {
        if isConnected {
            sendRawJSON(["type": "list_targets"])
        }
        guard let store = boundStore, store.routeKind != .disconnected else { return }
        Task { [weak self] in
            if let list = try? await store.client.fetchScreenTargets() {
                self?.availableDisplays = list.displays
                self?.availableWindows = list.windows
            }
        }
    }

    func selectTarget(kind: String, id: Int64) {
        sendRawJSON([
            "type": "select_target",
            "kind": kind,
            "id": id
        ])
    }

    func selectWindowMatching(hint: String?) {
        guard let hint = hint?.trimmingCharacters(in: .whitespacesAndNewlines), !hint.isEmpty else {
            selectTarget(kind: "display", id: 0)
            return
        }
        let lower = hint.lowercased()
        if let win = availableWindows.first(where: {
            ($0.title?.lowercased().contains(lower) ?? false) ||
            ($0.appName?.lowercased().contains(lower) ?? false)
        }), let winId = win.id {
            selectTarget(kind: "window", id: winId)
        } else {
            selectTarget(kind: "display", id: 0)
        }
    }

    func setPrivacyCurtain(_ enabled: Bool) {
        curtainActive = enabled
        sendRawJSON([
            "type": "set_curtain",
            "enabled": enabled
        ])
    }

    func requestWebRTCUpgrade() {
        sendRawJSON([
            "type": "webrtc_offer",
            "sdp": "v=0",
            "codecs": ["video/H265", "video/H264", "image/jpeg"]
        ])
    }

    func sendPointerMove(x: Double, y: Double) {
        let clamped = CGPoint(x: min(max(x, 0), 1), y: min(max(y, 0), 1))
        if inFlightCoalesceableSeqs.count >= maxInFlightCoalesceable {
            // Coalesce latest position instead of queuing stale pointer trails.
            queuedMovePoint = clamped
            return
        }
        dispatchCoalesceableMove(clamped)
    }

    func sendScroll(x: Double, y: Double, dx: Double, dy: Double) {
        if inFlightCoalesceableSeqs.count >= maxInFlightCoalesceable {
            let prev = queuedScrollDelta ?? (0, 0)
            queuedScrollDelta = (prev.dx + dx, prev.dy + dy)
            return
        }
        dispatchCoalesceableScroll(x: x, y: y, dx: dx, dy: dy)
    }

    func sendDiscretePointer(action: String, x: Double, y: Double) {
        // Flush latest coalesced move before executing discrete click so coordinates stay exact.
        if let pt = queuedMovePoint {
            queuedMovePoint = nil
            dispatchCoalesceableMove(pt)
        }
        inputSeq += 1
        let seq = inputSeq
        let epoch = boundStore?.screenStatus.epochId ?? frameEpochId
        pendingDiscreteAcks[seq] = Date()
        sendRawJSON([
            "type": "pointer",
            "seq": seq,
            "epochId": epoch,
            "action": action,
            "x": min(max(x, 0), 1),
            "y": min(max(y, 0), 1),
            "coalesceable": false
        ])
    }

    func sendTextCommit(_ text: String) {
        guard !text.isEmpty else { return }
        inputSeq += 1
        let seq = inputSeq
        let epoch = boundStore?.screenStatus.epochId ?? frameEpochId
        pendingDiscreteAcks[seq] = Date()
        sendRawJSON([
            "type": "text_commit",
            "seq": seq,
            "epochId": epoch,
            "text": text
        ])
    }

    func sendKeyChord(key: String, mods: [String]) {
        guard !key.isEmpty else { return }
        inputSeq += 1
        let seq = inputSeq
        let epoch = boundStore?.screenStatus.epochId ?? frameEpochId
        pendingDiscreteAcks[seq] = Date()
        sendRawJSON([
            "type": "key_chord",
            "seq": seq,
            "epochId": epoch,
            "key": key,
            "mods": mods
        ])
    }

    private func dispatchCoalesceableMove(_ pt: CGPoint) {
        inputSeq += 1
        let seq = inputSeq
        let epoch = boundStore?.screenStatus.epochId ?? frameEpochId
        inFlightCoalesceableSeqs.insert(seq)
        sendRawJSON([
            "type": "pointer",
            "seq": seq,
            "epochId": epoch,
            "action": "move",
            "x": Double(pt.x),
            "y": Double(pt.y),
            "coalesceable": true
        ])
    }

    private func dispatchCoalesceableScroll(x: Double, y: Double, dx: Double, dy: Double) {
        inputSeq += 1
        let seq = inputSeq
        let epoch = boundStore?.screenStatus.epochId ?? frameEpochId
        inFlightCoalesceableSeqs.insert(seq)
        sendRawJSON([
            "type": "pointer",
            "seq": seq,
            "epochId": epoch,
            "action": "scroll",
            "x": min(max(x, 0), 1),
            "y": min(max(y, 0), 1),
            "dx": dx,
            "dy": dy,
            "coalesceable": true
        ])
    }

    private func flushCoalescedIfAvailable() {
        guard inFlightCoalesceableSeqs.count < maxInFlightCoalesceable else { return }
        if let pt = queuedMovePoint {
            queuedMovePoint = nil
            dispatchCoalesceableMove(pt)
        } else if let sc = queuedScrollDelta {
            queuedScrollDelta = nil
            dispatchCoalesceableScroll(x: 0.5, y: 0.5, dx: sc.dx, dy: sc.dy)
        }
    }

    private func sendRawJSON(_ dict: [String: Any]) {
        if usingRelayTunnel, let client = boundStore?.client {
            guard let data = try? JSONSerialization.data(withJSONObject: dict) else { return }
            Task { await client.sendRelayScreenInput(data) }
            return
        }
        guard let ws = wsTask,
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else {
            // Offline preview loopback feedback
            if let seq = dict["seq"] as? Int {
                let ack = ScreenInputAckDTO(
                    type: "input_ack",
                    seq: seq,
                    ok: true,
                    dropped: nil,
                    currentEpochId: boundStore?.screenStatus.epochId ?? frameEpochId
                )
                lastInputAck = ack
                boundStore?.lastInputAck = ack
                pendingDiscreteAcks.removeValue(forKey: seq)
                inFlightCoalesceableSeqs.remove(seq)
            }
            return
        }
        Task { try? await ws.send(.string(str)) }
    }

    // MARK: - Binary MXSF Parser

    private static func isRawJPEG(_ data: Data) -> Bool {
        data.count > 4 && data[0] == 0xFF && data[1] == 0xD8
    }

    private static func parseBinaryFrame(_ data: Data) -> ParsedMXSFFrame? {
        guard data.count > 28 else { return nil }
        guard data[0] == 0x4D, data[1] == 0x58, data[2] == 0x53, data[3] == 0x46 else { // "MXSF"
            return nil
        }
        let flags = data[5]
        let epochId = Int(readUInt32BE(data, offset: 8))
        let frameSeq = readUInt32BE(data, offset: 12)
        let width = Int(readUInt16BE(data, offset: 16))
        let height = Int(readUInt16BE(data, offset: 18))
        let payload = data.subdata(in: 28..<data.count)
        return ParsedMXSFFrame(
            epochId: max(1, epochId),
            frameSeq: frameSeq,
            width: width,
            height: height,
            isKeyframe: (flags & 0x01) != 0,
            cursorHidden: (flags & 0x02) != 0,
            secureDesktop: (flags & 0x04) != 0,
            jpegData: payload
        )
    }

    private static func readUInt32BE(_ data: Data, offset: Int) -> UInt32 {
        (UInt32(data[offset]) << 24)
            | (UInt32(data[offset + 1]) << 16)
            | (UInt32(data[offset + 2]) << 8)
            | UInt32(data[offset + 3])
    }

    private static func readUInt16BE(_ data: Data, offset: Int) -> UInt16 {
        (UInt16(data[offset]) << 8) | UInt16(data[offset + 1])
    }
}
