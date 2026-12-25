import SwiftUI

@main
struct MaxminiApp: App {
    @State private var store = AppStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .preferredColorScheme(.dark)
                .onOpenURL { url in
                    store.handleIncomingURL(url)
                }
                .task {
                    await store.connectAndSync()
                }
        }
    }
}
