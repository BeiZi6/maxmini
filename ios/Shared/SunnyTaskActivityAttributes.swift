import ActivityKit
import Foundation

/// Shared ActivityKit attributes for Sunny Lock Screen Live Activity, Dynamic Island, and StandBy.
/// Strictly uses `pushType: nil` (zero aps-environment entitlement -> 100% SideStore free Apple ID compatible).
struct SunnyTaskActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable, Sendable {
        enum Phase: String, Codable, Hashable, Sendable {
            case thinking
            case executingTool
            case runningSubtasks
            case awaitingApproval
            case completed

            var isRunning: Bool {
                self == .thinking || self == .executingTool || self == .runningSubtasks
            }
        }

        var phase: Phase
        var statusTitle: String
        var latestSummary: String
        var activeSubtaskCount: Int
        var effortBadge: String?
        var updatedAt: Date
    }

    var spaceId: String?
    var sessionId: String
    var itemName: String
    var startedAt: Date
}
