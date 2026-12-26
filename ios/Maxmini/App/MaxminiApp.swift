import CoreSpotlight
import SwiftUI

@main
struct MaxminiApp: App {
    @State private var store = AppStore()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var auditDynamicTypeOverride: DynamicTypeSize? {
        let args = ProcessInfo.processInfo.arguments
        guard args.contains("--ui-audit-fixture") else { return nil }
        if let idx = args.firstIndex(of: "-UIPreferredContentSizeCategoryName"), idx + 1 < args.count,
           args[idx + 1].localizedCaseInsensitiveContains("Accessibility") {
            return .accessibility1
        }
        if let idx = args.firstIndex(of: "--ui-audit-dynamic-type"), idx + 1 < args.count,
           args[idx + 1].localizedCaseInsensitiveContains("large") {
            return .accessibility1
        }
        return nil
    }

    private var shouldShowOnboardingRoot: Bool {
        if store.isUIAuditFixtureMode {
            return store.auditShowUnpairedOnboarding
        }
        return !store.hasPairedHost
    }

    var body: some Scene {
        WindowGroup {
            let root = Group {
                if shouldShowOnboardingRoot {
                    OrbitalPairingView(presentationMode: .onboardingRoot) {
                        withAnimation(MotionTokens.resolve(MotionTokens.orbitalMerge, reduceMotion: reduceMotion)) {
                            store.auditShowUnpairedOnboarding = false
                            store.hasCompletedOnboarding = true
                        }
                    }
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 1.03)))
                } else {
                    RootView()
                        .transition(.opacity)
                }
            }
            .animation(MotionTokens.resolve(MotionTokens.orbitalMerge, reduceMotion: reduceMotion), value: shouldShowOnboardingRoot)
            .environment(store)
            .preferredColorScheme(store.resolvedColorScheme)
            .onOpenURL { url in
                store.handleIncomingURL(url)
            }
            .onContinueUserActivity(CSSearchableItemActionType) { activity in
                store.handleSpotlightActivity(activity)
            }
            .onChange(of: scenePhase) { _, phase in
                switch phase {
                case .active:
                    SunnyHaptics.prewarm()
                    SunnyNotificationManager.shared.endBackgroundContinuation()
                    store.consumeAnyPendingIntentAction()
                case .background:
                    SunnyNotificationManager.shared.beginBackgroundContinuationIfRunning()
                default:
                    break
                }
            }
            .task {
                SunnyHaptics.prewarm()
                if !store.isUIAuditFixtureMode && store.hasPairedHost {
                    await store.connectAndSync()
                }
            }

            if let dt = auditDynamicTypeOverride {
                root.dynamicTypeSize(dt)
            } else {
                root
            }
        }
    }
}
