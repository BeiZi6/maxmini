import SwiftUI

struct SunnyMemoryItem: Decodable, Identifiable, Sendable {
    let id, scope, title, content: String
    let spaceId, sessionId, sourceSessionId: String?
    var scopeLabel: String {
        switch scope {
        case "space": return "事项 · " + (spaceId ?? "")
        case "session": return "会话 · " + (sessionId ?? "")
        default: return "全局"
        }
    }
}
struct SunnyMemorySnapshot: Decodable, Sendable {
    let enabled: Bool
    let revision: Int
    let pending, approved: [SunnyMemoryItem]
}

struct SunnyMemoryView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot: SunnyMemorySnapshot?
    @State private var busy = false
    @State private var failure: String?
    @State private var operation = UUID()
    @State private var removing: SunnyMemoryItem?

    var body: some View {
        List {
            if let failure { Text(failure).foregroundStyle(Theme.Status.failed) }
            if let snapshot {
                Section {
                    Toggle("长期记忆", isOn: Binding(get: { snapshot.enabled }, set: { on in
                        Task { await sync(on ? "enable" : "disable") }
                    })).accessibilityIdentifier("memory.toggle")
                } footer: { Text(snapshot.enabled ? "写入前需审阅" : "已暂停检索和写入，仍可撤回已保存的记忆。") }
                Section("待审阅 · \(snapshot.pending.count)") {
                    ForEach(snapshot.pending) { item in row(item, pending: true, enabled: snapshot.enabled) }
                }
                Section("已保存 · \(snapshot.approved.count)") {
                    ForEach(snapshot.approved) { item in row(item, pending: false, enabled: snapshot.enabled) }
                }
            } else if busy { ProgressView() }
        }
        .navigationTitle("长期记忆")
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .disabled(busy || store.routeKind == .disconnected)
        .refreshable { await sync() }
        .toolbar { Button("刷新") { Task { await sync() } }.disabled(busy) }
        .task(id: store.connectionGeneration) {
            operation = UUID(); busy = false; snapshot = nil; removing = nil
            await sync()
        }
        .onChange(of: store.routeKind) { _, route in
            if route == .disconnected { snapshot = nil; removing = nil }
            else { Task { await sync() } }
        }
        .confirmationDialog("撤回这条记忆？", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { item in
            Button("撤回", role: .destructive) { Task { await sync("revoke", item.id) } }
        }
    }
    private func row(_ item: SunnyMemoryItem, pending: Bool, enabled: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(item.title).font(.headline)
            Text(item.content).textSelection(.enabled)
            Text(item.scopeLabel).font(.caption).foregroundStyle(Theme.Text.secondary)
            HStack {
                if let source = item.sourceSessionId {
                    Button("查看来源") { Task {
                        if await store.switchSession(spaceId: item.spaceId, sessionId: source) { dismiss() }
                    } }
                }
                Spacer()
                if pending {
                    Button("拒绝", role: .destructive) { Task { await sync("reject", item.id) } }
                    Button("允许写入") { Task { await sync("approve", item.id) } }.disabled(!enabled)
                } else { Button("撤回", role: .destructive) { removing = item } }
            }.buttonStyle(.borderless)
        }.listRowBackground(Theme.Surface.cell)
    }
    private func sync(_ action: String? = nil, _ id: String? = nil) async {
        guard !busy else { return }
        if store.isUIAuditFixtureMode {
            if snapshot == nil {
                let sample = SunnyMemoryItem(id: "audit-note", scope: "session", title: "验收流程", content: "发布前复核原生窗口。", spaceId: nil, sessionId: store.mainSessionId, sourceSessionId: store.mainSessionId)
                snapshot = SunnyMemorySnapshot(enabled: true, revision: 0, pending: [sample], approved: [])
            }
            return
        }
        guard store.routeKind != .disconnected else { failure = "请先连接宿主机"; return }
        let token = store.connectionGeneration
        let job = UUID()
        operation = job; busy = true; failure = nil
        defer { if operation == job { busy = false } }
        do {
            let next = try await store.client.memoryReview(action: action, id: id, revision: snapshot?.revision ?? 0)
            guard token == store.connectionGeneration, job == operation, !Task.isCancelled, store.routeKind != .disconnected else { return }
            snapshot = next
            if action != nil { SunnyHaptics.crystallineTick() }
        } catch {
            guard job == operation, token == store.connectionGeneration else { return }
            snapshot = nil
            failure = "未能同步，另一端可能已更新。请刷新后重新审阅。"
        }
    }
}
