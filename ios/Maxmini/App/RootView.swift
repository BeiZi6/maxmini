import SwiftUI

struct RootView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        @Bindable var app = store

        ZStack(alignment: .bottomTrailing) {
            TabView(selection: $app.selectedTab) {
                Tab("My items", systemImage: "square.stack.3d.up", value: AppTab.workbench) {
                    WorkbenchView()
                }
                Tab(value: AppTab.sunny) {
                    SunnyChatView()
                } label: {
                    Label {
                        Text("Sunny")
                    } icon: {
                        Image(uiImage: SunnyTabIcon.tabBarImage)
                            .renderingMode(.template)
                    }
                }
                Tab("Workspace", systemImage: "folder", value: AppTab.workspace) {
                    WorkspaceHubView()
                }
                Tab("Desktop", systemImage: "macwindow", value: AppTab.desktop) {
                    RemoteDesktopView()
                }
            }
            .tint(Theme.Palette.primary)

            if case .upgradeRequired(let minProto, let hostVer) = store.compatibilityStatus {
                VStack {
                    HStack(spacing: 10) {
                        Image(systemName: "arrow.down.app")
                            .foregroundStyle(Theme.Status.waiting)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Host v\(hostVer) requires protocol v\(minProto)")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                            Text("Update Maxmini in SideStore to unlock breaking changes.")
                                .font(.caption2)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        Spacer()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .maxminiFloatingGlass(cornerRadius: 16)
                    .padding(.horizontal, 14)
                    .padding(.top, 56)
                    Spacer()
                }
                .allowsHitTesting(false)
            }

            if store.showScreenPIP && store.selectedTab != .desktop {
                ScreenPIPCard(
                    status: store.screenStatus,
                    frame: store.screenController.currentFrame,
                    curtainActive: store.screenController.curtainActive,
                    onExpand: {
                        store.showScreenPIP = false
                        store.selectedTab = .desktop
                    },
                    onDismiss: {
                        store.showScreenPIP = false
                    }
                )
                .padding(.trailing, 16)
                .padding(.bottom, 86)
                .transition(.scale(scale: 0.9).combined(with: .opacity))
            }
        }
        .sheet(isPresented: $app.showStewardStatusCard) {
            StewardStatusWaveCard(
                connectionLabel: store.routeKind.label,
                activeModels: store.activeModels,
                utilityModelSummary: "\(store.utilityConfig.provider)/\(store.utilityConfig.model)",
                workingState: store.workingState,
                wechatFallbackReady: store.fallbackChannels.contains(where: { $0.localizedCaseInsensitiveContains("wechat") }),
                onClose: { store.showStewardStatusCard = false }
            )
            .padding(20)
            .presentationDetents([.medium])
            .presentationBackground(.clear)
        }
        .sheet(isPresented: $app.showSettingsSheet) {
            SettingsView()
                .environment(store)
        }
        .sheet(isPresented: $app.showPairingSheet) {
            PairingView()
                .environment(store)
        }
        .sheet(item: $app.activeApprovalSheet) {
            req in
            VStack {
                Spacer(minLength: 0)
                ApprovalWaveCard(request: req) { decision in
                    Task { await store.decidePermission(req, decision: decision) }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 20)
            }
            .presentationDetents([.fraction(0.42), .medium])
            .presentationBackground(.clear)
        }
        .sheet(item: $app.activeQuestionnaireSheet) { q in
            QuestionnaireWaveSheet(questionnaire: q) { answers in
                Task { await store.submitQuestionnaire(q, answers: answers) }
                store.activeQuestionnaireSheet = nil
            }
            .presentationDetents([.medium, .large])
        }
    }
}
