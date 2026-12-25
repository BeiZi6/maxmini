import Foundation

/// Adapted from MIT yetone/alma StreamPacer.
/// Throttles streaming fade redraws whenever the user is actively typing so composer input
/// remains locked at 120Hz without main-thread contention.
@MainActor
enum StreamPacer {
    static let normalInterval: TimeInterval = 0.033
    static let flowingInterval: TimeInterval = 0.055
    static let heldInterval: TimeInterval = 0.22

    private static var lastTypedAt: TimeInterval = -.infinity
    private static let typingHoldWindow: TimeInterval = 1.2

    static func noteTyping() {
        lastTypedAt = ProcessInfo.processInfo.systemUptime
    }

    static var isHolding: Bool {
        ProcessInfo.processInfo.systemUptime - lastTypedAt < typingHoldWindow
    }

    static var redrawInterval: TimeInterval {
        isHolding ? heldInterval : flowingInterval
    }
}
