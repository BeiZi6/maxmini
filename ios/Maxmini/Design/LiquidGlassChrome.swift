import SwiftUI

/// Maxmini iOS 26.0+ Semantic Surface & Liquid Glass System.
/// Strict Rule: Liquid Glass is reserved exclusively for floating Chrome (top bars, composer,
/// floating buttons, PIP). Scrolling list cards use opaque semantic surfaces for locked 120Hz.
enum MaxminiPalette {
    static let canvasBackground = Color(red: 0.067, green: 0.067, blue: 0.075)      // #111113
    static let cardSurface = Color(red: 0.114, green: 0.114, blue: 0.125)           // #1D1D20
    static let innerRecessedSurface = Color(red: 0.082, green: 0.082, blue: 0.090)  // #151517
    static let footerBarSurface = Color(red: 0.094, green: 0.094, blue: 0.104)      // #18181B
    static let cardBorder = Color.white.opacity(0.07)
    static let treeTrunkLine = Color.white.opacity(0.16)
    static let primaryText = Color.white.opacity(0.94)
    static let secondaryText = Color.white.opacity(0.60)
    static let mutedText = Color.white.opacity(0.42)

    static let iceBlue = Color(red: 0.220, green: 0.741, blue: 0.973)     // #38BDF8
    static let auroraIndigo = Color(red: 0.506, green: 0.549, blue: 0.973)// #818CF8
    static let coolSilver = Color(red: 0.878, green: 0.949, blue: 0.996)  // #E0F2FE
    static let listeningGreen = Color(red: 0.204, green: 0.827, blue: 0.600)
    static let listeningCyan = Color(red: 0.133, green: 0.827, blue: 0.933)
    static let awaitingGold = Color(red: 0.984, green: 0.749, blue: 0.141)
    static let awaitingCoral = Color(red: 0.984, green: 0.573, blue: 0.235)
}

struct FloatingGlassSurfaceModifier<S: Shape>: ViewModifier {
    let shape: S
    let interactive: Bool
    let tint: Color?

    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if reduceTransparency {
            content
                .background(
                    shape
                        .fill(Color(.secondarySystemGroupedBackground))
                        .overlay(shape.stroke(Color.primary.opacity(0.14), lineWidth: 1))
                )
        } else {
            let scrim = colorScheme == .dark ? Color.black.opacity(0.20) : Color.white.opacity(0.08)
            content
                .background(shape.fill(scrim))
                .glassEffect(resolvedGlass, in: shape)
        }
    }

    private var resolvedGlass: Glass {
        var glass: Glass = .regular
        if let tint {
            glass = glass.tint(tint)
        }
        if interactive {
            glass = glass.interactive()
        }
        return glass
    }
}

extension View {
    func maxminiFloatingGlass(
        cornerRadius: CGFloat = 24,
        interactive: Bool = false,
        tint: Color? = nil
    ) -> some View {
        modifier(
            FloatingGlassSurfaceModifier(
                shape: ConcentricRectangle(corners: .concentric(minimum: .fixed(cornerRadius)), isUniform: true),
                interactive: interactive,
                tint: tint
            )
        )
    }

    func maxminiFloatingGlass<S: Shape>(
        in shape: S,
        interactive: Bool = false,
        tint: Color? = nil
    ) -> some View {
        modifier(FloatingGlassSurfaceModifier(shape: shape, interactive: interactive, tint: tint))
    }

    func maxminiFloatingCapsuleGlass(interactive: Bool = true, tint: Color? = nil) -> some View {
        modifier(FloatingGlassSurfaceModifier(shape: Capsule(), interactive: interactive, tint: tint))
    }
}
