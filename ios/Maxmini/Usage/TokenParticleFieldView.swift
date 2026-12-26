import SwiftUI

/// VoiceDotWave-derived 44x9 sub-pixel dot-matrix + 3-stream particle arc hero for the iOS Usage Tab.
struct TokenParticleFieldView: View {
    let dailyPoints: [UsageDailyPointDTO]
    let cacheHitRatePercent: Double
    let windowPulseToken: Int
    let isActiveTab: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.appearsActive) private var appearsActive

    private var shouldAnimate: Bool {
        isActiveTab && appearsActive && !reduceMotion && !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture")
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: !shouldAnimate)) { timeline in
            let t = shouldAnimate ? timeline.date.timeIntervalSinceReferenceDate : 1.42
            Canvas(opaque: false, rendersAsynchronously: true) { ctx, size in
                drawDotMatrixAndStreams(ctx: &ctx, size: size, time: t)
            }
        }
        .frame(height: 112)
        .accessibilityHidden(true)
    }

    private func drawDotMatrixAndStreams(ctx: inout GraphicsContext, size: CGSize, time: Double) {
        let cols = 44
        let rows = 9
        guard size.width > 40, size.height > 30 else { return }

        let padX: CGFloat = 10
        let padY: CGFloat = 10
        let usableW = size.width - padX * 2
        let usableH = size.height - padY * 2
        let stepX = usableW / CGFloat(cols - 1)
        let stepY = usableH / CGFloat(rows - 1)

        let champagne = Color(red: 0.847, green: 0.725, blue: 0.557)
        let silver = Color(red: 0.863, green: 0.902, blue: 0.969)
        let sage = Color(red: 0.482, green: 0.655, blue: 0.569)

        let maxTotal = Double(max(dailyPoints.map(\.totalTokens).max() ?? 1, 1))
        let cacheRatio = min(1.0, max(0.08, cacheHitRatePercent / 100.0))

        for c in 0..<cols {
            let u = Double(c) / Double(cols - 1)
            let dataNorm: Double
            if dailyPoints.isEmpty {
                dataNorm = 0.25 + 0.55 * exp(-5.0 * pow(u - 0.52, 2)) + 0.16 * sin(u * 9.0 + time * 0.9)
            } else {
                let idxF = u * Double(max(dailyPoints.count - 1, 1))
                let i0 = min(dailyPoints.count - 1, max(0, Int(floor(idxF))))
                let i1 = min(dailyPoints.count - 1, i0 + 1)
                let frac = idxF - Double(i0)
                let v0 = Double(dailyPoints[i0].totalTokens) / maxTotal
                let v1 = Double(dailyPoints[i1].totalTokens) / maxTotal
                dataNorm = max(0.12, v0 * (1.0 - frac) + v1 * frac)
            }

            let breath = 0.92 + 0.08 * sin(time * 1.45 + Double(c) * 0.28 + Double(windowPulseToken) * 0.9)
            let activeRows = max(1, Int(round(dataNorm * breath * Double(rows))))

            for r in 0..<rows {
                let fromBottom = rows - 1 - r
                let x = padX + CGFloat(c) * stepX
                let y = padY + CGFloat(r) * stepY
                if fromBottom < activeRows {
                    let heightFrac = Double(fromBottom) / Double(max(activeRows, 1))
                    let colColor = heightFrac < cacheRatio * 0.62 ? sage : (heightFrac < 0.82 ? champagne : silver)
                    let alpha = 0.28 + 0.58 * (1.0 - heightFrac * 0.35)
                    let radius: CGFloat = fromBottom == activeRows - 1 ? 1.85 : 1.35
                    let dotRect = CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)
                    ctx.fill(Path(ellipseIn: dotRect), with: .color(colColor.opacity(alpha)))
                } else {
                    let dotRect = CGRect(x: x - 0.8, y: y - 0.8, width: 1.6, height: 1.6)
                    ctx.fill(Path(ellipseIn: dotRect), with: .color(Color.white.opacity(0.06)))
                }
            }
        }

        let arcTopY = padY + usableH * 0.16
        let arcMidY = padY + usableH * 0.34

        var inputArc = Path()
        inputArc.move(to: CGPoint(x: padX, y: arcMidY + 8))
        inputArc.addQuadCurve(to: CGPoint(x: size.width - padX, y: arcTopY + 12), control: CGPoint(x: size.width * 0.48, y: arcTopY - 12))
        ctx.stroke(inputArc, with: .color(champagne.opacity(0.24)), lineWidth: 0.8)

        var cacheArc = Path()
        cacheArc.move(to: CGPoint(x: size.width - padX, y: arcMidY + 14))
        cacheArc.addQuadCurve(to: CGPoint(x: padX, y: arcMidY + 6), control: CGPoint(x: size.width * 0.52, y: arcTopY + 2))
        ctx.stroke(cacheArc, with: .color(sage.opacity(0.26)), lineWidth: 0.8)

        let particleCount = 12
        for i in 0..<particleCount {
            let phase = (time * 0.22 + Double(i) / Double(particleCount)).truncatingRemainder(dividingBy: 1.0)
            let px = padX + usableW * CGFloat(phase)
            let quadY = (1 - phase) * (1 - phase) * Double(arcMidY + 8)
                + 2 * (1 - phase) * phase * Double(arcTopY - 6)
                + phase * phase * Double(arcTopY + 12)
            let tint = (i % 3 == 0) ? sage : ((i % 3 == 1) ? champagne : silver)
            let glowR: CGFloat = 4.2
            let coreR: CGFloat = 1.75
            let edgeFade = sin(phase * .pi)
            ctx.fill(Path(ellipseIn: CGRect(x: px - glowR, y: CGFloat(quadY) - glowR, width: glowR * 2, height: glowR * 2)), with: .color(tint.opacity(0.22 * edgeFade)))
            ctx.fill(Path(ellipseIn: CGRect(x: px - coreR, y: CGFloat(quadY) - coreR, width: coreR * 2, height: coreR * 2)), with: .color(tint.opacity(0.92 * edgeFade)))
        }
    }
}
