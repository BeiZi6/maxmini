import ActivityKit
import Foundation
import UIKit
import UserNotifications

/// Coordinates Apple-native grouped local notifications (lock-screen quick approval actions,
/// foreground anti-interruption) and ActivityKit Live Activities (`pushType: nil`, zero paid entitlements).
@MainActor
final class SunnyNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = SunnyNotificationManager()

    static let approvalCategoryId = "SUNNY_APPROVAL_REQUEST"
    static let completedCategoryId = "SUNNY_TASK_COMPLETED"
    static let attentionCategoryId = "SUNNY_ATTENTION_BLOCKED"

    static let approveOnceActionId = "SUNNY_ACTION_APPROVE_ONCE"
    static let denyActionId = "SUNNY_ACTION_DENY"

    weak var store: AppStore?

    private var currentActivity: Activity<SunnyTaskActivityAttributes>?
    private var lastLiveActivityUpdateAt: Date = .distantPast
    private var backgroundTaskId: UIBackgroundTaskIdentifier = .invalid

    private override init() {
        super.init()
    }

    func configure(store: AppStore) {
        self.store = store
        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let approveAction = UNNotificationAction(
            identifier: Self.approveOnceActionId,
            title: "批准一次",
            options: [.authenticationRequired, .foreground]
        )
        let denyAction = UNNotificationAction(
            identifier: Self.denyActionId,
            title: "拒绝",
            options: [.destructive]
        )
        let approvalCategory = UNNotificationCategory(
            identifier: Self.approvalCategoryId,
            actions: [approveAction, denyAction],
            intentIdentifiers: [],
            options: []
        )
        let completedCategory = UNNotificationCategory(
            identifier: Self.completedCategoryId,
            actions: [],
            intentIdentifiers: [],
            options: []
        )
        let attentionCategory = UNNotificationCategory(
            identifier: Self.attentionCategoryId,
            actions: [],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([approvalCategory, completedCategory, attentionCategory])
    }

    func requestAuthorizationIfNeeded() {
        guard !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    // MARK: - Grouped Local Notifications

    func removeApprovals(_ ids: Set<String>) {
        let identifiers = ids.map { "approval-\($0)" }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: identifiers)
        center.removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    func postApprovalNotification(_ req: PendingPermissionDTO, itemName: String) {
        guard !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") else { return }
        let content = UNMutableNotificationContent()
        content.title = "Sunny 请求审批 · \(req.toolName)"
        content.body = "请打开 Sunny 查看操作详情"
        content.sound = .default
        content.categoryIdentifier = Self.approvalCategoryId
        content.threadIdentifier = req.spaceId ?? req.sessionId
        content.userInfo = [
            "requestId": req.requestId,
            "sessionId": req.sessionId,
            "spaceId": req.spaceId ?? "",
            "itemName": itemName,
        ]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 0.2, repeats: false)
        let request = UNNotificationRequest(identifier: "approval-\(req.requestId)", content: content, trigger: trigger)
        UNUserNotificationCenter.current().add(request)
    }

    func postReplyNotification(sessionId: String, spaceId: String?, itemName: String, summary: String) {
        guard !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") else { return }
        let content = UNMutableNotificationContent()
        content.title = "Sunny · \(itemName)"
        content.body = String(summary.prefix(100))
        content.sound = .default
        content.categoryIdentifier = Self.completedCategoryId
        content.threadIdentifier = spaceId ?? sessionId
        content.userInfo = [
            "sessionId": sessionId,
            "spaceId": spaceId ?? "",
        ]
        let request = UNNotificationRequest(
            identifier: "done-\(UUID().uuidString.prefix(8))",
            content: content,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: 0.2, repeats: false)
        )
        UNUserNotificationCenter.current().add(request)
    }

    func postAttentionNotification(sessionId: String, spaceId: String?, title: String, body: String) {
        guard !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.categoryIdentifier = Self.attentionCategoryId
        content.threadIdentifier = spaceId ?? sessionId
        content.userInfo = [
            "sessionId": sessionId,
            "spaceId": spaceId ?? "",
        ]
        let request = UNNotificationRequest(
            identifier: "attn-\(UUID().uuidString.prefix(8))",
            content: content,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: 0.2, repeats: false)
        )
        UNUserNotificationCenter.current().add(request)
    }

    // MARK: - UNUserNotificationCenterDelegate

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let info = notification.request.content.userInfo
        let targetSession = info["sessionId"] as? String ?? ""
        return await MainActor.run {
            guard UIApplication.shared.applicationState == .active else {
                return [.banner, .sound, .list]
            }
            if let store = self.store, store.selectedTab == .sunny,
               (targetSession.isEmpty || targetSession == store.mainSessionId) {
                return []
            }
            return [.banner]
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let actionId = response.actionIdentifier
        let info = response.notification.request.content.userInfo
        let requestId = info["requestId"] as? String ?? ""
        let sessionId = info["sessionId"] as? String ?? ""
        let spaceId = (info["spaceId"] as? String).flatMap { $0.isEmpty ? nil : $0 }

        await handleResponse(actionId: actionId, requestId: requestId, sessionId: sessionId, spaceId: spaceId)
    }

    private func handleResponse(actionId: String, requestId: String, sessionId: String, spaceId: String?) async {
        guard let store, store.hasPairedHost else { return }
        if store.routeKind == .disconnected {
            guard await store.connectAndSync(), !Task.isCancelled else {
                store.showToast("电脑端尚未同步，请重新打开通知")
                return
            }
        }
        if actionId == Self.approveOnceActionId || actionId == Self.denyActionId {
            guard let pending = store.pendingPermissions.first(where: { $0.id == requestId && $0.sessionId == sessionId && $0.spaceId == spaceId }) else {
                store.showToast("请求已处理或尚未同步，请查看待办")
                return
            }
            await store.decidePermission(pending, decision: actionId == Self.approveOnceActionId ? "allowOnce" : "deny")
        } else if !sessionId.isEmpty {
            await store.switchSession(spaceId: spaceId, sessionId: sessionId)
        }
    }

    // MARK: - LiveActivityCoordinator (pushType: nil, 1.0s throttled updates, 28s lock-screen continuation)

    func beginBackgroundContinuationIfRunning() {
        guard currentActivity != nil, backgroundTaskId == .invalid else { return }
        backgroundTaskId = UIApplication.shared.beginBackgroundTask(withName: "SunnyLiveActivityStream") { [weak self] in
            Task { @MainActor in
                self?.endBackgroundContinuation()
            }
        }
    }

    func endBackgroundContinuation() {
        if backgroundTaskId != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTaskId)
            backgroundTaskId = .invalid
        }
    }

    // Resolve the non-Sendable SDK handle in the same async context as its use.
    private nonisolated static func updateActivity(
        id: String, state: SunnyTaskActivityAttributes.ContentState, staleDate: Date
    ) async {
        guard let activity = Activity<SunnyTaskActivityAttributes>.activities.first(where: { $0.id == id }) else { return }
        await activity.update(ActivityContent(state: state, staleDate: staleDate))
    }

    private nonisolated static func endActivity(
        id: String, state: SunnyTaskActivityAttributes.ContentState? = nil, completedAt: Date? = nil
    ) async {
        guard let activity = Activity<SunnyTaskActivityAttributes>.activities.first(where: { $0.id == id }) else { return }
        let content = state.map { ActivityContent(state: $0, staleDate: completedAt?.addingTimeInterval(15)) }
        if let completedAt {
            await activity.end(content, dismissalPolicy: .after(completedAt.addingTimeInterval(10)))
        } else {
            await activity.end(content, dismissalPolicy: .immediate)
        }
    }

    func startOrUpdateLiveActivity(
        spaceId: String?,
        sessionId: String,
        itemName: String,
        phase: SunnyTaskActivityAttributes.ContentState.Phase,
        statusTitle: String,
        latestSummary: String,
        activeSubtaskCount: Int = 0,
        effortBadge: String? = nil,
        forceImmediate: Bool = false
    ) {
        guard !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") else { return }
        guard !sessionId.isEmpty, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        if let existing = currentActivity,
           existing.attributes.sessionId != sessionId || existing.attributes.spaceId != spaceId {
            currentActivity = nil
            let id = existing.id
            Task { await Self.endActivity(id: id) }
        }

        let now = Date()
        let clampedSummary = String(latestSummary.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        let state = SunnyTaskActivityAttributes.ContentState(
            phase: phase,
            statusTitle: statusTitle,
            latestSummary: clampedSummary.isEmpty ? "正在与宿主机实时同步…" : clampedSummary,
            activeSubtaskCount: activeSubtaskCount,
            effortBadge: effortBadge,
            updatedAt: now
        )
        let content = ActivityContent(state: state, staleDate: now.addingTimeInterval(180))

        if let existing = currentActivity, existing.activityState == .active || existing.activityState == .stale {
            if !forceImmediate && now.timeIntervalSince(lastLiveActivityUpdateAt) < 1.0 {
                return
            }
            lastLiveActivityUpdateAt = now
            let id = existing.id
            Task { await Self.updateActivity(id: id, state: state, staleDate: now.addingTimeInterval(180)) }
            return
        }

        let attr = SunnyTaskActivityAttributes(
            spaceId: spaceId,
            sessionId: sessionId,
            itemName: itemName.isEmpty ? "Sunny" : itemName,
            startedAt: now
        )
        do {
            currentActivity = try Activity.request(attributes: attr, content: content, pushType: nil)
            lastLiveActivityUpdateAt = now
        } catch {
            // Gracefully ignored if user chose Remove Extensions in SideStore or activities are disabled
            currentActivity = nil
        }
    }

    func finishLiveActivity(sessionId: String, summary: String, effortBadge: String? = nil, statusTitle: String = "本轮回复已完成") {
        guard let existing = currentActivity, existing.attributes.sessionId == sessionId else { return }
        currentActivity = nil
        endBackgroundContinuation()
        let now = Date()
        let state = SunnyTaskActivityAttributes.ContentState(
            phase: .completed,
            statusTitle: statusTitle,
            latestSummary: String(summary.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60)),
            activeSubtaskCount: 0,
            effortBadge: effortBadge,
            updatedAt: now
        )
        let id = existing.id
        Task { await Self.endActivity(id: id, state: state, completedAt: now) }
    }

    func reconcileOrphanActivities(hasActiveWork: Bool) {
        guard !hasActiveWork else { return }
        for act in Activity<SunnyTaskActivityAttributes>.activities {
            if act.activityState == .active || act.activityState == .stale {
                let state = SunnyTaskActivityAttributes.ContentState(
                    phase: .completed,
                    statusTitle: "已同步",
                    latestSummary: "当前无运行中任务",
                    activeSubtaskCount: 0,
                    effortBadge: nil,
                    updatedAt: .now
                )
                let id = act.id
                Task { await Self.endActivity(id: id, state: state) }
            }
        }
        currentActivity = nil
        endBackgroundContinuation()
    }
}
