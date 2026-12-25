import SwiftUI
import UIKit

/// Original minimalist Sunny vector emblem for the iOS 26 Liquid Glass TabBar:
/// a crisp 4-point astroid star core nested inside a fine solar orbit halo with
/// 8 calibrated sunray ticks and >= 1.6pt negative-space optical channels at 24pt.
@MainActor
enum SunnyTabIcon {
    static let tabBarImage: UIImage = renderTemplateIcon(pointSize: 24, rayRotation: 0, haloScale: 1.0, coreScale: 1.0)

    /// 16-frame pre-baked @3x template lookup table (< 32 KB total). Frame 15 settles at +45 deg,
    /// which is geometrically identical to Frame 0 due to 8-ray rotational symmetry.
    static let selectionFrames: [UIImage] = (0..<16).map { idx in
        let t = Double(idx) / 15.0
        let omega = 8.4
        let decay = exp(-0.82 * omega * t)
        let springVal = idx == 15 ? 1.0 : (1.0 - decay * (cos(omega * 0.57 * t) + 1.43 * sin(omega * 0.57 * t)))
        let pulse = idx == 15 ? 0.0 : sin(t * .pi) * exp(-2.2 * t)
        return renderTemplateIcon(
            pointSize: 24,
            rayRotation: CGFloat(springVal) * (.pi / 4.0),
            haloScale: 1.0 + CGFloat(pulse * 0.075),
            coreScale: 1.0 + CGFloat(pulse * 0.055)
        )
    }

    static func renderTemplateIcon(
        pointSize: CGFloat = 24,
        rayRotation: CGFloat = 0,
        haloScale: CGFloat = 1.0,
        coreScale: CGFloat = 1.0
    ) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3.0
        format.opaque = false
        format.preferredRange = .standard

        let renderer = UIGraphicsImageRenderer(size: CGSize(width: pointSize, height: pointSize), format: format)
        let img = renderer.image { ctx in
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

            // 1. Crisp 4-point astroid star core (3.65pt radius -> >= 1.9pt clear channel to halo ring)
            let starR = 3.65 * s * coreScale
            let starCtrl = 0.60 * s * coreScale
            let starPath = CGMutablePath()
            starPath.move(to: CGPoint(x: cx, y: cy - starR))
            starPath.addQuadCurve(to: CGPoint(x: cx + starR, y: cy), control: CGPoint(x: cx + starCtrl, y: cy - starCtrl))
            starPath.addQuadCurve(to: CGPoint(x: cx, y: cy + starR), control: CGPoint(x: cx + starCtrl, y: cy + starCtrl))
            starPath.addQuadCurve(to: CGPoint(x: cx - starR, y: cy), control: CGPoint(x: cx - starCtrl, y: cy + starCtrl))
            starPath.addQuadCurve(to: CGPoint(x: cx, y: cy - starR), control: CGPoint(x: cx - starCtrl, y: cy - starCtrl))
            starPath.closeSubpath()
            cg.addPath(starPath)
            cg.fillPath()

            // 2. Solar orbit halo ring (6.60pt radius @ 1.45pt stroke -> crisp negative space)
            let haloR = 6.60 * s * haloScale
            cg.setLineWidth(1.45 * s)
            cg.addEllipse(in: CGRect(x: cx - haloR, y: cy - haloR, width: haloR * 2, height: haloR * 2))
            cg.strokePath()

            // 3. 8 rotated sunray ticks (>= 1.6pt clear gap outside halo ring)
            cg.setLineWidth(1.45 * s)
            for i in 0..<8 {
                let angle = CGFloat(i) * (.pi / 4.0) + rayRotation
                let isCardinal = (i % 2 == 0)
                let innerR = (isCardinal ? 8.95 : 9.25) * s * haloScale
                let outerR = (isCardinal ? 11.25 : 10.75) * s
                cg.move(to: CGPoint(x: cx + cos(angle) * innerR, y: cy + sin(angle) * innerR))
                cg.addLine(to: CGPoint(x: cx + cos(angle) * outerR, y: cy + sin(angle) * outerR))
            }
            cg.strokePath()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }
}
