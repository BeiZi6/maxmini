import SwiftUI
import UIKit

enum PairingPresentationMode: Sendable, Equatable {
    case onboardingRoot
    case modalSheet
}

/// Sunny V3 Binary-Star Gravitational Astrolabe Pairing Experience:
/// - Dual presentation mode: `.onboardingRoot` (full-screen unpaired launch, ZERO Done button) vs `.modalSheet`.
/// - Hero-first 4-layer hierarchy: 356pt 72-tick Astrolabe Stage -> 86pt Magnetic 6-Digit Strip -> 54pt AI Agent Strip -> Collapsible Manual Params.
/// - Warm champagne metallic double bezel around Sunny portrait + Liquid Glass host orb + gravitational arc + touch-origin marquee.
struct OrbitalPairingView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme

    var presentationMode: PairingPresentationMode = .modalSheet
    var onPairedSuccess: (() -> Void)? = nil

    @State private var discovery = LanHostDiscovery()
    @State private var shortCodeDigits: String = ""
    @FocusState private var shortCodeFocused: Bool
    @State private var showQRScanner = false
    @State private var showManualParams = false
    @State private var copiedPrompt = false
    @State private var isDocking = false
    @State private var dockingHostName = ""
    @State private var dockingProgress: Double = 0.0
    @State private var errorNote: String? = nil
    @State private var marqueeOrigin = MarqueeTriggerOrigin(uv: SIMD2<Float>(0.5, 0.5))
    @State private var marqueeToken: UInt64 = 1

    @State private var manualURI = ""
    @State private var manualLanAddress = ""
    @State private var manualRelayOrigin = ""
    @State private var manualHostDeviceId = ""
    @State private var manualPairingSecret = ""

    private var displayHosts: [DiscoveredLanHost] {
        if !discovery.discoveredHosts.isEmpty {
            return discovery.discoveredHosts
        }
        if store.isUIAuditFixtureMode {
            return [
                DiscoveredLanHost(
                    id: "audit-msi",
                    name: "MSI",
                    hostAddress: "192.168.1.24",
                    port: 18788,
                    hostVersion: "0.3.0",
                    protocolVersion: 2,
                    deviceId: "msi-win11"
                )
            ]
        }
        return []
    }

    private var primaryHeroStatusTitle: String {
        if isDocking {
            return "正在与 \(dockingHostName.isEmpty ? "宿主机" : dockingHostName) 建立引力对接…"
        }
        if let first = displayHosts.first {
            return "已发现 \(first.name) · 轻点星体一键对接"
        }
        return "正在扫描同一局域网内的 Sunny 宿主机"
    }

    private var primaryHeroStatusSubtitle: String {
        if let errorNote, !errorNote.isEmpty {
            return errorNote
        }
        if let first = displayHosts.first {
            return "局域网直连 \(first.hostAddress):\(first.port) · 低延迟端到端握手"
        }
        return "打开电脑端 Sunny 后将自动浮现，也可扫码或输入 6 位短码"
    }

    var body: some View {
        NavigationStack {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 14) {
                    if presentationMode == .onboardingRoot {
                        onboardingHeader
                    }

                    astrolabeHeroCard
                    magneticShortCodeStrip
                    compactAgentConfigStrip
                    manualParametersDisclosure
                }
                .padding(.horizontal, 16)
                .padding(.top, presentationMode == .onboardingRoot ? 8 : 12)
                .padding(.bottom, 28)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.Surface.grouped)
            .navigationTitle(presentationMode == .modalSheet ? "配对宿主机" : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if presentationMode == .modalSheet {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("完成") {
                            SunnyHaptics.crystallineTick()
                            dismiss()
                        }
                        .fontWeight(.medium)
                        .accessibilityIdentifier("pairing.done")
                    }
                }
            }
            .sheet(isPresented: $showQRScanner) {
                NavigationStack {
                    MaxminiQRScannerView { rawCode in
                        showQRScanner = false
                        handleScannedURI(rawCode)
                    }
                    .ignoresSafeArea()
                    .navigationTitle("扫码对接宿主机")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("取消") { showQRScanner = false }
                        }
                    }
                }
            }
            .onAppear {
                if !store.isUIAuditFixtureMode {
                    discovery.start()
                }
                manualLanAddress = store.lanHostInput
            }
            .onDisappear {
                discovery.stop()
            }
        }
        .accessibilityIdentifier(presentationMode == .onboardingRoot ? "pairing.onboarding.root" : "pairing.modal.sheet")
    }

    private var onboardingHeader: some View {
        HStack(spacing: 8) {
            Image("SunnyControlIcon")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 20, height: 20)
                .foregroundStyle(Color(hex: 0xD8B98E))
            Text("连接你的 Sunny 宿主机")
                .font(.system(size: 16.5, weight: .semibold))
                .foregroundStyle(Theme.Text.primary)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
        .padding(.bottom, 2)
    }

    private var astrolabeHeroCard: some View {
        let champagne = Color(hex: 0xD8B98E)
        let champagneBright = Color(hex: 0xE4C596)
        let moonSilver = Color(hex: 0xDCE6F7)
        let isDark = colorScheme == .dark

        return VStack(spacing: 0) {
            GeometryReader { geo in
                let center = CGPoint(x: geo.size.width * 0.5, y: geo.size.height * 0.48)
                let outerOrbitR: CGFloat = min(geo.size.width * 0.34, 108)

                TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion || (displayHosts.isEmpty && !isDocking))) { timeline in
                    let t = timeline.date.timeIntervalSinceReferenceDate
                    let driftAngle = reduceMotion ? -0.62 : (-0.62 + sin(t * 0.42) * 0.14)
                    let effectiveOrbitR = outerOrbitR * CGFloat(max(0.0, 1.0 - dockingProgress * 0.92))
                    let hostPos = CGPoint(
                        x: center.x + cos(driftAngle) * effectiveOrbitR,
                        y: center.y + sin(driftAngle) * effectiveOrbitR
                    )

                    ZStack {
                        Canvas(rendersAsynchronously: true) { ctx, _ in
                            let dialR: CGFloat = 114
                            for i in 0..<72 {
                                let deg = Double(i) * 5.0
                                let rad = deg * .pi / 180.0
                                let isMajor = (i % 6 == 0)
                                let isMid = (i % 3 == 0)
                                let tickLen: CGFloat = isMajor ? 5.5 : (isMid ? 3.5 : 2.0)
                                let tickW: CGFloat = isMajor ? 1.1 : 0.75
                                let alpha: Double = isMajor ? (isDark ? 0.34 : 0.28) : (isMid ? 0.18 : 0.10)
                                let p1 = CGPoint(x: center.x + cos(rad) * (dialR - tickLen), y: center.y + sin(rad) * (dialR - tickLen))
                                let p2 = CGPoint(x: center.x + cos(rad) * dialR, y: center.y + sin(rad) * dialR)
                                var p = Path()
                                p.move(to: p1)
                                p.addLine(to: p2)
                                let col = isDark ? Color(red: 0.91, green: 0.93, blue: 0.96).opacity(alpha) : Color.black.opacity(alpha)
                                ctx.stroke(p, with: .color(col), lineWidth: tickW)
                            }

                            let outerCircle = Path(ellipseIn: CGRect(x: center.x - outerOrbitR, y: center.y - outerOrbitR, width: outerOrbitR * 2, height: outerOrbitR * 2))
                            ctx.stroke(outerCircle, with: .color(moonSilver.opacity(isDark ? 0.22 : 0.34)), lineWidth: 1.1)

                            let captureR: CGFloat = 73
                            let captureCircle = Path(ellipseIn: CGRect(x: center.x - captureR, y: center.y - captureR, width: captureR * 2, height: captureR * 2))
                            ctx.stroke(captureCircle, with: .color(champagne.opacity(isDark ? 0.24 : 0.32)), style: StrokeStyle(lineWidth: 0.9, dash: [3, 4]))

                            for crossDeg in [0.0, 90.0, 180.0, 270.0] {
                                let rad = crossDeg * .pi / 180.0
                                var cp = Path()
                                cp.move(to: CGPoint(x: center.x + cos(rad) * (captureR - 4), y: center.y + sin(rad) * (captureR - 4)))
                                cp.addLine(to: CGPoint(x: center.x + cos(rad) * (captureR + 4), y: center.y + sin(rad) * (captureR + 4)))
                                ctx.stroke(cp, with: .color(champagne.opacity(0.35)), lineWidth: 1.0)
                            }

                            if !displayHosts.isEmpty {
                                let midX = (center.x + hostPos.x) * 0.5
                                let midY = (center.y + hostPos.y) * 0.5 - 20
                                var arc = Path()
                                arc.move(to: center)
                                arc.addQuadCurve(to: hostPos, control: CGPoint(x: midX, y: midY))
                                ctx.stroke(
                                    arc,
                                    with: .linearGradient(
                                        Gradient(colors: [champagneBright.opacity(0.75), moonSilver.opacity(0.65)]),
                                        startPoint: center,
                                        endPoint: hostPos
                                    ),
                                    style: StrokeStyle(lineWidth: isDocking ? 2.0 : 1.35, lineCap: .round)
                                )
                            }
                        }

                        ZStack {
                            Circle()
                                .fill(
                                    RadialGradient(
                                        colors: [champagneBright.opacity(isDocking ? 0.44 : 0.28), champagneBright.opacity(0.0)],
                                        center: .center,
                                        startRadius: 18,
                                        endRadius: 62
                                    )
                                )
                                .frame(width: 124, height: 124)

                            Circle()
                                .stroke(champagne.opacity(0.32), lineWidth: 1)
                                .frame(width: 82, height: 82)

                            Circle()
                                .stroke(
                                    LinearGradient(colors: [champagneBright, champagne.opacity(0.45)], startPoint: .topLeading, endPoint: .bottomTrailing),
                                    lineWidth: 1.5
                                )
                                .frame(width: 72, height: 72)

                            PersonaAvatarView(size: 64, activity: isDocking ? .thinking : .idle, showRing: false)
                                .scaleEffect(isDocking ? 1.06 : 1.0)
                        }
                        .position(center)

                        ForEach(Array(displayHosts.prefix(3).enumerated()), id: \.element.id) { idx, host in
                            let angle = driftAngle + Double(idx) * 2.1
                            let pos = CGPoint(
                                x: center.x + cos(angle) * effectiveOrbitR,
                                y: center.y + sin(angle) * effectiveOrbitR
                            )
                            Button {
                                let uvX = Float(min(max(pos.x / max(geo.size.width, 1), 0.08), 0.92))
                                let uvY = Float(min(max(pos.y / 356.0, 0.08), 0.92))
                                triggerOrbitalDock(host: host, originUV: SIMD2<Float>(uvX, uvY))
                            } label: {
                                VStack(spacing: 4) {
                                    ZStack {
                                        Circle()
                                            .fill(isDark ? Color(hex: 0x262830).opacity(0.92) : Color.white.opacity(0.95))
                                            .frame(width: 48, height: 48)
                                            .overlay(
                                                Circle().stroke(
                                                    LinearGradient(colors: [moonSilver.opacity(0.72), Color.white.opacity(0.18)], startPoint: .topLeading, endPoint: .bottomTrailing),
                                                    lineWidth: 1.2
                                                )
                                            )
                                            .shadow(color: Color.black.opacity(isDark ? 0.45 : 0.12), radius: 10, y: 4)

                                        Image(systemName: "desktopcomputer")
                                            .font(.system(size: 18, weight: .medium))
                                            .foregroundStyle(isDark ? moonSilver : Theme.Text.primary)
                                    }

                                    Text("\(host.name) · 直连")
                                        .font(.system(size: 10.5, weight: .semibold))
                                        .foregroundStyle(Theme.Text.primary)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 3)
                                        .background(Theme.Personal.glass.opacity(0.92), in: Capsule())
                                        .overlay(Capsule().stroke(Theme.Palette.border, lineWidth: 0.5))
                                }
                            }
                            .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                            .position(pos)
                            .accessibilityIdentifier("pairing.hostOrb.\(host.name)")
                        }
                    }
                }
            }
            .frame(height: 232)

            VStack(spacing: 12) {
                VStack(spacing: 3) {
                    Text(primaryHeroStatusTitle)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    Text(primaryHeroStatusSubtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(errorNote != nil ? Theme.Status.waiting : Theme.Text.secondary)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                }
                .padding(.horizontal, 16)

                HStack(spacing: 10) {
                    Button {
                        SunnyHaptics.crystallineTick()
                        showQRScanner = true
                    } label: {
                        Label("扫码对接", systemImage: "qrcode.viewfinder")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(Theme.Palette.primaryForeground)
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background(Theme.Palette.primary, in: Capsule())
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                    .accessibilityIdentifier("pairing.scanQR")

                    Button {
                        SunnyHaptics.crystallineTick()
                        shortCodeFocused = true
                    } label: {
                        Label("输入 6 位短码", systemImage: "number")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background(Theme.Personal.well, in: Capsule())
                            .overlay(Capsule().stroke(Theme.Palette.border, lineWidth: 0.6))
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                    .accessibilityIdentifier("pairing.focusShortCode")
                }
                .padding(.horizontal, 16)
            }
            .padding(.bottom, 16)
        }
        .frame(minHeight: 356)
        .background(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(
                    RadialGradient(
                        colors: isDark
                            ? [Color(hex: isDocking ? 0x2B251E : 0x24211D), Color(hex: 0x17171B), Color(hex: 0x121216)]
                            : [Color(hex: 0xFAF8F5), Color(hex: 0xF5F5F8), Color(hex: 0xEFEFF4)],
                        center: UnitPoint(x: 0.5, y: 0.38),
                        startRadius: 16,
                        endRadius: 230
                    )
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .stroke(
                    isDocking ? Color(hex: 0xE0C49A).opacity(0.32) : (isDark ? Color.white.opacity(0.10) : Theme.Palette.border),
                    lineWidth: 1
                )
        )
        .maxminiMarqueeGlow(
            activity: isDocking ? .thinking : .idle,
            isEnabled: store.marqueeOnSunnyThinking,
            cornerRadius: 24,
            lineWidth: 1.9,
            glowFalloff: 6.0,
            triggerOrigin: marqueeOrigin
        )
        .accessibilityIdentifier("pairing.astrolabe.hero")
    }

    private var magneticShortCodeStrip: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("磁吸短码直连")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("满 6 位自动校验握手")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.Text.secondary)
            }

            ZStack {
                TextField("", text: $shortCodeDigits)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .focused($shortCodeFocused)
                    .opacity(0.01)
                    .frame(height: 44)
                    .onChange(of: shortCodeDigits) { oldVal, newVal in
                        let filtered = String(newVal.filter { $0.isASCII && $0.isNumber }.prefix(6))
                        if filtered != shortCodeDigits {
                            shortCodeDigits = filtered
                        }
                        if filtered.count > oldVal.count && filtered.count > 0 {
                            SunnyHaptics.magneticSlotLatch(index: filtered.count)
                        }
                        if filtered.count == 6 {
                            submitShortCode(filtered)
                        }
                    }

                HStack(spacing: 8) {
                    ForEach(0..<6, id: \.self) { i in
                        let char = digitAt(i)
                        let isCurrent = shortCodeFocused && i == shortCodeDigits.count
                        Text(char)
                            .font(.system(size: 18, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .stroke(isCurrent ? Color(hex: 0xD8B98E) : Theme.Palette.border, lineWidth: isCurrent ? 1.2 : 0.6)
                            )
                        if i == 2 {
                            Text("-")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    SunnyHaptics.crystallineTick()
                    shortCodeFocused = true
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(Theme.Palette.border, lineWidth: 0.5)
        )
    }

    private var compactAgentConfigStrip: some View {
        HStack(spacing: 11) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color(hex: 0xD8B98E).opacity(0.18))
                    .frame(width: 32, height: 32)
                Image("SunnyControlIcon")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 17, height: 17)
                    .foregroundStyle(Color(hex: 0xD8B98E))
            }

            VStack(alignment: .leading, spacing: 2) {
                Text("交给电脑 AI Agent 一键配置宿主机")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                Text("支持 MiniMax Code · Claude Code · Codex · Cursor")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 6)

            Button {
                store.copyAgentSetupPrompt()
                withAnimation(MotionTokens.microTap) { copiedPrompt = true }
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(2))
                    withAnimation(MotionTokens.microTap) { copiedPrompt = false }
                }
            } label: {
                Text(copiedPrompt ? "已复制" : "复制指令")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(copiedPrompt ? Color.white : Theme.Text.primary)
                    .padding(.horizontal, 12)
                    .frame(height: 30)
                    .background(
                        Capsule().fill(copiedPrompt ? Theme.Status.done : Theme.Palette.secondary)
                    )
            }
            .buttonStyle(TactilePressableStyle(pressedScale: 0.94))
            .accessibilityIdentifier("pairing.copyAgentPrompt")
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 54)
        .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Theme.Palette.border, lineWidth: 0.5)
        )
    }

    private var manualParametersDisclosure: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                SunnyHaptics.crystallineTick()
                withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                    showManualParams.toggle()
                }
            } label: {
                HStack {
                    Text("手动连接参数（深链 / 局域网 IP / 中继地址）")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(Theme.Text.secondary)
                    Spacer()
                    Image(systemName: showManualParams ? "chevron.down" : "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Theme.Text.secondary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
            }
            .buttonStyle(.plain)

            if showManualParams {
                VStack(spacing: 10) {
                    TextField("局域网宿主机地址，例如 http://192.168.1.24:18788", text: $manualLanAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote)
                        .padding(10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    Button("连接局域网宿主机") {
                        connectManualLan()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.Palette.primary)
                    .frame(maxWidth: .infinity, alignment: .trailing)

                    Divider().overlay(Theme.Palette.line2)

                    TextField("粘贴 maxmini://connect?... 深链", text: $manualURI)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote)
                        .padding(10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    Button("通过深链连接") {
                        handleScannedURI(manualURI)
                    }
                    .buttonStyle(.bordered)
                    .frame(maxWidth: .infinity, alignment: .trailing)

                    Divider().overlay(Theme.Palette.line2)

                    TextField("直通中继地址（http://IP:端口）", text: $manualRelayOrigin)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote)
                        .padding(10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    TextField("宿主机设备 ID", text: $manualHostDeviceId)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote)
                        .padding(10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    SecureField("配对密钥", text: $manualPairingSecret)
                        .font(.footnote)
                        .padding(10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    Button("连接直通中继") {
                        Task {
                            let res = await store.connectPlainRelay(
                                relayOrigin: manualRelayOrigin,
                                hostDeviceId: manualHostDeviceId,
                                secretOrToken: manualPairingSecret
                            )
                            if res.ok {
                                finishPairingSuccess()
                            } else {
                                errorNote = res.errorMessage
                                SunnyHaptics.gentleWarning()
                            }
                        }
                    }
                    .buttonStyle(.bordered)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 14)
            }
        }
        .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Theme.Palette.border, lineWidth: 0.5)
        )
    }

    private func digitAt(_ idx: Int) -> String {
        guard idx < shortCodeDigits.count else { return "" }
        let strIdx = shortCodeDigits.index(shortCodeDigits.startIndex, offsetBy: idx)
        return String(shortCodeDigits[strIdx])
    }

    private func triggerOrbitalDock(host: DiscoveredLanHost, originUV: SIMD2<Float>) {
        guard !isDocking else { return }
        errorNote = nil
        dockingHostName = host.name
        marqueeToken &+= 1
        marqueeOrigin = MarqueeTriggerOrigin(uv: originUV, token: marqueeToken)
        SunnyHaptics.orbitalGravityDock()

        withAnimation(MotionTokens.resolve(MotionTokens.orbitalMerge, reduceMotion: reduceMotion)) {
            isDocking = true
            dockingProgress = 1.0
        }

        Task {
            if store.isUIAuditFixtureMode {
                try? await Task.sleep(for: .milliseconds(350))
                finishPairingSuccess()
                return
            }
            let ok = await store.connectDiscoveredLanHost(host)
            if ok {
                finishPairingSuccess()
            } else {
                withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                    isDocking = false
                    dockingProgress = 0.0
                }
                errorNote = "无法连接到 \(host.name)，请确认手机与电脑在同一 Wi-Fi 下"
                SunnyHaptics.gentleWarning()
            }
        }
    }

    private func submitShortCode(_ code: String) {
        shortCodeFocused = false
        errorNote = nil
        marqueeToken &+= 1
        marqueeOrigin = MarqueeTriggerOrigin(uv: SIMD2<Float>(0.86, 0.92), token: marqueeToken)

        guard !isDocking, !store.isConnecting else { return }
        let candidateURL = MaxminiPairingLink.lanURL(manualLanAddress)
            ?? displayHosts.first?.baseURL
            ?? MaxminiPairingLink.lanURL(store.lanHostInput)

        guard let hostURL = candidateURL else {
            errorNote = "请先等待局域网发现宿主机，或在下方填写局域网 IP"
            SunnyHaptics.gentleWarning()
            return
        }

        dockingHostName = displayHosts.first?.name ?? "宿主机"
        withAnimation(MotionTokens.resolve(MotionTokens.orbitalMerge, reduceMotion: reduceMotion)) {
            isDocking = true
            dockingProgress = 1.0
        }
        SunnyHaptics.orbitalGravityDock()

        Task {
            let res = await store.redeemShortCodeAndConnect(code: code, hostBaseURL: hostURL)
            if res.ok {
                finishPairingSuccess()
            } else {
                withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                    isDocking = false
                    dockingProgress = 0.0
                    shortCodeDigits = ""
                }
                errorNote = res.errorMessage ?? "短码无效或已过期"
                SunnyHaptics.gentleWarning()
            }
        }
    }

    private func handleScannedURI(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let link = MaxminiPairingLink.parse(trimmed) else {
            errorNote = "无法识别配对二维码"
            SunnyHaptics.gentleWarning()
            return
        }
        dockingHostName = link.hostDeviceId
        SunnyHaptics.orbitalGravityDock()
        withAnimation(MotionTokens.resolve(MotionTokens.orbitalMerge, reduceMotion: reduceMotion)) {
            isDocking = true
            dockingProgress = 1.0
        }
        Task {
            let ok = await store.applyPairingLinkAndWait(link, rawURI: trimmed)
            if ok {
                finishPairingSuccess()
            } else {
                withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                    isDocking = false
                    dockingProgress = 0.0
                }
                errorNote = "尚未完成配对，请检查宿主机连接后重试"
                SunnyHaptics.gentleWarning()
            }
        }
    }

    private func connectManualLan() {
        let trimmed = manualLanAddress.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = MaxminiPairingLink.lanURL(trimmed) else {
            errorNote = "地址格式无效"
            SunnyHaptics.gentleWarning()
            return
        }
        Task {
            let ok = await store.connectAndSync(verifyLanURL: url)
            if ok {
                finishPairingSuccess()
            } else {
                errorNote = "无法连接到 \(url.absoluteString)"
                SunnyHaptics.gentleWarning()
            }
        }
    }

    private func finishPairingSuccess() {
        isDocking = false
        dockingProgress = 0.0
        onPairedSuccess?()
        if presentationMode == .modalSheet {
            dismiss()
        }
    }
}
