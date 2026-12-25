// Design tokens ported directly from yetone/alma (MIT): white canvas in light,
// calm matte charcoal in dark, hairlines in place of shadows, graphite text and
// a graphite/silver accent with no neon hue. Type and spacing stay system so
// Dynamic Type applies cleanly everywhere.

import SwiftUI
import UIKit

enum Theme {
    /// Graphite in light, crisp soft silver in dark — zero neon hue.
    static let accent = Palette.primary

    enum Palette {
        static let background = dyn(0xffffff, 0x1a1a1e)        // canvas (--bg)
        static let foreground = dyn(0x1c1c21, 0xededf1)        // primary ink (--fg)
        static let foreground2 = dyn(0x4b4b53, 0xb9b9c1)       // secondary ink (--fg-2)
        static let card = dyn(0xffffff, 0x232327)              // card / cell (--card)
        static let popover = dyn(0xffffff, 0x26262b)           // floating surface (--pop-bg)
        static let primary = dyn(0x45474e, 0xc6c8ce)           // monochrome accent (--accent)
        static let primaryForeground = dyn(0xffffff, 0x17181b) // ink on primary (--accent-fg)
        static let secondary = dyn(0xf1f1f4, 0x2d2d33)         // quiet pill (--pill)
        static let muted = dyn(0xf1f1f4, 0x2d2d33)             // muted fill (--pill)
        static let pillHover = dyn(0xe9e9ee, 0x36363d)         // pressed pill
        static let mutedForeground = dyn(0x85858d, 0x8b8b94)   // muted caption (--muted)
        static let control = dyn(0x63636b, 0xa1a1aa)           // quiet toolbar icon (--ctl-fg)
        static let border = dyn(0xe3e3e8, 0x333339)            // hairline border (--line)
        static let line2 = dyn(0xececf0, 0x2c2c32)             // inner hairline (--line-2)
        static let input = dyn(0xe3e3e8, 0x333339)
        static let selection = dyn(0xececef, 0x2f3035)         // selection tint
        static let destructive = dyn(0xd64545, 0xf28b82)       // destructive
        static let chatUser = dyn(0xf1f1f4, 0x2d2d33)          // user bubble (--pill)
        static let chatUserForeground = dyn(0x1c1c21, 0xededf1)
    }

    enum Bubble {
        static let user = Palette.chatUser
        static let userText = Palette.chatUserForeground
    }

    enum Text {
        static let primary = Palette.foreground
        static let secondary = Palette.mutedForeground
        static let tertiary = Palette.mutedForeground.opacity(0.7)
        static let destructive = Palette.destructive
    }

    enum Surface {
        static let background = Palette.background
        static let canvas = Palette.background
        static let workbenchCanvas = dyn(0xf7f7f9, 0x1a1a1e)
        static let grouped = dyn(0xf4f4f6, 0x1a1a1e)           // grouped lists (Settings / Workspace)
        static let cell = Palette.card
        static let card = dyn(0xf4f4f6, 0x232327)
        static let composer = Palette.muted
        static let code = Palette.muted                        // chips, approval card, tool rows
        static let codeBlock = dyn(0xf9f9fb, 0x1f1f23)         // fenced code well
        static let codeEdge = Palette.line2
        static let inlineCode = dynA(0x1c1c21, 0.07, 0xffffff, 0.1)
        static let separator = Palette.border
    }

    /// Quiet desaturated status tones from Alma — never shouting system colors.
    enum Status {
        static let waiting = dyn(0xae7d53, 0xcba887)           // warm muted sand
        static let done = dyn(0x5b8a74, 0x7ba791)              // quiet sage
        static let failed = dyn(0xa9605a, 0xc98a84)            // dusty rose
        static let merged = dyn(0x786ba3, 0x9e94c2)            // muted lavender
    }

    /// Alma personal card surfaces: solid card + 0.5pt hairline, recessed inner well.
    enum Personal {
        static let page = dyn(0xffffff, 0x1a1a1e)
        static let ink = dyn(0x1c1c21, 0xededf1)
        static let muted = dyn(0x4b4b53, 0xb9b9c1)
        static let glass = dyn(0xffffff, 0x232327)
        static let glassLight = dyn(0xf1f1f4, 0x2d2d33)
        static let glassEdge = dyn(0xe3e3e8, 0x333339)
        static let well = dyn(0xf4f4f6, 0x1c1c20)
        static let chip = dyn(0xffffff, 0x2d2d33)
        static let chipEdge = dyn(0xe3e3e8, 0x3a3a42)
        static let hairline = dyn(0xe3e3e8, 0x333339)
        static let primary = dyn(0x45474e, 0xc6c8ce)
        static let onPrimary = dyn(0xffffff, 0x17181b)
    }

    /// Remote desktop deck tones from Alma's ScreenFullView / ScreenLaptopDeck.
    enum Deck {
        static let base = dyn(0xe8e8ed, 0x141417)
        static let key = dyn(0xffffff, 0x2b2b31)
        static let keyEdge = dyn(0xd5d5dc, 0x383840)
        static let legend = dyn(0x1c1c21, 0xededf1)
        static let control = dyn(0xffffff, 0x26262b)
        static let controlFg = dyn(0x45474e, 0xc6c8ce)
    }

    enum Spacing {
        static let gutter: CGFloat = 16
        static let messageGap: CGFloat = 16
        static let cardRadius: CGFloat = 16
        static let readable: CGFloat = 780
    }

    static func dyn(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light)
        })
    }

    static func dynA(_ light: UInt32, _ lightAlpha: CGFloat, _ dark: UInt32, _ darkAlpha: CGFloat) -> Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark).withAlphaComponent(darkAlpha)
                : UIColor(hex: light).withAlphaComponent(lightAlpha)
        })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xff) / 255,
            green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255,
            alpha: 1
        )
    }
}
