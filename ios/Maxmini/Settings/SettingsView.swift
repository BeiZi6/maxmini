import SwiftUI

/// Sunny V3 Ultra-Minimalist Chinese SettingsView (3 concise groups, pure Chinese, host-managed models).
struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    @State private var sideStoreStatus: String = ""
    @State private var checkingSideStore: Bool = false
    @State private var confirmUnpair: Bool = false
    @State private var choosingRole: ModelRole?

    private static let sideStoreSourceURLString =
        "https://raw.githubusercontent.com/BeiZi6/maxmini/main/sidestore/sidestore-source.json"

    private var currentIOSVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.3.0"
    }

    private var hostConnectionBadge: String {
        if store.routeKind == .disconnected {
            return "未连接宿主机"
        }
        let name = store.hostDisplayName.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? store.routeKind.label : "\(store.routeKind.label) · \(name)"
    }

    private var magpieBadge: String {
        guard let mag = store.magpieStatus else {
            return store.routeKind == .disconnected ? "未连接" : "未探测"
        }
        if mag.online {
            if let ep = mag.endpoint, let port = URL(string: ep)?.port {
                return "已自动接入 (\(port))"
            }
            return "已自动接入"
        }
        return mag.detected ? "未启动" : "未检测到"
    }

    private var usageBadge: String {
        guard let u = store.usageSummary else { return "查看" }
        if let pool = u.quotaPools.first {
            return String(format: "剩余 %.0f%% · 今日 %@", pool.remainingPercent, UsageFormatters.compactTokens(u.windows.today.totalTokens))
        }
        return "今日 \(UsageFormatters.compactTokens(u.windows.today.totalTokens))"
    }

    var body: some View {
        @Bindable var app = store

        NavigationStack {
            List {
                // Group 1: Clean Sunny Connection Card
                Section {
                    HStack(spacing: 14) {
                        PersonaAvatarView(size: 50, activity: store.personaActivity)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Sunny")
                                .font(.headline)
                                .foregroundStyle(Theme.Text.primary)
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(store.routeKind == .disconnected ? Theme.Status.waiting : Theme.Status.done)
                                    .frame(width: 6.5, height: 6.5)
                                Text(hostConnectionBadge)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Palette.foreground2)
                                    .lineLimit(1)
                            }
                        }
                    }
                    .padding(.vertical, 3)
                }
                .listRowBackground(Theme.Surface.cell)

                // Group 2: Appearance & Motion (Zero subtitles, zero section footer)
                Section {
                    Picker("外观", selection: $app.appearanceMode) {
                        ForEach(AppAppearanceMode.allCases, id: \.self) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: store.appearanceMode) { _, _ in SunnyHaptics.crystallineTick() }
                    .accessibilityIdentifier("settings.picker.appearance")

                    Toggle("思考与输出跑马灯", isOn: $app.marqueeOnSunnyThinking)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .tint(Theme.Status.done)
                        .onChange(of: store.marqueeOnSunnyThinking) { _, on in SunnyHaptics.switchToggle(isOn: on) }
                        .accessibilityIdentifier("settings.toggle.marqueeSunnyThinking")

                    Toggle("语音聆听跑马灯", isOn: $app.marqueeOnVoiceListening)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .tint(Theme.Status.done)
                        .onChange(of: store.marqueeOnVoiceListening) { _, on in SunnyHaptics.switchToggle(isOn: on) }
                        .accessibilityIdentifier("settings.toggle.marqueeVoiceListening")
                } header: {
                    sectionEyebrow("外观与动效")
                }
                .listRowBackground(Theme.Surface.cell)

                // Group 3: Host & Connection
                Section {
                    Button {
                        SunnyHaptics.crystallineTick()
                        dismiss()
                        Task { @MainActor in
                            try? await Task.sleep(for: .milliseconds(200))
                            store.showPairingSheet = true
                        }
                    } label: {
                        HStack {
                            Label("配对与连接管理", systemImage: "sparkles")
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Text(store.hostDisplayName.isEmpty ? "未配对" : "\(store.hostDisplayName) · \(store.routeKind == .disconnected ? "离线" : "已连接")")
                                .font(.footnote)
                                .foregroundStyle(Theme.Text.secondary)
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings.row.pairing")

                    ForEach(ModelRole.allCases) { role in
                        let ref = store.modelCatalog?.roleBindings.ref(for: role) ?? ""
                        let name = store.modelCatalog?.models.first(where: { $0.ref == ref })?.displayName ?? ref
                        Button {
                            SunnyHaptics.crystallineTick()
                            choosingRole = role
                        } label: {
                            HStack {
                                Label(role.label, systemImage: "cpu").foregroundStyle(Theme.Text.primary)
                                Spacer()
                                Text(name.isEmpty ? "未配置" : name).font(.footnote).foregroundStyle(Theme.Text.secondary).lineLimit(1)
                                Image(systemName: "chevron.right").font(.caption2).foregroundStyle(Theme.Text.tertiary)
                            }
                        }
                        .accessibilityIdentifier("settings.row.\(role.rawValue)Model")
                    }
                    .sheet(item: $choosingRole) { role in ModelPickerSheet(role: role).environment(store) }

                    NavigationLink {
                        SunnyGoalView().environment(store)
                    } label: {
                        Label("会话目标", systemImage: "scope").foregroundStyle(Theme.Text.primary)
                    }
                    .accessibilityIdentifier("settings.row.goal")

                    NavigationLink {
                        SunnyControlsView().environment(store)
                    } label: {
                        Label("会话控制", systemImage: "slider.horizontal.3").foregroundStyle(Theme.Text.primary)
                    }
                    .accessibilityIdentifier("settings.row.controls")

                    NavigationLink {
                        SunnyMemoryView().environment(store)
                    } label: {
                        Label("长期记忆", systemImage: "brain").foregroundStyle(Theme.Text.primary)
                    }
                    .accessibilityIdentifier("settings.row.memory")

                    NavigationLink {
                        ChannelStatusView()
                            .environment(store)
                    } label: {
                        HStack {
                            Label("连接通道状态", systemImage: "network")
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Text(store.routeKind.label)
                                .font(.footnote)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }

                    HStack {
                        Label("本机 Magpie 路由", systemImage: "cpu")
                            .foregroundStyle(Theme.Text.primary)
                        Spacer()
                        Text(magpieBadge)
                            .font(.footnote)
                            .foregroundStyle(store.magpieStatus?.online == true ? Theme.Status.done : Theme.Text.secondary)
                        Button {
                            SunnyHaptics.crystallineTick()
                            Task { await store.probeMagpie() }
                        } label: {
                            if store.isProbingMagpie {
                                ProgressView().controlSize(.mini)
                            } else {
                                Text("重新探测")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(Theme.Text.primary)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(Theme.Palette.secondary, in: Capsule())
                            }
                        }
                        .buttonStyle(.plain)
                        .disabled(store.isProbingMagpie || store.routeKind == .disconnected)
                        .accessibilityIdentifier("settings.button.probeMagpie")
                    }

                    Button {
                        SunnyHaptics.crystallineTick()
                        store.showUsageSheet = true
                    } label: {
                        HStack {
                            Label("额度与用量", systemImage: "chart.bar.xaxis")
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Text(usageBadge)
                                .font(.footnote)
                                .monospacedDigit()
                                .foregroundStyle(Theme.Text.secondary)
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings.row.usage")

                    Button {
                        store.copyAgentSetupPrompt()
                    } label: {
                        HStack {
                            Label("交给电脑 Agent 自动配置", systemImage: "doc.on.doc")
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Text("复制指令")
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings.row.agentAutoConfig")

                    Toggle("远程桌面与高危审批面容锁", isOn: $app.faceIDGuardEnabled)
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.primary)
                        .tint(Theme.Status.done)
                        .onChange(of: store.faceIDGuardEnabled) { _, on in SunnyHaptics.switchToggle(isOn: on) }
                        .accessibilityIdentifier("settings.toggle.faceID")

                    Button {
                        SunnyHaptics.crystallineTick()
                        Task { await checkSideStoreUpdate() }
                    } label: {
                        HStack {
                            Label("检查应用更新", systemImage: "arrow.triangle.2.circlepath")
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            if checkingSideStore {
                                ProgressView().controlSize(.mini)
                            } else if !sideStoreStatus.isEmpty {
                                Text(sideStoreStatus)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                        }
                    }
                    .accessibilityIdentifier("settings.row.checkUpdate")

                    if store.hasPairedHost {
                        Button(role: .destructive) {
                            confirmUnpair = true
                        } label: {
                            Label("解除当前宿主机配对", systemImage: "link.badge.minus")
                        }
                        .accessibilityIdentifier("settings.row.unpair")
                    }
                } header: {
                    sectionEyebrow("宿主机与连接")
                }
                .listRowBackground(Theme.Surface.cell)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.grouped)
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") {
                        SunnyHaptics.crystallineTick()
                        dismiss()
                    }
                    .fontWeight(.medium)
                    .accessibilityIdentifier("settings.done")
                }
            }
            .confirmationDialog("确定解除当前宿主机配对？", isPresented: $confirmUnpair, titleVisibility: .visible) {
                Button("解除配对", role: .destructive) {
                    SunnyHaptics.gentleWarning()
                    store.unpairCurrentHost()
                }
                Button("取消", role: .cancel) {}
            }
        }
        .accessibilityIdentifier("settings.sheet")
    }

    private func sectionEyebrow(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(Theme.Text.secondary)
            .textCase(nil)
    }

    private func checkSideStoreUpdate() async {
        checkingSideStore = true
        defer { checkingSideStore = false }
        guard let url = URL(string: Self.sideStoreSourceURLString) else { return }
        do {
            let (data, _) = try await URLSession.shared.data(from: url)
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let apps = obj["apps"] as? [[String: Any]],
               let versions = apps.first?["versions"] as? [[String: Any]],
               let latest = versions.first?["version"] as? String {
                if latest != currentIOSVersion {
                    sideStoreStatus = "有新版本 \(latest)"
                    if let sideStoreURL = URL(string: "sidestore://source?url=\(Self.sideStoreSourceURLString)") {
                        openURL(sideStoreURL)
                    }
                } else {
                    sideStoreStatus = "已是最新"
                }
            } else {
                sideStoreStatus = "已是最新"
            }
        } catch {
            sideStoreStatus = "检查失败"
        }
    }
}

/// Minimalist Chinese channel status view (zero verbose English explanations).
struct ChannelStatusView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        List {
            Section {
                statusRow(title: "局域网直连", ready: store.routeKind == .lanDirect, detail: store.lanHostInput.isEmpty ? "未配置" : store.lanHostInput)
                statusRow(title: "云端直通中继", ready: store.routeKind == .primaryVPSRelay || store.routeKind == .backupWorkersRelay, detail: store.pairingLink?.primaryRelayOrigin ?? "未配对")
                statusRow(title: "微信备用通道", ready: store.fallbackChannels.contains("wechat_fallback"), detail: store.fallbackChannels.contains("wechat_fallback") ? "待命" : "未启用")
            }
            .listRowBackground(Theme.Surface.cell)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .navigationTitle("连接通道状态")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func statusRow(title: String, ready: Bool, detail: String) -> some View {
        HStack {
            Circle()
                .fill(ready ? Theme.Status.done : Theme.Text.secondary.opacity(0.45))
                .frame(width: 7, height: 7)
            Text(title)
                .font(.subheadline)
                .foregroundStyle(Theme.Text.primary)
            Spacer()
            Text(detail)
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
        }
    }
}
