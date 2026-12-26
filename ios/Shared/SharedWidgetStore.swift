import Foundation
#if canImport(WidgetKit)
import WidgetKit
#endif

/// Ultra-lightweight (<4 KB) snapshot shared between Main App and SunnyWidgetsExtension.
/// Gracefully degrades when App Group is unavailable or stripped under free SideStore signing (zero crashes).
struct SunnyWidgetSnapshot: Codable, Sendable, Equatable {
    var hostName: String
    var isConnected: Bool
    var topItemName: String
    var latestSummary: String
    var runningTaskCount: Int
    var awaitingCount: Int
    var quotaRemainingPercent: Double?
    var todayTokensLabel: String?
    var deepLinkURL: String
    var updatedAt: Date

    static let fallback = SunnyWidgetSnapshot(
        hostName: "",
        isConnected: false,
        topItemName: "Sunny",
        latestSummary: "轻点进入 Sunny 工作台",
        runningTaskCount: 0,
        awaitingCount: 0,
        quotaRemainingPercent: nil,
        todayTokensLabel: nil,
        deepLinkURL: "maxmini://workbench",
        updatedAt: Date()
    )
}

enum SharedWidgetStore {
    static let appGroupSuite = "group.app.maxmini.shared"
    static let snapshotKey = "sunny.widget.snapshot.v3"
    static let pendingIntentActionKey = "sunny.intent.pendingAction.v3"

    private static var defaults: UserDefaults? {
        UserDefaults(suiteName: appGroupSuite)
    }

    static func save(_ snapshot: SunnyWidgetSnapshot) {
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        if let shared = defaults {
            shared.set(data, forKey: snapshotKey)
        }
        UserDefaults.standard.set(data, forKey: snapshotKey)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: "SunnyWorkbenchWidget")
        #endif
    }

    static func load() -> SunnyWidgetSnapshot {
        if let data = defaults?.data(forKey: snapshotKey),
           let decoded = try? JSONDecoder().decode(SunnyWidgetSnapshot.self, from: data) {
            return decoded
        }
        if let data = UserDefaults.standard.data(forKey: snapshotKey),
           let decoded = try? JSONDecoder().decode(SunnyWidgetSnapshot.self, from: data) {
            return decoded
        }
        return .fallback
    }

    static func clear() {
        defaults?.removeObject(forKey: snapshotKey)
        UserDefaults.standard.removeObject(forKey: snapshotKey)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: "SunnyWorkbenchWidget")
        #endif
    }

    static func recordPendingAction(_ action: String) {
        defaults?.set(action, forKey: pendingIntentActionKey)
        UserDefaults.standard.set(action, forKey: pendingIntentActionKey)
    }

    static func consumePendingAction() -> String? {
        if let action = defaults?.string(forKey: pendingIntentActionKey) {
            defaults?.removeObject(forKey: pendingIntentActionKey)
            UserDefaults.standard.removeObject(forKey: pendingIntentActionKey)
            return action
        }
        if let action = UserDefaults.standard.string(forKey: pendingIntentActionKey) {
            UserDefaults.standard.removeObject(forKey: pendingIntentActionKey)
            return action
        }
        return nil
    }
}
