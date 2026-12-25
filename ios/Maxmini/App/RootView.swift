import SwiftUI

struct RootView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        @Bindable var app = store

        ZStack(alignment: .bottomTrailing) {
            TabView(selection: $app.selectedTab) {
                Tab("My items", systemImage: "square.stack.3d.up.fill", value: AppTab.workbench) {
                    WorkbenchView()
                }
                Tab("Sunny", systemImage: "sparkles", value: AppTab.sunny) {
                    SunnyChatView()
                }
                Tab("Workspace", systemImage: "folder.badge.gearshape", value: AppTab.workspace) {
                    WorkspaceHubView()
                }
                Tab("Desktop", systemImage: "macwindow.on.rectangle", value: AppTab.desktop) {
                    RemoteDesktopView()
                }
            }
            .tabBarMinimizeBehavior(.onScrollDown)
            .tint(MaxminiPalette.iceBlue)

            if case .upgradeRequired(let minProto, let hostVer) = store.compatibilityStatus {
                VStack {
                    HStack(spacing: 10) {
                        Image(systemName: "arrow.down.app.fill")
                            .foregroundStyle(MaxminiPalette.awaitingCoral)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Host v\(hostVer) requires protocol v\(minProto)")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(MaxminiPalette.primaryText)
                            Text("Please update Maxmini .ipa in SideStore to unlock breaking changes.")
                                .font(.caption2)
                                .foregroundStyle(MaxminiPalette.secondaryText)
                        }
                        Spacer()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .maxminiFloatingGlass(cornerRadius: 16, tint: MaxminiPalette.awaitingCoral)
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
                utilityModelSummary: "\(store.utilityConfig.provider)/\(store.utilityConfig.model) (\(store.utilityConfig.effectiveMode ?? "local-fallback"))",
                workingState: store.workingState,
                wechatFallbackReady: store.fallbackChannels.contains(where: { $0.localizedCaseInsensitiveContains("wechat") }),
                onClose: { store.showStewardStatusCard = false }
            )
            .padding(20)
            .presentationDetents([.medium, .large])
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
        .sheet(item: $app.activeApprovalSheet) { req in
            ApprovalWaveCard(request: req) { decision in
                Task { await store.decidePermission(req, decision: decision) }
            }
            .padding(20)
            .presentationDetents([.medium])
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
