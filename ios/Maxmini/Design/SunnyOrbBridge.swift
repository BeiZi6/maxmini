import SwiftUI
import ThinkingOrbsKit

/// Bridges Maxmini protocol OrbState and PersonaActivityState to all 9 public states
/// of Jakubantalik/Libraries.dev ThinkingOrbsKit (MIT).
struct SunnyOrbView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    let orbState: MaxminiOrbState
    var size: OrbSize = .px20
    var displaySize: Double? = nil
    var paused: Bool = false

    private var mappedState: ThinkingOrbsKit.OrbState {
        switch orbState {
        case .idle: return .breathing
        case .thinking: return .solving
        case .searching: return .searching
        case .working: return .working
        case .solving: return .solving
        case .shaping, .awaiting: return .shaping
        case .done: return .breathing
        case .error: return .shaping
        case .connecting: return .connecting
        case .listening: return .listening
        case .weaving: return .weaving
        case .composing: return .composing
        case .unknown: return .working
        }
    }

    private static let isUIAuditMode = ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture")

    private var effectivePaused: Bool {
        Self.isUIAuditMode || paused || reduceMotion || scenePhase != .active || orbState == .idle || orbState == .done || orbState == .error
    }

    private var speed: Double {
        orbState == .awaiting || orbState == .shaping ? 0.8 : 1.0
    }

    var body: some View {
        ZStack {
            ThinkingOrb(
                state: mappedState,
                size: size,
                theme: .auto,
                speed: speed,
                paused: effectivePaused,
                displaySize: displaySize
            )
            if orbState == .error {
                Circle()
                    .fill(MaxminiPalette.awaitingCoral)
                    .frame(width: 6, height: 6)
                    .offset(x: 6, y: -6)
            }
        }
    }
}
