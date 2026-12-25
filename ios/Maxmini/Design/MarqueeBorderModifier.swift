import SwiftUI

struct MarqueeBorderModifier: ViewModifier {
    let activity: PersonaActivityState
    let cornerRadius: CGFloat
    let lineWidth: CGFloat
    let glowFalloff: CGFloat
    let audioLevel: Double

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.appearsActive) private var appearsActive

    private var isThermalThrottled: Bool {
        ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    }

    private var shouldAnimate: Bool {
        activity.isMarqueeActive && appearsActive && !reduceMotion && !isThermalThrottled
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
        case .awaiting, .attention: return 0.25
        case .listening: return 0.55
        default: return 0.45
        }
    }

    private var intensity: Double {
        switch activity {
        case .idle, .completed: return 0
        case .listening: return min(max(0.55 + audioLevel * 0.45, 0.5), 1.0)
        case .awaiting, .attention: return 0.88
        default: return 0.92
        }
    }

    func body(content: Content) -> some View {
        if !activity.isMarqueeActive {
            content
        } else if reduceMotion || isThermalThrottled {
            let colors = palette
            content.overlay {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        LinearGradient(colors: [colors.0, colors.1], startPoint: .topLeading, endPoint: .bottomTrailing),
                        lineWidth: max(lineWidth * 0.85, 1.5)
                    )
                    .allowsHitTesting(false)
            }
        } else {
            content.overlay {
                TimelineView(.animation(paused: !shouldAnimate)) { timeline in
                    let t = timeline.date.timeIntervalSinceReferenceDate
                    let phase = Float((t * revolutionsPerSecond * 2.0 * .pi).truncatingRemainder(dividingBy: 2.0 * .pi))
                    let outset = ceil(lineWidth * 0.5 + glowFalloff * 2.5)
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
                    .allowsHitTesting(false)
                }
            }
        }
    }
}

extension View {
    func maxminiMarqueeGlow(
        activity: PersonaActivityState,
        cornerRadius: CGFloat = 24,
        lineWidth: CGFloat = 2.2,
        glowFalloff: CGFloat = 8.0,
        audioLevel: Double = 0.0
    ) -> some View {
        modifier(
            MarqueeBorderModifier(
                activity: activity,
                cornerRadius: cornerRadius,
                lineWidth: lineWidth,
                glowFalloff: glowFalloff,
                audioLevel: audioLevel
            )
        )
    }
}
