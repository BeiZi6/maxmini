import SwiftUI
import UniformTypeIdentifiers

struct GoalAsset: Decodable, Sendable, Identifiable {
    let attachmentId, name: String
    var id: String { attachmentId }
}
struct GoalAccounting: Decodable, Sendable {
    struct Count: Decodable, Sendable { let requests, tokens: Int }
    let byKind: [String: Count]
    let unknownRequests, reservedRequests, legacyRequests: Int
    let usageIncomplete: Bool
}
struct GoalTokens: Decodable, Sendable {
    let input, output, cacheRead, cacheWrite: Int
    let cacheWriteUnreported: Bool?
    let unattributed: Int?
}
struct GoalChild: Decodable, Sendable, Identifiable { let id, kind, status: String }

struct SunnyGoalEnvelope: Decodable, Sendable { let goal: SunnyGoal? }
struct SunnyGoal: Decodable, Sendable {
    let goalId, objective, status, phase, reason, summary, review: String
    let revision, rounds, requestsUsed, tokensUsed, activeMs: Int
    let tokenBudget, requestLimit, activeSecondsLimit: Int?
    var resources: [GoalAsset]? = nil
    var accounting: GoalAccounting? = nil
    var tokenUsage: GoalTokens? = nil
    var children: [GoalChild]? = nil
    var verificationRoute: String? = nil
    var verificationMode: String? = nil
    var label: String {
        switch status {
        case "active": return ["waiting":"等待当前会话", "verifying":"独立核验中", "queued":"等待执行"][phase] ?? "运行中"
        case "paused": return "已暂停"
        case "blocked": return "受阻"
        case "budget_limited": return ["time":"达到执行时限", "token":"达到 Token 限额", "requests":"达到请求上限"][reason] ?? "达到限额"
        case "usage_limited": return "模型额度受限"
        case "complete": return "核验通过 · 已结案"
        default: return "请刷新状态"
        }
    }
}
struct SunnyGoalChange: Encodable, Sendable {
    let action, objective: String
    let goalId: String?
    let revision, tokenBudget, requestLimit, activeSecondsLimit: Int?
    let resourceIds: [String]
    enum Key: String, CodingKey { case resourceIds, action, objective, goalId, revision, tokenBudget, requestLimit, activeSecondsLimit }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(action, forKey: .action)
        try c.encodeIfPresent(goalId, forKey: .goalId)
        try c.encodeIfPresent(revision, forKey: .revision)
        if action == "set" || action == "edit" {
            try c.encode(objective, forKey: .objective)
            try c.encode(resourceIds, forKey: .resourceIds)
        }
        if action == "limits" || action == "set" {
            try c.encode(tokenBudget, forKey: .tokenBudget)
            try c.encode(requestLimit, forKey: .requestLimit)
            try c.encode(activeSecondsLimit, forKey: .activeSecondsLimit)
        }
    }
}
struct SunnyGoalView: View {
    @Environment(AppStore.self) private var store
    @State private var snapshot: SunnyGoalEnvelope?
    @State private var objective = ""
    @State private var caps = ["", "", ""]
    @State private var busy = false
    @State private var removing = false
    @State private var editing = false
    @State private var picking = false
    @State private var resources: [GoalAsset] = []
    private let kinds = ["work", "grace", "decision", "child", "assignment", "review", "verifier"]
    private let names = ["执行", "收尾", "决策", "子代理", "派发", "派发复核", "目标核验"]
    @State private var failure: String?
    @State private var job = UUID()
    private let labels = ["Token", "请求次数", "执行秒数"]
    var body: some View {
        List {
            if let failure { Text(failure).foregroundStyle(Theme.Status.failed) }
            if let snapshot {
                if let g = snapshot.goal {
                    Section("当前对话") {
                        Text(g.label).font(.headline)
                        Text(g.objective).textSelection(.enabled)
                        Text("第 \(g.rounds) 轮 · \(g.tokensUsed) Token · \(g.requestsUsed) 次 · \(g.activeMs / 1000) 秒").font(.caption).foregroundStyle(Theme.Text.secondary)
                        if let a = g.accounting {
                            ForEach(kinds.indices, id: \.self) { i in
                                if let c = a.byKind[kinds[i]] { LabeledContent(names[i], value: "\(c.requests) 次 · \(c.tokens) Token").font(.footnote) }
                            }
                            if a.legacyRequests > 0 { Text("旧版请求 \(a.legacyRequests) 次") }
                            if a.usageIncomplete || a.reservedRequests > 0 { Text("在途 \(a.reservedRequests) · 未确认 \(a.unknownRequests) · 用量可能不完整").font(.caption) }
                        }
                        if let u = g.tokenUsage {
                            Text("输入 \(u.input) · 输出 \(u.output) · 缓存读取 \(u.cacheRead)").font(.caption)
                            if let count = u.unattributed, count > 0 { Text("未归类 \(count) Token · 已计入总量").font(.caption) }
                            if u.cacheWriteUnreported != true { Text("缓存写入 \(u.cacheWrite)").font(.caption) }
                        }
                        if let children = g.children, !children.isEmpty { Text("已关联 \(children.count) 项后台工作").font(.footnote) }
                        if !editing { ForEach(g.resources ?? []) { item in Label(item.name, systemImage: "paperclip") } }
                        if let hint = ["plan_read_only":"请先在会话控制允许执行", "provider_limit":"渠道限流，恢复后可继续", "timer_removed":"定时已删除，确认后可继续", "scheduled":"正在等待目标定时提醒", "model_not_configured":"请先配置模型", "empty_reply":"未收到最终答复", "interrupted":"上次运行中断", "no_progress":"连续多轮没有进展", "review_stalled":"连续核验未通过", "runtime_error":"执行中断，请检查模型后继续"][g.reason] { Text(hint) }
                        if !g.summary.isEmpty { Text(g.summary) }
                        if !g.review.isEmpty { Text(g.review).font(.footnote).textSelection(.enabled) }
                        if g.status == "active" { Button("暂停目标") { Task { await sync("pause") } } }
                        if g.reason == "verification_consent" {
                            Button("确认使用模型额度独立核验") { Task { await sync("verify") } }
                        } else if ["paused", "blocked", "usage_limited"].contains(g.status) { Button("继续目标") { Task { await sync("resume") } } }
                        if g.status != "complete" && !editing { Button("编辑目标") { editing = true } }
                        Button("清除目标", role: .destructive) { removing = true }
                    }.listRowBackground(Theme.Surface.cell)
                }
                let newGoal = snapshot.goal == nil || snapshot.goal?.status == "complete"
                if newGoal || editing {
                    Section(editing ? "修改目标" : "新目标") {
                        TextField("希望在当前对话中完成什么？", text: $objective, axis: .vertical)
                        ForEach(resources) { item in
                            HStack {
                                Text(item.name); Spacer()
                                Button("移除", role: .destructive) { resources.removeAll { $0.id == item.id } }.buttonStyle(.borderless)
                            }
                        }
                        if resources.count < 12 { Button("添加资料", systemImage: "paperclip") { picking = true } }
                        if editing {
                            Button("保存目标") { Task { await sync("edit") } }.disabled(objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            Button("放弃修改") { Task { await sync() } }
                        }
                    }.listRowBackground(Theme.Surface.cell)
                }
                Section("限额 · 留空表示不限制") {
                    ForEach(labels.indices, id: \.self) { i in
                        HStack { Text(labels[i]); Spacer(); TextField("不限", text: $caps[i]).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                    }
                    Button(newGoal ? "启动目标" : "保存限额") { Task { await sync(newGoal ? "set" : "limits") } }
                        .disabled(newGoal && objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.listRowBackground(Theme.Surface.cell).disabled(editing)
            } else if busy { ProgressView() }
        }
        .background(Theme.Surface.grouped).scrollContentBackground(.hidden).scrollDismissesKeyboard(.interactively)
        .navigationTitle("会话目标")
        .toolbar { Button("刷新") { Task { await sync() } } }
        .confirmationDialog("清除当前目标并停止执行？", isPresented: $removing) { Button("确认清除", role: .destructive) { Task { await sync("stop") } } }
        .disabled(busy || (store.routeKind == .disconnected && !store.isUIAuditFixtureMode))
        .task(id: "\(store.connectionGeneration):\(store.mainSessionId)") { job = UUID(); busy = false; snapshot = nil; objective = ""; editing = false; picking = false; removing = false; failure = nil; resources = []; await sync() }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item]) { result in
            if case .success(let url) = result { Task { await upload(url) } }
        }
        .onDisappear { job = UUID() }
    }
    private func upload(_ url: URL) async {
        guard !busy, !store.isUIAuditFixtureMode, resources.count < 12 else { return }
        let sid = store.mainSessionId, generation = store.connectionGeneration, op = UUID()
        guard !sid.isEmpty, store.routeKind != .disconnected else { return }
        busy = true; job = op; failure = nil
        defer { if job == op { busy = false } }
        do {
            let data = try await Task.detached {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let handle = try FileHandle(forReadingFrom: url)
                defer { try? handle.close() }
                let data = try handle.read(upToCount: 20 * 1024 * 1024 + 1) ?? Data()
                guard !data.isEmpty, data.count <= 20 * 1024 * 1024 else { throw CocoaError(.fileReadTooLarge) }
                return data
            }.value
            guard op == job, sid == store.mainSessionId, generation == store.connectionGeneration else { return }
            let item = try await store.client.uploadAttachment(name: url.lastPathComponent, mimeType: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream", data: data, goalSession: sid)
            guard op == job, sid == store.mainSessionId, generation == store.connectionGeneration else { return }
            resources.append(GoalAsset(attachmentId: item.attachmentId, name: item.name))
        } catch { if op == job { failure = "添加失败，请检查连接和文件大小（上限 20 MB）。" } }
    }
    private func sync(_ action: String? = nil) async {
        guard !busy else { return }
        if store.isUIAuditFixtureMode {
            snapshot = SunnyGoalEnvelope(goal: SunnyGoal(goalId: "audit", objective: "核对交付文件和版本号", status: "active", phase: "verifying", reason: "", summary: "已更新清单", review: "复核第二个文件的版本号", revision: 2, rounds: 2, requestsUsed: 7, tokensUsed: 3218, activeMs: 48200, tokenBudget: 12000, requestLimit: 24, activeSecondsLimit: 600, resources: [GoalAsset(attachmentId: "audit", name: "发布清单.md")], accounting: GoalAccounting(byKind: ["work": .init(requests: 5, tokens: 2430), "verifier": .init(requests: 2, tokens: 788)], unknownRequests: 0, reservedRequests: 0, legacyRequests: 0, usageIncomplete: true), tokenUsage: GoalTokens(input: 2100, output: 566, cacheRead: 512, cacheWrite: 0, cacheWriteUnreported: true, unattributed: 40)))
            caps = ["12000", "24", "600"]; return
        }
        let sid = store.mainSessionId, generation = store.connectionGeneration, op = UUID()
        guard !sid.isEmpty, store.routeKind != .disconnected else { failure = "请先连接宿主机"; return }
        if action == "set" || action == "limits" {
            guard caps.allSatisfy({ $0.isEmpty || (Int($0) ?? 0) > 0 }) else { failure = "限额请填写正整数或留空"; return }
        }
        job = op; busy = true; failure = nil
        defer { if job == op { busy = false } }
        let change = action.map { SunnyGoalChange(action: $0, objective: objective, goalId: snapshot?.goal?.goalId, revision: snapshot?.goal?.revision, tokenBudget: Int(caps[0]), requestLimit: Int(caps[1]), activeSecondsLimit: Int(caps[2]), resourceIds: resources.map(\.id)) }
        do {
            let response = try await store.client.threadGoal(sessionId: sid, change: change)
            guard generation == store.connectionGeneration, sid == store.mainSessionId, op == job, !Task.isCancelled else { return }
            snapshot = response
            caps = [response.goal?.tokenBudget, response.goal?.requestLimit, response.goal?.activeSecondsLimit].map { value in value.map { String($0) } ?? "" }
            editing = false
            objective = response.goal?.status == "complete" ? "" : (response.goal?.objective ?? "")
            resources = response.goal?.status == "complete" ? [] : (response.goal?.resources ?? [])
            if action != nil { SunnyHaptics.crystallineTick() }
        } catch {
            guard op == job, generation == store.connectionGeneration else { return }
            snapshot = nil; failure = "同步失败或另一端已更新。请刷新后重新审阅。"
        }
    }
}
