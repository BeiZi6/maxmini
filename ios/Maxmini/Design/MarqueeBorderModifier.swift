import SwiftUI

/// Restrained 120Hz SDF Marquee Border Glow.
/// Strict restraint rules:
/// - NEVER stays visible when idle / reading / browsing (`isActive == false` -> opacity 0, zero shader render).
/// - Gated by independent user toggles (`marqueeOnSunnyThinking` / `marqueeOnVoiceListening`).
/// - Smoothly fades in when active and fades out immediately upon completion, tearing down TimelineView when hidden.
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
            return (MaxminiPalette.listeningGreen, MaxminiPalette.listeningCyan, MaxminiPalette.coolSilver)
        case .awaiting, .attention:
            return (MaxminiPalette.awaitingGold, MaxminiPalette.awaitingCoral, MaxminiPalette.coolSilver)
        default:
            return (MaxminiPalette.iceBlue, MaxminiPalette.auroraIndigo, MaxminiPalette.coolSilver)
        }
    }

    private var revolutionsPerSecond: Double {
        switch activity {
        case .awaiting, .attention: return 0.24
        case .listening: return 0.50
        default: return 0.42
        }
    }

    private var intensity: Double {
        let schemeScale = colorScheme == .dark ? 1.0 : 0.88
        switch activity {
        case .idle, .completed: return 0
        case .listening: return min(max(0.54 + audioLevel * 0.30, 0.54), 0.84) * schemeScale
        case .awaiting, .attention: return 0.72 * schemeScale
        default: return 0.76 * schemeScale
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
                    lineWidth: max(lineWidth * 0.85, 1.4)
                )
        } else {
            TimelineView(.animation(paused: !shouldAnimate)) { timeline in
                let t = timeline.date.timeIntervalSinceReferenceDate
                let phase = Float((t * revolutionsPerSecond * 2.0 * .pi).truncatingRemainder(dividingBy: 2.0 * .pi))
                // Generous outset guarantees outer halo fades completely to 0 before edge — zero clipping.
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
                withAnimation(.easeOut(duration: 0.22)) {
                    visualOpacity = 1.0
                }
            } else {
                visualOpacity = 1.0
            }
        } else {
            if animated && mountShader {
                withAnimation(.easeIn(duration: 0.28)) {
                    visualOpacity = 0.0
                }
                tearDownTask = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(300))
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
        cornerRadius: CGFloat = 24,
        lineWidth: CGFloat = 1.75,
        glowFalloff: CGFloat = 6.5,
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
