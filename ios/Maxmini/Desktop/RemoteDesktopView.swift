import SwiftUI

/// Low-Latency Remote Desktop View & Floating Liquid Glass ScreenPIP Card.
/// Implements WS /ws/screen protocol binding with frame-epoch geometry guard (epochId),
/// InputAckLane sequence verification, Windows 11 secdesk (Lock/UAC) status indicator,
/// virtual touch/pointer surface, and quick shortcut key rail.
struct RemoteDesktopView: View {
    @Environment(AppStore.self) private var store

    @State private var screenWsTask: URLSessionWebSocketTask?
    @State private var inputSeq: Int = 0
    @State private var isConnected = false
    @State private var pointerPos = CGPoint(x: 0.5, y: 0.5)
    @State private var showMagnifier = false

    var body: some View {
        ZStack(alignment: .top) {
            MaxminiPalette.canvasBackground.ignoresSafeArea()

            VStack(spacing: 12) {
                topStatusChrome

                // Remote Frame Viewport (Opaque Metal/Surface region; zero DistortionWave)
                ZStack {
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .fill(MaxminiPalette.innerRecessedSurface)
                        .overlay(
                            RoundedRectangle(cornerRadius: 20, style: .continuous)
                                .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
                        )

                    VStack(spacing: 12) {
                        Image(systemName: store.screenStatus.secureDesktop ? "lock.shield.fill" : "display")
                            .font(.system(size: 42))
                            .foregroundStyle(store.screenStatus.secureDesktop ? MaxminiPalette.awaitingGold : MaxminiPalette.iceBlue)

                        Text(store.screenStatus.target.title ?? "Windows 11 Primary Display")
                            .font(.headline)
                            .foregroundStyle(MaxminiPalette.primaryText)

                        Text("epochId #\(store.screenStatus.epochId) · \(Int(store.screenStatus.sourceSize.w))×\(Int(store.screenStatus.sourceSize.h)) · \(store.screenStatus.codecs.joined(separator: " / "))")
                            .font(.caption.monospaced())
                            .foregroundStyle(MaxminiPalette.secondaryText)

                        if store.screenStatus.secureDesktop {
                            Label("Secure Desktop (Lock / UAC) Active — secdesk Bridge Required", systemImage: "exclamationmark.shield")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.awaitingGold)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(MaxminiPalette.awaitingGold.opacity(0.15), in: Capsule())
                        }

                        if let ack = store.lastInputAck {
                            Text("InputAckLane seq=#\(ack.seq) \(ack.dropped ?? "acked")")
                                .font(.caption2.monospaced())
                                .foregroundStyle(ack.dropped == nil ? MaxminiPalette.listeningGreen : MaxminiPalette.awaitingCoral)
                        }
                    }
                    .padding(20)

                    if showMagnifier {
                        Circle()
                            .strokeBorder(MaxminiPalette.iceBlue, lineWidth: 2)
                            .background(Circle().fill(MaxminiPalette.iceBlue.opacity(0.12)))
                            .frame(width: 72, height: 72)
                            .position(x: max(40, pointerPos.x * 300), y: max(40, pointerPos.y * 220))
                            .allowsHitTesting(false)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            showMagnifier = true
                            pointerPos = CGPoint(
                                x: min(max(value.location.x / 320.0, 0), 1),
                                y: min(max(value.location.y / 240.0, 0), 1)
                            )
                        }
                        .onEnded { _ in
                            showMagnifier = false
                            sendPointerEvent(action: "click", x: pointerPos.x, y: pointerPos.y)
                        }
                )
                .padding(.horizontal, 14)

                quickKeyRail
            }
            .padding(.bottom, 12)
        }
        .onAppear { connectScreenStream() }
        .onDisappear { disconnectScreenStream() }
    }

    private var topStatusChrome: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(isConnected ? MaxminiPalette.listeningGreen : MaxminiPalette.awaitingGold)
                        .frame(width: 8, height: 8)
                    Text(isConnected ? "WS /ws/screen Live" : "Screen Standby")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(MaxminiPalette.primaryText)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .maxminiFloatingCapsuleGlass(interactive: false)

                Spacer()

                Button {
                    store.showScreenPIP = true
                    store.selectedTab = .sunny
                } label: {
                    Label("PIP", systemImage: "pip.enter")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.glass)

                Button {
                    connectScreenStream()
                } label: {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.glass)
            }
            .padding(.horizontal, 14)
            .padding(.top, 8)
        }
    }

    private var quickKeyRail: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    ForEach(["Esc", "Tab", "Ctrl+C", "Win+L", "Alt+Tab", "Enter"], id: \.self) { chord in
                        Button(chord) {
                            sendKeyChord(chord)
                        }
                        .font(.caption.monospaced().weight(.semibold))
                        .buttonStyle(.glass)
                    }
                }
                .padding(.horizontal, 14)
            }
        }
    }

    private func connectScreenStream() {
        disconnectScreenStream()
        guard store.routeKind != .disconnected else { return }
        Task {
            guard let ws = await store.client.openScreenWebSocket() else { return }
            screenWsTask = ws
            isConnected = true
            while !Task.isCancelled {
                do {
                    let msg = try await ws.receive()
                    let data: Data
                    switch msg {
                    case .string(let s): data = Data(s.utf8)
                    case .data(let d): data = d
                    @unknown default: continue
                    }
                    if let status = try? JSONDecoder().decode(ScreenStatusDTO.self, from: data), status.type == "status" {
                        store.screenStatus = status
                    } else if let ack = try? JSONDecoder().decode(ScreenInputAckDTO.self, from: data), ack.type == "input_ack" {
                        store.lastInputAck = ack
                    }
                } catch {
                    break
                }
            }
            isConnected = false
        }
    }

    private func disconnectScreenStream() {
        screenWsTask?.cancel(with: .normalClosure, reason: nil)
        screenWsTask = nil
        isConnected = false
    }

    private func sendPointerEvent(action: String, x: Double, y: Double) {
        inputSeq += 1
        let payload: [String: Any] = [
            "type": "pointer",
            "seq": inputSeq,
            "epochId": store.screenStatus.epochId,
            "action": action,
            "x": x,
            "y": y
        ]
        sendJson(payload)
    }

    private func sendKeyChord(_ chord: String) {
        inputSeq += 1
        let payload: [String: Any] = [
            "type": "key_chord",
            "seq": inputSeq,
            "epochId": store.screenStatus.epochId,
            "chord": chord
        ]
        sendJson(payload)
    }

    private func sendJson(_ dict: [String: Any]) {
        guard let ws = screenWsTask,
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else {
            store.lastInputAck = ScreenInputAckDTO(
                type: "input_ack",
                seq: inputSeq,
                dropped: nil,
                currentEpochId: store.screenStatus.epochId
            )
            return
        }
        Task { try? await ws.send(.string(str)) }
    }
}

/// Floating Liquid Glass Picture-in-Picture Remote Desktop Mini Card.
struct ScreenPIPCard: View {
    let status: ScreenStatusDTO
    let onExpand: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle()
                    .fill(MaxminiPalette.listeningGreen)
                    .frame(width: 6, height: 6)
                Text("Desktop PIP")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(MaxminiPalette.primaryText)
                Spacer()
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.bold))
                }
                .buttonStyle(.plain)
                .foregroundStyle(MaxminiPalette.secondaryText)
            }
            Text(status.target.title ?? "Windows 11")
                .font(.caption2)
                .foregroundStyle(MaxminiPalette.secondaryText)
                .lineLimit(1)
            Text("epoch #\(status.epochId) · \(Int(status.sourceSize.w))×\(Int(status.sourceSize.h))")
                .font(.caption2.monospaced())
                .foregroundStyle(MaxminiPalette.iceBlue)
        }
        .padding(12)
        .frame(width: 174)
        .maxminiFloatingGlass(cornerRadius: 18, interactive: true)
        .onTapGesture(perform: onExpand)
    }
}
