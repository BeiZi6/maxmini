import SwiftUI
import QuickLook

struct BunnyTaskView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    let title: String
    @State private var task: AssignmentDTO?
    @State private var history: [SessionMessageDTO] = []
    @State private var selected: AssignmentAction?
    @State private var confirmationSnapshot: AssignmentDTO?
    @State private var operationID = UUID().uuidString
    @State private var reason = "supplement"
    @State private var prompt = ""
    @State private var busy = false
    @State private var status: String?
    @State private var errorText: String?
    @State private var preview: URL?

    private func statusLabel(_ task: AssignmentDTO) -> String {
        if task.completionReason == "stalled" { return "异常停滞，已释放" }
        if task.completionReason == nil {
            switch task.review {
            case "awaitingConclusion": return task.verdictResult == "pass" ? "待确认结论" : "待返工"
            case "reviewing", "verdictReviewing": return "核验中"
            case "stopped": return "核验已中止"
            case "failed": return "核验失败"
            default: break
            }
            if task.reportPending == true { return "待回传" }
            if task.state == "completed" && task.identified { return "本轮已结束" }
        }
        return AssignmentStateKind(rawValue: task.state).label
    }
    var body: some View {
        List {
            if let errorText { Text(errorText).foregroundStyle(Theme.Status.failed) }
            if let task {
                LabeledContent("状态", value: statusLabel(task))
                if let model = task.model { LabeledContent("模型", value: model) }
                if let verdict = task.verdict { Text(verdict).textSelection(.enabled) }
                if let result = task.verdictResult, let label = ["pass": "通过", "partial": "部分通过", "fail": "未通过"][result] {
                    LabeledContent("核验结果", value: label)
                }
                if task.reportPending == true { Text("报告待送达 · 已尝试 \(task.reportAttempts ?? 0) 次") }
                Section("任务操作") {
                    if task.allows(.append) || task.allows(.takeover) {
                        TextField("追加内容或接手目标", text: $prompt, axis: .vertical)
                        Picker("追加方式", selection: $reason) {
                            Text("补充").tag("supplement")
                            Text("下一轮").tag("next_turn")
                            Text("返工").tag("rework")
                            Text("决策").tag("decision")
                        }
                    }
                    ForEach([AssignmentAction.retryReview, .claim, .conclude, .retryReport, .append, .stop, .cancel, .takeover].filter { task.allows($0) }) { action in
                        Button(action == .append && reason == "rework" ? "提交返工" : action.title) { confirmationSnapshot = task; selected = action }
                            .disabled((action == .append || action == .takeover) && prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    if let status { Text(status).font(.footnote) }
                    Button("打开任务对话") {
                        Task { if await store.switchSession(spaceId: task.spaceId, sessionId: id) { dismiss() } }
                    }
                    Button("单窗口远控") { store.openRemoteDesktop(targetHint: task.title); dismiss() }
                }
                .disabled(busy || store.routeKind == .disconnected)
                Section("交付件与证据") {
                    ForEach(store.artifacts.filter { $0.sessionId == id }) { file in
                        Button(file.name) {
                            Task {
                                do { preview = try await store.artifactPreviewURL(file) }
                                catch { errorText = error.localizedDescription }
                            }
                        }
                    }
                }
                Section("对话记录") {
                    ForEach(history, id: \.id) { message in
                        VStack(alignment: .leading) {
                            Text(message.stewardName ?? (message.role == "user" ? "你" : "Sunny")).font(.caption).foregroundStyle(.secondary)
                            Text(message.markdown ?? message.text ?? "").textSelection(.enabled)
                        }
                    }
                }
                .confirmationDialog(selected?.title ?? "任务操作", isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }), titleVisibility: .visible, presenting: selected) { action in
                    Button(action.title, role: [.stop, .cancel, .takeover, .conclude].contains(action) ? .destructive : nil) {
                        if let snapshot = confirmationSnapshot { Task { await perform(action, on: snapshot) } }
                    }
                }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("完成") { dismiss() } }
        .onChange(of: prompt) { _, _ in operationID = UUID().uuidString }
        .onChange(of: reason) { _, _ in operationID = UUID().uuidString }
        .task(id: store.workbench.asOfSeq) { await refresh() }
        .refreshable { await refresh() }
        .quickLookPreview($preview)
    }

    private func refresh() async {
        do {
            let latest = try await store.client.assignment(id)
            guard !Task.isCancelled, latest.id == id else { return }
            task = latest
            let rows = try await store.client.fetchMessages(sessionId: id)
            guard !Task.isCancelled else { return }
            history = rows
            errorText = nil
        } catch { if !Task.isCancelled { errorText = error.localizedDescription } }
    }

    private func perform(_ action: AssignmentAction, on snapshot: AssignmentDTO) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.client.changeAssignment(snapshot, action: action, reason: reason, prompt: prompt, operationID: action.rawValue + operationID)
            operationID = UUID().uuidString
            status = "电脑端已确认：\(action.title)"
            prompt = ""
            await store.refreshWorkbench()
        } catch { status = error.localizedDescription }
        await refresh()
    }
}

struct WorkingLedgerView: View {
    @Environment(AppStore.self) private var store
    @State private var history: [LedgerEventDTO] = []
    @State private var replacing: String?
    @State private var kind = "constraint"
    @State private var draft = ""
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        Form {
            if let errorText { Text(errorText).foregroundStyle(Theme.Status.failed) }
            Section(replacing == nil ? "新增条目" : "替换条目") {
                Picker("类别", selection: $kind) {
                    Text("约束").tag("constraint")
                    Text("更正").tag("correction")
                    Text("待定问题").tag("open_question")
                    Text("背景缺口").tag("context_gap")
                }
                TextField("内容", text: $draft, axis: .vertical)
                Button("保存") { Task { await update() } }.disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if replacing != nil { Button("取消替换") { replacing = nil; draft = "" } }
            }
            Section("生效中") {
                ForEach(store.workingState.filter { $0.status == "active" }) { entry in
                    VStack(alignment: .leading) {
                        Text(entry.content)
                        Menu("操作") {
                            Button("更正") { replacing = entry.id; kind = entry.kind; draft = entry.content }
                            Button("完成") { Task { await update(close: entry.id) } }
                            Button("撤回", role: .destructive) { Task { await update(close: entry.id, withdraw: true) } }
                        }
                    }
                }
            }
            Section("变更历史") {
                ForEach(history) { event in
                    VStack(alignment: .leading) {
                        Text([event.action, event.payload.source, event.payload.updatedBy].compactMap { $0 }.joined(separator: " · ")).font(.caption)
                        Text(event.payload.content ?? event.payload.reason ?? event.entryId)
                    }
                }
            }
        }
        .disabled(busy || store.routeKind == .disconnected)
        .navigationTitle("全局工作台账")
        .task { await reload() }
        .refreshable { await reload() }
    }

    private func reload() async {
        do {
            store.workingState = try await store.client.workingState()
            history = try await store.client.workingHistory()
            errorText = nil
        } catch { errorText = error.localizedDescription }
    }

    private func update(close: String? = nil, withdraw: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            if let close { try await store.client.closeEntry(id: close, withdraw: withdraw) }
            else {
                _ = try await store.client.saveEntry(id: replacing, kind: kind, content: draft)
                draft = ""
                replacing = nil
            }
            await reload()
        } catch { errorText = error.localizedDescription }
    }
}

struct ReminderHistoryView: View {
    @Environment(AppStore.self) private var store
    let spaceID: String
    @State private var jobs: [ReminderDTO] = []
    @State private var runs: [String: [ReminderRunDTO]] = [:]
    @State private var errorText: String?

    var body: some View {
        List {
            if let errorText { Text(errorText).foregroundStyle(Theme.Status.failed) }
            ForEach(jobs) { job in
                DisclosureGroup("\(job.name) · \(job.enabled ? "已启用" : "已停用")") {
                    Text(job.timezone)
                    ForEach(runs[job.id] ?? []) { run in
                        LabeledContent(run.status, value: Date(timeIntervalSince1970: Double(run.startedAtMs) / 1000).formatted())
                    }
                }
            }
        }
        .navigationTitle("提醒与运行历史")
        .task {
            do {
                jobs = try await store.client.reminders(spaceId: spaceID)
                for job in jobs { runs[job.id] = try await store.client.reminderHistory(job.id) }
            } catch { errorText = error.localizedDescription }
        }
    }
}
