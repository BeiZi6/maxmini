import QuickLook
import SwiftUI

struct RootView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sunnyIconFrame: Int = 0
    @State private var sunnyIconTask: Task<Void, Never>?

    var body: some View {
        @Bindable var app = store

        ZStack(alignment: .bottomTrailing) {
            TabView(selection: $app.selectedTab) {
                Tab("事项", systemImage: "square.stack.3d.up", value: AppTab.workbench) {
                    WorkbenchView()
                }
                Tab(value: AppTab.sunny) {
                    SunnyChatView()
                } label: {
                    Label {
                        Text("Sunny")
                    } icon: {
                        Image(uiImage: sunnyIconFrame == 0 ? SunnyTabIcon.tabBarImage : SunnyTabIcon.selectionFrames[sunnyIconFrame])
                            .renderingMode(.template)
                    }
                }
                Tab("用量", systemImage: "chart.bar.xaxis", value: AppTab.usage) {
                    TokenUsageTabView()
                }
                Tab("空间", systemImage: "folder", value: AppTab.workspace) {
                    WorkspaceHubView()
                }
                Tab("桌面", systemImage: "macwindow", value: AppTab.desktop) {
                    RemoteDesktopView()
                }
            }
            .tint(Theme.Palette.primary)
            .onChange(of: store.selectedTab) { _, newTab in
                SunnyHaptics.crystallineTick()
                guard newTab == .sunny else { return }
                guard !reduceMotion, !store.isUIAuditFixtureMode else { return }
                sunnyIconTask?.cancel()
                sunnyIconTask = Task { @MainActor in
                    for frame in 1..<SunnyTabIcon.selectionFrames.count {
                        sunnyIconFrame = frame
                        try? await Task.sleep(for: .milliseconds(24))
                        if Task.isCancelled { break }
                    }
                    sunnyIconFrame = 0
                }
            }

            if let toast = store.toastMessage {
                Text(toast)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(
                        Capsule()
                            .fill(Theme.Personal.glass)
                            .overlay(Capsule().stroke(Theme.Personal.glassEdge, lineWidth: 0.5))
                            .shadow(color: Color.black.opacity(0.14), radius: 10, y: 4)
                    )
                    .padding(.horizontal, 16)
                    .padding(.bottom, 76)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .sheet(isPresented: $app.showPairingSheet) {
            OrbitalPairingView(presentationMode: .modalSheet)
                .environment(store)
        }
        .sheet(isPresented: $app.showSettingsSheet) {
            SettingsView()
                .environment(store)
        }
        .sheet(isPresented: $app.showModelPickerSheet) {
            ModelPickerSheet()
                .environment(store)
        }
        .sheet(isPresented: $app.showUsageSheet) {
            UsageSummarySheet()
                .environment(store)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $app.showStewardStatusCard) {
            StewardStatusWaveCard(
                onClose: { store.showStewardStatusCard = false },
                onOpenUsage: {
                    store.showStewardStatusCard = false
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(220))
                        store.showUsageSheet = true
                    }
                }
            )
            .environment(store)
            .presentationDetents([.height(308)])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
            .presentationBackground(Theme.Personal.glass)
        }
        .quickLookPreview($app.quickLookPreviewURL)
    }
}
