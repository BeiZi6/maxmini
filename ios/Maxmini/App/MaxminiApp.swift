import SwiftUI

@main
struct MaxminiApp: App {
    @State private var store = AppStore()

    var body: some Scene {
        WindowGroup {
            RootView()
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
        }
    }
}
