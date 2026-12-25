import SwiftUI

/// Unified Sunny persona activity state driving ThinkingOrb, MarqueeGlow, and avatar badges.
enum PersonaActivityState: String, Sendable, CaseIterable {
    case idle
    case listening
    case thinking
    case executing
    case awaiting
    case completed
    case attention

    /// Only transient active moments may ever illuminate a MarqueeGlow.
    /// Idle/browsing/completed states strictly return false.
    var isMarqueeActive: Bool {
        switch self {
        case .listening, .thinking, .executing:
            return true
        case .idle, .completed, .awaiting, .attention:
            return false
        }
    }

    var localizedLabel: String {
        switch self {
        case .idle: return "Sunny Ready"
        case .listening: return "Listening…"
        case .thinking: return "Sunny Thinking…"
        case .executing: return "Running Tasks…"
        case .awaiting: return "Awaiting Your Input"
        case .completed: return "Completed"
        case .attention: return "Needs Attention"
        }
    }
}

/// Renders Sunny's primary silver-haired, blue-eyed portrait from Assets.xcassets
/// (PersonaPrimaryAvatar), supporting zero-code hot swapping via asset catalog.
struct PersonaAvatarView: View {
    var size: CGFloat = 32
    var activity: PersonaActivityState = .idle
    var showRing: Bool = true

    private var ringColor: Color {
        switch activity {
        case .listening: return MaxminiPalette.listeningGreen
        case .awaiting, .attention: return MaxminiPalette.awaitingGold
        case .thinking, .executing: return MaxminiPalette.iceBlue
        case .idle, .completed: return MaxminiPalette.cardBorder
        }
    }

    var body: some View {
        Image("PersonaPrimaryAvatar")
            .resizable()
            .scaledToFill()
            .frame(width: size, height: size)
            .clipShape(Circle())
            .overlay {
                if showRing {
                    Circle()
                        .strokeBorder(ringColor, lineWidth: activity.isMarqueeActive ? 1.5 : 1.0)
                }
            }
            .accessibilityLabel("Sunny")
    }
}
