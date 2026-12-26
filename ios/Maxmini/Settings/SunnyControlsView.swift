import SwiftUI

struct SessionControlViewData: Decodable, Sendable {
    struct Document: Decodable, Sendable, Identifiable {
        let id, kind, title: String
        let pinned: Bool
        let text: String?
        let done: [Int]?
    }
    struct Device: Decodable, Sendable {
        let id, kind: String
        let granted: Bool
        let capabilities: [String]
        var identity: String { kind + ":" + id }
    }
    struct Report: Decodable, Sendable { let calls, tokens: Int; let unattributed: Int? }
    let shellPreference, shellFamily, shellVersion: String?
    let shellSelectable: Bool?
    struct Inspection: Decodable, Sendable { let messages, chars, tools: Int; let sources: [String] }
    struct Counts: Decodable, Sendable { let turns, tools, failed: Int }
    let sessionId, prompt: String
    let guide, messageId, reaction: String?
    let revision, used, capacity: Int
    let flags: [String: Bool]
    let objects: [Document]
    let opened: Document?
    let devices: [Device]
    let channels, unavailable: [String]
    let report: Report?
    let inspection: Inspection?
    let telemetry: Counts?
}
struct ControlChange: Encodable, Sendable {
    let action: String
    var revision = 0
    var key, id, kind, title, text: String?
    var value, confirm: Bool?
    var index: Int?
}
struct SunnyControlsView: View {
    @Environment(AppStore.self) private var store
    @State private var state: SessionControlViewData?
    @State private var editing = ""
    @State private var title = ""
    @State private var draft = ""
    @State private var prompt = ""
    @State private var pending: ControlChange?
    @State private var notice: String?
    @State private var job: UUID?
    private let labels = ["plan":"只读计划", "review":"逐次审阅写入", "inspector":"上下文检查", "shell":"命令执行", "working":"工作台账", "tasks":"任务管理", "schedules":"定时工具", "skills":"技能", "mcp":"MCP", "guard":"重复操作提醒", "reminders":"首次对话提示", "guide":"使用引导", "reports":"用量报告", "feedback":"反馈", "observe":"本地统计", "objects":"会话资料", "pins":"固定功能"]
    private func toggle(_ key: String) -> some View {
        Toggle(labels[key] ?? key, isOn: Binding(get: { state?.flags[key] == true }, set: { value in
            change(ControlChange(action: "flag", key: key, value: value))
        })).accessibilityIdentifier("controls.\(key)")
    }
    private func change(_ request: ControlChange) { Task { await sync(request) } }
    @ViewBuilder private func documents(_ data: SessionControlViewData) -> some View {
        Section("会话资料 · \(data.used) / \(data.capacity)") {
            ForEach(data.objects) { obj in
                HStack {
                    Button(obj.title) { change(ControlChange(action: "open", id: obj.id)) }
                    Spacer()
                    if data.flags["pins"] == true {
                        Button(obj.pinned ? "取消固定" : "固定") { change(ControlChange(action: "pin", id: obj.id)) }
                    }
                    Button("移除", role: .destructive) { pending = ControlChange(action: "remove", id: obj.id, confirm: true) }
                }.buttonStyle(.borderless)
            }
            if let o = data.opened {
                if o.kind == "canvas" {
                    TextField("画布正文", text: $editing, axis: .vertical)
                    Button("保存画布") { change(ControlChange(action: "save", id: o.id, text: editing)) }
                } else if o.kind == "checklist" {
                    let items = (o.text ?? "").components(separatedBy: "\n")
                    ForEach(items.indices, id: \.self) { i in
                        Button { change(ControlChange(action: "toggle", id: o.id, index: i)) } label: {
                            Label(items[i], systemImage: o.done?.contains(i) == true ? "checkmark.circle.fill" : "circle")
                        }
                    }
                }
            }
            if data.used < data.capacity {
                TextField("新资料标题", text: $title)
                TextField("画布正文或每行一个清单项", text: $draft, axis: .vertical)
                HStack {
                    Button("新建画布") { change(ControlChange(action: "create", kind: "canvas", title: title, text: draft)) }
                    Spacer()
                    Button("新建清单") { change(ControlChange(action: "create", kind: "checklist", title: title, text: draft)) }
                }.buttonStyle(.borderless).disabled(title.isEmpty || draft.isEmpty)
            } else { Text("本地容量已满，移除资料后可继续创建。") }
        }
    }
    @ViewBuilder private func devices(_ data: SessionControlViewData) -> some View {
        Section("渠道与设备") {
            Text(data.channels.joined(separator: "、"))
            if !data.unavailable.isEmpty { Text("无提供方 · " + data.unavailable.joined(separator: "、")).font(.caption) }
            ForEach(data.devices, id: \.identity) { item in
                Text(item.identity + " · " + item.capabilities.joined(separator: "、"))
                if item.granted {
                    Button("由我接管") { change(ControlChange(action: "takeover", id: item.id, kind: item.kind)) }
                    Button("撤回授权") { change(ControlChange(action: "revoke", id: item.id, kind: item.kind)) }
                } else {
                    Button("授权此设备") { change(ControlChange(action: "grant", id: item.id, kind: item.kind, confirm: true)) }
                }
            }
        }
    }
    var body: some View {
        List {
            if let notice { Text(notice).foregroundStyle(Theme.Status.failed) }
            if let data = state {
                Section("当前会话") {
                    toggle("plan"); toggle("review"); toggle("inspector")
                    if data.flags["plan"] == true { Text("只允许读取和查找文件、提问与回复。关闭后从下一轮执行。").font(.footnote) }
                    if data.shellSelectable == true, data.flags["shell"] == true {
                        Picker("命令环境", selection: Binding(get: { data.shellPreference ?? "auto" }, set: { value in
                            change(ControlChange(action: "shell", text: value))
                        })) {
                            Text("自动").tag("auto"); Text("PowerShell").tag("powershell"); Text("Git Bash").tag("git-bash")
                        }
                        if let family = data.shellFamily { Text("已绑定 · " + family + " " + (data.shellVersion ?? "")).font(.caption) }
                    }
                    if let stats = data.report {
                        Text("\(stats.calls) 次用量记录 · \(stats.tokens) Token")
                        if let n = stats.unattributed, n > 0 { Text("含未归类 \(n) Token").font(.caption) }
                    }
                    if let x = data.inspection { Text("\(x.messages) 条消息 · \(x.tools) 个工具 · \(x.chars) 字符 · " + x.sources.joined(separator: " / ")).font(.caption) }
                    if let guide = data.guide { Text("使用提示 · " + guide).font(.footnote) }
                }
                if data.flags["objects"] == true { documents(data) }
                Section("会话偏好") {
                    TextField("例如用中文回答", text: $prompt, axis: .vertical)
                    Button("保存偏好") { change(ControlChange(action: "prompt", text: prompt)) }
                    if let id = data.messageId {
                        ForEach(["up", "down"], id: \.self) { key in
                            let selected = data.reaction == key
                            Button((selected ? "撤销" : "") + (key == "up" ? "最近回复有帮助" : "最近回复没帮助")) {
                                change(ControlChange(action: "react", id: id, text: selected ? "" : key))
                            }
                        }
                    }
                }
                Section("工具与记录") {
                    ForEach(labels.keys.sorted().filter { !["plan", "review", "inspector"].contains($0) }, id: \.self) { key in toggle(key) }
                    if let x = data.telemetry { Text("已提交 \(x.turns) · 工具 \(x.tools) · 失败 \(x.failed)") }
                }
                devices(data)
                Section {
                    Button("重置会话偏好", role: .destructive) { pending = ControlChange(action: "reset", confirm: true) }
                    Text("撤销授权，清除偏好、反馈和本地统计，保留会话资料、历史与目标。").font(.footnote)
                }
            } else if job != nil { ProgressView() }
        }
        .navigationTitle("会话控制").scrollDismissesKeyboard(.interactively)
        .toolbar { Button("刷新") { Task { await sync() } } }
        .disabled(job != nil || (store.routeKind == .disconnected && !store.isUIAuditFixtureMode))
        .confirmationDialog(pending?.action == "reset" ? "重置会话偏好？" : "移除这份资料？", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending) { action in
            Button("确认", role: .destructive) { change(action) }
        }
        .task(id: "\(store.connectionGeneration):\(store.mainSessionId)") {
            state = nil; job = nil; draft = ""; title = ""; prompt = ""; editing = ""; pending = nil; await sync()
        }
        .onDisappear { job = nil }
    }
    private func sync(_ input: ControlChange? = nil) async {
        guard job == nil else { return }
        let sid = store.mainSessionId, generation = store.connectionGeneration, op = UUID()
        if store.isUIAuditFixtureMode {
            let list = SessionControlViewData.Document(id: "a", kind: "checklist", title: "发布检查清单", pinned: true, text: "核对文件版本\n检查许可", done: [0])
            state = SessionControlViewData(shellPreference: "auto", shellFamily: nil, shellVersion: nil, shellSelectable: true, sessionId: sid, prompt: "", guide: "查看返回的任务报告", messageId: nil, reaction: nil, revision: 1, used: 1, capacity: 32, flags: ["plan":true,"review":true,"objects":true,"pins":true,"shell":true], objects: [list], opened: list, devices: [], channels: ["ios_stream"], unavailable: ["browser","computer","connector"], report: .init(calls: 7, tokens: 3218, unattributed: 40), inspection: nil, telemetry: nil)
            return
        }
        guard !sid.isEmpty, store.routeKind != .disconnected, input == nil || state?.sessionId == sid else { notice = "请连接宿主机并刷新"; return }
        var change = input
        change?.revision = state?.revision ?? 0
        job = op; notice = nil
        defer { if job == op { job = nil } }
        do {
            let result = try await store.client.sessionControls(sessionId: sid, change: change)
            guard job == op, sid == store.mainSessionId, result.sessionId == sid, generation == store.connectionGeneration, !Task.isCancelled else { return }
            state = result; editing = result.opened?.text ?? ""; prompt = result.prompt
            if change?.action == "create" { draft = ""; title = "" }
        } catch { if job == op { notice = "操作未完成。请检查会话状态与容量，刷新后重试。" } }
    }
}
