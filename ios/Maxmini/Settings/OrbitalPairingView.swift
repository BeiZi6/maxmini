import CoreHaptics
import DistortionWavesKit
import SwiftUI
import ThinkingOrbsKit
import UIKit

/// Whimsical "Orbital Handshake" Pairing Ritual.
/// - Primary default flow: Copy complete AI Agent Setup Prompt -> Orbital field enters
///   awakening listening mode while scanning LAN (`_maxmini._tcp`) for floating host orbs.
/// - Three seamless docking modes: LAN floating orb tap, QR scan (`maxmini://connect?...`),
///   and 6-digit magnetic short code (`XXX-XXX`), plus a toggleable Manual Configuration panel.
/// - Handshake Success Ritual: CoreHaptics magnetic crescendo -> twin-orb merge illuminating
///   Sunny's silver-haired blue-eyed avatar -> opaque DistortionWave (.center, .ocean) bloom
///   unveiling the live "My items" Workbench with Sunny's ProseFlow fade-in greeting.
struct OrbitalPairingView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
    @State private var errorMessage: String?

    // Handshake celebration & DistortionWave state (strictly opaque container, zero UIKit children)
    @State private var orbMergeProgress: CGFloat = 0
    @State private var waveRevealed = false
    @State private var avatarWaveRect: CGRect = CGRect(x: 130, y: 120, width: 84, height: 84)
    @State private var hapticEngine: CHHapticEngine?
    @FocusState private var shortCodeFocused: Bool

    private var oceanCenterWaveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .center)
        style.palette = .ocean
        style.cornerRadius = 32
        return style
    }

    var body: some View {
        NavigationStack {
            ZStack {
                MaxminiPalette.canvasBackground.ignoresSafeArea()

                if case .fusedCelebration(let hostLabel) = stage {
                    celebrationWaveContainer(hostLabel: hostLabel)
                        .padding(16)
                        .transition(.opacity)
                } else {
                    orbitalPairingScrollContent
                }
            }
            .navigationTitle("Orbital Handshake")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
            .onAppear {
                prepareHaptics()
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
            VStack(spacing: 18) {
                // 1. Primary Recommended Path: AI Agent One-Click Setup Prompt
                agentOneClickSetupCard

                // 2. Orbital Gravity Field OR Isolated QR Camera (never nested inside DistortionWave)
                if isShowingScanner {
                    qrScannerIsolatedCard
                } else {
                    orbitalGravityFieldCard
                }

                // 3. 6-Digit Magnet Short Code Docking
                magnetShortCodeCard

                // 4. Collapsible Manual Configuration (LAN / URI / Relays)
                manualConfigurationCard(lanBinding: $app.lanHostInput)

                if let errorMessage {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(MaxminiPalette.awaitingCoral)
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(MaxminiPalette.awaitingCoral)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
            .padding(16)
        }
    }

    private var agentOneClickSetupCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: "sparkles.rectangle.stack.fill")
                    .font(.title3)
                    .foregroundStyle(MaxminiPalette.iceBlue)
                VStack(alignment: .leading, spacing: 2) {
                    Text("交给电脑上的 AI Agent 一键配置")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(MaxminiPalette.primaryText)
                    Text("支持 Claude Code · Codex · Cursor · MiniMax Code · Gemini CLI")
                        .font(.caption2)
                        .foregroundStyle(MaxminiPalette.secondaryText)
                }
                Spacer()
                Text("推荐")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(MaxminiPalette.iceBlue)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(MaxminiPalette.iceBlue.opacity(0.16), in: Capsule())
            }

            Text("复制完整指令贴给电脑端 Agent，它会自动完成隔离初始化、自检排障并弹出二维码与 6 位磁吸短码；同时本页会进入实时唤醒监听态。")
                .font(.caption)
                .foregroundStyle(MaxminiPalette.secondaryText)

            HStack(spacing: 10) {
                Button {
                    store.copyAgentSetupPrompt()
                    withAnimation(.snappy) {
                        promptCopied = true
                    }
                    discovery.start()
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                } label: {
                    Label(
                        promptCopied ? "已复制！正在感应宿主机唤醒…" : "一键复制 Agent Setup Prompt",
                        systemImage: promptCopied ? "checkmark.circle.fill" : "doc.on.doc.fill"
                    )
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .tint(promptCopied ? MaxminiPalette.listeningGreen : MaxminiPalette.iceBlue)

                Button {
                    withAnimation(.snappy) { showManualPanel.toggle() }
                } label: {
                    Text(showManualPanel ? "收起手动" : "手动配置")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("pairing.manualToggle")
            }
        }
        .padding(18)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .stroke(promptCopied ? MaxminiPalette.listeningGreen.opacity(0.45) : MaxminiPalette.cardBorder, lineWidth: 1)
        )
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
                // Subtle orbital gravity rings
                Circle()
                    .strokeBorder(MaxminiPalette.iceBlue.opacity(0.16), style: StrokeStyle(lineWidth: 1, dash: [4, 5]))
                    .frame(width: 220, height: 220)

                Circle()
                    .strokeBorder(MaxminiPalette.auroraIndigo.opacity(0.24), lineWidth: 1.2)
                    .frame(width: 152, height: 152)

                // Central Liquid Glass viewfinder ring + ThinkingOrb
                Circle()
                    .fill(MaxminiPalette.innerRecessedSurface.opacity(0.75))
                    .frame(width: 102, height: 102)
                    .maxminiFloatingGlass(in: Circle(), interactive: false, tint: MaxminiPalette.iceBlue)
                    .overlay {
                        SunnyOrbView(orbState: activeOrbState, size: .px64, displaySize: 44)
                    }

                // Magnetic companion star drifting closer as 6-digit code fills
                if !shortCodeDigits.isEmpty {
                    let radius: CGFloat = 104 * (1.0 - codeProgress * 0.62)
                    let angle: Double = -Double.pi / 4 + Double(codeProgress) * Double.pi
                    Circle()
                        .fill(
                            RadialGradient(
                                colors: [MaxminiPalette.coolSilver, MaxminiPalette.iceBlue, MaxminiPalette.auroraIndigo.opacity(0.1)],
                                center: .center,
                                startRadius: 2,
                                endRadius: 16
                            )
                        )
                        .frame(width: 22, height: 22)
                        .offset(x: CGFloat(cos(angle)) * radius, y: CGFloat(sin(angle)) * radius)
                        .animation(reduceMotion ? nil : .spring(response: 0.35, dampingFraction: 0.7), value: shortCodeDigits.count)
                }

                // Nearby LAN floating orbs discovered via Bonjour `_maxmini._tcp`
                ForEach(Array(discovery.discoveredHosts.prefix(4).enumerated()), id: \.element.id) { idx, host in
                    let angle = (Double(idx) / Double(max(discovery.discoveredHosts.count, 1))) * (2.0 * Double.pi) - Double.pi / 3
                    let orbitRadius: CGFloat = 96
                    Button {
                        Task { await dockWithDiscoveredHost(host) }
                    } label: {
                        VStack(spacing: 4) {
                            ZStack {
                                Circle()
                                    .fill(MaxminiPalette.iceBlue.opacity(0.24))
                                    .frame(width: 44, height: 44)
                                Image(systemName: "desktopcomputer")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(MaxminiPalette.coolSilver)
                            }
                            Text(host.name)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.primaryText)
                                .lineLimit(1)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(MaxminiPalette.cardSurface.opacity(0.92), in: Capsule())
                                .overlay(Capsule().stroke(MaxminiPalette.cardBorder, lineWidth: 0.75))
                        }
                    }
                    .buttonStyle(.plain)
                    .offset(x: CGFloat(cos(angle)) * orbitRadius, y: CGFloat(sin(angle)) * orbitRadius)
                }
            }
            .frame(height: 238)

            VStack(spacing: 4) {
                if case .docking(let label) = stage {
                    Text("正在引力对接 \(label)…")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(MaxminiPalette.iceBlue)
                } else if !discovery.discoveredHosts.isEmpty {
                    Text("发现 \(discovery.discoveredHosts.count) 台附近宿主机 · 轻点光球立即对接")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(MaxminiPalette.listeningGreen)
                } else {
                    Text(promptCopied ? "正在感应局域网浮球 (_maxmini._tcp)…" : "双星引力场已就绪")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(MaxminiPalette.primaryText)
                }
                Text(discovery.statusNote)
                    .font(.caption2)
                    .foregroundStyle(MaxminiPalette.secondaryText)
            }

            HStack(spacing: 10) {
                Button {
                    isShowingScanner = true
                } label: {
                    Label("扫码对接", systemImage: "qrcode.viewfinder")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .tint(MaxminiPalette.iceBlue)

                Button {
                    shortCodeFocused = true
                } label: {
                    Label("输入 6 位短码", systemImage: "number.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
        )
        .maxminiMarqueeGlow(
            activity: isDocking ? .thinking : .idle,
            isEnabled: store.marqueeOnSunnyThinking,
            cornerRadius: 24,
            lineWidth: 1.75,
            glowFalloff: 6.5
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
            .frame(height: 260)
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .overlay(alignment: .topTrailing) {
                Button("关闭相机") {
                    isShowingScanner = false
                }
                .buttonStyle(.glass)
                .padding(12)
            }
            Text("对准电脑终端中 `maxmini pair --qr` 显示的二维码")
                .font(.caption)
                .foregroundStyle(MaxminiPalette.secondaryText)
        }
        .padding(14)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private var magnetShortCodeCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("6 位磁吸短码对接", systemImage: "sparkle.magnifyingglass")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(MaxminiPalette.primaryText)
                Spacer()
                Text("maxmini pair")
                    .font(.caption2.monospaced())
                    .foregroundStyle(MaxminiPalette.mutedText)
            }

            ZStack {
                // Hidden input driving 6 magnetic slots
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
                            UIImpactFeedbackGenerator(style: .rigid).impactOccurred(intensity: 0.45 + Double(cleaned.count) * 0.09)
                        }
                        if cleaned.count == 6 {
                            shortCodeFocused = false
                            Task { await dockWithShortCode(cleaned) }
                        }
                    }

                HStack(spacing: 8) {
                    ForEach(0..<6, id: \.self) { idx in
                        let ch = digitAt(idx)
                        let filled = ch != nil
                        Text(ch ?? "·")
                            .font(.title3.monospaced().weight(.bold))
                            .foregroundStyle(filled ? MaxminiPalette.coolSilver : MaxminiPalette.mutedText)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(
                                filled ? MaxminiPalette.iceBlue.opacity(0.18) : MaxminiPalette.innerRecessedSurface,
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(
                                        filled ? MaxminiPalette.iceBlue : Color.white.opacity(0.08),
                                        lineWidth: filled ? 1.5 : 1
                                    )
                            )
                            .scaleEffect(filled ? 1.03 : 1.0)
                            .animation(reduceMotion ? nil : .spring(response: 0.25, dampingFraction: 0.65), value: filled)
                        if idx == 2 {
                            Text("-")
                                .font(.headline.monospaced())
                                .foregroundStyle(MaxminiPalette.mutedText)
                        }
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { shortCodeFocused = true }
            }

            Text("输入电脑端生成的 6 位短码（XXX-XXX），满 6 位自动吸附并完成 __maxmini_e2e__ 端到端加密握手。")
                .font(.caption2)
                .foregroundStyle(MaxminiPalette.secondaryText)
        }
        .padding(18)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    private func manualConfigurationCard(lanBinding: Binding<String>) -> some View {
        DisclosureGroup(isExpanded: $showManualPanel) {
            VStack(alignment: .leading, spacing: 12) {
                Text("配对深链 (maxmini://connect?…)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(MaxminiPalette.secondaryText)
                    .padding(.top, 8)

                TextField("maxmini://connect?u=…&id=…&k=…&lan=…", text: $manualURI)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .padding(12)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                Button("应用配对深链并对接") {
                    Task { await dockWithURI(manualURI) }
                }
                .buttonStyle(.glass)
                .disabled(manualURI.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Divider().overlay(Color.white.opacity(0.08))

                Text("局域网直连地址 (LAN Direct)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(MaxminiPalette.secondaryText)

                TextField("http://192.168.1.x:18788", text: lanBinding)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .padding(12)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                Button("立即直连并同步") {
                    Task { await dockViaManualLan() }
                }
                .buttonStyle(.glass)
            }
        } label: {
            Label("手动配置 (深链 / LAN 直连 / 双中继)", systemImage: "wrench.and.screwdriver")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(MaxminiPalette.primaryText)
        }
        .padding(18)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    // MARK: - Handshake Success Celebration (Opaque DistortionWave .center / .ocean) 

    @ViewBuilder
    private func celebrationWaveContainer(hostLabel: String) -> some View {
        if reduceMotion {
            // Reduce Motion accessible gentle cross-fade fallback
            ZStack {
                if waveRevealed {
                    workbenchHandoffFace(hostLabel: hostLabel)
                        .transition(.opacity)
                } else {
                    orbFusionFace(hostLabel: hostLabel)
                        .transition(.opacity)
                }
            }
            .animation(.easeInOut(duration: 0.35), value: waveRevealed)
            .clipShape(RoundedRectangle(cornerRadius: 32, style: .continuous))
        } else {
            DistortionWave(
                isRevealed: waveRevealed,
                source: avatarWaveRect,
                style: oceanCenterWaveStyle,
                appearance: .dark
            ) {
                orbFusionFace(hostLabel: hostLabel)
            } revealed: {
                workbenchHandoffFace(hostLabel: hostLabel)
            }
            .coordinateSpace(name: "orbitalWaveSpace")
            .clipShape(RoundedRectangle(cornerRadius: 32, style: .continuous))
        }
    }

    /// Opaque Face 1: Twin orbs spiral & fuse into Sunny's silver-haired blue-eyed avatar.
    private func orbFusionFace(hostLabel: String) -> some View {
        VStack(spacing: 22) {
            Spacer()
            ZStack {
                Circle()
                    .fill(MaxminiPalette.iceBlue.opacity(0.28))
                    .frame(width: 112, height: 112)
                    .scaleEffect(0.75 + orbMergeProgress * 0.35)

                if orbMergeProgress < 0.95 {
                    Circle()
                        .fill(MaxminiPalette.iceBlue)
                        .frame(width: 24, height: 24)
                        .offset(x: -54 * (1 - orbMergeProgress), y: -18 * (1 - orbMergeProgress))
                    Circle()
                        .fill(MaxminiPalette.auroraIndigo)
                        .frame(width: 24, height: 24)
                        .offset(x: 54 * (1 - orbMergeProgress), y: 18 * (1 - orbMergeProgress))
                }

                PersonaAvatarView(size: 84, activity: .thinking)
                    .scaleEffect(0.65 + orbMergeProgress * 0.35)
                    .opacity(Double(orbMergeProgress))
                    .onGeometryChange(for: CGRect.self) { proxy in
                        proxy.frame(in: .named("orbitalWaveSpace"))
                    } action: { rect in
                        if rect.width > 0 { avatarWaveRect = rect }
                    }
            }
            .frame(height: 150)

            Text("__maxmini_e2e__ 引力锁定成功")
                .font(.title3.weight(.bold))
                .foregroundStyle(MaxminiPalette.coolSilver)
            Text(hostLabel)
                .font(.subheadline)
                .foregroundStyle(MaxminiPalette.secondaryText)
            Spacer()
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MaxminiPalette.cardSurface)
    }

    /// Opaque Face 2: Unveiled live Workbench preview + Sunny's first ProseFlow fade-in greeting.
    /// Strictly zero .glassEffect and zero UIKit subviews inside DistortionWave.
    private func workbenchHandoffFace(hostLabel: String) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                PersonaAvatarView(size: 56, activity: .idle)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Sunny · 已对接 \(hostLabel)")
                        .font(.headline.weight(.bold))
                        .foregroundStyle(MaxminiPalette.primaryText)
                    Text("\(store.routeKind.label) · Host v\(store.hostVersion)")
                        .font(.caption)
                        .foregroundStyle(MaxminiPalette.listeningGreen)
                }
                Spacer()
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("SUNNY FIRST GREETING")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(MaxminiPalette.iceBlue)
                ProseFlowView(
                    markdown: "你好，我是 **Sunny**。双星引力对接已完成，端到端加密通道已锁定。你现在可以直接在 **My items** 工作台查看全部进行中事项、审批工具调用或随时让我接管电脑上的任务。",
                    isStreaming: true
                )
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))

            VStack(alignment: .leading, spacing: 8) {
                Text("MY ITEMS WORKBENCH LIVE")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(MaxminiPalette.secondaryText)
                HStack {
                    Label("\(store.workbench.inProgressSpaces.count) 个进行中事项", systemImage: "square.stack.3d.up.fill")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(MaxminiPalette.primaryText)
                    Spacer()
                    Label("\(store.dynamicModules.count) 个动态能力模块", systemImage: "puzzlepiece.extension.fill")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(MaxminiPalette.iceBlue)
                }
            }
            .padding(14)
            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))

            Spacer()

            Button {
                store.selectedTab = .workbench
                store.hasCompletedOnboarding = true
                dismiss()
            } label: {
                Text("进入 My items 工作台")
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(MaxminiPalette.iceBlue, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(MaxminiPalette.canvasBackground)
    }

    // MARK: - Docking Actions & CoreHaptics Magnetic Sequence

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
            errorMessage = "无法连接到局域网主机 \(host.name) (\(host.hostAddress):\(host.port))。请确认电脑端防火墙允许局域网访问。"
        }
    }

    private func dockWithShortCode(_ code: String) async {
        errorMessage = nil
        let targetURL = discovery.discoveredHosts.first?.baseURL
            ?? URL(string: store.lanHostInput.trimmingCharacters(in: .whitespacesAndNewlines))
        guard let hostURL = targetURL else {
            errorMessage = "未找到宿主机地址。请确保与电脑在同一 Wi-Fi，或在「手动配置」中填入宿主机局域网地址。"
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
            errorMessage = result.errorMessage ?? "6 位磁吸短码无效或已过期，请在电脑端重新执行 maxmini pair。"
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
            errorMessage = "已保存配对密钥，但当前无法连接宿主机或中继。请确认电脑端已启动 maxmini-host。"
        }
    }

    private func dockViaManualLan() async {
        errorMessage = nil
        stage = .docking(hostLabel: store.lanHostInput)
        await store.connectAndSync()
        if store.routeKind != .disconnected {
            await triggerSuccessRitual(hostLabel: store.hostDisplayName)
        } else {
            stage = .orbitalField
            errorMessage = "无法访问 \(store.lanHostInput)/healthz，请检查宿主机端口与局域网防火墙。"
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
            withAnimation(.spring(response: 0.55, dampingFraction: 0.72)) {
                orbMergeProgress = 1.0
            }
            try? await Task.sleep(nanoseconds: 620_000_000)
            withAnimation(.easeInOut(duration: 0.72)) {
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
            // Crescendo magnetic pull (0.0s -> 0.42s) culminating in a crisp lock transient at 0.46s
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
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
    }
}
