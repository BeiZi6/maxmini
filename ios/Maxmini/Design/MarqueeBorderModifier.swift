import SwiftUI
import simd

/// Normalized container-space origin [0...1, 0...1] where the marquee wave-front initiates.
struct MarqueeTriggerOrigin: Equatable, Sendable {
    var uv: SIMD2<Float>
    var token: UInt64

    init(uv: SIMD2<Float> = SIMD2<Float>(0.93, 0.76), token: UInt64 = 0) {
        self.uv = uv
        self.token = token
    }

    static let composerSend = MarqueeTriggerOrigin(uv: SIMD2<Float>(0.93, 0.76))
    static let composerWand = MarqueeTriggerOrigin(uv: SIMD2<Float>(0.16, 0.76))
    static let composerVoice = MarqueeTriggerOrigin(uv: SIMD2<Float>(0.26, 0.76))
    static let pairingShortCode = MarqueeTriggerOrigin(uv: SIMD2<Float>(0.86, 0.92))
}

/// Restrained 120Hz Touch-Origin SDF Marquee Border Glow tuned to Alma's monochrome design language.
/// Strict restraint rules:
/// - NEVER stays visible when idle / reading / browsing (`isEffectivelyActive == false` -> unmounted, 0 GPU cost).
/// - Gated by independent user toggles (`marqueeOnSunnyThinking` / `marqueeOnVoiceListening`).
/// - Starts radiating symmetrically from the user's real tap origin `triggerOrigin.uv`.
struct MarqueeBorderModifier: ViewModifier {
    let activity: PersonaActivityState
    let isEnabled: Bool
    let cornerRadius: CGFloat
    let lineWidth: CGFloat
    let glowFalloff: CGFloat
    let audioLevel: Double
    let triggerOrigin: MarqueeTriggerOrigin

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.appearsActive) private var appearsActive
    @Environment(\.colorScheme) private var colorScheme

    @State private var mountShader: Bool = false
    @State private var visualOpacity: Double = 0.0
    @State private var activationTimestamp: TimeInterval = Date.timeIntervalSinceReferenceDate
    @State private var tearDownTask: Task<Void, Never>?

    private var isThermalThrottled: Bool {
        ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    }

    private var isEffectivelyActive: Bool {
        isEnabled && activity.isMarqueeActive
    }

    private var shouldAnimate: Bool {
        isEffectivelyActive && mountShader && appearsActive && !reduceMotion && !isThermalThrottled
    }

    private var palette: (Color, Color, Color) {
        switch activity {
        case .listening:
            return (MaxminiPalette.marqueeVoicePrimary, MaxminiPalette.marqueeVoiceSecondary, MaxminiPalette.marqueeHighlight)
        default:
            return (MaxminiPalette.marqueeSilver, MaxminiPalette.marqueeMist, MaxminiPalette.marqueeHighlight)
        }
    }

    private var rps: Float {
        switch activity {
        case .listening: return 0.56
        case .thinking: return 0.34
        case .executing: return 0.44
        default: return 0.0
        }
    }

    private var baseIntensity: Double {
        let modeGain = colorScheme == .dark ? 0.68 : 0.48
        switch activity {
        case .listening:
            return min(0.86, (0.58 + audioLevel * 0.32) * (colorScheme == .dark ? 1.0 : 0.78))
        case .thinking:
            return modeGain
        case .executing:
            return modeGain * 1.08
        default:
            return 0.0
        }
    }

    private func triggerActivation() {
        tearDownTask?.cancel()
        tearDownTask = nil
        activationTimestamp = Date.timeIntervalSinceReferenceDate
        mountShader = true
        withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
            visualOpacity = 1.0
        }
    }

    private func syncVisibility(active: Bool, immediate: Bool = false) {
        tearDownTask?.cancel()
        tearDownTask = nil

        if active {
            activationTimestamp = Date.timeIntervalSinceReferenceDate
            mountShader = true
            if immediate {
                visualOpacity = 1.0
            } else {
                withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
                    visualOpacity = 1.0
                }
            }
        } else {
            if immediate {
                visualOpacity = 0.0
                mountShader = false
            } else {
                withAnimation(MotionTokens.resolve(MotionTokens.exitFast, reduceMotion: reduceMotion)) {
                    visualOpacity = 0.0
                }
                tearDownTask = Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 195_000_000)
                    guard !Task.isCancelled else { return }
                    if !isEffectivelyActive {
                        mountShader = false
                    }
                }
            }
        }
    }

    func body(content: Content) -> some View {
        content
            .onAppear {
                syncVisibility(active: isEffectivelyActive, immediate: true)
            }
            .onChange(of: isEffectivelyActive) { _, newValue in
                syncVisibility(active: newValue, immediate: false)
            }
            .onChange(of: triggerOrigin.token) { _, _ in
                if isEffectivelyActive {
                    triggerActivation()
                }
            }
            .overlay {
                if mountShader {
                    let outset = max(glowFalloff * 2.2, 6.0)
                    let colors = palette
                    Group {
                        if reduceMotion || isThermalThrottled {
                            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                                .strokeBorder(colors.0.opacity(baseIntensity * 0.55), lineWidth: 1.0)
                        } else {
                            TimelineView(.animation(paused: !shouldAnimate)) { timeline in
                                let now = timeline.date.timeIntervalSinceReferenceDate
                                let dt = Float(max(0.0, now - activationTimestamp))
                                let rawReveal = min(dt / 0.44, 1.0)
                                let revealProgress = Float(1.0 - pow(1.0 - Double(rawReveal), 3.0))
                                GeometryReader { proxy in
                                    let w = proxy.size.width + outset * 2
                                    let h = proxy.size.height + outset * 2
                                    Color.white.opacity(0.001)
                                        .frame(width: w, height: h)
                                        .colorEffect(
                                            ShaderLibrary.marqueeBorderGlow(
                                                .float2(w, h),
                                                .float(outset),
                                                .float(cornerRadius),
                                                .float(dt),
                                                .float(rps),
                                                .float(revealProgress),
                                                .float2(triggerOrigin.uv.x, triggerOrigin.uv.y),
                                                .float(lineWidth),
                                                .float(glowFalloff),
                                                .float(baseIntensity),
                                                .color(colors.0),
                                                .color(colors.1),
                                                .color(colors.2)
                                            )
                                        )
                                        .position(x: proxy.size.width / 2, y: proxy.size.height / 2)
                                }
                            }
                        }
                    }
                    .opacity(visualOpacity)
                    .allowsHitTesting(false)
                }
            }
    }
}

extension View {
    func maxminiMarqueeGlow(
        activity: PersonaActivityState,
        isEnabled: Bool = true,
        cornerRadius: CGFloat = 20,
        lineWidth: CGFloat = 1.75,
        glowFalloff: CGFloat = 5.5,
        audioLevel: Double = 0.0,
        triggerOrigin: MarqueeTriggerOrigin = .composerSend
    ) -> some View {
        modifier(
            MarqueeBorderModifier(
                activity: activity,
                isEnabled: isEnabled,
                cornerRadius: cornerRadius,
                lineWidth: lineWidth,
                glowFalloff: glowFalloff,
                audioLevel: audioLevel,
                triggerOrigin: triggerOrigin
            )
        )
    }
}
