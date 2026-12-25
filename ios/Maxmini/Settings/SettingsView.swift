import SwiftUI

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        PersonaAvatarView(size: 52, activity: store.personaActivity)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Maxmini · Sunny")
                                .font(.headline)
                            Text(store.routeKind.label)
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.iceBlue)
                            Text("iOS 26.0+ SideStore 1-App-ID Edition")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Models & Intelligence") {
                    NavigationLink {
                        UtilityModelSettingsView()
                            .environment(store)
                    } label: {
                        LabeledContent("Utility Model") {
                            Text(store.utilityConfig.model)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section("Connection & Fallback Channels") {
                    Button {
                        dismiss()
                        store.showPairingSheet = true
                    } label: {
                        Label("Pair Computer (QR / maxmini://connect)", systemImage: "qrcode.viewfinder")
                    }

                    NavigationLink {
                        ChannelStatusView()
                            .environment(store)
                    } label: {
                        LabeledContent("Dual-Relay & WeChat Fallback") {
                            Text(store.routeKind == .disconnected ? "Standby" : "Online")
                                .font(.caption)
                                .foregroundStyle(store.routeKind == .disconnected ? MaxminiPalette.awaitingGold : MaxminiPalette.listeningGreen)
                        }
                    }
                }

                Section("About & Compliance") {
                    NavigationLink("Open Source Notices") {
                        OpenSourceNoticesView()
                    }
                    LabeledContent("Bundle Identifier", value: "app.maxmini")
                    LabeledContent("Entitlements", value: "Empty (SideStore Free ID)")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}

struct ChannelStatusView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        List {
            Section("Primary Direct Native Channels (HedgedDial)") {
                LabeledContent("LAN Direct") {
                    Text(store.routeKind == .lanDirect ? "Active" : store.lanHostInput)
                        .font(.caption.monospaced())
                        .foregroundStyle(store.routeKind == .lanDirect ? MaxminiPalette.listeningGreen : .secondary)
                }
                LabeledContent("Primary VPS Relay") {
                    Text(store.pairingLink?.primaryRelayOrigin ?? "Not paired")
                        .font(.caption2.monospaced())
                        .foregroundStyle(store.routeKind == .primaryVPSRelay ? MaxminiPalette.listeningGreen : .secondary)
                }
                LabeledContent("Backup Workers Relay") {
                    Text(store.pairingLink?.backupRelayOrigin ?? "Not configured")
                        .font(.caption2.monospaced())
                        .foregroundStyle(store.routeKind == .backupWorkersRelay ? MaxminiPalette.listeningGreen : .secondary)
                }
            }

            Section {
                HStack(spacing: 10) {
                    Image(systemName: "message.badge.waveform.fill")
                        .foregroundStyle(MaxminiPalette.listeningGreen)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("WeChat Parallel Fallback")
                            .font(.subheadline.weight(.semibold))
                        Text("Remains available as a parallel backup channel to operate Sunny whenever both LAN and cloud relays are unreachable, with per-channel dedup and FIFO ordering.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                LabeledContent("Registered Fallback Outlets") {
                    Text(store.fallbackChannels.isEmpty ? "wechat_fallback" : store.fallbackChannels.joined(separator: ", "))
                        .font(.caption.monospaced())
                }
            } header: {
                Text("Parallel Backup Channel")
            }
        }
        .navigationTitle("Channels & Relays")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct OpenSourceNoticesView: View {
    var body: some View {
        List {
            Section("MiniMax-AI/minimax-code (v0.8.5)") {
                Text("License: MIT License (Harness, Bunny Coordinator, local-runtime-v2) & Apache-2.0 (sandbox-runtime).")
                    .font(.caption)
            }
            Section("yetone/alma & yetone/alma-relay") {
                Text("License: MIT License. Clean-room adapted iOS client architecture, StreamPacer/ProseFlow, PromptOptimizer, Utility Model mapping, and zero-knowledge relay design. Original branding, anime assets, and non-MIT optional dependencies are strictly excluded.")
                    .font(.caption)
            }
            Section("Jakubantalik/Libraries.dev — ThinkingOrbsKit") {
                Text("License: MIT License (Copyright © 2026 Jakub Antalik). Nine-state dot-matrix Canvas thinking orb animations.")
                    .font(.caption)
            }
            Section("Jakubantalik/Libraries.dev — DistortionWavesKit") {
                Text("License: MIT License (Copyright © 2026 Jakub Antalik). Metal refraction distortion wave card transitions.")
                    .font(.caption)
            }
            Section("Clean-Room & Zero Copyleft Policy") {
                Text("Maxmini contains zero proprietary non-commercial code and zero AGPL/EPL dependencies. All frame-epoch geometry guards (epochId) and InputAckLane protocols are independently authored.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Open Source Notices")
        .navigationBarTitleDisplayMode(.inline)
    }
}
