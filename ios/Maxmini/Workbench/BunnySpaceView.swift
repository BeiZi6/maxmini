import SwiftUI
import QuickLook

struct BunnySessionsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var deleting: ChatSessionDTO?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            List {
                Button("新建对话", systemImage: "plus") {
                    busy = true
                    Task {
                        if await store.openSpaceChat(store.activeSpaceId, create: true) { dismiss() }
                        busy = false
                    }
                }
                ForEach(store.sessions) { session in
                    Button {
                        busy = true
                        Task {
                            if await store.switchSession(spaceId: session.spaceId, sessionId: session.id) { dismiss() }
                            busy = false
                        }
                    } label: {
                        HStack {
                            Text(session.title).foregroundStyle(Theme.Text.primary)
                            Spacer()
                            if store.mainSessionId == session.id { Image(systemName: "checkmark") }
                        }
                    }
                    .swipeActions {
                        if !session.isPrimary {
                            Button("删除", role: .destructive) { deleting = session }
                        }
                    }
                }
            }
            .disabled(busy || store.isSending || store.routeKind == .disconnected)
            .task { await store.refreshSessions() }
            .navigationTitle("对话记录")
            .toolbar { Button("完成") { dismiss() } }
            .confirmationDialog("删除这段对话？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { session in
                Button("删除", role: .destructive) { Task { await store.removeSession(session) } }
            }
        }
    }
}

struct BunnyNewSpaceView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var goal = ""
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Form {
                TextField("事项名称", text: $name)
                TextField("目标（可选）", text: $goal, axis: .vertical)
                if let failure { Text(failure).foregroundStyle(Theme.Status.failed) }
            }
            .navigationTitle("新建事项")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("创建") {
                        busy = true
                        Task {
                            defer { busy = false }
                            do {
                                _ = try await store.client.createSpace(name: name, goal: goal)
                                await store.refreshWorkbench()
                                dismiss()
                            } catch { failure = error.localizedDescription }
                        }
                    }
                    .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.routeKind == .disconnected)
                }
            }
        }
    }
}

struct BunnySpaceView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let space: BunnySpace
    @State private var tasks: [AssignmentDTO] = []
    @State private var errorText: String?
    @State private var opening = false

    var body: some View {
        NavigationStack {
            List {
                Button("进入对话", systemImage: "bubble.left") {
                    opening = true
                    Task {
                        if await store.openSpaceChat(space.id) { dismiss() }
                        opening = false
                    }
                }
                .disabled(opening || store.isSending || store.routeKind == .disconnected)
                Section("交付物与证据") {
                    ForEach(store.artifacts.filter { $0.spaceId == space.id }) { file in SunnyArtifactRow(file: file) }
                    Button("刷新交付物") { Task { await store.refreshArtifacts() } }
                }
                NavigationLink("事项简报") { SpaceBriefView(id: space.id) }
                NavigationLink("工作台账（全局）") { WorkingLedgerView() }
                NavigationLink("提醒与运行历史") { ReminderHistoryView(spaceID: space.id) }
                NavigationLink("事项治理") { SpaceGovernanceView(space: space, tasks: tasks) }
                Section("任务") {
                    if let errorText { Text(errorText).foregroundStyle(Theme.Status.failed) }
                    ForEach(tasks) { task in
                        NavigationLink {
                            BunnyTaskView(id: task.id, title: task.title)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(task.title)
                                Text(AssignmentStateKind(rawValue: task.state).label).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            .navigationTitle(space.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("完成") { dismiss() } }
            .task(id: store.workbench.asOfSeq) { await reload() }
            .refreshable { await reload() }
        }
        .onChange(of: store.selectedTab) { _, tab in if tab != .workbench { dismiss() } }
    }

    private func reload() async {
        do {
            let rows = try await store.client.assignments(spaceId: space.id)
            guard !Task.isCancelled else { return }
            tasks = rows.filter { $0.spaceId == space.id }
            errorText = nil
        } catch { if !Task.isCancelled { errorText = error.localizedDescription } }
    }
}

private struct SpaceBriefView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State private var baseline: SpaceContextDocumentDTO?
    @State private var conflict: SpaceContextDocumentDTO?
    @State private var draft = ""
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        Form {
            Section("简报 · \(draft.utf16.count) / 32000") {
                TextEditor(text: $draft).frame(minHeight: 220).disabled(baseline == nil || busy)
                if draft.utf16.count >= 12000 { Text("建议整理简报，保留进展、约定和待定问题。").font(.caption) }
                if let errorText { Text(errorText).foregroundStyle(Theme.Status.failed) }
            }
            if let conflict {
                Section("电脑端已更新 · 请对照后合并") {
                    Text(conflict.content).textSelection(.enabled)
                    Button("已手动合并，保留编辑框内容") { baseline = conflict; self.conflict = nil; errorText = nil }
                    Button("放弃草稿，采用电脑端版本", role: .destructive) { install(conflict) }
                }
            }
            if baseline == nil { Button("重新载入") { Task { await load() } }.disabled(busy) }
        }
        .navigationTitle("事项简报")
        .task { if baseline == nil { await load() } }
        .toolbar {
            Button("保存") { Task { await save() } }
                .disabled(busy || baseline == nil || draft == baseline?.content || conflict != nil || draft.utf16.count > 32000 || store.routeKind == .disconnected)
        }
    }

    private func install(_ doc: SpaceContextDocumentDTO) {
        baseline = doc
        draft = doc.content
        conflict = nil
        errorText = nil
    }

    private func load() async {
        busy = true
        defer { busy = false }
        do { install(try await store.client.fetchSpaceContext(spaceId: id)) }
        catch { errorText = error.localizedDescription }
    }

    private func save() async {
        guard let baseline, !busy, conflict == nil else { return }
        busy = true
        defer { busy = false }
        do {
            install(try await store.client.updateSpaceContext(spaceId: id, content: draft, expectedRevision: baseline.revision))
            await store.refreshWorkbench()
        } catch MaxminiClientError.invalidResponse(409, _) {
            errorText = "版本冲突，已保留草稿。"
            do { conflict = try await store.client.fetchSpaceContext(spaceId: id) }
            catch { errorText = "无法读取最新版本。草稿已保留，请重试保存。" }
        } catch { errorText = error.localizedDescription }
    }
}

struct ArchivedSpacesView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var archived: [BunnySpace] = []
    @State private var failure: String?
    @State private var loading = true

    var body: some View {
        NavigationStack {
            List {
                if loading { ProgressView() }
                else if let failure { Text(failure) }
                else if archived.isEmpty { Text("暂无可恢复的事项") }
                ForEach(archived) { space in
                    NavigationLink(space.name) { SpaceGovernanceView(space: space, tasks: []) }
                }
            }
            .task { await reload() }
            .refreshable { await reload() }
            .navigationTitle("已归档事项")
            .toolbar { Button("完成") { dismiss() } }
        }
    }

    private func reload() async {
        loading = true
        defer { loading = false }
        do {
            let all = try await store.client.spaces(includeArchived: true)
            guard !Task.isCancelled else { return }
            archived = all.filter { $0.archivedAtMs != nil && $0.mergedInto == nil }
            failure = nil
        } catch { archived = []; failure = error.localizedDescription }
    }
}

private struct SpaceGovernanceView: View {
    @Environment(AppStore.self) private var store
    let space: BunnySpace
    let tasks: [AssignmentDTO]
    @State private var selection = "archive"
    @State private var target = ""
    @State private var newName = ""
    @State private var summary = ""
    @State private var selectedSessions: Set<String> = []
    @State private var candidates: [BunnySpace] = []
    @State private var preview: GovernanceReceiptDTO?
    @State private var previewInput: GovernanceRequestDTO?
    @State private var confirming = false
    @State private var busy = false
    @State private var completed = false
    @State private var retrying = false
    @State private var status: String?
    @State private var operationID = UUID().uuidString

    private struct PendingChange: Codable {
        let request: GovernanceRequestDTO
        let expectedTarget: String?
    }
    @State private var recovered: PendingChange?
    @State private var receiptOwner: String?
    private var pendingReceiptKey: String? {
        guard let host = store.pairingLink?.hostDeviceId, !host.isEmpty else { return nil }
        return "sunny.governance.v1." + Data(host.utf8).base64EncodedString() + "." + space.id
    }
    private func clearReceipt() {
        if let key = receiptOwner, key == pendingReceiptKey { UserDefaults.standard.removeObject(forKey: key) }
        recovered = nil
    }
    private func retry(_ pending: PendingChange) async {
        guard !busy, let key = receiptOwner, key == pendingReceiptKey, pending.request.sourceSpaceId == space.id, !pending.request.preview else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await store.client.governSpace(pending.request)
            guard key == pendingReceiptKey else { return }
            guard result.operationId == pending.request.operationId, result.sourceSpaceId == space.id,
                  result.preview != true else { throw MaxminiClientError.invalidResponse(409, "回执不匹配") }
            guard result.ok else { clearReceipt(); reset(); status = "事项已变化，请重新预览"; return }
            guard result.targetSpaceId == pending.expectedTarget else { throw MaxminiClientError.invalidResponse(409, "目标事项不匹配") }
            clearReceipt()
            completed = true
            status = "原操作已确认"
            await store.refreshWorkbench()
            await store.refreshSessions()
        } catch { status = "尚未取得原操作回执：\(error.localizedDescription)" }
    }

    private var kind: String { space.archivedAtMs == nil ? selection : "restore" }
    private var needsTarget: Bool { kind == "migrate" || kind == "merge" }
    private var targetName: String { candidates.first { $0.id == target }?.name ?? "" }
    private var input: GovernanceRequestDTO {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        return GovernanceRequestDTO(operationId: operationID, sourceSpaceId: space.id, opKind: kind,
                                    targetSpaceId: needsTarget ? target : nil,
                                    sessionIds: kind == "split" ? selectedSessions.sorted() : nil,
                                    targetName: kind == "split" && !name.isEmpty ? name : nil,
                                    targetSummary: kind == "merge" && !summary.isEmpty ? summary : nil)
    }

    var body: some View {
        Form {
            if let recovered {
                Section("上次操作尚未确认") {
                    Text(["archive":"归档", "restore":"恢复", "split":"拆分", "merge":"合并", "migrate":"迁移"][recovered.request.opKind] ?? "事项变更")
                    if let target = recovered.expectedTarget { Text(candidates.first { $0.id == target }?.name ?? target) }
                    Button("用原操作编号重试") { Task { await retry(recovered) } }.disabled(store.routeKind == .disconnected)
                }
            }
            Section(space.name) {
                if kind == "restore" { Text("恢复已归档事项") }
                else {
                    Picker("操作", selection: $selection) {
                        Text("归档").tag("archive")
                        Text("迁移").tag("migrate")
                        Text("合并").tag("merge")
                        Text("拆分").tag("split")
                    }
                }
                if needsTarget {
                    Picker("目标事项", selection: $target) {
                        Text("请选择").tag("")
                        ForEach(candidates) { Text($0.name).tag($0.id) }
                    }
                }
                if kind == "merge", !target.isEmpty {
                    NavigationLink("查看源简报") { SpaceBriefView(id: space.id) }
                    NavigationLink("查看目标简报") { SpaceBriefView(id: target) }
                    TextField("合并后的目标简报（有冲突时必填）", text: $summary, axis: .vertical)
                }
                if kind == "split" {
                    TextField("新事项名称（可选）", text: $newName)
                    ForEach(tasks) { task in
                        Toggle(task.title, isOn: Binding(
                            get: { selectedSessions.contains(task.sessionId) },
                            set: { selected in
                                if selected { selectedSessions.insert(task.sessionId) }
                                else { selectedSessions.remove(task.sessionId) }
                            }
                        ))
                    }
                    if tasks.isEmpty { Text("没有可拆分的会话") }
                }
            }
            .disabled(retrying || completed || recovered != nil)
            if let preview, let impact = preview.impact {
                Section("电脑端预览") {
                    Text(needsTarget ? "\(space.name) → \(targetName)" : space.name)
                    Text("会话 \(impact.sessionIds.count) · 运行中 \(impact.active.count) · 待办 \(impact.pending.count)")
                    Text("计划 \(impact.schedules.count) · 报告 \(impact.reports.count) · 文件 \(impact.artifacts.count) · 依赖 \(impact.dependencies.count)")
                    ForEach(impact.sessionIds, id: \.self) { id in
                        Text(tasks.first { $0.sessionId == id }?.title ?? id).font(.footnote)
                    }
                    if !completed {
                        Button(retrying ? "重试原操作…" : "确认变更…") { confirming = true }
                            .disabled(store.routeKind == .disconnected)
                    }
                }
            } else if !completed && recovered == nil {
                Button("预览影响") { Task { await run(commit: false) } }
                    .disabled((needsTarget && targetName.isEmpty) || (kind == "split" && selectedSessions.isEmpty)
                              || (kind == "merge" && summary.utf16.count > 32_000) || store.routeKind == .disconnected)
            }
            if let status { Text(status) }
        }
        .disabled(busy)
        .navigationTitle("事项治理")
        .onChange(of: selection) { _, _ in reset() }
        .onChange(of: target) { _, _ in summary = ""; reset() }
        .onChange(of: newName) { _, _ in reset() }
        .onChange(of: summary) { _, _ in reset() }
        .onChange(of: selectedSessions) { _, _ in reset() }
        .task(id: pendingReceiptKey) {
            receiptOwner = pendingReceiptKey
            recovered = nil
            reset()
            if let key = receiptOwner, let data = UserDefaults.standard.data(forKey: key),
               let saved = try? JSONDecoder().decode(PendingChange.self, from: data),
               saved.request.sourceSpaceId == space.id, !saved.request.preview {
                recovered = saved
            }
            guard kind != "restore" else { return }
            do { candidates = try await store.client.spaces().filter { $0.id != space.id } }
            catch { status = error.localizedDescription }
        }
        .confirmationDialog("确认变更「\(space.name)」？", isPresented: $confirming, titleVisibility: .visible) {
            Button("确认", role: .destructive) { Task { await run(commit: true) } }
        }
    }

    private func reset() {
        operationID = UUID().uuidString
        preview = nil
        previewInput = nil
        confirming = false
        retrying = false
        status = nil
    }

    private func run(commit: Bool) async {
        guard !busy, !completed, receiptOwner == pendingReceiptKey, store.routeKind != .disconnected else { return }
        let owner = receiptOwner
        let draft = input
        busy = true
        defer { busy = false }
        do {
            let result: GovernanceReceiptDTO
            if commit {
                guard let preview, draft == previewInput, let request = draft.confirmed(by: preview) else { return }
                let pending = PendingChange(request: request, expectedTarget: preview.targetSpaceId)
                if let owner { UserDefaults.standard.set(try JSONEncoder().encode(pending), forKey: owner) }
                result = try await store.client.governSpace(request)
            } else {
                result = try await store.client.previewGovernance(draft)
            }
            guard owner == pendingReceiptKey, draft.operationId == operationID else { return }
            guard result.operationId == operationID, result.sourceSpaceId == space.id else {
                throw MaxminiClientError.invalidResponse(0, "回执与操作不匹配")
            }
            guard result.ok else {
                if commit { clearReceipt() }
                reset()
                switch result.error {
                case "stale_space_revision", "operation_id_conflict": status = "事项已变化，请重新预览后确认"
                case "invalid_space_state", "invalid_target", "space_not_found": status = "源或目标事项已变化，请返回并刷新事项列表"
                case "space_has_dependencies": status = "请先处理待办、计划、报告或关联任务"
                case "space_has_active_tasks": status = "请先结束运行中的任务"
                case "invalid_session_selection": status = "会话已变化，请返回事项刷新后再选择"
                case "merge_resolution_required", "merge_context_revisions_required": status = "请对照两份简报，填写合并后的目标简报并重新预览"
                default: status = "电脑端未确认，请刷新事项后重试"
                }
                return
            }
            if !commit {
                guard draft.confirmed(by: result) != nil else {
                    status = "电脑端未返回有效版本，无法确认变更"
                    return
                }
                guard draft == input else { return }
                previewInput = draft
                preview = result
                status = nil
                return
            }
            guard result.preview != true, result.targetSpaceId == preview?.targetSpaceId else {
                throw MaxminiClientError.invalidResponse(0, "未收到匹配的执行回执")
            }
            clearReceipt()
            completed = true
            retrying = false
            status = kind == "restore" ? "事项已恢复" : "电脑端已确认变更"
            await store.refreshWorkbench()
            await store.refreshSessions()
        } catch MaxminiClientError.invalidResponse(404, _) where !commit {
            status = "电脑端不支持安全预览，请更新后重试。未执行任何变更。"
        } catch {
            retrying = commit
            status = commit ? "操作结果尚未确认，请重试原操作。\(error.localizedDescription)" : error.localizedDescription
        }
    }
}
