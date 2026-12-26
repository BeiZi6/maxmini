import CoreHaptics
import SwiftUI
import UIKit

/// Unified nonlinear spring physics, asymmetric easing curves, and CoreHaptics 2.0 choreography for Sunny iOS 26.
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

    static func staggerDelay(index: Int, step: Double = 0.042, maxDelay: Double = 0.21) -> Double {
        min(Double(max(0, index)) * step, maxDelay)
    }

    static func particleCondenseProgress(_ u: Double) -> CGFloat {
        let t = min(max(u, 0.0), 1.0)
        let fastLaunch = 1.0 - pow(1.0 - t, 2.85)
        let smoothSettle = t * t * (3.0 - 2.0 * t)
        return CGFloat(0.78 * fastLaunch + 0.22 * smoothSettle)
    }
}

/// CoreHaptics 2.0 Engine with prewarming, 42ms debounce, and audio-session safety during voice capture.
@MainActor
final class SunnyHapticsEngine {
    static let shared = SunnyHapticsEngine()

    /// Set true while `VoiceSpectrumRecorder` owns `AVAudioSession` so CoreHaptics yields safely
    /// to prewarmed UIKit feedback generators and never interrupts microphone capture.
    var isVoiceRecordingActive: Bool = false

    private var engine: CHHapticEngine?
    private var engineRunning: Bool = false
    private var lastEventTimeByKey: [String: TimeInterval] = [:]

    private let lightGen = UIImpactFeedbackGenerator(style: .light)
    private let mediumGen = UIImpactFeedbackGenerator(style: .medium)
    private let rigidGen = UIImpactFeedbackGenerator(style: .rigid)
    private let softGen = UIImpactFeedbackGenerator(style: .soft)
    private let selectionGen = UISelectionFeedbackGenerator()
    private let notifyGen = UINotificationFeedbackGenerator()

    private var isSuppressed: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture")
    }

    private init() {
        NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.prewarm()
            }
        }
    }

    func prewarm() {
        guard !isSuppressed, !isVoiceRecordingActive else { return }
        lightGen.prepare()
        rigidGen.prepare()
        selectionGen.prepare()
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return }
        ensureEngineStarted()
    }

    private func shouldDebounce(key: String, minInterval: TimeInterval = 0.042) -> Bool {
        let now = Date.timeIntervalSinceReferenceDate
        if let prev = lastEventTimeByKey[key], (now - prev) < minInterval {
            return true
        }
        lastEventTimeByKey[key] = now
        return false
    }

    private func ensureEngineStarted() {
        if engine == nil {
            do {
                let eng = try CHHapticEngine()
                eng.playsHapticsOnly = true
                eng.isAutoShutdownEnabled = true
                eng.stoppedHandler = { [weak self] _ in
                    Task { @MainActor in self?.engineRunning = false }
                }
                eng.resetHandler = { [weak self] in
                    Task { @MainActor in
                        self?.engineRunning = false
                        self?.ensureEngineStarted()
                    }
                }
                self.engine = eng
            } catch {
                self.engine = nil
                return
            }
        }
        guard let engine, !engineRunning else { return }
        do {
            try engine.start()
            engineRunning = true
        } catch {
            engineRunning = false
        }
    }

    fileprivate func playPattern(
        key: String,
        events: [CHHapticEvent],
        curves: [CHHapticParameterCurve] = [],
        fallback: () -> Void
    ) {
        guard !isSuppressed else { return }
        guard !shouldDebounce(key: key) else { return }
        guard !isVoiceRecordingActive, CHHapticEngine.capabilitiesForHardware().supportsHaptics else {
            fallback()
            return
        }
        ensureEngineStarted()
        guard let engine, engineRunning else {
            fallback()
            return
        }
        do {
            let pattern = try CHHapticPattern(events: events, parameterCurves: curves)
            let player = try engine.makePlayer(with: pattern)
            try player.start(atTime: CHHapticTimeImmediate)
        } catch {
            fallback()
        }
    }

    fileprivate func fallbackLight(_ intensity: CGFloat) {
        lightGen.impactOccurred(intensity: intensity)
    }

    fileprivate func fallbackRigid(_ intensity: CGFloat) {
        rigidGen.impactOccurred(intensity: intensity)
    }

    fileprivate func fallbackSoft(_ intensity: CGFloat) {
        softGen.impactOccurred(intensity: intensity)
    }

    fileprivate func fallbackMedium(_ intensity: CGFloat) {
        mediumGen.impactOccurred(intensity: intensity)
    }

    fileprivate func fallbackSelection() {
        selectionGen.selectionChanged()
    }

    fileprivate func fallbackNotify(_ type: UINotificationFeedbackGenerator.FeedbackType) {
        notifyGen.notificationOccurred(type)
    }
}

/// Refined 8-tier haptic choreography per Sunny V3.2 Section 5.3.
@MainActor
enum SunnyHaptics {
    private static func transient(at time: TimeInterval, intensity: Float, sharpness: Float) -> CHHapticEvent {
        CHHapticEvent(
            eventType: .hapticTransient,
            parameters: [
                CHHapticEventParameter(parameterID: .hapticIntensity, value: intensity),
                CHHapticEventParameter(parameterID: .hapticSharpness, value: sharpness),
            ],
            relativeTime: time
        )
    }

    static func prewarm() {
        SunnyHapticsEngine.shared.prewarm()
    }

    /// 1. Mechanical watch ratchet micro-tick (TabBar switch, segmented picker, smart scroll, disclosure).
    static func crystallineTick() {
        SunnyHapticsEngine.shared.playPattern(
            key: "crystallineTick",
            events: [transient(at: 0.0, intensity: 0.40, sharpness: 0.88)],
            fallback: { SunnyHapticsEngine.shared.fallbackSelection() }
        )
    }

    /// 2. Distinct yin/yang switch toggle (bright ON vs warm settled OFF).
    static func switchToggle(isOn: Bool) {
        let ev = isOn
            ? transient(at: 0.0, intensity: 0.48, sharpness: 0.84)
            : transient(at: 0.0, intensity: 0.34, sharpness: 0.50)
        SunnyHapticsEngine.shared.playPattern(
            key: "switchToggle",
            events: [ev],
            fallback: { SunnyHapticsEngine.shared.fallbackLight(isOn ? 0.65 : 0.45) }
        )
    }

    /// 3. Ascending crisp double-tap for message send / Agent prompt copy / code copy.
    static func messageLaunch() {
        SunnyHapticsEngine.shared.playPattern(
            key: "messageLaunch",
            events: [
                transient(at: 0.0, intensity: 0.46, sharpness: 0.76),
                transient(at: 0.046, intensity: 0.72, sharpness: 0.92),
            ],
            fallback: { SunnyHapticsEngine.shared.fallbackRigid(0.75) }
        )
    }

    /// 4a. Synchronized morph open double-beat (status card flip, prompt polish, detail drawer).
    static func cardMorphOpen() {
        SunnyHapticsEngine.shared.playPattern(
            key: "cardMorphOpen",
            events: [
                transient(at: 0.0, intensity: 0.44, sharpness: 0.66),
                transient(at: 0.068, intensity: 0.60, sharpness: 0.84),
            ],
            fallback: { SunnyHapticsEngine.shared.fallbackMedium(0.72) }
        )
    }

    /// 4b. Synchronized morph close double-beat.
    static func cardMorphClose() {
        SunnyHapticsEngine.shared.playPattern(
            key: "cardMorphClose",
            events: [
                transient(at: 0.0, intensity: 0.52, sharpness: 0.70),
                transient(at: 0.054, intensity: 0.30, sharpness: 0.42),
            ],
            fallback: { SunnyHapticsEngine.shared.fallbackSoft(0.62) }
        )
    }

    /// 5. Progressive magnetic slot latch for 6-digit pairing code (1...6).
    static func magneticSlotLatch(index: Int) {
        let k = min(max(index, 1), 6)
        let baseIntensity = Float(0.36 + 0.08 * Double(k))
        let baseSharpness = Float(0.70 + 0.04 * Double(k))
        var events = [transient(at: 0.0, intensity: min(baseIntensity, 0.92), sharpness: min(baseSharpness, 0.96))]
        if k == 6 {
            events.append(transient(at: 0.058, intensity: 0.86, sharpness: 0.95))
        }
        SunnyHapticsEngine.shared.playPattern(
            key: "magneticSlot",
            events: events,
            fallback: { SunnyHapticsEngine.shared.fallbackRigid(CGFloat(baseIntensity)) }
        )
    }

    /// 6. Binary-star orbital gravity ramp -> fusion peak -> soft harmonic echo.
    static func orbitalGravityDock() {
        let ramp = CHHapticEvent(
            eventType: .hapticContinuous,
            parameters: [
                CHHapticEventParameter(parameterID: .hapticIntensity, value: 0.38),
                CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.55),
            ],
            relativeTime: 0.0,
            duration: 0.38
        )
        let intensityCurve = CHHapticParameterCurve(
            parameterID: .hapticIntensityControl,
            controlPoints: [
                .init(relativeTime: 0.0, value: 0.20),
                .init(relativeTime: 0.22, value: 0.34),
                .init(relativeTime: 0.38, value: 0.56),
            ],
            relativeTime: 0.0
        )
        let sharpnessCurve = CHHapticParameterCurve(
            parameterID: .hapticSharpnessControl,
            controlPoints: [
                .init(relativeTime: 0.0, value: 0.34),
                .init(relativeTime: 0.38, value: 0.78),
            ],
            relativeTime: 0.0
        )
        let events = [
            ramp,
            transient(at: 0.390, intensity: 0.90, sharpness: 0.94),
            transient(at: 0.468, intensity: 0.38, sharpness: 0.46),
        ]
        SunnyHapticsEngine.shared.playPattern(
            key: "orbitalGravityDock",
            events: events,
            curves: [intensityCurve, sharpnessCurve],
            fallback: { SunnyHapticsEngine.shared.fallbackNotify(.success) }
        )
    }

    /// 7a. Crisp voice-memo style start beat (fired BEFORE audio session activates).
    static func voiceCueStart() {
        SunnyHapticsEngine.shared.playPattern(
            key: "voiceCueStart",
            events: [
                transient(at: 0.0, intensity: 0.38, sharpness: 0.74),
                transient(at: 0.040, intensity: 0.62, sharpness: 0.90),
            ],
            fallback: { SunnyHapticsEngine.shared.fallbackMedium(0.75) }
        )
    }

    /// 7b. Crisp voice-memo style stop beat.
    static func voiceCueStop() {
        SunnyHapticsEngine.shared.playPattern(
            key: "voiceCueStop",
            events: [
                transient(at: 0.0, intensity: 0.58, sharpness: 0.80),
                transient(at: 0.045, intensity: 0.34, sharpness: 0.48),
            ],
            fallback: { SunnyHapticsEngine.shared.fallbackSoft(0.65) }
        )
    }

    /// 8. Restrained low-sharpness warning double tap (never harsh buzz).
    static func gentleWarning() {
        SunnyHapticsEngine.shared.playPattern(
            key: "gentleWarning",
            events: [
                transient(at: 0.0, intensity: 0.56, sharpness: 0.38),
                transient(at: 0.092, intensity: 0.42, sharpness: 0.28),
            ],
            fallback: { SunnyHapticsEngine.shared.fallbackNotify(.warning) }
        )
    }

    // Backwards-compatible aliases mapped onto CoreHaptics 2.0
    static func lightTap(intensity: CGFloat = 0.72) { crystallineTick() }
    static func selectionChanged() { crystallineTick() }
    static func rigidLatch(intensity: CGFloat = 0.85) { magneticSlotLatch(index: 5) }
    static func composerMorphOpen() { cardMorphOpen() }
    static func composerMorphClose() { cardMorphClose() }
    static func copySuccess() { messageLaunch() }
    static func notify(_ type: UINotificationFeedbackGenerator.FeedbackType) {
        switch type {
        case .success: messageLaunch()
        case .warning, .error: gentleWarning()
        @unknown default: crystallineTick()
        }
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
                if pressed && triggerHaptic { SunnyHaptics.crystallineTick() }
            }
    }
}
