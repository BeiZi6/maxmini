import SwiftUI

struct SunnyGoalEnvelope: Decodable, Sendable { let goal: SunnyGoal? }
struct SunnyGoal: Decodable, Sendable {
    let goalId, objective, status, phase, reason, summary, review: String
    let revision, rounds, requestsUsed, tokensUsed, activeMs: Int
    let tokenBudget, requestLimit, activeSecondsLimit: Int?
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
    enum Key: String, CodingKey { case action, objective, goalId, revision, tokenBudget, requestLimit, activeSecondsLimit }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(action, forKey: .action)
        try c.encodeIfPresent(goalId, forKey: .goalId)
        try c.encodeIfPresent(revision, forKey: .revision)
        if action == "set" { try c.encode(objective, forKey: .objective) }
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
                        if let hint = ["model_not_configured":"请先配置模型", "empty_reply":"未收到最终答复", "interrupted":"上次运行中断", "no_progress":"连续多轮没有进展", "review_stalled":"连续核验未通过", "evidence_overflow":"待核验文件超过 12 份", "runtime_error":"执行中断，请检查模型后继续"][g.reason] { Text(hint) }
                        if !g.summary.isEmpty { Text(g.summary) }
                        if !g.review.isEmpty { Text(g.review).font(.footnote).textSelection(.enabled) }
                        if g.status == "active" { Button("暂停目标") { Task { await sync("pause") } } }
                        if ["paused", "blocked", "usage_limited"].contains(g.status) { Button("继续目标") { Task { await sync("resume") } } }
                        Button("清除目标", role: .destructive) { removing = true }
                    }.listRowBackground(Theme.Surface.cell)
                }
                let newGoal = snapshot.goal == nil || snapshot.goal?.status == "complete"
                if newGoal { Section("新目标") { TextField("希望在当前对话中完成什么？", text: $objective, axis: .vertical) } }
                Section("限额 · 留空表示不限制") {
                    ForEach(labels.indices, id: \.self) { i in
                        HStack { Text(labels[i]); Spacer(); TextField("不限", text: $caps[i]).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                    }
                    Button(newGoal ? "启动目标" : "保存限额") { Task { await sync(newGoal ? "set" : "limits") } }
                        .disabled(newGoal && objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.listRowBackground(Theme.Surface.cell)
            } else if busy { ProgressView() }
        }
        .background(Theme.Surface.grouped).scrollContentBackground(.hidden).scrollDismissesKeyboard(.interactively)
        .navigationTitle("会话目标")
        .toolbar { Button("刷新") { Task { await sync() } } }
        .confirmationDialog("清除当前目标并停止执行？", isPresented: $removing) { Button("确认清除", role: .destructive) { Task { await sync("stop") } } }
        .disabled(busy || (store.routeKind == .disconnected && !store.isUIAuditFixtureMode))
        .task(id: "\(store.connectionGeneration):\(store.mainSessionId)") { job = UUID(); busy = false; snapshot = nil; objective = ""; await sync() }
        .onDisappear { job = UUID() }
    }
    private func sync(_ action: String? = nil) async {
        guard !busy else { return }
        if store.isUIAuditFixtureMode {
            snapshot = SunnyGoalEnvelope(goal: SunnyGoal(goalId: "audit", objective: "核对交付文件和版本号", status: "active", phase: "verifying", reason: "", summary: "已更新清单", review: "复核第二个文件的版本号", revision: 2, rounds: 2, requestsUsed: 7, tokensUsed: 3218, activeMs: 48200, tokenBudget: 12000, requestLimit: 24, activeSecondsLimit: 600))
            caps = ["12000", "24", "600"]; return
        }
        let sid = store.mainSessionId, generation = store.connectionGeneration, op = UUID()
        guard !sid.isEmpty, store.routeKind != .disconnected else { failure = "请先连接宿主机"; return }
        if action == "set" || action == "limits" {
            guard caps.allSatisfy({ $0.isEmpty || (Int($0) ?? 0) > 0 }) else { failure = "限额请填写正整数或留空"; return }
        }
        job = op; busy = true; failure = nil
        defer { if job == op { busy = false } }
        let change = action.map { SunnyGoalChange(action: $0, objective: objective, goalId: snapshot?.goal?.goalId, revision: snapshot?.goal?.revision, tokenBudget: Int(caps[0]), requestLimit: Int(caps[1]), activeSecondsLimit: Int(caps[2])) }
        do {
            let response = try await store.client.threadGoal(sessionId: sid, change: change)
            guard generation == store.connectionGeneration, sid == store.mainSessionId, op == job, !Task.isCancelled else { return }
            snapshot = response
            caps = [response.goal?.tokenBudget, response.goal?.requestLimit, response.goal?.activeSecondsLimit].map { value in value.map { String($0) } ?? "" }
            if action != nil { objective = ""; SunnyHaptics.crystallineTick() }
        } catch {
            guard op == job, generation == store.connectionGeneration else { return }
            snapshot = nil; failure = "同步失败或另一端已更新。请刷新后重新审阅。"
        }
    }
}
