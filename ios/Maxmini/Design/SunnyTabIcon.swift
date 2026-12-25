import CoreGraphics
import UIKit

/// Original Sunny vector emblem for the iOS 26 Liquid Glass bottom Dock TabBar.
/// Design language: minimalist solar orbit ring + 4-point starlight astroid core +
/// 8 balanced sunray ticks at 24pt optical size, rendered @3x as `.alwaysTemplate`
/// so iOS 26 native Tab tinting adapts crisply across Light/Dark & selected/unselected states.
@MainActor
enum SunnyTabIcon {
    static let tabBarImage: UIImage = renderTemplateIcon(pointSize: 24)

    static func renderTemplateIcon(pointSize: CGFloat = 24) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3.0
        format.opaque = false
        format.preferredRange = .standard

        let size = CGSize(width: pointSize, height: pointSize)
        let renderer = UIGraphicsImageRenderer(size: size, format: format)

        let image = renderer.image { ctx in
            let cg = ctx.cgContext
            let s = pointSize / 24.0
            let cx = 12.0 * s
            let cy = 12.0 * s

            cg.setShouldAntialias(true)
            cg.setAllowsAntialiasing(true)
            cg.setFillColor(UIColor.black.cgColor)
            cg.setStrokeColor(UIColor.black.cgColor)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)

            // 1. Central 4-point starlight core (astroid curve for crisp optical focal point)
            let starR = 4.35 * s
            let starCtrl = 0.72 * s
            let starPath = CGMutablePath()
            starPath.move(to: CGPoint(x: cx, y: cy - starR))
            starPath.addQuadCurve(to: CGPoint(x: cx + starR, y: cy), control: CGPoint(x: cx + starCtrl, y: cy - starCtrl))
            starPath.addQuadCurve(to: CGPoint(x: cx, y: cy + starR), control: CGPoint(x: cx + starCtrl, y: cy + starCtrl))
            starPath.addQuadCurve(to: CGPoint(x: cx - starR, y: cy), control: CGPoint(x: cx - starCtrl, y: cy + starCtrl))
            starPath.addQuadCurve(to: CGPoint(x: cx, y: cy - starR), control: CGPoint(x: cx - starCtrl, y: cy - starCtrl))
            starPath.closeSubpath()
            cg.addPath(starPath)
            cg.fillPath()

            // 2. Solar orbit halo ring (1.6pt stroke matching SF Symbols medium weight)
            let haloR = 6.95 * s
            cg.setLineWidth(1.6 * s)
            cg.addEllipse(in: CGRect(x: cx - haloR, y: cy - haloR, width: haloR * 2, height: haloR * 2))
            cg.strokePath()

            // 3. 8 subtle sunray ticks (cardinal slightly longer than diagonal for harmonic rhythm)
            cg.setLineWidth(1.55 * s)
            for i in 0..<8 {
                let angle = CGFloat(i) * (.pi / 4.0)
                let isCardinal = (i % 2 == 0)
                let innerR = (isCardinal ? 9.35 : 9.65) * s
                let outerR = (isCardinal ? 11.15 : 10.85) * s
                let p1 = CGPoint(x: cx + cos(angle) * innerR, y: cy + sin(angle) * innerR)
                let p2 = CGPoint(x: cx + cos(angle) * outerR, y: cy + sin(angle) * outerR)
                cg.move(to: p1)
                cg.addLine(to: p2)
            }
            cg.strokePath()
        }
        return image.withRenderingMode(.alwaysTemplate)
    }
}
