import SwiftUI

/// Minimalist Alma graphite quick model switcher for iOS (ZERO manual API Key / BaseURL forms).
struct ModelPickerSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var role: ModelRole? = nil
    @State private var failure: String?
    @State private var searchText = ""
    @State private var isSyncing = false

    private var activeRef: String {
        if let role { return store.modelCatalog?.roleBindings.ref(for: role) ?? "" }
        return store.activeModelRef
    }

    private var filteredModels: [ModelCatalogEntryDTO] {
        let list = store.modelCatalog?.models.filter(\.enabled) ?? []
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return list }
        return list.filter {
            $0.ref.lowercased().contains(q)
                || $0.displayName.lowercased().contains(q)
                || $0.providerName.lowercased().contains(q)
        }
    }

    private var groupModels: [ModelCatalogEntryDTO] {
        filteredModels.filter(\.isGroup)
    }

    private var providerGrouped: [(provider: String, items: [ModelCatalogEntryDTO])] {
        let normals = filteredModels.filter { !$0.isGroup }
        var order: [String] = []
        var map: [String: [ModelCatalogEntryDTO]] = [:]
        for m in normals {
            if map[m.providerName] == nil {
                order.append(m.providerName)
                map[m.providerName] = []
            }
            map[m.providerName]?.append(m)
        }
        return order.map { ($0, map[$0] ?? []) }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.Text.secondary)
                    TextField("搜索已启用模型或路由组…", text: $searchText)
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.primary)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    if !searchText.isEmpty {
                        Button { searchText = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .strokeBorder(Theme.Personal.hairline, lineWidth: 0.5)
                )
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 10)

                if let failure { Text(failure).font(.footnote).foregroundStyle(Theme.Status.failed) }
                List {
                    if !groupModels.isEmpty {
                        Section {
                            ForEach(groupModels) { item in modelRow(item) }
                        } header: {
                            Text("智能路由组")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.Text.secondary)
                                .textCase(nil)
                        }
                        .listRowBackground(Theme.Surface.cell)
                    }

                    ForEach(providerGrouped, id: \.provider) { grp in
                        Section {
                            ForEach(grp.items) { item in modelRow(item) }
                        } header: {
                            Text(grp.provider)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.Text.secondary)
                                .textCase(nil)
                        }
                        .listRowBackground(Theme.Surface.cell)
                    }

                    if groupModels.isEmpty && providerGrouped.isEmpty {
                        ContentUnavailableView(
                            "暂无可选模型",
                            systemImage: "cpu",
                            description: Text("轻点下方同步宿主机本机 Magpie 网关与已启用渠道。")
                        )
                        .listRowBackground(Color.clear)
                    }
                }
                .disabled(isSyncing || store.isSwitchingModel || store.isSending || store.routeKind == .disconnected)
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)

                HStack {
                    Button {
                        SunnyHaptics.crystallineTick()
                        isSyncing = true
                        Task {
                            defer { isSyncing = false }
                            await store.syncModelCatalog()
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if isSyncing {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "arrow.triangle.2.circlepath")
                                    .font(.system(size: 12, weight: .medium))
                            }
                            Text(isSyncing ? "正在同步宿主机目录…" : "同步宿主机模型目录")
                                .font(.footnote.weight(.medium))
                        }
                        .foregroundStyle(Theme.Text.primary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(Theme.Personal.hairline, lineWidth: 0.5)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(isSyncing || store.isSwitchingModel || store.routeKind == .disconnected)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
            .background(Theme.Surface.grouped.ignoresSafeArea())
            .navigationTitle(role?.label ?? "切换当前对话模型")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") { dismiss() }
                        .foregroundStyle(Theme.Text.primary)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func modelRow(_ item: ModelCatalogEntryDTO) -> some View {
        let isSelected = (item.ref == activeRef || item.modelId == activeRef)
        return Button {
            SunnyHaptics.crystallineTick()
            failure = nil
            Task {
                if await store.selectChatModel(item, role: role) { dismiss() }
                else { failure = store.toastMessage ?? "切换未确认，请刷新模型目录" }
            }
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(item.displayName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                        if item.isGroup {
                            Text("路由组")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(Theme.Status.waiting)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(Theme.Status.waiting.opacity(0.14), in: Capsule())
                        }
                    }
                    Text(capabilitySummary(item))
                        .font(.caption2)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                if let pct = item.quotaRemainingPercent {
                    VStack(alignment: .trailing, spacing: 3) {
                        Text(String(format: "%.0f%%", pct))
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(quotaColor(pct))
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule().fill(Theme.Personal.well)
                                Capsule()
                                    .fill(quotaColor(pct))
                                    .frame(width: max(2, geo.size.width * CGFloat(min(100, max(0, pct)) / 100.0)))
                            }
                        }
                        .frame(width: 40, height: 4)
                    }
                }
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(Theme.Status.done)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func capabilitySummary(_ item: ModelCatalogEntryDTO) -> String {
        var parts: [String] = []
        if item.contextWindow >= 1_000_000 {
            parts.append("\(item.contextWindow / 1_000_000)M")
        } else if item.contextWindow >= 1000 {
            parts.append("\(item.contextWindow / 1000)K")
        }
        if item.modalities.contains("image") { parts.append("视觉") }
        if item.reasoning { parts.append("自动思考") }
        return parts.joined(separator: " · ")
    }

    private func quotaColor(_ pct: Double) -> Color {
        if pct > 25 { return Theme.Status.done }
        if pct >= 10 { return Theme.Status.waiting }
        return Theme.Status.failed
    }
}
