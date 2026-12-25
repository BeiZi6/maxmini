import SwiftUI
import ThinkingOrbsKit

struct SunnyChatView: View {
    @Environment(AppStore.self) private var store

    @State private var draft = ""
    @State private var optimizer = PromptOptimizer()
    @State private var showVoiceSheet = false
    @State private var showPromptGeneratorSheet = false
    @State private var showSummarySheet = false
    @State private var sessionSummaryResult: UtilitySummarizeResultDTO?
    @State private var promptGoalInput = ""
    @State private var promptKind = "task"
    @State private var isGeneratingPrompt = false
    @State private var scrollMetrics: SmartScrollMetrics = .initial
    @State private var latestAssistantHeight: CGFloat = 0
    @State private var autoFollowBottom: Bool = true
    @State private var scrollActionToken = UUID()
    @State private var pendingScrollTarget: (id: String, anchor: UnitPoint)?

    private var latestAssistantMessageId: String? {
        store.messages.last(where: { $0.role == "assistant" })?.id ?? store.messages.last?.id
    }

    private var composerMarqueeActivity: PersonaActivityState {
        (store.isSunnyActivelyThinkingOrStreaming || optimizer.isOptimizing) ? .thinking : .idle
    }

    private var isComposerMarqueeActive: Bool {
        store.marqueeOnSunnyThinking && composerMarqueeActivity.isMarqueeActive
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            MaxminiPalette.canvasBackground.ignoresSafeArea()

            VStack(spacing: 0) {
                chatTopBar

                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 14) {
                            Color.clear
                                .frame(height: 1)
                                .id("__chat_top__")

                            ForEach(Array(store.messages.enumerated()), id: \.element.id) { index, msg in
                                messageRow(msg, index: index)
                                    .id(msg.id)
                                    .onGeometryChange(for: CGFloat.self) { geo in
                                        geo.size.height
                                    } action: { newHeight in
                                        if msg.id == latestAssistantMessageId {
                                            latestAssistantHeight = newHeight
                                        }
                                    }
                            }

                            Color.clear
                                .frame(height: 132)
                                .id("__chat_bottom__")
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 10)
                    }
                    .onScrollGeometryChange(for: SmartScrollMetrics.self) { geo in
                        SmartScrollMetrics(
                            offsetY: geo.contentOffset.y + geo.contentInsets.top,
                            contentHeight: geo.contentSize.height,
                            containerHeight: geo.containerSize.height
                        )
                    } action: { _, newMetrics in
                        scrollMetrics = newMetrics
                        if newMetrics.isNearBottom {
                            autoFollowBottom = true
                        } else if newMetrics.distanceFromBottom > 80 {
                            autoFollowBottom = false
                        }
                    }
                    .scrollEdgeEffectStyle(.soft, for: .top)
                    .scrollEdgeEffectStyle(.soft, for: .bottom)
                    .onChange(of: store.messages.count) { _, _ in
                        guard autoFollowBottom else { return }
                        withAnimation(.easeOut(duration: 0.22)) {
                            proxy.scrollTo("__chat_bottom__", anchor: .bottom)
                        }
                    }
                    .onChange(of: scrollActionToken) { _, _ in
                        guard let target = pendingScrollTarget else { return }
                        withAnimation(.easeInOut(duration: 0.28)) {
                            proxy.scrollTo(target.id, anchor: target.anchor)
                        }
                    }
                }
            }

            VStack(spacing: 10) {
                SmartScrollJumpButton(
                    metrics: scrollMetrics,
                    latestReplyOverflowsViewport: latestAssistantHeight > max(scrollMetrics.containerHeight * 0.65, 220),
                    hasAssistantReply: latestAssistantMessageId != nil,
                    onJumpToAnswerStart: {
                        autoFollowBottom = false
                        if let answerId = latestAssistantMessageId {
                            pendingScrollTarget = (answerId, .top)
                            scrollActionToken = UUID()
                        }
                    },
                    onJumpToTop: {
                        autoFollowBottom = false
                        pendingScrollTarget = ("__chat_top__", .top)
                        scrollActionToken = UUID()
                    },
                    onJumpToBottom: {
                        autoFollowBottom = true
                        pendingScrollTarget = ("__chat_bottom__", .bottom)
                        scrollActionToken = UUID()
                    }
                )

                floatingComposerBar
            }
        }
        .onAppear {
            if store.isUIAuditFixtureMode && store.auditPromptOptimizerPreview && draft.isEmpty {
                let raw = "帮我把远程桌面放大镜和跑马灯开关都测一遍"
                let rewritten = "目标：在 iOS 26 模拟器端到端验收 Maxmini 远程桌面放大镜、中文预编辑与两项独立跑马灯开关。\n要求：核对静止态零跑马灯常驻，并输出逐页高清截图对比报告。"
                draft = rewritten
                optimizer.setDemoUndoState(originalDraft: raw, optimizedDraft: rewritten)
            }
        }
        .sheet(isPresented: Binding(
            get: { showVoiceSheet || store.showVoiceInputSheet },
            set: { val in
                showVoiceSheet = val
                store.showVoiceInputSheet = val
            }
        )) {
            VoiceInputSheet { text in
                if draft.isEmpty { draft = text } else { draft += " " + text }
            }
            .environment(store)
        }
        .sheet(isPresented: $showPromptGeneratorSheet) {
            promptGeneratorSheet
        }
        .sheet(isPresented: $showSummarySheet) {
            summarySheet
        }
    }

    private var chatTopBar: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 10) {
                Button {
                    store.showStewardStatusCard = true
                } label: {
                    PersonaAvatarView(size: 30, activity: store.personaActivity)
                }
                .buttonStyle(.plain)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(store.conversationTitle)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.primaryText)
                            .lineLimit(1)
                        if store.utilityConfig.features.autoTitle {
                            Button {
                                Task { await store.regenerateConversationTitle() }
                            } label: {
                                Image(systemName: "sparkles")
                                    .font(.caption)
                                    .foregroundStyle(MaxminiPalette.iceBlue)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Regenerate Title")
                        }
                    }
                    Text(store.routeKind.label)
                        .font(.caption2)
                        .foregroundStyle(MaxminiPalette.secondaryText)
                }

                Spacer()

                if store.utilityConfig.features.sessionSummary {
                    Button {
                        Task { await loadSessionSummary() }
                    } label: {
                        Image(systemName: "text.badge.checkmark")
                            .font(.subheadline)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.glass)
                    .accessibilityLabel("Summarize Session")
                }

                if store.utilityConfig.features.liveTranslate {
                    Button {
                        store.liveTranslateEnabled.toggle()
                        if store.liveTranslateEnabled, let lastIdx = store.messages.indices.last {
                            Task { await store.translateMessage(at: lastIdx) }
                        }
                    } label: {
                        Image(systemName: "globe")
                            .font(.subheadline)
                            .foregroundStyle(store.liveTranslateEnabled ? MaxminiPalette.iceBlue : MaxminiPalette.primaryText)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.glass)
                    .accessibilityLabel("Live Translate")
                }

                Button {
                    store.showScreenPIP.toggle()
                } label: {
                    Image(systemName: store.showScreenPIP ? "pip.fill" : "pip")
                        .font(.subheadline)
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.glass)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .maxminiFloatingGlass(cornerRadius: 22)
            .padding(.horizontal, 12)
            .padding(.top, 6)
        }
    }

    @ViewBuilder
    private func messageRow(_ msg: ChatMessageItem, index: Int) -> some View {
        let isUser = msg.role == "user"
        VStack(alignment: isUser ? .trailing : .leading, spacing: 8) {
            if !isUser {
                HStack(spacing: 8) {
                    PersonaAvatarView(size: 22, activity: msg.isStreaming ? .thinking : .idle, showRing: false)
                    Text(msg.stewardName)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(MaxminiPalette.secondaryText)
                    if msg.isStreaming {
                        SunnyOrbView(orbState: .composing, size: .px20, displaySize: 14)
                    }
                    Spacer()
                    if store.utilityConfig.features.liveTranslate {
                        Button {
                            Task { await store.translateMessage(at: index) }
                        } label: {
                            Image(systemName: "translate")
                                .font(.caption2)
                                .foregroundStyle(MaxminiPalette.mutedText)
                        }
                        .buttonStyle(.plain)
                    }
                }

                if let thinking = msg.thinkingSummary, !thinking.isEmpty {
                    DisclosureGroup {
                        Text(thinking)
                            .font(.caption)
                            .foregroundStyle(MaxminiPalette.secondaryText)
                            .padding(.top, 4)
                    } label: {
                        HStack(spacing: 6) {
                            SunnyOrbView(orbState: .solving, size: .px20, displaySize: 13, paused: !msg.isStreaming)
                            Text("Thinking")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(MaxminiPalette.secondaryText)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                if let toolLabel = msg.toolGroupLabel, !toolLabel.isEmpty {
                    HStack(spacing: 6) {
                        SunnyOrbView(orbState: .working, size: .px20, displaySize: 13, paused: true)
                        Text(toolLabel)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(MaxminiPalette.coolSilver)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(MaxminiPalette.innerRecessedSurface, in: Capsule())
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                ProseFlowView(markdown: msg.markdown, isStreaming: msg.isStreaming)

                if let translated = msg.translatedMarkdown, !translated.isEmpty {
                    Divider().overlay(Color.white.opacity(0.08))
                    VStack(alignment: .leading, spacing: 4) {
                        Label("Live Translation (\(store.liveTranslateTargetLang))", systemImage: "globe")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.iceBlue)
                        Text(translated)
                            .font(.footnote)
                            .foregroundStyle(MaxminiPalette.secondaryText)
                            .textSelection(.enabled)
                    }
                }
            }
            .padding(14)
            .background(
                isUser ? MaxminiPalette.userBubbleFill : MaxminiPalette.cardSurface,
                in: RoundedRectangle(cornerRadius: 18, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(isUser ? MaxminiPalette.userBubbleStroke : MaxminiPalette.cardBorder, lineWidth: 1)
            )

            if !isUser && !msg.suggestions.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(msg.suggestions, id: \.self) { suggestion in
                            Button {
                                Task { await store.sendMessageToSunny(suggestion) }
                            } label: {
                                Text(suggestion)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(MaxminiPalette.coolSilver)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(MaxminiPalette.innerRecessedSurface, in: Capsule())
                                    .overlay(Capsule().stroke(MaxminiPalette.iceBlue.opacity(0.3), lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
    }

    private var floatingComposerBar: some View {
        VStack(spacing: 8) {
            if optimizer.canUndo {
                HStack {
                    Button {
                        if let original = optimizer.popUndo() {
                            draft = original
                        }
                    } label: {
                        Label("Undo Prompt Optimization", systemImage: "arrow.uturn.backward")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("chat.optimizer.undo")
                    Spacer()
                }
                .padding(.horizontal, 16)
            }

            if let err = optimizer.errorMessage {
                Text(err)
                    .font(.caption2)
                    .foregroundStyle(MaxminiPalette.awaitingCoral)
                    .padding(.horizontal, 16)
            }

            GlassEffectContainer(spacing: 8) {
                HStack(alignment: .bottom, spacing: 8) {
                    if store.utilityConfig.features.promptOptimize || store.utilityConfig.features.promptGenerate {
                        Menu {
                            if store.utilityConfig.features.promptOptimize {
                                Button {
                                    triggerOptimize()
                                } label: {
                                    Label(
                                        optimizer.isOptimizing ? "Cancel Optimizing" : "Optimize Current Draft",
                                        systemImage: "wand.and.stars"
                                    )
                                }
                                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !optimizer.isOptimizing)
                            }
                            if store.utilityConfig.features.promptGenerate {
                                Button {
                                    showPromptGeneratorSheet = true
                                } label: {
                                    Label("Generate Structured Prompt…", systemImage: "sparkles.rectangle.stack")
                                }
                            }
                        } label: {
                            Group {
                                if optimizer.isOptimizing {
                                    ProgressView()
                                        .controlSize(.small)
                                } else {
                                    Image(systemName: "wand.and.stars")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(MaxminiPalette.iceBlue)
                                }
                            }
                            .frame(width: 34, height: 34)
                        }
                        .buttonStyle(.glass)
                    }

                    TextField("Message Sunny…", text: $draft, axis: .vertical)
                        .lineLimit(1...5)
                        .foregroundStyle(MaxminiPalette.primaryText)
                        .padding(.vertical, 8)
                        .onChange(of: draft) { _, newValue in
                            StreamPacer.noteTyping()
                            optimizer.syncDraft(newValue)
                        }

                    Button {
                        showVoiceSheet = true
                        store.showVoiceInputSheet = true
                    } label: {
                        Image(systemName: "mic.fill")
                            .font(.subheadline)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("chat.composer.mic")

                    Button {
                        let toSend = draft
                        draft = ""
                        optimizer.clearUndo()
                        Task { await store.sendMessageToSunny(toSend) }
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.subheadline.weight(.bold))
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(MaxminiPalette.iceBlue)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("chat.composer.send")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .maxminiFloatingGlass(cornerRadius: 24)
                .maxminiMarqueeGlow(
                    activity: composerMarqueeActivity,
                    isEnabled: store.marqueeOnSunnyThinking,
                    cornerRadius: 24
                )
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("chat.composer.container")
                .accessibilityValue(isComposerMarqueeActive ? "marquee:active" : "marquee:idle")
                .padding(.horizontal, 12)
                .padding(.bottom, 10)
            }
        }
    }

    private func triggerOptimize() {
        let client = store.client
        let isOffline = store.routeKind == .disconnected
        optimizer.toggleOptimize(
            draft: draft,
            run: { text in
                if isOffline {
                    return "目标：\(text)\n要求：先核对上下文与约束，给出可验证的最小改动与结果说明。"
                }
                let res = try await client.optimizePrompt(draft: text, mode: "chat")
                return res.optimizedPrompt
            },
            currentText: { draft },
            apply: { rewritten in draft = rewritten }
        )
    }

    private func loadSessionSummary() async {
        showSummarySheet = true
        let pairs = store.messages.map { (role: $0.role, content: $0.markdown) }
        if store.routeKind == .disconnected {
            sessionSummaryResult = UtilitySummarizeResultDTO(
                summary: "Offline preview summary for \(pairs.count) messages.",
                bullets: pairs.suffix(3).map { "\($0.role): \(String($0.content.prefix(70)))" },
                suggestedNextSteps: ["Pair Windows 11 host", "Verify Utility Model settings"],
                estimatedTokensSaved: 120,
                source: "local-fallback"
            )
            return
        }
        sessionSummaryResult = try? await store.client.summarizeSession(sessionId: store.mainSessionId, messages: pairs)
    }

    private var promptGeneratorSheet: some View {
        NavigationStack {
            Form {
                Section("Brief Goal") {
                    TextField("Describe what you want Sunny to accomplish…", text: $promptGoalInput, axis: .vertical)
                        .lineLimit(3...6)
                }
                Section("Prompt Kind") {
                    Picker("Type", selection: $promptKind) {
                        Text("Task").tag("task")
                        Text("Code").tag("code")
                        Text("Research").tag("research")
                        Text("Image / Visual").tag("image")
                    }
                    .pickerStyle(.segmented)
                }
                Section {
                    Button {
                        Task { await runPromptGeneration() }
                    } label: {
                        HStack {
                            Spacer()
                            if isGeneratingPrompt {
                                ProgressView()
                            } else {
                                Label("Generate & Insert into Composer", systemImage: "sparkles")
                            }
                            Spacer()
                        }
                    }
                    .disabled(promptGoalInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isGeneratingPrompt)
                }
            }
            .navigationTitle("Generate Prompt")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { showPromptGeneratorSheet = false }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func runPromptGeneration() async {
        let goal = promptGoalInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !goal.isEmpty else { return }
        isGeneratingPrompt = true
        defer { isGeneratingPrompt = false }
        if store.routeKind == .disconnected {
            draft = "【\(promptKind.uppercased())】\n核心目标：\(goal)\n验收标准：给出可验证结果与关键文件路径。"
            showPromptGeneratorSheet = false
            return
        }
        if let res = try? await store.client.generatePrompt(goal: goal, kind: promptKind) {
            draft = res.prompt
            showPromptGeneratorSheet = false
        }
    }

    private var summarySheet: some View {
        NavigationStack {
            List {
                if let res = sessionSummaryResult {
                    Section("Progress Summary (\(res.source))") {
                        Text(res.summary)
                            .font(.subheadline)
                        Text("Estimated context saved: ~\(res.estimatedTokensSaved) tokens")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    if !res.bullets.isEmpty {
                        Section("Key Highlights") {
                            ForEach(res.bullets, id: \.self) { bullet in
                                Text("• \(bullet)").font(.caption)
                            }
                        }
                    }
                    if !res.suggestedNextSteps.isEmpty {
                        Section("Suggested Next Steps") {
                            ForEach(res.suggestedNextSteps, id: \.self) { step in
                                Button(step) {
                                    showSummarySheet = false
                                    Task { await store.sendMessageToSunny(step) }
                                }
                            }
                        }
                    }
                } else {
                    ProgressView("Summarizing conversation…")
                }
            }
            .navigationTitle("Session Summary & Compact")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { showSummarySheet = false }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

struct QuestionnaireWaveSheet: View {
    let questionnaire: PendingQuestionnaireDTO
    let onSubmit: ([QuestionnaireReplyAnswerDTO]) -> Void

    @State private var selections: [String: Set<String>] = [:]
    @State private var freeTexts: [String: String] = [:]

    var body: some View {
        NavigationStack {
            List {
                ForEach(questionnaire.steps) { step in
                    Section(step.question) {
                        ForEach(step.options) { opt in
                            let selected = selections[step.id]?.contains(opt.id) ?? false
                            Button {
                                var set = selections[step.id] ?? []
                                if step.selectionMode == "multiple" {
                                    if selected { set.remove(opt.id) } else { set.insert(opt.id) }
                                } else {
                                    set = [opt.id]
                                }
                                selections[step.id] = set
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(opt.label)
                                                .foregroundStyle(MaxminiPalette.primaryText)
                                            if opt.recommended == true {
                                                Text("Recommended")
                                                    .font(.caption2.weight(.semibold))
                                                    .foregroundStyle(MaxminiPalette.iceBlue)
                                            }
                                        }
                                        if let desc = opt.description {
                                            Text(desc)
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Spacer()
                                    if selected {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(MaxminiPalette.iceBlue)
                                    }
                                }
                            }
                        }

                        TextField("Optional note…", text: Binding(
                            get: { freeTexts[step.id] ?? "" },
                            set: { freeTexts[step.id] = $0 }
                        ))
                    }
                }
            }
            .navigationTitle(questionnaire.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Submit") {
                        let answers = questionnaire.steps.map { step in
                            QuestionnaireReplyAnswerDTO(
                                stepId: step.id,
                                selectedOptionIds: Array(selections[step.id] ?? []),
                                freeText: freeTexts[step.id]?.isEmpty == false ? freeTexts[step.id] : nil
                            )
                        }
                        onSubmit(answers)
                    }
                    .accessibilityIdentifier("questionnaire.submit")
                }
            }
        }
    }
}
