import CoreHaptics
import DistortionWavesKit
import SwiftUI
import ThinkingOrbsKit
import UIKit

/// "Orbital Handshake" Pairing Ritual styled strictly on Alma's `PairingView.swift` (MIT):
/// monochrome graphite primary CTA, clean hairline cards, zero permanent marquee glow,
/// LAN floating host orbs (`_maxmini._tcp`), 6-digit magnetic short code (`XXX-XXX`),
/// isolated QR camera, and collapsible manual configuration.
struct OrbitalPairingView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme

    enum PairingStage: Equatable {
        case orbitalField
        case docking(hostLabel: String)
        case fusedCelebration(hostLabel: String)
    }

    @State private var discovery = LanHostDiscovery()
    @State private var stage: PairingStage = .orbitalField
    @State private var promptCopied = false
    @State private var showManualPanel = false
    @State private var isShowingScanner = false
    @State private var shortCodeDigits = ""
    @State private var manualURI = ""
    @State private var manualRelayOrigin = ""
    @State private var manualHostDeviceId = ""
    @State private var manualRelaySecret = ""
    @State private var relayTestMessage: String?
    @State private var errorMessage: String?

    @State private var orbMergeProgress: CGFloat = 0
    @State private var waveRevealed = false
    @State private var avatarWaveRect: CGRect = CGRect(x: 130, y: 120, width: 84, height: 84)
    @State private var hapticEngine: CHHapticEngine?
    @State private var shortCodeShakeCount: CGFloat = 0
    @FocusState private var shortCodeFocused: Bool

    private var oceanCenterWaveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .center)
        style.palette = .ocean
        style.cornerRadius = 24
        return style
    }

    var body: some View {
        NavigationStack {
            ZStack {
                Theme.Surface.background.ignoresSafeArea()

                if case .fusedCelebration(let hostLabel) = stage {
                    celebrationWaveContainer(hostLabel: hostLabel)
                        .padding(16)
                        .transition(.opacity)
                } else {
                    orbitalPairingScrollContent
                }
            }
            .navigationTitle("Pair Host")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.Surface.background.opacity(0.95), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .foregroundStyle(Theme.Text.primary)
                }
            }
            .onAppear {
                prepareHaptics()
                if let link = store.pairingLink {
                    if manualRelayOrigin.isEmpty { manualRelayOrigin = link.primaryRelayOrigin }
                    if manualHostDeviceId.isEmpty { manualHostDeviceId = link.hostDeviceId }
                    if manualRelaySecret.isEmpty { manualRelaySecret = link.pairingSecretB64Url }
                }
                if store.isUIAuditFixtureMode {
                    discovery.discoveredHosts = store.auditSimulatedLanHosts
                    discovery.statusNote = "Found \(store.auditSimulatedLanHosts.count) nearby host orbs on local Wi-Fi"
                    if !store.auditInitialShortCode.isEmpty {
                        shortCodeDigits = store.auditInitialShortCode
                    }
                    if store.auditExpandManualPairing {
                        showManualPanel = true
                    }
                } else {
                    discovery.start()
                }
            }
            .onDisappear {
                discovery.stop()
                hapticEngine?.stop(completionHandler: nil)
            }
        }
    }

    // MARK: - Main Orbital Pairing Flow

    private var orbitalPairingScrollContent: some View {
        @Bindable var app = store
        return ScrollView {
            VStack(spacing: 14) {
                agentOneClickSetupCard

                if isShowingScanner {
                    qrScannerIsolatedCard
                } else {
                    orbitalGravityFieldCard
                }

                magnetShortCodeCard

                manualConfigurationCard(lanBinding: $app.lanHostInput)

                if let errorMessage {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle")
                            .foregroundStyle(Theme.Status.failed)
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(Theme.Status.failed)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .almaCard(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
            .padding(Theme.Spacing.gutter)
        }
    }

    private var agentOneClickSetupCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                PersonaAvatarView(size: 36, activity: .idle)
                VStack(alignment: .leading, spacing: 2) {
                    Text("交给电脑上的 AI Agent 一键配置")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                    Text("Claude Code · Codex · Cursor · MiniMax Code")
                        .font(.caption2)
                        .foregroundStyle(Theme.Text.secondary)
                }
                Spacer()
                Text("推荐")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(Theme.Palette.foreground2)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Theme.Palette.muted, in: Capsule())
            }

            Text("复制配置指令贴给电脑端 Agent，自动完成隔离初始化、自检排障并弹出二维码与 6 位短码。")
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .lineSpacing(2)

            HStack(spacing: 8) {
                Button {
                    store.copyAgentSetupPrompt()
                    withAnimation(.snappy) {
                        promptCopied = true
                    }
                    if !store.isUIAuditFixtureMode { discovery.start() }
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                } label: {
                    Label(
                        promptCopied ? "已复制 · 正在感应宿主机" : "复制 Agent Setup Prompt",
                        systemImage: promptCopied ? "checkmark" : "doc.on.doc"
                    )
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                    .foregroundStyle(Theme.Palette.primaryForeground)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(
                        promptCopied ? Theme.Status.done : Theme.Palette.primary,
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                    )
                }
                .buttonStyle(.plain)

                Button {
                    withAnimation(.snappy) { showManualPanel.toggle() }
                } label: {
                    Text(showManualPanel ? "收起" : "手动")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("pairing.manualToggle")
            }
        }
        .padding(16)
        .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pairing.agentSetupCard")
    }

    private var orbitalGravityFieldCard: some View {
        let isDocking: Bool = {
            if case .docking = stage { return true }
            return false
        }()
        let activeOrbState: MaxminiOrbState = isDocking ? .connecting : .searching
        let codeProgress = CGFloat(min(shortCodeDigits.count, 6)) / 6.0

        return VStack(spacing: 14) {
            ZStack {
                Circle()
                    .strokeBorder(Theme.Palette.border, style: StrokeStyle(lineWidth: 0.75, dash: [4, 5]))
                    .frame(width: 204, height: 204)

                Circle()
                    .strokeBorder(Theme.Palette.border, lineWidth: 0.75)
                    .frame(width: 138, height: 138)

                Circle()
                    .fill(Theme.Personal.well)
                    .frame(width: 84, height: 84)
                    .overlay(Circle().strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))
                    .overlay {
                        SunnyOrbView(orbState: activeOrbState, size: .px64, displaySize: 38)
                    }

                if !shortCodeDigits.isEmpty {
                    let radius: CGFloat = 94 * (1.0 - codeProgress * 0.62)
                    let angle: Double = -Double.pi / 4 + Double(codeProgress) * Double.pi
                    Circle()
                        .fill(Theme.Palette.primary)
                        .frame(width: 14, height: 14)
                        .offset(x: CGFloat(cos(angle)) * radius, y: CGFloat(sin(angle)) * radius)
                        .animation(MotionTokens.resolve(MotionTokens.tactileRelease, reduceMotion: reduceMotion), value: shortCodeDigits.count)
                }

                TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion || store.isUIAuditFixtureMode)) { timeline in
                    let t = (reduceMotion || store.isUIAuditFixtureMode) ? 0.0 : timeline.date.timeIntervalSinceReferenceDate
                    ZStack {
                        ForEach(Array(discovery.discoveredHosts.prefix(4).enumerated()), id: \.element.id) { idx, host in
                            let angle = (Double(idx) / Double(max(discovery.discoveredHosts.count, 1))) * (2.0 * Double.pi) - Double.pi / 3
                            let orbitRadius: CGFloat = 88
                            let driftX = CGFloat(sin(t * 0.9 + Double(idx) * 2.1) * 3.0)
                            let driftY = CGFloat(cos(t * 0.75 + Double(idx) * 1.7) * 3.0)
                            Button {
                                SunnyHaptics.lightTap()
                                Task { await dockWithDiscoveredHost(host) }
                            } label: {
                                VStack(spacing: 4) {
                                    ZStack {
                                        Circle()
                                            .fill(Theme.Personal.chip)
                                            .frame(width: 40, height: 40)
                                            .overlay(Circle().strokeBorder(Theme.Personal.chipEdge, lineWidth: 0.5))
                                        Image(systemName: "desktopcomputer")
                                            .font(.system(size: 15, weight: .medium))
                                            .foregroundStyle(Theme.Text.primary)
                                    }
                                    Text(host.name)
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(Theme.Text.primary)
                                        .lineLimit(1)
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 2)
                                        .background(Theme.Personal.glass, in: Capsule())
                                        .overlay(Capsule().strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))
                                }
                            }
                            .buttonStyle(TactilePressableStyle(pressedScale: 0.94))
                            .offset(x: CGFloat(cos(angle)) * orbitRadius + driftX, y: CGFloat(sin(angle)) * orbitRadius + driftY)
                        }
                    }
                }
            }
            .frame(height: 224)

            VStack(spacing: 3) {
                if case .docking(let label) = stage {
                    Text("正在对接 \(label)…")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                } else if !discovery.discoveredHosts.isEmpty {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(Theme.Status.done)
                            .frame(width: 6, height: 6)
                        Text("发现 \(discovery.discoveredHosts.count) 台附近宿主机 · 轻点图标对接")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                    }
                } else {
                    Text(promptCopied ? "正在感应局域网 Sunny 宿主机浮球…" : "双星引力场已就绪")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                }
                Text(discovery.statusNote)
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.secondary)
            }

            HStack(spacing: 8) {
                Button {
                    isShowingScanner = true
                } label: {
                    Label("扫码对接", systemImage: "qrcode.viewfinder")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)

                Button {
                    shortCodeFocused = true
                } label: {
                    Label("6 位短码", systemImage: "number")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity)
        .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .maxminiMarqueeGlow(
            activity: isDocking ? .thinking : .idle,
            isEnabled: store.marqueeOnSunnyThinking,
            cornerRadius: 16
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pairing.orbitalCard")
        .accessibilityValue((isDocking && store.marqueeOnSunnyThinking) ? "marquee:active" : "marquee:idle")
    }

    private var qrScannerIsolatedCard: some View {
        VStack(spacing: 12) {
            MaxminiQRScannerView { scanned in
                isShowingScanner = false
                Task { await dockWithURI(scanned) }
            }
            .frame(height: 250)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(alignment: .topTrailing) {
                Button("关闭相机") {
                    isShowingScanner = false
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .maxminiFloatingCapsuleGlass(interactive: true)
                .padding(12)
            }
            Text("对准电脑端 Sunny 配对界面或终端显示的二维码")
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
        }
        .padding(14)
        .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var magnetShortCodeCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("6 位磁吸短码对接")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("6 位磁吸短码")
                    .font(.caption2.monospaced())
                    .foregroundStyle(Theme.Text.secondary)
            }

            ZStack {
                TextField("000000", text: $shortCodeDigits)
                    .keyboardType(.asciiCapable)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .focused($shortCodeFocused)
                    .opacity(0.015)
                    .onChange(of: shortCodeDigits) { _, newValue in
                        let cleaned = String(MaxminiPairingLink.normalizeShortCode(newValue).prefix(6))
                        if cleaned != newValue {
                            shortCodeDigits = cleaned
                        }
                        if !cleaned.isEmpty {
                            SunnyHaptics.rigidLatch(intensity: min(1.0, 0.45 + Double(cleaned.count) * 0.09))
                        }
                        if cleaned.count == 6 && !store.isUIAuditFixtureMode {
                            shortCodeFocused = false
                            Task { await dockWithShortCode(cleaned) }
                        }
                    }

                HStack(spacing: 7) {
                    ForEach(0..<6, id: \.self) { idx in
                        let ch = digitAt(idx)
                        let filled = ch != nil
                        let isFocusedSlot = !filled && idx == shortCodeDigits.count && (shortCodeFocused || store.isUIAuditFixtureMode)
                        ZStack(alignment: .bottom) {
                            Text(ch ?? (isFocusedSlot ? "" : "·"))
                                .font(.title3.monospaced().weight(.semibold))
                                .foregroundStyle(filled ? Theme.Text.primary : Theme.Text.tertiary)
                                .scaleEffect(filled ? 1.0 : 0.86)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                            if isFocusedSlot {
                                RoundedRectangle(cornerRadius: 1, style: .continuous)
                                    .fill(Theme.Palette.primary)
                                    .frame(width: 12, height: 1.8)
                                    .padding(.bottom, 9)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 46)
                        .background(
                            filled ? Theme.Personal.chip : (isFocusedSlot ? Theme.Personal.glass : Theme.Personal.well),
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(
                                    isFocusedSlot ? Theme.Palette.primary : (filled ? Theme.Palette.primary.opacity(0.65) : Theme.Personal.glassEdge),
                                    lineWidth: isFocusedSlot ? 1.25 : (filled ? 0.75 : 0.5)
                                )
                        )
                        .animation(MotionTokens.resolve(MotionTokens.tactileRelease, reduceMotion: reduceMotion), value: filled)
                        .animation(MotionTokens.resolve(MotionTokens.microTap, reduceMotion: reduceMotion), value: isFocusedSlot)
                        if idx == 2 {
                            Text("-")
                                .font(.headline.monospaced())
                                .foregroundStyle(Theme.Text.tertiary)
                        }
                    }
                }
                .modifier(ShortCodeErrorShake(animatableData: shortCodeShakeCount))
                .contentShape(Rectangle())
                .onTapGesture { shortCodeFocused = true }
            }

            Text("输入电脑端 Sunny 生成的 6 位短码（XXX-XXX），满 6 位自动完成双层设备校验与配对握手。")
                .font(.caption2)
                .foregroundStyle(Theme.Text.secondary)
        }
        .padding(16)
        .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pairing.shortCodeCard")
    }

    private func manualConfigurationCard(lanBinding: Binding<String>) -> some View {
        DisclosureGroup(isExpanded: $showManualPanel) {
            VStack(alignment: .leading, spacing: 10) {
                Text("配对深链 (maxmini://connect?…)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)
                    .padding(.top, 8)

                TextField("maxmini://connect?u=…&id=…&k=…&lan=…", text: $manualURI)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.primary)
                    .padding(11)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))

                Button {
                    Task { await dockWithURI(manualURI) }
                } label: {
                    Text("应用配对深链")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 38)
                        .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(manualURI.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Rectangle().fill(Theme.Surface.separator).frame(height: 0.5)

                Text("局域网直连地址 (LAN Direct)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)

                TextField("http://192.168.1.x:18788", text: lanBinding)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.primary)
                    .padding(11)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))

                Button {
                    Task { await dockViaManualLan() }
                } label: {
                    Text("直连并同步")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .frame(maxWidth: .infinity)
                        .frame(height: 38)
                        .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)

                Rectangle().fill(Theme.Surface.separator).frame(height: 0.5)

                Text("VPS 裸 IP 直通中继 (Plain Relay · 双层设备校验)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)

                TextField("ws://203.0.113.10:18787", text: $manualRelayOrigin)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.primary)
                    .padding(11)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))
                    .accessibilityIdentifier("pairing.relayOrigin")

                TextField("宿主机设备 ID (hostDeviceId)", text: $manualHostDeviceId)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.primary)
                    .padding(11)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))
                    .accessibilityIdentifier("pairing.relayHostId")

                SecureField("配对密钥或设备令牌 (pairingSecret / token)", text: $manualRelaySecret)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.primary)
                    .padding(11)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))
                    .accessibilityIdentifier("pairing.relaySecret")

                if let relayTestMessage {
                    Text(relayTestMessage)
                        .font(.caption2)
                        .foregroundStyle(store.routeKind == .disconnected ? Theme.Status.failed : Theme.Status.done)
                }

                Button {
                    Task { await dockViaManualRelay() }
                } label: {
                    Label("测试并连接裸 IP 中继", systemImage: "antenna.radiowaves.left.and.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .frame(maxWidth: .infinity)
                        .frame(height: 38)
                        .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(
                    manualRelayOrigin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || manualHostDeviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || manualRelaySecret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                )
                .accessibilityIdentifier("pairing.relayConnect")
            }
        } label: {
            Label("手动配置 (深链 / LAN 直连 / 双中继)", systemImage: "slider.horizontal.3")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
        }
        .tint(Theme.Text.secondary)
        .padding(16)
        .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pairing.manualCard")
    }

    // MARK: - Handshake Success Celebration

    @ViewBuilder
    private func celebrationWaveContainer(hostLabel: String) -> some View {
        if reduceMotion {
            ZStack {
                if waveRevealed {
                    workbenchHandoffFace(hostLabel: hostLabel).transition(.opacity)
                } else {
                    orbFusionFace(hostLabel: hostLabel).transition(.opacity)
                }
            }
            .animation(MotionTokens.resolve(MotionTokens.settleSpring, reduceMotion: reduceMotion), value: waveRevealed)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        } else {
            DistortionWave(
                isRevealed: waveRevealed,
                source: avatarWaveRect,
                style: oceanCenterWaveStyle,
                appearance: colorScheme == .dark ? .dark : .light
            ) {
                orbFusionFace(hostLabel: hostLabel)
            } revealed: {
                workbenchHandoffFace(hostLabel: hostLabel)
            }
            .coordinateSpace(name: "orbitalWaveSpace")
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
    }

    private func orbFusionFace(hostLabel: String) -> some View {
        VStack(spacing: 20) {
            Spacer()
            ZStack {
                Circle()
                    .fill(Theme.Palette.muted)
                    .frame(width: 104, height: 104)
                    .scaleEffect(0.75 + orbMergeProgress * 0.28)

                PersonaAvatarView(size: 80, activity: .thinking)
                    .scaleEffect(0.65 + orbMergeProgress * 0.35)
                    .opacity(Double(orbMergeProgress))
                    .onGeometryChange(for: CGRect.self) { proxy in
                        proxy.frame(in: .named("orbitalWaveSpace"))
                    } action: { rect in
                        if rect.width > 0 { avatarWaveRect = rect }
                    }
            }
            .frame(height: 140)

            Text("Sunny 双星对接成功")
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
            Text(hostLabel)
                .font(.subheadline)
                .foregroundStyle(Theme.Text.secondary)
            Spacer()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.Personal.glass)
    }

    private func workbenchHandoffFace(hostLabel: String) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                PersonaAvatarView(size: 52, activity: .idle)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Sunny · 已对接 \(hostLabel)")
                        .font(.headline)
                        .foregroundStyle(Theme.Text.primary)
                    Text("\(store.routeKind.label) · Host v\(store.hostVersion)")
                        .font(.caption)
                        .foregroundStyle(Theme.Status.done)
                }
                Spacer()
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("SUNNY")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                ProseFlowView(
                    markdown: "你好，我是 **Sunny**。双层设备校验通道已建立，你可以直接在 **My items** 工作台查看全部事项或随时让我接管任务。",
                    isStreaming: true
                )
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 14, style: .continuous))

            Spacer()

            Button {
                store.selectedTab = .workbench
                store.hasCompletedOnboarding = true
                dismiss()
            } label: {
                Text("进入 My items 工作台")
                    .font(.headline)
                    .foregroundStyle(Theme.Palette.primaryForeground)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.Surface.background)
    }

    // MARK: - Helpers & Haptics

    private func digitAt(_ index: Int) -> String? {
        guard index < shortCodeDigits.count else { return nil }
        let idx = shortCodeDigits.index(shortCodeDigits.startIndex, offsetBy: index)
        return String(shortCodeDigits[idx])
    }

    private func dockWithDiscoveredHost(_ host: DiscoveredLanHost) async {
        errorMessage = nil
        stage = .docking(hostLabel: host.name)
        let ok = await store.connectDiscoveredLanHost(host)
        if ok {
            await triggerSuccessRitual(hostLabel: host.name)
        } else {
            stage = .orbitalField
            errorMessage = "无法连接到局域网主机 \(host.name) (\(host.hostAddress):\(host.port))。"
        }
    }

    private func dockWithShortCode(_ code: String) async {
        errorMessage = nil
        let targetURL = discovery.discoveredHosts.first?.baseURL
            ?? URL(string: store.lanHostInput.trimmingCharacters(in: .whitespacesAndNewlines))
        guard let hostURL = targetURL else {
            errorMessage = "未找到宿主机地址，请在「手动配置」中填入局域网地址。"
            shortCodeDigits = ""
            return
        }
        stage = .docking(hostLabel: MaxminiPairingLink.formatShortCode(code))
        let result = await store.redeemShortCodeAndConnect(code: code, hostBaseURL: hostURL)
        if result.ok {
            await triggerSuccessRitual(hostLabel: result.hostLabel)
        } else {
            stage = .orbitalField
            shortCodeDigits = ""
            SunnyHaptics.notify(.error)
            withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                shortCodeShakeCount += 1
            }
            errorMessage = result.errorMessage ?? "6 位短码无效或已过期。"
        }
    }

    private func dockWithURI(_ raw: String) async {
        guard let parsed = MaxminiPairingLink.parse(raw) else {
            errorMessage = "无效的配对链接，需要 maxmini://connect?u=...&id=...&k=... 格式。"
            return
        }
        errorMessage = nil
        stage = .docking(hostLabel: parsed.hostDeviceId)
        let ok = await store.applyPairingLinkAndWait(parsed, rawURI: raw)
        if ok {
            await triggerSuccessRitual(hostLabel: store.hostDisplayName)
        } else {
            stage = .orbitalField
            errorMessage = "已保存配对密钥，但当前无法连接宿主机或中继。"
        }
    }

    private func dockViaManualLan() async {
        errorMessage = nil
        relayTestMessage = nil
        stage = .docking(hostLabel: store.lanHostInput)
        await store.connectAndSync()
        if store.routeKind != .disconnected {
            await triggerSuccessRitual(hostLabel: store.hostDisplayName)
        } else {
            stage = .orbitalField
            errorMessage = store.lastErrorBanner ?? "无法访问 \(store.lanHostInput)/healthz。"
        }
    }

    private func dockViaManualRelay() async {
        errorMessage = nil
        relayTestMessage = nil
        let label = manualHostDeviceId.trimmingCharacters(in: .whitespacesAndNewlines)
        stage = .docking(hostLabel: label.isEmpty ? manualRelayOrigin : label)
        let result = await store.connectPlainRelay(
            relayOrigin: manualRelayOrigin,
            hostDeviceId: manualHostDeviceId,
            secretOrToken: manualRelaySecret
        )
        if result.ok {
            relayTestMessage = "已通过双层设备校验（\(store.routeKind.label)）"
            await triggerSuccessRitual(hostLabel: store.hostDisplayName)
        } else {
            stage = .orbitalField
            let msg = result.errorMessage ?? "无法连通裸 IP 中继或设备校验未通过。"
            relayTestMessage = msg
            errorMessage = msg
        }
    }

    private func triggerSuccessRitual(hostLabel: String) async {
        isShowingScanner = false
        discovery.stop()
        playMagneticLockHaptics()
        stage = .fusedCelebration(hostLabel: hostLabel)
        orbMergeProgress = 0
        waveRevealed = false

        if reduceMotion {
            orbMergeProgress = 1.0
            try? await Task.sleep(nanoseconds: 250_000_000)
            waveRevealed = true
        } else {
            withAnimation(MotionTokens.orbitalMerge) {
                orbMergeProgress = 1.0
            }
            try? await Task.sleep(nanoseconds: 580_000_000)
            withAnimation(MotionTokens.settleSpring) {
                waveRevealed = true
            }
        }
        store.hasCompletedOnboarding = true
    }

    private func prepareHaptics() {
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return }
        do {
            let engine = try CHHapticEngine()
            try engine.start()
            hapticEngine = engine
        } catch {
            hapticEngine = nil
        }
    }

    private func playMagneticLockHaptics() {
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics,
              let engine = hapticEngine else {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            return
        }
        do {
            let pull = CHHapticEvent(
                eventType: .hapticContinuous,
                parameters: [
                    CHHapticEventParameter(parameterID: .hapticIntensity, value: 0.55),
                    CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.35),
                ],
                relativeTime: 0,
                duration: 0.42
            )
            let ramp = CHHapticParameterCurve(
                parameterID: .hapticIntensityControl,
                controlPoints: [
                    CHHapticParameterCurve.ControlPoint(relativeTime: 0.0, value: 0.25),
                    CHHapticParameterCurve.ControlPoint(relativeTime: 0.42, value: 0.95),
                ],
                relativeTime: 0
            )
            let lockClick = CHHapticEvent(
                eventType: .hapticTransient,
                parameters: [
                    CHHapticEventParameter(parameterID: .hapticIntensity, value: 1.0),
                    CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.92),
                ],
                relativeTime: 0.46
            )
            let pattern = try CHHapticPattern(events: [pull, lockClick], parameterCurves: [ramp])
            let player = try engine.makePlayer(with: pattern)
            try player.start(atTime: CHHapticTimeImmediate)
        } catch {
            SunnyHaptics.notify(.success)
        }
    }
}

private struct ShortCodeErrorShake: GeometryEffect {
    var animatableData: CGFloat

    func effectValue(size: CGSize) -> ProjectionTransform {
        let translation = 7.0 * sin(animatableData * .pi * 4.0)
        return ProjectionTransform(CGAffineTransform(translationX: translation, y: 0))
    }
}
