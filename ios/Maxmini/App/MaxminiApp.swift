import SwiftUI

@main
struct MaxminiApp: App {
    @State private var store = AppStore()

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

    var body: some Scene {
        WindowGroup {
            let root = RootView()
                .environment(store)
                .preferredColorScheme(store.resolvedColorScheme)
                .onOpenURL { url in
                    store.handleIncomingURL(url)
                }
                .task {
                    if !store.isUIAuditFixtureMode {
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
