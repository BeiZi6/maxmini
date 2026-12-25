import SwiftUI

/// Restrained 120Hz SDF Marquee Border Glow tuned to Alma's monochrome design language.
/// Strict restraint rules:
/// - NEVER stays visible when idle / reading / browsing (`isEffectivelyActive == false` -> unmounted, opacity 0).
/// - Gated by independent user toggles (`marqueeOnSunnyThinking` / `marqueeOnVoiceListening`).
/// - Uses refined low-saturation silver/mist (thinking) or quiet sage (listening) so it never clashes with Alma's palette.
struct MarqueeBorderModifier: ViewModifier {
    let activity: PersonaActivityState
    let isEnabled: Bool
    let cornerRadius: CGFloat
    let lineWidth: CGFloat
    let glowFalloff: CGFloat
    let audioLevel: Double

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.appearsActive) private var appearsActive
    @Environment(\.colorScheme) private var colorScheme

    @State private var mountShader: Bool = false
    @State private var visualOpacity: Double = 0.0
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

    private var revolutionsPerSecond: Double {
        switch activity {
        case .listening: return 0.48
        default: return 0.38
        }
    }

    private var intensity: Double {
        let schemeScale = colorScheme == .dark ? 0.78 : 0.65
        switch activity {
        case .idle, .completed, .awaiting, .attention: return 0
        case .listening: return min(max(0.55 + audioLevel * 0.25, 0.55), 0.80) * schemeScale
        default: return 0.72 * schemeScale
        }
    }

    func body(content: Content) -> some View {
        content
            .overlay {
                if mountShader {
                    marqueeOverlay
                        .opacity(visualOpacity)
                        .allowsHitTesting(false)
                }
            }
            .onAppear {
                syncActiveState(isEffectivelyActive, animated: false)
            }
            .onChange(of: isEffectivelyActive) { _, newActive in
                syncActiveState(newActive, animated: !reduceMotion)
            }
            .onDisappear {
                tearDownTask?.cancel()
                tearDownTask = nil
            }
    }

    @ViewBuilder
    private var marqueeOverlay: some View {
        if reduceMotion || isThermalThrottled {
            let colors = palette
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(
                    LinearGradient(colors: [colors.0, colors.1], startPoint: .topLeading, endPoint: .bottomTrailing),
                    lineWidth: max(lineWidth * 0.85, 1.3)
                )
        } else {
            TimelineView(.animation(paused: !shouldAnimate)) { timeline in
                let t = timeline.date.timeIntervalSinceReferenceDate
                let phase = Float((t * revolutionsPerSecond * 2.0 * .pi).truncatingRemainder(dividingBy: 2.0 * .pi))
                let outset = ceil(lineWidth * 0.5 + glowFalloff * 3.0)
                let colors = palette

                GeometryReader { geo in
                    let expanded = CGSize(
                        width: max(geo.size.width + outset * 2, 4),
                        height: max(geo.size.height + outset * 2, 4)
                    )
                    Rectangle()
                        .fill(.white.opacity(0.001))
                        .frame(width: expanded.width, height: expanded.height)
                        .colorEffect(
                            ShaderLibrary.marqueeBorderGlow(
                                .float2(Float(expanded.width), Float(expanded.height)),
                                .float(Float(outset)),
                                .float(Float(cornerRadius)),
                                .float(phase),
                                .float(Float(lineWidth)),
                                .float(Float(glowFalloff)),
                                .float(Float(intensity)),
                                .color(colors.0),
                                .color(colors.1),
                                .color(colors.2)
                            )
                        )
                        .position(x: geo.size.width * 0.5, y: geo.size.height * 0.5)
                }
            }
        }
    }

    private func syncActiveState(_ active: Bool, animated: Bool) {
        tearDownTask?.cancel()
        tearDownTask = nil
        if active {
            mountShader = true
            if animated {
                withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
                    visualOpacity = 1.0
                }
            } else {
                visualOpacity = 1.0
            }
        } else {
            if animated && mountShader {
                withAnimation(MotionTokens.resolve(MotionTokens.exitFast, reduceMotion: reduceMotion)) {
                    visualOpacity = 0.0
                }
                tearDownTask = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(195))
                    guard !Task.isCancelled, !isEffectivelyActive else { return }
                    mountShader = false
                }
            } else {
                visualOpacity = 0.0
                mountShader = false
            }
        }
    }
}

extension View {
    func maxminiMarqueeGlow(
        activity: PersonaActivityState,
        isEnabled: Bool = true,
        cornerRadius: CGFloat = 22,
        lineWidth: CGFloat = 1.5,
        glowFalloff: CGFloat = 6.0,
        audioLevel: Double = 0.0
    ) -> some View {
        modifier(
            MarqueeBorderModifier(
                activity: activity,
                isEnabled: isEnabled,
                cornerRadius: cornerRadius,
                lineWidth: lineWidth,
                glowFalloff: glowFalloff,
                audioLevel: audioLevel
            )
        )
    }
}
