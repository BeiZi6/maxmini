import SwiftUI

/// Settings modeled directly on Alma's `SettingsView.swift` & `SettingsGrid.swift` (MIT):
/// `Theme.Surface.grouped` canvas, `Theme.Surface.cell` rows, quiet graphite accent & muted status dots.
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
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.2.6"
    }

    private func sectionEyebrow(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(Theme.Text.secondary)
            .textCase(nil)
    }

    private var enabledUtilityFeatureCount: Int {
        let f = store.utilityConfig.features
        return [f.autoTitle, f.promptOptimize, f.promptGenerate, f.quickSuggestions,
                f.sessionSummary, f.dictationPolish, f.liveTranslate, f.toolGroupSummary,
                f.gitCommitAndSlug, f.memoryAndSkillExtract].filter { $0 }.count
    }

    var body: some View {
        @Bindable var app = store

        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        PersonaAvatarView(size: 50, activity: store.personaActivity)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Sunny")
                                .font(.headline)
                                .foregroundStyle(Theme.Text.primary)
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(store.routeKind == .disconnected ? Theme.Status.waiting : Theme.Status.done)
                                    .frame(width: 6.5, height: 6.5)
                                Text(store.routeKind.label)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Palette.foreground2)
                            }
                            Text("iOS 26.0+ · SideStore 1-App-ID")
                                .font(.caption2)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .padding(.vertical, 3)
                }
                .listRowBackground(Theme.Surface.cell)

                Section {
                    Picker("Appearance", selection: $app.appearanceMode) {
                        ForEach(AppAppearanceMode.allCases, id: \.self) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("settings.picker.appearance")

                    Toggle(isOn: $app.marqueeOnSunnyThinking) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Sunny 思考与流式输出跑马灯")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                            Text("仅在 Sunny 思考、流式生成或 AI 改写提示词时柔和亮起")
                                .font(.caption2)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .tint(Theme.Status.done)
                    .accessibilityIdentifier("settings.toggle.marqueeSunnyThinking")

                    Toggle(isOn: $app.marqueeOnVoiceListening) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("语音聆听跑马灯")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                            Text("仅在麦克风听写录音瞬间亮起，关闭后仅保留麦克风态")
                                .font(.caption2)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .tint(Theme.Status.done)
                    .accessibilityIdentifier("settings.toggle.marqueeVoiceListening")
                } header: {
                    sectionEyebrow("外观与动效 · Appearance & Motion")
                } footer: {
                    Text("静止与浏览页面时跑马灯始终彻底隐藏（零常驻光效、零着色器耗电），活跃瞬间结束后立即平滑淡出。")
                }
                .listRowBackground(Theme.Surface.cell)

                Section {
                    NavigationLink {
                        UtilityModelSettingsView()
                            .environment(store)
                    } label: {
                        LabeledContent("Utility Model (\(enabledUtilityFeatureCount)/10)") {
                            Text(store.utilityConfig.model)
                                .font(.footnote.monospaced())
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings.nav.utilityModel")

                    LabeledContent("Active Mode") {
                        Text(store.utilityConfig.effectiveMode ?? "local-fallback")
                            .font(.footnote.monospaced())
                            .foregroundStyle(Theme.Text.secondary)
                    }
                } header: {
                    sectionEyebrow("模型与智能 · Models & Intelligence")
                }
                .listRowBackground(Theme.Surface.cell)

                Section {
                    NavigationLink {
                        DynamicCapabilitiesView()
                            .environment(store)
                    } label: {
                        LabeledContent("Dynamic Host Modules") {
                            Text("\(store.dynamicModules.count) modules · v\(store.hostVersion)")
                                .font(.footnote)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings.nav.dynamicModules")

                    LabeledContent("Release Tracks") {
                        Text("\(store.releaseTracks.hostTrack) / \(store.releaseTracks.iosTrack)")
                            .font(.caption.monospaced())
                            .foregroundStyle(Theme.Text.secondary)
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
                } header: {
                    sectionEyebrow("宿主机与热更新 · Host & Updates")
                }
                .listRowBackground(Theme.Surface.cell)

                Section {
                    Button {
                        dismiss()
                        store.showPairingSheet = true
                    } label: {
                        Label("Pair Host (LAN Orbs / QR / 6-Digit Code)", systemImage: "qrcode.viewfinder")
                            .foregroundStyle(Theme.Text.primary)
                    }

                    NavigationLink {
                        ChannelStatusView()
                            .environment(store)
                    } label: {
                        LabeledContent("Dual-Relay & WeChat Fallback") {
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(Theme.Status.done)
                                    .frame(width: 6, height: 6)
                                Text(store.routeKind == .disconnected ? "WeChat Standby" : "Dual-Path")
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                        }
                    }
                } header: {
                    sectionEyebrow("连接与备用通道 · Connection & Fallback")
                }
                .listRowBackground(Theme.Surface.cell)

                Section {
                    NavigationLink("Open Source Notices & Licenses") {
                        OpenSourceNoticesView()
                    }
                } header: {
                    sectionEyebrow("开源许可 · Legal & Open Source")
                }
                .listRowBackground(Theme.Surface.cell)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.grouped)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.Text.primary)
                        .accessibilityIdentifier("settings.done")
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
                        .foregroundStyle(store.routeKind == .lanDirect ? Theme.Status.done : Theme.Text.secondary)
                }
                LabeledContent("Primary VPS Relay") {
                    Text(store.pairingLink?.primaryRelayOrigin ?? "Not paired")
                        .font(.caption2.monospaced())
                        .foregroundStyle(store.routeKind == .primaryVPSRelay ? Theme.Status.done : Theme.Text.secondary)
                }
                LabeledContent("Backup Workers Relay") {
                    Text(store.pairingLink?.backupRelayOrigin ?? "Not configured")
                        .font(.caption2.monospaced())
                        .foregroundStyle(store.routeKind == .backupWorkersRelay ? Theme.Status.done : Theme.Text.secondary)
                }
            }
            .listRowBackground(Theme.Surface.cell)

            Section("Parallel Backup Channel") {
                HStack(spacing: 10) {
                    Image(systemName: "message")
                        .foregroundStyle(Theme.Status.done)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("WeChat Parallel Fallback")
                            .font(.subheadline.weight(.semibold))
                        Text("Remains available as a parallel backup channel to operate Sunny whenever both LAN and cloud relays are unreachable.")
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                }
                LabeledContent("Registered Fallback Outlets") {
                    Text(store.fallbackChannels.isEmpty ? "wechat_fallback" : store.fallbackChannels.joined(separator: ", "))
                        .font(.caption.monospaced())
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            .listRowBackground(Theme.Surface.cell)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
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
            .listRowBackground(Theme.Surface.cell)
            Section("yetone/alma & yetone/alma-relay") {
                Text("License: MIT License (Copyright © 2025-2026 yetone). iOS native monochrome design system (Theme.swift, PersonalGlass, AgentComposerCard, ApprovalCard, StreamPacer/ProseFlow, Utility Model suite) and zero-knowledge relay design. Original branding and mascot assets are excluded.")
                    .font(.caption)
            }
            .listRowBackground(Theme.Surface.cell)
            Section("Jakubantalik/Libraries.dev — ThinkingOrbsKit & DistortionWavesKit") {
                Text("License: MIT License (Copyright © 2026 Jakub Antalik). Dot-matrix Canvas thinking orbs and Metal refraction wave card transitions.")
                    .font(.caption)
            }
            .listRowBackground(Theme.Surface.cell)
            Section("github.com/egoist/mygo (v0.7.4)") {
                Text("License: MIT License. Pure-Go zero-CGO Direct3D 11 native GPU desktop UI framework powering Sunny Desktop with zero WebView2 processes.")
                    .font(.caption)
            }
            .listRowBackground(Theme.Surface.cell)
            Section("Clean-Room & Zero Copyleft Policy") {
                Text("Sunny contains zero proprietary non-commercial code and zero AGPL/EPL dependencies. All frame-epoch geometry guards (epochId) and InputAckLane protocols are independently authored.")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
            }
            .listRowBackground(Theme.Surface.cell)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .navigationTitle("Open Source Notices")
        .navigationBarTitleDisplayMode(.inline)
    }
}
