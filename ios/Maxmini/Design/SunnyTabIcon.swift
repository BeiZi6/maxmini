import SwiftUI
import UIKit

/// Sunny Bottom TabBar Icon powered 100% by the Stage-1 grayscale converted portrait template
/// (`SunnyTabIcon.imageset` in Assets.xcassets, `template-rendering-intent: template`).
/// Uses subtle vertical elastic nod frames (ZERO rotation) on tab selection so the portrait stays upright.
enum SunnyTabIcon {
    static let tabBarImage: UIImage = renderTabIcon(scale: 1.0, yOffset: 0.0)

    /// 14-frame subtle spring nod sequence (scale + gentle vertical offset, zero rotation).
    static let selectionFrames: [UIImage] = {
        let count = 14
        return (0..<count).map { i in
            let u = Double(i) / Double(max(count - 1, 1))
            let damped = exp(-5.0 * u) * sin(u * .pi * 2.0)
            let scale = CGFloat(1.0 + 0.08 * damped)
            let yOff = CGFloat(-0.9 * damped)
            return renderTabIcon(scale: scale, yOffset: yOff)
        }
    }()

    /// Template image for iOS 26 Dynamic Island compact/minimal states (18pt grayscale avatar).
    static var islandTemplateImage: UIImage {
        if let img = UIImage(named: "SunnyIslandIcon") {
            return img.withRenderingMode(.alwaysTemplate)
        }
        return tabBarImage
    }

    /// Template image for Control Center & quick controls (24pt grayscale avatar).
    static var controlTemplateImage: UIImage {
        if let img = UIImage(named: "SunnyControlIcon") {
            return img.withRenderingMode(.alwaysTemplate)
        }
        return tabBarImage
    }

    private static func renderTabIcon(scale: CGFloat, yOffset: CGFloat) -> UIImage {
        let base = UIImage(named: "SunnyTabIcon")?.withRenderingMode(.alwaysTemplate)
        let canvasSize = CGSize(width: 24, height: 24)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3.0
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: canvasSize, format: format)
        let rendered = renderer.image { ctx in
            let cg = ctx.cgContext
            cg.saveGState()
            cg.translateBy(x: canvasSize.width * 0.5, y: canvasSize.height * 0.5 + yOffset)
            cg.scaleBy(x: scale, y: scale)
            let drawRect = CGRect(x: -12, y: -12, width: 24, height: 24)
            if let base {
                base.draw(in: drawRect)
            } else {
                // Fallback circle only if asset catalog is absent in an isolated preview
                cg.setFillColor(UIColor.label.cgColor)
                cg.fillEllipse(in: drawRect.insetBy(dx: 3, dy: 3))
            }
            cg.restoreGState()
        }
        return rendered.withRenderingMode(.alwaysTemplate)
    }
}
