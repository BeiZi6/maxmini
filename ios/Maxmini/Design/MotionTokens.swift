import CoreHaptics
import SwiftUI
import UIKit

/// Unified nonlinear spring physics, asymmetric easing curves, and haptic choreography for Sunny iOS 26.
enum MotionTokens {
    static let microTap: Animation = .spring(Spring(duration: 0.20, bounce: 0.10))
    static let snappySpring: Animation = .spring(Spring(duration: 0.28, bounce: 0.16))
    static let tactileRelease: Animation = .spring(Spring(duration: 0.32, bounce: 0.20))
    static let morphSpring: Animation = .spring(Spring(duration: 0.42, bounce: 0.12))
    static let settleSpring: Animation = .spring(Spring(duration: 0.50, bounce: 0.08))
    static let criticallyDamped: Animation = .spring(Spring(duration: 0.36, bounce: 0.0))
    static let followInteractive: Animation = .interactiveSpring(response: 0.14, dampingFraction: 0.84, blendDuration: 0.06)
    static let orbitalMerge: Animation = .spring(Spring(duration: 0.52, bounce: 0.18))

    static let decelerate: Animation = .timingCurve(0.16, 1.0, 0.30, 1.0, duration: 0.34)
    static let exitFast: Animation = .timingCurve(0.32, 0.0, 0.67, 0.0, duration: 0.17)
    static let reducedFade: Animation = .easeOut(duration: 0.15)

    static func resolve(_ primary: Animation, reduceMotion: Bool) -> Animation {
        reduceMotion ? reducedFade : primary
    }

    /// Capped reading-order stagger delay (42ms step, hard-capped at 210ms).
    static func staggerDelay(index: Int, step: Double = 0.042, maxDelay: Double = 0.21) -> Double {
        min(Double(max(0, index)) * step, maxDelay)
    }

    /// Fast acoustic launch + viscous glyph-tail condensation curve approximating cubic-bezier(0.16, 0.88, 0.28, 1.0).
    static func particleCondenseProgress(_ u: Double) -> CGFloat {
        let t = min(max(u, 0.0), 1.0)
        let fastLaunch = 1.0 - pow(1.0 - t, 2.85)
        let smoothSettle = t * t * (3.0 - 2.0 * t)
        return CGFloat(0.78 * fastLaunch + 0.22 * smoothSettle)
    }
}

@MainActor
enum SunnyHaptics {
    private static let lightGen = UIImpactFeedbackGenerator(style: .light)
    private static let mediumGen = UIImpactFeedbackGenerator(style: .medium)
    private static let rigidGen = UIImpactFeedbackGenerator(style: .rigid)
    private static let softGen = UIImpactFeedbackGenerator(style: .soft)
    private static let selectionGen = UISelectionFeedbackGenerator()
    private static let notifyGen = UINotificationFeedbackGenerator()

    private static var isSuppressed: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture")
    }

    static func lightTap(intensity: CGFloat = 0.72) {
        guard !isSuppressed else { return }
        lightGen.impactOccurred(intensity: intensity)
    }

    static func selectionChanged() {
        guard !isSuppressed else { return }
        selectionGen.selectionChanged()
    }

    static func rigidLatch(intensity: CGFloat = 0.85) {
        guard !isSuppressed else { return }
        rigidGen.impactOccurred(intensity: intensity)
    }

    static func composerMorphOpen() {
        guard !isSuppressed else { return }
        mediumGen.impactOccurred(intensity: 0.78)
    }

    static func composerMorphClose() {
        guard !isSuppressed else { return }
        softGen.impactOccurred(intensity: 0.68)
    }

    static func copySuccess() {
        guard !isSuppressed else { return }
        rigidGen.impactOccurred(intensity: 0.75)
    }

    static func notify(_ type: UINotificationFeedbackGenerator.FeedbackType) {
        guard !isSuppressed else { return }
        notifyGen.notificationOccurred(type)
    }
}

struct TactilePressableStyle: ButtonStyle {
    var pressedScale: CGFloat = 0.975
    var triggerHaptic: Bool = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(!reduceMotion && configuration.isPressed ? pressedScale : 1.0)
            .opacity(configuration.isPressed ? 0.88 : 1.0)
            .animation(MotionTokens.resolve(MotionTokens.microTap, reduceMotion: reduceMotion), value: configuration.isPressed)
            .onChange(of: configuration.isPressed) { _, pressed in
                if pressed && triggerHaptic { SunnyHaptics.lightTap() }
            }
    }
}
