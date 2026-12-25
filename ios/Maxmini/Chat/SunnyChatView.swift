import SwiftUI
import ThinkingOrbsKit
import UIKit

/// Sunny Chat styled directly on Alma's `ChatView`, `MessageRow`, and `AgentComposerCard` (MIT):
/// - Assistant prose is flat and full-width directly on `Theme.Surface.canvas` (full Markdown + LaTeX + syntax coloring)
/// - User messages are right-aligned quiet pill bubbles (`Theme.Bubble.user`, zero neon stroke) with native Markdown copy
/// - Top & bottom soft `Theme.Surface.canvas` gradient masks prevent scrolled content from bleeding behind status/tab bars
/// - Single-contour `RoundedRectangle(cornerRadius: 22, style: .continuous)` Liquid Glass composer with icon-only wand,
///   native Markdown paste (`MarkdownPasteTextView`), and in-place B-version dark-graphite dot-wave voice capsule
struct SunnyChatView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var composerMorphNS

    @State private var draft = ""
    @State private var optimizer = PromptOptimizer()
    @State private var isVoiceCapsuleOpen = false
    @State private var copiedMessageId: String? = nil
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

    private let composerShape = RoundedRectangle(cornerRadius: 22, style: .continuous)

    private var latestAssistantMessageId: String? {
        store.messages.last(where: { $0.role == "assistant" })?.id ?? store.messages.last?.id
    }

    private var composerMarqueeActivity: PersonaActivityState {
        (store.isSunnyActivelyThinkingOrStreaming || optimizer.isOptimizing) ? .thinking : .idle
    }

    private var isComposerMarqueeActive: Bool {
        store.marqueeOnSunnyThinking && composerMarqueeActivity.isMarqueeActive
    }

    private var showingVoiceCapsule: Bool {
        isVoiceCapsuleOpen || store.showVoiceInputSheet
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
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
                        .frame(height: 16)
                        .id("__chat_bottom__")
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 10)
            }
            .background(Theme.Surface.canvas.ignoresSafeArea())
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
                withAnimation(MotionTokens.resolve(MotionTokens.criticallyDamped, reduceMotion: reduceMotion)) {
                    proxy.scrollTo("__chat_bottom__", anchor: .bottom)
                }
            }
            .onChange(of: scrollActionToken) { _, _ in
                guard let target = pendingScrollTarget else { return }
                withAnimation(MotionTokens.resolve(MotionTokens.criticallyDamped, reduceMotion: reduceMotion)) {
                    proxy.scrollTo(target.id, anchor: target.anchor)
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            chatTopBar
                .padding(.bottom, 10)
                .background {
                    LinearGradient(
                        stops: [
                            .init(color: Theme.Surface.canvas, location: 0.0),
                            .init(color: Theme.Surface.canvas, location: 0.78),
                            .init(color: Theme.Surface.canvas.opacity(0.0), location: 1.0)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
                }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 8) {
                // Positioned cleanly at the top-right clear zone above the composer (never covers prose/code center)
                HStack {
                    Spacer(minLength: 0)
                    SmartScrollJumpButton(
                        metrics: scrollMetrics,
                        latestReplyOverflowsViewport: latestAssistantHeight > max(scrollMetrics.containerHeight * 0.60, 220),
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
                }
                .padding(.horizontal, Theme.Spacing.gutter)

                if showingVoiceCapsule {
                    VoiceDotWaveCapsuleView(
                        onInsertText: { text in
                            withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                                if draft.isEmpty { draft = text } else { draft += "\n" + text }
                            }
                        },
                        onSendText: { text in
                            optimizer.clearUndo()
                            Task { await store.sendMessageToSunny(text) }
                        },
                        onDismiss: {
                            SunnyHaptics.composerMorphClose()
                            withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                                isVoiceCapsuleOpen = false
                                store.showVoiceInputSheet = false
                            }
                        }
                    )
                    .matchedGeometryEffect(id: "sunny.composer.shell", in: composerMorphNS, isSource: true)
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .transition(reduceMotion ? .opacity : .asymmetric(insertion: .opacity.combined(with: .scale(scale: 0.97, anchor: .bottom)), removal: .opacity))
                } else {
                    almaTwoRowComposerBar
                        .transition(.opacity)
                }
            }
            .padding(.top, 10)
            .padding(.bottom, 8)
            .background {
                LinearGradient(
                    stops: [
                        .init(color: Theme.Surface.canvas.opacity(0.0), location: 0.0),
                        .init(color: Theme.Surface.canvas.opacity(0.94), location: 0.22),
                        .init(color: Theme.Surface.canvas, location: 0.38),
                        .init(color: Theme.Surface.canvas, location: 1.0)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea(edges: .bottom)
                .allowsHitTesting(false)
            }
        }
        .onAppear {
            if store.isUIAuditFixtureMode && store.auditPromptOptimizerPreview && draft.isEmpty {
                let raw = "帮我把远程桌面放大镜和跑马灯开关都测一遍"
                let rewritten = "目标：在 iOS 26 模拟器端到端验收 Sunny 远程桌面放大镜、中文预编辑与两项独立跑马灯开关。\n要求：核对静止态零跑马灯常驻，并输出逐页高清截图对比报告。"
                draft = rewritten
                optimizer.setDemoUndoState(originalDraft: raw, optimizedDraft: rewritten)
            }
        }
        .sheet(isPresented: $showPromptGeneratorSheet) {
            promptGeneratorSheet
        }
        .sheet(isPresented: $showSummarySheet) {
            summarySheet
        }
    }

    // MARK: - Alma-Style Floating Title Capsule Header

    private var chatTopBar: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    store.showStewardStatusCard = true
                } label: {
                    HStack(spacing: 9) {
                        PersonaAvatarView(size: 26, activity: store.personaActivity)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(store.conversationTitle)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                                .lineLimit(1)
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(store.routeKind == .disconnected ? Theme.Status.waiting : Theme.Status.done)
                                    .frame(width: 5.5, height: 5.5)
                                Text(store.routeKind.label)
                                    .font(.caption2)
                                    .foregroundStyle(Theme.Text.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                    .padding(.leading, 8)
                    .padding(.trailing, 14)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.plain)
                .maxminiFloatingCapsuleGlass(interactive: true)
                .layoutPriority(1)

                Spacer(minLength: 4)

                Menu {
                    if store.utilityConfig.features.autoTitle {
                        Button {
                            Task { await store.regenerateConversationTitle() }
                        } label: {
                            Label("Regenerate Title", systemImage: "sparkles")
                        }
                    }
                    if store.utilityConfig.features.sessionSummary {
                        Button {
                            Task { await loadSessionSummary() }
                        } label: {
                            Label("Summarize Session", systemImage: "text.badge.checkmark")
                        }
                    }
                    if store.utilityConfig.features.liveTranslate {
                        Button {
                            store.liveTranslateEnabled.toggle()
                            if store.liveTranslateEnabled, let lastIdx = store.messages.indices.last {
                                Task { await store.translateMessage(at: lastIdx) }
                            }
                        } label: {
                            Label(
                                store.liveTranslateEnabled ? "Disable Live Translate" : "Live Translate (\(store.liveTranslateTargetLang))",
                                systemImage: "globe"
                            )
                        }
                    }
                    Button {
                        store.showScreenPIP.toggle()
                    } label: {
                        Label(store.showScreenPIP ? "Hide Desktop PIP" : "Show Desktop PIP", systemImage: "pip")
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .frame(width: 36, height: 36)
                }
                .buttonStyle(.plain)
                .maxminiFloatingGlass(in: Circle(), interactive: true)
                .accessibilityLabel("Chat Options")
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 6)
        }
    }

    // MARK: - Alma-Style Flat Assistant Prose + Quiet Pill User Bubble

    @ViewBuilder
    private func messageRow(_ msg: ChatMessageItem, index: Int) -> some View {
        if msg.role == "user" {
            HStack(alignment: .bottom) {
                Spacer(minLength: 48)
                Text(msg.markdown)
                    .font(.body)
                    .lineSpacing(3)
                    .foregroundStyle(Theme.Bubble.userText)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        Theme.Bubble.user,
                        in: RoundedRectangle(cornerRadius: 20, style: .continuous)
                    )
                    .contextMenu {
                        Button {
                            copyMarkdown(msg)
                        } label: {
                            Label("Copy Markdown", systemImage: "doc.on.doc")
                        }
                    }
            }
        } else {
            VStack(alignment: .leading, spacing: 10) {
                // Subtle assistant header with one-tap Markdown copy
                HStack(spacing: 7) {
                    PersonaAvatarView(size: 20, activity: msg.isStreaming ? .thinking : .idle, showRing: false)
                    Text(msg.stewardName)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Palette.foreground2)
                    if msg.isStreaming {
                        SunnyOrbView(orbState: .composing, size: .px20, displaySize: 13)
                    }
                    Spacer()
                    Button {
                        copyMarkdown(msg)
                    } label: {
                        Image(systemName: copiedMessageId == msg.id ? "checkmark" : "doc.on.doc")
                            .font(.caption)
                            .foregroundStyle(copiedMessageId == msg.id ? Theme.Status.done : Theme.Text.tertiary)
                            .frame(width: 26, height: 26)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Copy Markdown")

                    if store.utilityConfig.features.liveTranslate {
                        Button {
                            Task { await store.translateMessage(at: index) }
                        } label: {
                            Image(systemName: "translate")
                                .font(.caption)
                                .foregroundStyle(Theme.Text.tertiary)
                                .frame(width: 26, height: 26)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Translate Message")
                    }
                }

                // Compact Alma-style ActivitySegment row
                if (msg.thinkingSummary?.isEmpty == false) || (msg.toolGroupLabel?.isEmpty == false) {
                    DisclosureGroup {
                        VStack(alignment: .leading, spacing: 4) {
                            if let thinking = msg.thinkingSummary, !thinking.isEmpty {
                                Text(thinking)
                                    .font(.caption)
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                        }
                        .padding(.top, 4)
                    } label: {
                        HStack(spacing: 6) {
                            SunnyOrbView(
                                orbState: msg.isStreaming ? .solving : .working,
                                size: .px20,
                                displaySize: 12,
                                paused: !msg.isStreaming
                            )
                            Text(msg.toolGroupLabel ?? "Thinking")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.Text.secondary)
                                .lineLimit(1)
                        }
                    }
                    .tint(Theme.Text.tertiary)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 7)
                    .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                }

                // Flat full-width full-format Markdown directly on canvas
                ProseFlowView(markdown: msg.markdown, isStreaming: msg.isStreaming)
                    .contextMenu {
                        Button {
                            copyMarkdown(msg)
                        } label: {
                            Label("Copy Markdown", systemImage: "doc.on.doc")
                        }
                    }

                if let translated = msg.translatedMarkdown, !translated.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Label("Translation (\(store.liveTranslateTargetLang))", systemImage: "globe")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                        Text(translated)
                            .font(.footnote)
                            .foregroundStyle(Theme.Palette.foreground2)
                            .textSelection(.enabled)
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.Surface.codeBlock, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
                    )
                }

                if !msg.suggestions.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 7) {
                            ForEach(msg.suggestions, id: \.self) { suggestion in
                                Button {
                                    Task { await store.sendMessageToSunny(suggestion) }
                                } label: {
                                    Text(suggestion)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(Theme.Palette.foreground2)
                                        .padding(.horizontal, 11)
                                        .padding(.vertical, 6)
                                        .background(Theme.Personal.chip, in: Capsule())
                                        .overlay(Capsule().strokeBorder(Theme.Personal.chipEdge, lineWidth: 0.5))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func copyMarkdown(_ msg: ChatMessageItem) {
        UIPasteboard.general.string = msg.markdown
        copiedMessageId = msg.id
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            if copiedMessageId == msg.id {
                copiedMessageId = nil
            }
        }
    }

    // MARK: - Alma 2-Row AgentComposerCard (Unified 22pt Continuous Contour, Icon-Only Wand, Native MD Paste)

    private var almaTwoRowComposerBar: some View {
        let canSend = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

        return VStack(spacing: 6) {
            if optimizer.canUndo {
                HStack {
                    Button {
                        SunnyHaptics.lightTap()
                        if let original = optimizer.popUndo() {
                            withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                                draft = original
                            }
                        }
                    } label: {
                        Label("Undo Prompt Optimization", systemImage: "arrow.uturn.backward")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 6)
                            .maxminiFloatingCapsuleGlass(interactive: true)
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.95))
                    .accessibilityIdentifier("chat.optimizer.undo")
                    Spacer()
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.asymmetric(insertion: .scale(scale: 0.88, anchor: .bottomLeading).combined(with: .opacity), removal: .opacity))
            }

            if let err = optimizer.errorMessage {
                Text(err)
                    .font(.caption2)
                    .foregroundStyle(Theme.Status.failed)
                    .padding(.horizontal, Theme.Spacing.gutter)
            }

            GlassEffectContainer(spacing: 6) {
                VStack(alignment: .leading, spacing: 4) {
                    // Row 1: Full-width auto-growing input supporting lossless HTML/RTF -> Markdown paste
                    ZStack(alignment: .topLeading) {
                        if draft.isEmpty {
                            Text("Message Sunny…")
                                .font(.body)
                                .foregroundStyle(Theme.Text.tertiary)
                                .padding(.horizontal, 6)
                                .padding(.top, 6)
                                .allowsHitTesting(false)
                        }
                        MarkdownPasteTextView(
                            text: $draft,
                            placeholder: "Message Sunny…",
                            minLines: 1,
                            maxLines: 5,
                            onTextChange: { newValue in
                                StreamPacer.noteTyping()
                                optimizer.syncDraft(newValue)
                            }
                        )
                    }
                    .padding(.horizontal, 2)

                    // Row 2: Clean monochrome icon-only tools on left, single filled graphite send on right
                    HStack(spacing: 4) {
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
                                    .disabled(!canSend && !optimizer.isOptimizing)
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
                                        ProgressView().controlSize(.small)
                                    } else {
                                        Image(systemName: "wand.and.stars")
                                            .font(.system(size: 15, weight: .medium))
                                    }
                                }
                                .foregroundStyle(Theme.Palette.control)
                                .frame(width: 32, height: 32)
                                .contentShape(Circle())
                            }
                            .accessibilityLabel("Optimize Prompt")
                            .accessibilityIdentifier("chat.composer.optimize")
                        }

                        Button {
                            SunnyHaptics.composerMorphOpen()
                            withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                                isVoiceCapsuleOpen = true
                            }
                        } label: {
                            Image(systemName: "mic")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Theme.Palette.control)
                                .frame(width: 32, height: 32)
                                .contentShape(Circle())
                        }
                        .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                        .accessibilityLabel("Voice Dictation")
                        .accessibilityIdentifier("chat.composer.mic")

                        Spacer()

                        if store.isSunnyActivelyThinkingOrStreaming {
                            HStack(spacing: 5) {
                                SunnyOrbView(orbState: .solving, size: .px20, displaySize: 13)
                                Text("Thinking…")
                                    .font(.caption)
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                            .padding(.trailing, 4)
                        }

                        Button {
                            SunnyHaptics.lightTap()
                            let toSend = draft
                            draft = ""
                            optimizer.clearUndo()
                            Task { await store.sendMessageToSunny(toSend) }
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 14, weight: .bold))
                                .foregroundStyle(canSend ? Theme.Palette.primaryForeground : Theme.Text.tertiary)
                                .frame(width: 34, height: 34)
                                .background(
                                    canSend ? Theme.Palette.primary : Theme.Palette.muted,
                                    in: Circle()
                                )
                        }
                        .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                        .disabled(!canSend)
                        .accessibilityIdentifier("chat.composer.send")
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .maxminiFloatingGlass(in: composerShape)
                .matchedGeometryEffect(id: "sunny.composer.shell", in: composerMorphNS, isSource: true)
                .maxminiMarqueeGlow(
                    activity: composerMarqueeActivity,
                    isEnabled: store.marqueeOnSunnyThinking,
                    cornerRadius: 22
                )
                .animation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion), value: draft)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("chat.composer.container")
                .accessibilityValue(isComposerMarqueeActive ? "marquee:active" : "marquee:idle")
                .padding(.horizontal, Theme.Spacing.gutter)
            }
        }
        .animation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion), value: optimizer.canUndo)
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
            apply: { rewritten in
                SunnyHaptics.copySuccess()
                withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                    draft = rewritten
                }
            }
        )
    }

    private func loadSessionSummary() async {
        showSummarySheet = true
        let pairs = store.messages.map { (role: $0.role, content: $0.markdown) }
        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
            sessionSummaryResult = UtilitySummarizeResultDTO(
                summary: "Summary for \(pairs.count) messages in current Sunny session.",
                bullets: pairs.suffix(3).map { "\($0.role): \(String($0.content.prefix(70)))" },
                suggestedNextSteps: ["核验 iOS 26 模拟器真机截图", "打开远程桌面控制"],
                estimatedTokensSaved: 180,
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
        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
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
                                    draft = step
                                    showSummarySheet = false
                                }
                                .font(.caption)
                            }
                        }
                    }
                } else {
                    ProgressView("Generating summary…")
                }
            }
            .navigationTitle("Session Summary")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { showSummarySheet = false }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Clean Alma-styled Questionnaire Sheet for `ask_user` interactive decisions.
struct QuestionnaireWaveSheet: View {
    let questionnaire: PendingQuestionnaireDTO
    let onSubmit: ([QuestionnaireReplyAnswerDTO]) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selections: [String: Set<String>] = [:]
    @State private var freeTexts: [String: String] = [:]

    var body: some View {
        NavigationStack {
            List {
                ForEach(questionnaire.steps) { step in
                    Section {
                        ForEach(step.options) { opt in
                            let selected = selections[step.id]?.contains(opt.id) ?? false
                            Button {
                                SunnyHaptics.selectionChanged()
                                withAnimation(MotionTokens.resolve(MotionTokens.tactileRelease, reduceMotion: reduceMotion)) {
                                    var set = selections[step.id] ?? []
                                    if step.selectionMode == "multiple" {
                                        if selected { set.remove(opt.id) } else { set.insert(opt.id) }
                                    } else {
                                        set = [opt.id]
                                    }
                                    selections[step.id] = set
                                }
                            } label: {
                                HStack(alignment: .top, spacing: 10) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        if opt.recommended == true {
                                            Text("Recommended")
                                                .font(.system(size: 10.5, weight: .semibold))
                                                .foregroundStyle(Theme.Status.done)
                                                .padding(.horizontal, 6.5)
                                                .padding(.vertical, 2)
                                                .background(Theme.Status.done.opacity(0.12), in: Capsule())
                                        }
                                        Text(opt.label)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(Theme.Text.primary)
                                            .fixedSize(horizontal: false, vertical: true)
                                        if let desc = opt.description {
                                            Text(desc)
                                                .font(.caption)
                                                .foregroundStyle(Theme.Text.secondary)
                                                .fixedSize(horizontal: false, vertical: true)
                                        }
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                        .font(.system(size: 19))
                                        .foregroundStyle(selected ? Theme.Palette.primary : Theme.Text.tertiary)
                                        .contentTransition(.symbolEffect(.replace.downUp.byLayer))
                                        .scaleEffect(selected ? 1.0 : 0.94)
                                        .animation(MotionTokens.resolve(MotionTokens.tactileRelease, reduceMotion: reduceMotion), value: selected)
                                        .padding(.top, 2)
                                }
                                .contentShape(Rectangle())
                                .padding(.vertical, 4)
                            }
                            .buttonStyle(TactilePressableStyle(pressedScale: 0.985))
                        }

                        TextField("Optional note…", text: Binding(
                            get: { freeTexts[step.id] ?? "" },
                            set: { freeTexts[step.id] = $0 }
                        ))
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.primary)
                        .padding(10)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(Theme.Personal.hairline, lineWidth: 0.5)
                        )
                        .padding(.vertical, 2)
                    } header: {
                        Text(step.question)
                            .textCase(nil)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Palette.foreground2)
                    }
                    .listRowBackground(Theme.Surface.cell)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.grouped)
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
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.Text.primary)
                    .accessibilityIdentifier("questionnaire.submit")
                }
            }
        }
    }
}
