import SwiftUI
import UIKit

/// Maxmini iOS 26.0+ Adaptive Semantic Surface & Liquid Glass System.
/// Strict Rule: Liquid Glass is reserved exclusively for floating Chrome (top bars, composer,
/// floating buttons, PIP). Scrolling list cards use opaque semantic surfaces for locked 120Hz.
enum MaxminiPalette {
    private static func dynamic(dark: UIColor, light: UIColor) -> Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? dark : light
        })
    }

    // Core surfaces: Dark matches the calm matte charcoal reference; Light uses crisp Apple neutral layers.
    static let canvasBackground = dynamic(
        dark: UIColor(red: 0.078, green: 0.078, blue: 0.086, alpha: 1.0),   // #141416
        light: UIColor(red: 0.949, green: 0.949, blue: 0.969, alpha: 1.0)  // #F2F2F7
    )
    static let cardSurface = dynamic(
        dark: UIColor(red: 0.114, green: 0.114, blue: 0.125, alpha: 1.0),  // #1D1D20
        light: UIColor(red: 1.000, green: 1.000, blue: 1.000, alpha: 1.0)  // #FFFFFF
    )
    static let innerRecessedSurface = dynamic(
        dark: UIColor(red: 0.082, green: 0.082, blue: 0.090, alpha: 1.0),  // #151517
        light: UIColor(red: 0.957, green: 0.961, blue: 0.973, alpha: 1.0)  // #F4F5F8
    )
    static let footerBarSurface = dynamic(
        dark: UIColor(red: 0.086, green: 0.086, blue: 0.094, alpha: 1.0),  // #161618
        light: UIColor(red: 0.945, green: 0.949, blue: 0.965, alpha: 1.0)  // #F1F2F6
    )
    static let cardBorder = dynamic(
        dark: UIColor.white.withAlphaComponent(0.075),
        light: UIColor.black.withAlphaComponent(0.075)
    )
    static let treeTrunkLine = dynamic(
        dark: UIColor.white.withAlphaComponent(0.18),
        light: UIColor.black.withAlphaComponent(0.18)
    )
    static let primaryText = dynamic(
        dark: UIColor.white.withAlphaComponent(0.95),
        light: UIColor(red: 0.086, green: 0.090, blue: 0.110, alpha: 1.0)
    )
    static let secondaryText = dynamic(
        dark: UIColor.white.withAlphaComponent(0.62),
        light: UIColor(red: 0.235, green: 0.235, blue: 0.263, alpha: 0.72)
    )
    static let mutedText = dynamic(
        dark: UIColor.white.withAlphaComponent(0.42),
        light: UIColor(red: 0.235, green: 0.235, blue: 0.263, alpha: 0.48)
    )
    static let subtleChipText = dynamic(
        dark: UIColor(red: 0.878, green: 0.949, blue: 0.996, alpha: 0.92),
        light: UIColor(red: 0.039, green: 0.345, blue: 0.561, alpha: 1.0)
    )
    static let codeBlockBackground = dynamic(
        dark: UIColor(red: 0.067, green: 0.071, blue: 0.082, alpha: 1.0),
        light: UIColor(red: 0.949, green: 0.957, blue: 0.973, alpha: 1.0)
    )
    static let codeBlockText = dynamic(
        dark: UIColor(red: 0.878, green: 0.949, blue: 0.996, alpha: 0.95),
        light: UIColor(red: 0.098, green: 0.145, blue: 0.220, alpha: 1.0)
    )
    static let userBubbleFill = dynamic(
        dark: UIColor(red: 0.110, green: 0.245, blue: 0.345, alpha: 0.55),
        light: UIColor(red: 0.865, green: 0.945, blue: 0.995, alpha: 1.0)
    )
    static let userBubbleStroke = dynamic(
        dark: UIColor(red: 0.220, green: 0.741, blue: 0.973, alpha: 0.34),
        light: UIColor(red: 0.012, green: 0.518, blue: 0.780, alpha: 0.26)
    )

    static let iceBlue = dynamic(
        dark: UIColor(red: 0.220, green: 0.741, blue: 0.973, alpha: 1.0),   // #38BDF8
        light: UIColor(red: 0.012, green: 0.518, blue: 0.780, alpha: 1.0)  // #0384C7
    )
    static let auroraIndigo = dynamic(
        dark: UIColor(red: 0.506, green: 0.549, blue: 0.973, alpha: 1.0),  // #818CF8
        light: UIColor(red: 0.310, green: 0.275, blue: 0.898, alpha: 1.0)  // #4F46E5
    )
    static let coolSilver = dynamic(
        dark: UIColor(red: 0.878, green: 0.949, blue: 0.996, alpha: 1.0),  // #E0F2FE
        light: UIColor(red: 0.039, green: 0.345, blue: 0.561, alpha: 1.0)
    )
    static let listeningGreen = dynamic(
        dark: UIColor(red: 0.204, green: 0.827, blue: 0.600, alpha: 1.0),
        light: UIColor(red: 0.020, green: 0.588, blue: 0.412, alpha: 1.0)
    )
    static let listeningCyan = dynamic(
        dark: UIColor(red: 0.133, green: 0.827, blue: 0.933, alpha: 1.0),
        light: UIColor(red: 0.031, green: 0.569, blue: 0.698, alpha: 1.0)
    )
    static let awaitingGold = dynamic(
        dark: UIColor(red: 0.984, green: 0.749, blue: 0.141, alpha: 1.0),
        light: UIColor(red: 0.706, green: 0.424, blue: 0.016, alpha: 1.0)
    )
    static let awaitingCoral = dynamic(
        dark: UIColor(red: 0.984, green: 0.573, blue: 0.235, alpha: 1.0),
        light: UIColor(red: 0.808, green: 0.314, blue: 0.067, alpha: 1.0)
    )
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
                        .overlay(shape.stroke(MaxminiPalette.cardBorder, lineWidth: 1))
                )
        } else {
            let scrim = colorScheme == .dark ? Color.black.opacity(0.24) : Color.white.opacity(0.45)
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
