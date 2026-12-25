import SwiftUI
import UIKit

enum RemotePointerMode: String, CaseIterable {
    case directTouch = "直触"
    case touchpad = "触控板"
}

/// High-Precision Remote Desktop View (iOS 26.0+).
/// Features:
/// - Direct-Touch & Relative Touchpad modes with unified single cursor (eliminates dual-cursor ghosting)
/// - Long-press 2.6x precision Magnifier Lens with crosshair offset above finger
/// - Two-finger pinch zoom (1x-4x) & pan
/// - Soft-keyboard local Chinese IME pre-edit slot (whole-phrase Unicode commit) + Hardware keyboard passthrough
/// - InputAckLane 3500ms amber timeout indicator, epochId guard badge, privacy curtain toggle & secdesk banner
/// - Strictly ZERO DistortionWave wrapping around the remote video/canvas surface
struct RemoteDesktopView: View {
    @Environment(AppStore.self) private var store

    @State private var pointerMode: RemotePointerMode = .directTouch
    @State private var pointerPos = CGPoint(x: 0.5, y: 0.5)
    @State private var clickRippleScale: CGFloat = 0.0
    @State private var clickRippleOpacity: Double = 0.0

    // Long-press Precision Magnifier Lens state
    @State private var showMagnifier = false
    @State private var magnifierTouchInView: CGPoint = .zero
    @State private var longPressArmed = false
    @State private var longPressTimer: Task<Void, Never>?

    // Touchpad relative drag tracking
    @State private var lastTouchpadLocation: CGPoint?

    // Two-finger zoom & pan
    @State private var zoomScale: CGFloat = 1.0
    @State private var lastZoomScale: CGFloat = 1.0
    @State private var panOffset: CGSize = .zero
    @State private var lastPanOffset: CGSize = .zero

    // Soft-keyboard Chinese IME pre-edit + sticky modifiers
    @State private var showSoftKeyboardBar = false
    @State private var imeFocused = false
    @State private var imeComposing = false
    @State private var stickyMods: Set<String> = []

    private var ctrl: ScreenSessionController { store.screenController }

    var body: some View {
        ZStack(alignment: .top) {
            MaxminiPalette.canvasBackground.ignoresSafeArea()

            VStack(spacing: 10) {
                topStatusChrome

                if ctrl.inputAckTimedOut, let warn = ctrl.ackWarningBanner {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(MaxminiPalette.awaitingCoral)
                        Text(warn)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.primaryText)
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .maxminiFloatingCapsuleGlass(interactive: false, tint: MaxminiPalette.awaitingCoral)
                    .padding(.horizontal, 14)
                }

                if store.screenStatus.secureDesktop {
                    secureDesktopBanner
                        .padding(.horizontal, 14)
                }

                // Opaque Remote Frame Viewport — STRICTLY NO DistortionWave here!
                remoteViewport
                    .padding(.horizontal, 12)

                if showSoftKeyboardBar {
                    imePreEditBar
                        .padding(.horizontal, 12)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }

                quickKeyRail
            }
            .padding(.bottom, 10)
        }
        .focusable(true)
        .onKeyPress { press in
            handleHardwareKeyPress(press)
        }
        .onAppear {
            if !ctrl.isConnected && store.routeKind != .disconnected && !store.isUIAuditFixtureMode {
                ctrl.connect(store: store)
            }
            if let pending = store.pendingDesktopTargetHint {
                store.pendingDesktopTargetHint = nil
                ctrl.selectWindowMatching(hint: pending)
            }
            if store.isUIAuditFixtureMode {
                if store.auditDesktopMagnifierDemo {
                    pointerPos = CGPoint(x: 0.44, y: 0.42)
                    magnifierTouchInView = CGPoint(x: 185, y: 215)
                    showMagnifier = true
                }
                if store.auditDesktopIMEDemo {
                    showSoftKeyboardBar = true
                }
            }
        }
    }

    // MARK: - Top Liquid Glass Chrome

    private var topStatusChrome: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                HStack(spacing: 7) {
                    Circle()
                        .fill(ctrl.isConnected ? MaxminiPalette.listeningGreen : MaxminiPalette.awaitingGold)
                        .frame(width: 8, height: 8)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(store.screenStatus.target.title ?? "Windows 11 Desktop")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.primaryText)
                            .lineLimit(1)
                        Text("#\(store.screenStatus.epochId) · \(ctrl.measuredFPS > 0 ? "\(ctrl.measuredFPS)fps" : ctrl.transportLabel)\(ctrl.rttMs > 0 ? " · \(ctrl.rttMs)ms" : "")")
                            .font(.caption2.monospaced())
                            .foregroundStyle(MaxminiPalette.secondaryText)
                    }
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .maxminiFloatingCapsuleGlass(interactive: false)

                Spacer(minLength: 4)

                // Display & Single-Window Target Switcher
                Menu {
                    Section("Displays") {
                        if ctrl.availableDisplays.isEmpty {
                            Button("Primary Display") { ctrl.selectTarget(kind: "display", id: 0) }
                        } else {
                            ForEach(Array(ctrl.availableDisplays.enumerated()), id: \.offset) { _, d in
                                Button(d.title ?? "Display \(d.id ?? 0)") {
                                    ctrl.selectTarget(kind: "display", id: d.id ?? 0)
                                }
                            }
                        }
                    }
                    Section("Single Windows") {
                        if ctrl.availableWindows.isEmpty {
                            Button("Refresh Windows") { ctrl.requestTargetsList() }
                        } else {
                            ForEach(Array(ctrl.availableWindows.prefix(14).enumerated()), id: \.offset) { _, w in
                                Button("\(w.appName ?? "App"): \(w.title ?? "Window")") {
                                    ctrl.selectTarget(kind: "window", id: w.id ?? 0)
                                }
                            }
                        }
                    }
                } label: {
                    Image(systemName: "macwindow.on.rectangle")
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.glass)

                // Direct Touch vs Touchpad toggle
                Button {
                    pointerMode = (pointerMode == .directTouch) ? .touchpad : .directTouch
                } label: {
                    Image(systemName: pointerMode == .directTouch ? "hand.tap.fill" : "computermouse.fill")
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("desktop.button.pointerMode")
                .accessibilityLabel(pointerMode.rawValue)

                // Privacy Curtain toggle (<200ms auto-restore watchdog on host)
                Button {
                    ctrl.setPrivacyCurtain(!ctrl.curtainActive)
                } label: {
                    Image(systemName: ctrl.curtainActive ? "eye.slash.fill" : "eye")
                        .foregroundStyle(ctrl.curtainActive ? MaxminiPalette.awaitingGold : MaxminiPalette.primaryText)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("desktop.button.curtain")
                .accessibilityLabel("Privacy Curtain")

                // Soft keyboard Chinese IME toggle
                Button {
                    withAnimation(.snappy) {
                        showSoftKeyboardBar.toggle()
                        if !store.isUIAuditFixtureMode {
                            imeFocused = showSoftKeyboardBar
                        }
                    }
                } label: {
                    Image(systemName: showSoftKeyboardBar ? "keyboard.chevron.compact.down" : "keyboard")
                        .foregroundStyle(showSoftKeyboardBar ? MaxminiPalette.iceBlue : MaxminiPalette.primaryText)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("desktop.button.ime")

                // Enter floating ScreenPIP in Sunny Chat
                Button {
                    store.showScreenPIP = true
                    store.selectedTab = .sunny
                } label: {
                    Image(systemName: "pip.enter")
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.glass)
            }
            .padding(.horizontal, 12)
            .padding(.top, 6)
        }
    }

    private var secureDesktopBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: "lock.shield.fill")
                .foregroundStyle(MaxminiPalette.awaitingGold)
            VStack(alignment: .leading, spacing: 2) {
                Text("Windows 安全桌面 (锁屏 / UAC) 已激活")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(MaxminiPalette.primaryText)
                Text((store.screenStatus.secdeskReady ?? false)
                     ? "secdesk LocalSystem 管道已就绪，可安全透传操控。"
                     : "未安装 secdesk 特权服务，输入已自动保护拦截。")
                    .font(.caption2)
                    .foregroundStyle(MaxminiPalette.secondaryText)
            }
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(MaxminiPalette.awaitingGold.opacity(0.14), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(MaxminiPalette.awaitingGold.opacity(0.42), lineWidth: 1)
        )
    }

    // MARK: - Opaque Remote Canvas + Single Cursor + Precision Magnifier Lens

    private var remoteViewport: some View {
        GeometryReader { geo in
            let frameAspect = max(0.3, store.screenStatus.sourceSize.w / max(1, store.screenStatus.sourceSize.h))
            let contentRect = aspectFitRect(in: geo.size, aspect: frameAspect)
            let cursorScreenPt = CGPoint(
                x: contentRect.minX + pointerPos.x * contentRect.width,
                y: contentRect.minY + pointerPos.y * contentRect.height
            )

            ZStack {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(MaxminiPalette.innerRecessedSurface)
                    .overlay(
                        RoundedRectangle(cornerRadius: 20, style: .continuous)
                            .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
                    )

                Group {
                    if let frame = ctrl.currentFrame {
                        Image(uiImage: frame)
                            .resizable()
                            .interpolation(.high)
                            .aspectRatio(contentMode: .fit)
                            .frame(width: contentRect.width, height: contentRect.height)
                            .position(x: contentRect.midX, y: contentRect.midY)
                    } else {
                        standbyPlaceholder
                            .frame(width: contentRect.width, height: contentRect.height)
                            .position(x: contentRect.midX, y: contentRect.midY)
                    }

                    // Single Unified Remote Cursor (eliminates local+remote dual cursor ghosting)
                    UnifiedRemoteCursorView(
                        rippleScale: clickRippleScale,
                        rippleOpacity: clickRippleOpacity
                    )
                    .position(cursorScreenPt)
                    .allowsHitTesting(false)
                }
                .scaleEffect(zoomScale)
                .offset(panOffset)
                .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))

                // Precision Long-Press Magnifier Lens (positioned above touch so thumb never blocks target)
                if showMagnifier {
                    PrecisionMagnifierLens(
                        frame: ctrl.currentFrame,
                        normalizedPoint: pointerPos,
                        sourceSize: store.screenStatus.sourceSize
                    )
                    .accessibilityIdentifier("desktop.magnifierLens")
                    .position(
                        x: min(max(magnifierTouchInView.x, 70), max(70, geo.size.width - 70)),
                        y: max(74, magnifierTouchInView.y - 92)
                    )
                    .allowsHitTesting(false)
                    .transition(.scale(scale: 0.85).combined(with: .opacity))
                }

                // Bottom status overlay inside canvas: mode, curtain, epoch mismatch, zoom reset
                VStack {
                    Spacer()
                    HStack(spacing: 8) {
                        Text(pointerMode == .directTouch ? "直触 · 长按放大镜" : "触控板 · 单击左键")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.secondaryText)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(Color.black.opacity(0.55), in: Capsule())

                        if ctrl.curtainActive {
                            Label("防窥幕布已启", systemImage: "eye.slash.fill")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.awaitingGold)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4)
                                .background(Color.black.opacity(0.65), in: Capsule())
                        }

                        if let mismatch = ctrl.lastEpochMismatchBanner {
                            Text(mismatch)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.awaitingCoral)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4)
                                .background(Color.black.opacity(0.72), in: Capsule())
                                .lineLimit(1)
                        }

                        Spacer()

                        if zoomScale > 1.02 {
                            Button {
                                withAnimation(.snappy) {
                                    zoomScale = 1.0
                                    lastZoomScale = 1.0
                                    panOffset = .zero
                                    lastPanOffset = .zero
                                }
                            } label: {
                                Text("\(String(format: "%.1f", zoomScale))× 重置")
                                    .font(.caption2.monospaced().weight(.bold))
                                    .foregroundStyle(MaxminiPalette.iceBlue)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(Color.black.opacity(0.68), in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(10)
                }
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        handleCanvasDragChanged(value, in: geo.size, contentRect: contentRect)
                    }
                    .onEnded { value in
                        handleCanvasDragEnded(value, in: geo.size, contentRect: contentRect)
                    }
            )
            .simultaneousGesture(
                MagnifyGesture()
                    .onChanged { value in
                        let next = min(max(lastZoomScale * value.magnification, 1.0), 4.0)
                        zoomScale = next
                        if next <= 1.02 { panOffset = .zero; lastPanOffset = .zero }
                    }
                    .onEnded { _ in
                        lastZoomScale = zoomScale
                    }
            )
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var standbyPlaceholder: some View {
        VStack(spacing: 10) {
            Image(systemName: store.screenStatus.secureDesktop ? "lock.shield.fill" : "display")
                .font(.system(size: 40))
                .foregroundStyle(MaxminiPalette.iceBlue)
            Text(ctrl.isConnected ? "Awaiting First Keyframe…" : "Windows 11 Remote Desktop Standby")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(MaxminiPalette.primaryText)
            Text("epochId #\(store.screenStatus.epochId) · \(Int(store.screenStatus.sourceSize.w))×\(Int(store.screenStatus.sourceSize.h))")
                .font(.caption.monospaced())
                .foregroundStyle(MaxminiPalette.secondaryText)
            if !ctrl.isConnected {
                Button("Connect /ws/screen") {
                    ctrl.connect(store: store)
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.glassProminent)
                .tint(MaxminiPalette.iceBlue)
                .padding(.top, 4)
            }
        }
        .padding(18)
    }

    // MARK: - Soft Keyboard Local Chinese IME Pre-Edit Slot

    private var imePreEditBar: some View {
        HStack(spacing: 10) {
            Image(systemName: imeComposing ? "character.textbox" : "keyboard")
                .foregroundStyle(imeComposing ? MaxminiPalette.awaitingGold : MaxminiPalette.iceBlue)
            IMEInputBridgeView(
                isFocused: $imeFocused,
                isComposing: $imeComposing,
                placeholder: "中文拼音预编辑（选词上屏后整词 Unicode 直投）",
                onCommitText: { committed in
                    ctrl.sendTextCommit(committed)
                },
                onSpecialKey: { key in
                    ctrl.sendKeyChord(key: key, mods: Array(stickyMods))
                }
            )
            .frame(height: 30)

            if imeComposing {
                Text("预编辑中")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(MaxminiPalette.awaitingGold)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(MaxminiPalette.awaitingGold.opacity(0.16), in: Capsule())
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .maxminiFloatingGlass(cornerRadius: 16, interactive: true)
    }

    // MARK: - Liquid Glass Floating Shortcut Rail

    private var quickKeyRail: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            GlassEffectContainer(spacing: 7) {
                HStack(spacing: 7) {
                    // Sticky modifiers
                    ForEach(stickyModifierSpecs) { mod in
                        let active = stickyMods.contains(mod.id)
                        Button(mod.label) {
                            if active { stickyMods.remove(mod.id) } else { stickyMods.insert(mod.id) }
                        }
                        .font(.caption.monospaced().weight(.bold))
                        .foregroundStyle(active ? MaxminiPalette.iceBlue : MaxminiPalette.primaryText)
                        .buttonStyle(.glass)
                    }

                    Divider().frame(height: 18)

                    // Quick shortcut chords & actions
                    Button("右键") {
                        triggerClickRipple()
                        ctrl.sendDiscretePointer(action: "right_click", x: pointerPos.x, y: pointerPos.y)
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.glass)

                    Button("双击") {
                        triggerClickRipple()
                        ctrl.sendDiscretePointer(action: "double_click", x: pointerPos.x, y: pointerPos.y)
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.glass)

                    ForEach(quickChords, id: \.label) { item in
                        Button(item.label) {
                            let combined = Array(stickyMods.union(item.mods))
                            ctrl.sendKeyChord(key: item.key, mods: combined)
                            stickyMods.removeAll()
                        }
                        .font(.caption.monospaced().weight(.semibold))
                        .buttonStyle(.glass)
                    }
                }
                .padding(.horizontal, 12)
            }
        }
    }

    private struct ModifierSpec: Identifiable {
        let id: String
        let label: String
    }

    private var stickyModifierSpecs: [ModifierSpec] {
        [
            .init(id: "ctrl", label: "Ctrl"),
            .init(id: "alt", label: "Alt"),
            .init(id: "cmd", label: "Win"),
            .init(id: "shift", label: "Shift"),
        ]
    }

    private struct QuickChordSpec {
        let label: String
        let key: String
        let mods: [String]
    }

    private var quickChords: [QuickChordSpec] {
        [
            .init(label: "Esc", key: "Escape", mods: []),
            .init(label: "Tab", key: "Tab", mods: []),
            .init(label: "Ctrl+C", key: "c", mods: ["ctrl"]),
            .init(label: "Ctrl+V", key: "v", mods: ["ctrl"]),
            .init(label: "Alt+Tab", key: "Tab", mods: ["alt"]),
            .init(label: "Win+D", key: "d", mods: ["cmd"]),
            .init(label: "Enter", key: "Enter", mods: []),
            .init(label: "↑", key: "ArrowUp", mods: []),
            .init(label: "↓", key: "ArrowDown", mods: []),
        ]
    }

    // MARK: - Gesture Math & Hardware Keyboard

    private func handleCanvasDragChanged(_ value: DragGesture.Value, in container: CGSize, contentRect: CGRect) {
        magnifierTouchInView = value.location
        if pointerMode == .directTouch {
            let norm = viewPointToNormalized(value.location, in: container, contentRect: contentRect)
            pointerPos = norm
            ctrl.sendPointerMove(x: norm.x, y: norm.y)
            // Arm long-press precision Magnifier Lens after 260ms hold
            if longPressTimer == nil && !showMagnifier {
                longPressTimer = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(260))
                    if !Task.isCancelled {
                        longPressArmed = true
                        withAnimation(.snappy(duration: 0.16)) { showMagnifier = true }
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                }
            }
        } else {
            // Relative Touchpad mode
            if let prev = lastTouchpadLocation {
                let dx = (value.location.x - prev.x) / max(180, contentRect.width) * 1.45
                let dy = (value.location.y - prev.y) / max(140, contentRect.height) * 1.45
                pointerPos = CGPoint(
                    x: min(max(pointerPos.x + dx, 0), 1),
                    y: min(max(pointerPos.y + dy, 0), 1)
                )
                ctrl.sendPointerMove(x: pointerPos.x, y: pointerPos.y)
            }
            lastTouchpadLocation = value.location
        }
    }

    private func handleCanvasDragEnded(_ value: DragGesture.Value, in container: CGSize, contentRect: CGRect) {
        longPressTimer?.cancel()
        longPressTimer = nil
        lastTouchpadLocation = nil

        let dist = hypot(value.translation.width, value.translation.height)
        if pointerMode == .directTouch {
            let norm = viewPointToNormalized(value.location, in: container, contentRect: contentRect)
            pointerPos = norm
            if longPressArmed || dist < 12 {
                triggerClickRipple()
                ctrl.sendDiscretePointer(action: "click", x: norm.x, y: norm.y)
            }
        } else if dist < 8 {
            triggerClickRipple()
            ctrl.sendDiscretePointer(action: "click", x: pointerPos.x, y: pointerPos.y)
        }
        longPressArmed = false
        withAnimation(.easeOut(duration: 0.14)) { showMagnifier = false }
    }

    private func handleHardwareKeyPress(_ press: KeyPress) -> KeyPress.Result {
        guard !imeFocused else { return .ignored }
        var mods: [String] = Array(stickyMods)
        if press.modifiers.contains(.command) { mods.append("cmd") }
        if press.modifiers.contains(.control) { mods.append("ctrl") }
        if press.modifiers.contains(.option) { mods.append("alt") }
        if press.modifiers.contains(.shift) { mods.append("shift") }

        let keyName: String
        switch press.key {
        case .escape: keyName = "Escape"
        case .tab: keyName = "Tab"
        case .return: keyName = "Enter"
        case .delete: keyName = "Backspace"
        case .space: keyName = "Space"
        case .upArrow: keyName = "ArrowUp"
        case .downArrow: keyName = "ArrowDown"
        case .leftArrow: keyName = "ArrowLeft"
        case .rightArrow: keyName = "ArrowRight"
        default:
            let ch = press.characters
            if mods.isEmpty && !ch.isEmpty {
                ctrl.sendTextCommit(ch)
                return .handled
            }
            keyName = ch
        }
        guard !keyName.isEmpty else { return .ignored }
        ctrl.sendKeyChord(key: keyName, mods: mods)
        stickyMods.removeAll()
        return .handled
    }

    private func triggerClickRipple() {
        clickRippleScale = 0.2
        clickRippleOpacity = 0.9
        withAnimation(.easeOut(duration: 0.28)) {
            clickRippleScale = 1.6
            clickRippleOpacity = 0.0
        }
    }

    private func aspectFitRect(in size: CGSize, aspect: CGFloat) -> CGRect {
        guard size.width > 0, size.height > 0 else { return .zero }
        let containerAspect = size.width / size.height
        if containerAspect > aspect {
            let h = size.height
            let w = h * aspect
            return CGRect(x: (size.width - w) * 0.5, y: 0, width: w, height: h)
        } else {
            let w = size.width
            let h = w / aspect
            return CGRect(x: 0, y: (size.height - h) * 0.5, width: w, height: h)
        }
    }

    private func viewPointToNormalized(_ pt: CGPoint, in container: CGSize, contentRect: CGRect) -> CGPoint {
        let center = CGPoint(x: container.width * 0.5, y: container.height * 0.5)
        let unpannedX = (pt.x - panOffset.width - center.x) / max(zoomScale, 0.01) + center.x
        let unpannedY = (pt.y - panOffset.height - center.y) / max(zoomScale, 0.01) + center.y
        let nx = (unpannedX - contentRect.minX) / max(contentRect.width, 1)
        let ny = (unpannedY - contentRect.minY) / max(contentRect.height, 1)
        return CGPoint(x: min(max(nx, 0), 1), y: min(max(ny, 0), 1))
    }
}

// MARK: - Single Unified Remote Cursor

private struct UnifiedRemoteCursorView: View {
    let rippleScale: CGFloat
    let rippleOpacity: Double

    var body: some View {
        ZStack(alignment: .topLeading) {
            Circle()
                .stroke(MaxminiPalette.iceBlue, lineWidth: 2)
                .frame(width: 26, height: 26)
                .scaleEffect(rippleScale)
                .opacity(rippleOpacity)
                .offset(x: -13, y: -13)

            Image(systemName: "cursorarrow")
                .font(.system(size: 18, weight: .bold))
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.85), radius: 2, x: 0, y: 1)
                .offset(x: -2, y: -2)
        }
    }
}

// MARK: - Long-Press Precision Magnifier Lens (2.6x Live Crop + Hairline Crosshair)

private struct PrecisionMagnifierLens: View {
    let frame: UIImage?
    let normalizedPoint: CGPoint
    let sourceSize: ScreenStatusDTO.SourceSize

    private let diameter: CGFloat = 122

    var body: some View {
        ZStack {
            if let cropped = cropZoomedRegion() {
                Image(uiImage: cropped)
                    .resizable()
                    .interpolation(.none)
                    .scaledToFill()
                    .frame(width: diameter, height: diameter)
                    .clipShape(Circle())
            } else {
                Circle()
                    .fill(MaxminiPalette.cardSurface)
                    .frame(width: diameter, height: diameter)
            }

            // Precision crosshair reticle
            Path { p in
                let c = diameter * 0.5
                p.move(to: CGPoint(x: c - 14, y: c))
                p.addLine(to: CGPoint(x: c - 4, y: c))
                p.move(to: CGPoint(x: c + 4, y: c))
                p.addLine(to: CGPoint(x: c + 14, y: c))
                p.move(to: CGPoint(x: c, y: c - 14))
                p.addLine(to: CGPoint(x: c, y: c - 4))
                p.move(to: CGPoint(x: c, y: c + 4))
                p.addLine(to: CGPoint(x: c, y: c + 14))
            }
            .stroke(MaxminiPalette.iceBlue, lineWidth: 1.5)
            .frame(width: diameter, height: diameter)

            Circle()
                .fill(MaxminiPalette.iceBlue)
                .frame(width: 4, height: 4)

            VStack {
                Spacer()
                Text("\(Int(normalizedPoint.x * sourceSize.w)), \(Int(normalizedPoint.y * sourceSize.h))")
                    .font(.system(size: 9, weight: .bold, design: .monospaced))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.black.opacity(0.68), in: Capsule())
                    .padding(.bottom, 8)
            }
            .frame(width: diameter, height: diameter)
        }
        .overlay(
            Circle()
                .strokeBorder(MaxminiPalette.iceBlue, lineWidth: 2.5)
        )
        .shadow(color: .black.opacity(0.55), radius: 14, x: 0, y: 8)
    }

    private func cropZoomedRegion() -> UIImage? {
        guard let frame, let cg = frame.cgImage else { return nil }
        let w = CGFloat(cg.width)
        let h = CGFloat(cg.height)
        let cropSize = min(w, h) * 0.14
        let cx = normalizedPoint.x * w
        let cy = normalizedPoint.y * h
        let rect = CGRect(
            x: min(max(cx - cropSize * 0.5, 0), max(0, w - cropSize)),
            y: min(max(cy - cropSize * 0.5, 0), max(0, h - cropSize)),
            width: min(cropSize, w),
            height: min(cropSize, h)
        )
        guard let cropped = cg.cropping(to: rect) else { return nil }
        return UIImage(cgImage: cropped)
    }
}

/// Floating Liquid Glass Picture-in-Picture Remote Desktop Mini Card.
/// Strictly outside any DistortionWave container.
struct ScreenPIPCard: View {
    let status: ScreenStatusDTO
    let frame: UIImage?
    let curtainActive: Bool
    let onExpand: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle()
                    .fill(status.secureDesktop ? MaxminiPalette.awaitingGold : MaxminiPalette.listeningGreen)
                    .frame(width: 6, height: 6)
                Text(curtainActive ? "PIP · Curtain" : "Desktop PIP")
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

            if let frame {
                Image(uiImage: frame)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                    .frame(width: 162, height: 92)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            Text(status.target.title ?? "Windows 11")
                .font(.caption2)
                .foregroundStyle(MaxminiPalette.secondaryText)
                .lineLimit(1)
            Text("epoch #\(status.epochId) · \(Int(status.sourceSize.w))×\(Int(status.sourceSize.h))")
                .font(.caption2.monospaced())
                .foregroundStyle(MaxminiPalette.iceBlue)
        }
        .padding(10)
        .frame(width: 184)
        .maxminiFloatingGlass(cornerRadius: 18, interactive: true)
        .onTapGesture(perform: onExpand)
    }
}
