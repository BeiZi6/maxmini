import SwiftUI
import UIKit

/// Maxmini Semantic Surface & iOS 26 Liquid Glass Chrome System.
/// Directly backed by Alma's monochrome `Theme` tokens (MIT).
enum MaxminiPalette {
    static let canvasBackground = Theme.Surface.background
    static let groupedBackground = Theme.Surface.grouped
    static let cardSurface = Theme.Personal.glass
    static let innerRecessedSurface = Theme.Personal.well
    static let footerBarSurface = Theme.Personal.well
    static let cardBorder = Theme.Personal.glassEdge
    static let treeTrunkLine = Theme.Palette.border
    static let primaryText = Theme.Text.primary
    static let secondaryText = Theme.Palette.foreground2
    static let mutedText = Theme.Text.secondary
    static let subtleChipText = Theme.Palette.foreground2
    static let codeBlockBackground = Theme.Surface.codeBlock
    static let codeBlockText = Theme.Text.primary
    static let userBubbleFill = Theme.Bubble.user
    static let userBubbleStroke = Color.clear

    // Quiet monochrome primary & muted semantic accents (zero neon saturation)
    static let iceBlue = Theme.Palette.primary
    static let auroraIndigo = Theme.Status.merged
    static let coolSilver = Theme.Palette.primary
    static let listeningGreen = Theme.Status.done
    static let listeningCyan = Theme.Status.done
    static let awaitingGold = Theme.Status.waiting
    static let awaitingCoral = Theme.Status.failed

    // Refined low-saturation marquee shader tints (used strictly during transient active states)
    static let marqueeSilver = Theme.dyn(0x686b75, 0xc8ccd6)
    static let marqueeMist = Theme.dyn(0x8892a8, 0x9aa6bf)
    static let marqueeHighlight = Theme.dyn(0x45474e, 0xeef1f7)
    static let marqueeVoicePrimary = Theme.Status.done
    static let marqueeVoiceSecondary = Theme.dyn(0x6d998a, 0x94bfa9)
}

/// Alma's signature hairline card material: solid card surface + 0.5pt hairline, zero drop shadow.
struct AlmaCardModifier<S: InsettableShape>: ViewModifier {
    let shape: S
    let fill: Color

    func body(content: Content) -> some View {
        content
            .background {
                shape
                    .fill(fill)
                    .overlay { shape.strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5) }
            }
            .clipShape(shape)
            .contentShape(shape)
    }
}

/// Unified single-contour iOS 26 Liquid Glass surface modifier.
/// Strictly shares one shape for clipping, hit-testing, and `.glassEffect` (no stacked inner
/// `.background(shape.fill(...))` layer that causes double-corner artifacts on continuous curves).
struct FloatingGlassSurfaceModifier<S: Shape>: ViewModifier {
    let shape: S
    let interactive: Bool
    let tint: Color?

    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if reduceTransparency {
            content
                .background {
                    shape
                        .fill(Theme.Personal.glass)
                        .overlay(shape.stroke(Theme.Personal.glassEdge, lineWidth: 0.5))
                }
                .clipShape(shape)
                .contentShape(shape)
        } else {
            content
                .clipShape(shape)
                .contentShape(shape)
                .glassEffect(resolvedGlass, in: shape)
        }
    }

    private var resolvedGlass: Glass {
        var glass: Glass = .regular
        let effectiveTint = tint ?? (colorScheme == .dark ? Color.black.opacity(0.10) : Color.white.opacity(0.22))
        glass = glass.tint(effectiveTint)
        if interactive {
            glass = glass.interactive()
        }
        return glass
    }
}

extension View {
    func almaCard<S: InsettableShape>(_ shape: S, fill: Color = Theme.Personal.glass) -> some View {
        modifier(AlmaCardModifier(shape: shape, fill: fill))
    }

    func maxminiFloatingGlass(
        cornerRadius: CGFloat = 22,
        interactive: Bool = false,
        tint: Color? = nil
    ) -> some View {
        modifier(
            FloatingGlassSurfaceModifier(
                shape: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous),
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
