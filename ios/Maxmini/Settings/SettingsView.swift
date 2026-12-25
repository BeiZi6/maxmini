import SwiftUI

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var sideStoreCheckStatus: String = ""
    @State private var latestSideStoreVersion: String?
    @State private var latestSideStoreNotes: String?
    @State private var checkingSideStore: Bool = false

    private static let sideStoreSourceURLString =
        "https://raw.githubusercontent.com/BeiZi6/maxmini/main/sidestore/sidestore-source.json"

    private var currentIOSVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.2.5"
    }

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

                Section("AI Agent 一键配置（推荐）") {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("把完整配置指令交给电脑上的 Claude Code / Codex / Cursor / MiniMax Code，全自动完成宿主机安装与自检，无需手动填复杂参数。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack(spacing: 10) {
                            Button {
                                store.copyAgentSetupPrompt()
                                store.showPairingSheet = true
                                dismiss()
                            } label: {
                                Label("复制 Prompt 并进入配对", systemImage: "doc.on.doc.fill")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(MaxminiPalette.iceBlue)

                            Button {
                                dismiss()
                                store.showPairingSheet = true
                            } label: {
                                Text("手动配置")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Host Capabilities & Decoupled Updates") {
                    NavigationLink {
                        DynamicCapabilitiesView()
                            .environment(store)
                    } label: {
                        LabeledContent("Dynamic Host Modules") {
                            Text("\(store.dynamicModules.count) modules · Host v\(store.hostVersion)")
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.iceBlue)
                        }
                    }

                    LabeledContent("Release Tracks") {
                        Text("\(store.releaseTracks.hostTrack) / \(store.releaseTracks.iosTrack)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("SideStore 原生壳检查与一键刷新")
                                    .font(.subheadline.weight(.semibold))
                                Text("当前 iOS 壳 v\(currentIOSVersion) · 日常新能力随宿主机热更新零重装生效")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                        }

                        if !sideStoreCheckStatus.isEmpty {
                            Text(sideStoreCheckStatus)
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.iceBlue)
                        }
                        if let notes = latestSideStoreNotes, !notes.isEmpty {
                            Text(notes)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }

                        HStack(spacing: 10) {
                            Button {
                                Task { await checkSideStoreSourceUpdate() }
                            } label: {
                                Label(checkingSideStore ? "检查中…" : "检查新版", systemImage: "arrow.triangle.2.circlepath")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                            .disabled(checkingSideStore)

                            Button {
                                openSideStoreRefresh()
                            } label: {
                                Label("通过 SideStore 一键更新", systemImage: "arrow.down.app.fill")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(MaxminiPalette.iceBlue)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Connection & Fallback Channels") {
                    Button {
                        dismiss()
                        store.showPairingSheet = true
                    } label: {
                        Label("Orbital Handshake (LAN Orbs / QR / 6-Digit Code)", systemImage: "sparkles.tv")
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

    @MainActor
    private func checkSideStoreSourceUpdate() async {
        guard !checkingSideStore, let url = URL(string: Self.sideStoreSourceURLString) else { return }
        checkingSideStore = true
        sideStoreCheckStatus = "正在检查 sidestore-source.json…"
        defer { checkingSideStore = false }
        do {
            let (data, response) = try await URLSession.shared.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                sideStoreCheckStatus = "检查失败：无法访问 SideStore 源"
                return
            }
            struct SourceVersion: Decodable {
                let version: String
                let localizedDescription: String?
            }
            struct SourceApp: Decodable {
                let versions: [SourceVersion]
            }
            struct SourceDoc: Decodable {
                let apps: [SourceApp]
            }
            let doc = try JSONDecoder().decode(SourceDoc.self, from: data)
            if let latest = doc.apps.first?.versions.first {
                latestSideStoreVersion = latest.version
                latestSideStoreNotes = latest.localizedDescription
                if latest.version.compare(currentIOSVersion, options: .numeric) == .orderedDescending {
                    sideStoreCheckStatus = "发现新版原生壳 v\(latest.version)（点击下方一键跳转 SideStore 刷新）"
                } else {
                    sideStoreCheckStatus = "当前原生壳 v\(currentIOSVersion) 已是最新（源最新 v\(latest.version)）"
                }
            } else {
                sideStoreCheckStatus = "SideStore 源暂无版本记录"
            }
        } catch {
            sideStoreCheckStatus = "检查失败：\(error.localizedDescription)"
        }
    }

    private func openSideStoreRefresh() {
        let encoded = Self.sideStoreSourceURLString.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? Self.sideStoreSourceURLString
        if let sideURL = URL(string: "sidestore://source?url=\(encoded)") {
            openURL(sideURL)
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
            Section("github.com/egoist/mygo (v0.7.4)") {
                Text("License: MIT License. Pure-Go zero-CGO Direct3D 11 native GPU desktop UI framework powering Maxmini.exe with zero WebView2 processes.")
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
