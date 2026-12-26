import PhotosUI
import SwiftUI
import ThinkingOrbsKit
#if canImport(Translation)
import Translation
#endif
import UIKit
import UniformTypeIdentifiers

/// Sunny Chat V3 (Alma monochrome editorial craft + full real minimax-code/Bunny Harness):
/// - P0 keyboard dismissal: `.scrollDismissesKeyboard(.interactively)` + bidirectional `isFocused` + non-interfering tap installer
/// - P0 voice fix: single outer composer shell (zero duplicate `isSource: true`) + safe crash-free VoiceDotWaveCapsuleView
/// - Explicit `+` attachment picker (PhotosPicker / Camera / FileImporter) + scrollable preview strip + QuickLook
/// - Apple Native `Translation` for both Markdown replies and Thinking/Reasoning chains
/// - Decision `Auto` effort pill + T3 Code 18pt micro-ring + Touch-Origin MarqueeGlow
struct SunnyChatView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var draft = ""
    @State private var isComposerFocused = false
    @State private var optimizer = PromptOptimizer()
    @State private var translator = SunnyNativeTranslator()
    @State private var isVoiceCapsuleOpen = false
    @State private var marqueeOrigin = MarqueeTriggerOrigin.composerSend
    @State private var marqueeToken: UInt64 = 1

    // Attachment pickers & pending drafts
    @State private var pendingAttachments: [PendingAttachmentDraft] = []
    @State private var showPhotoPicker = false
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var showFileImporter = false
    @State private var showCameraSheet = false

    // Thinking disclosure & UI helpers
    @State private var expandedThinkingIds: Set<String> = []
    @State private var questionnaireSelections: [String: [String: [String]]] = [:]
    @State private var questionnaireFreeText: [String: [String: String]] = [:]
    @State private var showOriginalThinkingIds: Set<String> = []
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

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingAttachments.isEmpty
    }

    private var supportedEfforts: [ThinkingEffortPreference]? {
        if let entry = store.activeCatalogModel {
            if !entry.reasoning || entry.supportedEfforts.isEmpty {
                return nil
            }
            var list: [ThinkingEffortPreference] = [.auto]
            for raw in entry.supportedEfforts {
                let mapped: ThinkingEffortPreference?
                switch raw.lowercased() {
                case "off": mapped = .off
                case "minimal": mapped = .minimal
                case "low": mapped = .low
                case "medium": mapped = .medium
                case "high": mapped = .high
                case "xhigh", "max": mapped = .xhigh
                default: mapped = nil
                }
                if let m = mapped, !list.contains(m) { list.append(m) }
            }
            return list
        }
        guard let cap = store.runtimeConfig?.effortCapability else {
            return [.auto, .low, .medium, .high]
        }
        if cap.kind == "fixed_only" || !cap.supportsEffortControl {
            return nil
        }
        var list: [ThinkingEffortPreference] = [.auto]
        for raw in cap.supportedEfforts {
            let mapped: ThinkingEffortPreference?
            switch raw.lowercased() {
            case "off": mapped = .off
            case "minimal": mapped = .minimal
            case "low": mapped = .low
            case "medium": mapped = .medium
            case "high": mapped = .high
            case "xhigh", "max": mapped = .xhigh
            default: mapped = nil
            }
            if let m = mapped, !list.contains(m) { list.append(m) }
        }
        return list
    }

    private var shouldShowUsageMicroRing: (show: Bool, fraction: Double, warning: Bool) {
        guard let u = store.usageSummary else { return (false, 0, false) }
        let ctxPct = u.sessionContext.fillPercent
        let minRem = u.quotaPools.map(\.remainingPercent).min() ?? 100.0
        if minRem <= 20.0 {
            return (true, max(0.05, (100.0 - minRem) / 100.0), true)
        }
        if ctxPct >= 50.0 {
            return (true, min(1.0, ctxPct / 100.0), ctxPct >= 80.0)
        }
        return (false, 0, false)
    }

    private func bumpOrigin(_ uv: SIMD2<Float>) {
        marqueeToken &+= 1
        marqueeOrigin = MarqueeTriggerOrigin(uv: uv, token: marqueeToken)
    }

    private func dismissKeyboard() {
        isComposerFocused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    var body: some View {
        NavigationStack {
            let mainContent = ScrollViewReader { proxy in
                ZStack(alignment: .bottomTrailing) {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 18) {
                            if !store.pendingPermissions.isEmpty {
                                ForEach(store.pendingPermissions) { req in
                                    permissionCard(req)
                                }
                            }
                            if !store.pendingQuestionnaires.isEmpty {
                                ForEach(store.pendingQuestionnaires) { q in
                                    questionnaireCard(q)
                                }
                            }

                            if store.messages.isEmpty {
                                emptyConversationHero
                            } else {
                                ForEach(Array(store.messages.enumerated()), id: \.element.id) { idx, msg in
                                    messageRow(msg, index: idx)
                                        .id(msg.id)
                                        .background(
                                            GeometryReader { geo in
                                                Color.clear.onChange(of: geo.size.height, initial: true) { _, h in
                                                    if msg.id == latestAssistantMessageId {
                                                        latestAssistantHeight = h
                                                    }
                                                }
                                            }
                                        )
                                }
                            }

                            Color.clear
                                .frame(height: 14)
                                .id("chat-bottom-anchor")
                        }
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .padding(.top, 12)
                        .padding(.bottom, 16)
                        .background(ChatCanvasKeyboardDismissInstaller { isComposerFocused = false })
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .background(Theme.Surface.canvas)
                    .onScrollGeometryChange(for: SmartScrollMetrics.self) { geo in
                        SmartScrollMetrics(
                            contentOffsetY: geo.contentOffset.y,
                            contentHeight: geo.contentSize.height,
                            viewportHeight: geo.containerSize.height,
                            bottomInset: geo.contentInsets.bottom
                        )
                    } action: { _, newMetrics in
                        scrollMetrics = newMetrics
                        if newMetrics.isNearBottom {
                            autoFollowBottom = true
                        } else if newMetrics.distanceFromBottom > 72 {
                            autoFollowBottom = false
                        }
                    }
                    .onChange(of: store.messages.count) { _, _ in
                        if autoFollowBottom {
                            withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
                                proxy.scrollTo("chat-bottom-anchor", anchor: .bottom)
                            }
                        }
                    }
                    .onChange(of: scrollActionToken) { _, _ in
                        guard let target = pendingScrollTarget else { return }
                        withAnimation(MotionTokens.resolve(MotionTokens.criticallyDamped, reduceMotion: reduceMotion)) {
                            proxy.scrollTo(target.id, anchor: target.anchor)
                        }
                    }

                    SmartScrollJumpButton(
                        metrics: scrollMetrics,
                        latestAssistantHeight: latestAssistantHeight,
                        onScrollToLatestReplyTop: {
                            dismissKeyboard()
                            autoFollowBottom = false
                            SunnyHaptics.crystallineTick()
                            if let latestId = latestAssistantMessageId {
                                pendingScrollTarget = (latestId, .top)
                                scrollActionToken = UUID()
                            }
                        },
                        onScrollToConversationTop: {
                            dismissKeyboard()
                            autoFollowBottom = false
                            SunnyHaptics.crystallineTick()
                            if let firstId = store.messages.first?.id {
                                pendingScrollTarget = (firstId, .top)
                                scrollActionToken = UUID()
                            }
                        },
                        onScrollToBottom: {
                            dismissKeyboard()
                            autoFollowBottom = true
                            SunnyHaptics.crystallineTick()
                            pendingScrollTarget = ("chat-bottom-anchor", .bottom)
                            scrollActionToken = UUID()
                        }
                    )
                    .padding(.trailing, 14)
                    .padding(.bottom, 14)
                }
                .overlay(alignment: .top) {
                    LinearGradient(
                        colors: [Theme.Surface.canvas, Theme.Surface.canvas.opacity(0)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 12)
                    .allowsHitTesting(false)
                }
                .overlay(alignment: .bottom) {
                    LinearGradient(
                        colors: [Theme.Surface.canvas.opacity(0), Theme.Surface.canvas],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 16)
                    .allowsHitTesting(false)
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    composerArea
                }
            }
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismissKeyboard()
                        SunnyHaptics.cardMorphOpen()
                        store.showStewardStatusCard = true
                    } label: {
                        HStack(spacing: 8) {
                            PersonaAvatarView(size: 26, activity: store.personaActivity)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(store.conversationTitle)
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .foregroundStyle(Theme.Text.primary)
                                    .lineLimit(1)
                                    .frame(maxWidth: 180, alignment: .leading)
                                HStack(spacing: 4) {
                                    Circle()
                                        .fill(store.routeKind == .disconnected ? Theme.Status.waiting : Theme.Status.done)
                                        .frame(width: 5.5, height: 5.5)
                                    Text(headerSubtitle)
                                        .font(.system(size: 10.5))
                                        .foregroundStyle(Theme.Text.secondary)
                                        .lineLimit(1)
                                }
                            }
                        }
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                    .accessibilityIdentifier("chat.header.steward")
                }

                ToolbarItem(placement: .topBarTrailing) {
                    HStack(spacing: 6) {
                        Menu {
                            Button {
                                dismissKeyboard()
                                SunnyHaptics.crystallineTick()
                                store.showUsageSheet = true
                            } label: {
                                Label("额度与用量", systemImage: "chart.bar.xaxis")
                            }
                            Button {
                                dismissKeyboard()
                                Task { await store.regenerateConversationTitle() }
                            } label: {
                                Label("重新生成标题", systemImage: "text.badge.star")
                            }
                            .disabled(store.routeKind == .disconnected || store.messages.isEmpty)
                            Button {
                                dismissKeyboard()
                                showPromptGeneratorSheet = true
                            } label: {
                                Label("结构化提示词", systemImage: "wand.and.stars")
                            }
                            .disabled(store.routeKind == .disconnected && !store.isUIAuditFixtureMode)
                            Button {
                                dismissKeyboard()
                                Task { await loadSessionSummary() }
                            } label: {
                                Label("摘要本段对话", systemImage: "doc.text.magnifyingglass")
                            }
                            .disabled((store.routeKind == .disconnected && !store.isUIAuditFixtureMode) || store.messages.isEmpty)
                        } label: {
                            Image(systemName: "ellipsis.circle")
                                .font(.system(size: 16, weight: .medium))
                                .foregroundStyle(Theme.Palette.control)
                        }
                        .accessibilityIdentifier("chat.header.utilityMenu")

                        Button {
                            dismissKeyboard()
                            SunnyHaptics.crystallineTick()
                            store.showSettingsSheet = true
                        } label: {
                            Image(systemName: "gearshape")
                                .font(.system(size: 16, weight: .medium))
                                .foregroundStyle(Theme.Palette.control)
                        }
                        .accessibilityIdentifier("chat.header.settings")
                    }
                }
            }
            .photosPicker(
                isPresented: $showPhotoPicker,
                selection: $selectedPhotoItems,
                maxSelectionCount: 6,
                matching: .images
            )
            .onChange(of: selectedPhotoItems) { _, items in
                guard !items.isEmpty else { return }
                Task { await ingestPhotoItems(items) }
            }
            .fileImporter(
                isPresented: $showFileImporter,
                allowedContentTypes: [.item],
                allowsMultipleSelection: true
            ) { result in
                handleFileImport(result)
            }
            .sheet(isPresented: $showCameraSheet) {
                SunnyCameraPickerSheet { imageData in
                    if let imageData {
                        let name = "photo-\(Int(Date().timeIntervalSince1970)).jpg"
                        pendingAttachments.append(
                            PendingAttachmentDraft(name: name, mimeType: "image/jpeg", data: imageData, isImage: true)
                        )
                        SunnyHaptics.crystallineTick()
                    }
                    showCameraSheet = false
                }
                .ignoresSafeArea()
            }
            .sheet(isPresented: $showPromptGeneratorSheet) { promptGeneratorSheet }
            .sheet(isPresented: $showSummarySheet) { summarySheet }
            .onAppear {
                if store.auditShowPendingAttachments && pendingAttachments.isEmpty {
                    seedAuditPendingAttachments()
                }
                if store.auditOpenVoiceCapsule || store.pendingVoiceAutoLaunch {
                    store.pendingVoiceAutoLaunch = false
                    isVoiceCapsuleOpen = true
                }
                if store.isUIAuditFixtureMode, let firstA = store.messages.last(where: { $0.role == "assistant" }) {
                    expandedThinkingIds.insert(firstA.id)
                }
            }
            .onChange(of: store.pendingVoiceAutoLaunch) { _, shouldOpen in
                if shouldOpen {
                    store.pendingVoiceAutoLaunch = false
                    openVoiceCapsule()
                }
            }

            #if canImport(Translation)
            mainContent
                .translationTask(translator.translationConfiguration) { session in
                    await translator.perform(using: session)
                }
            #else
            mainContent
            #endif
        }
    }

    private var headerSubtitle: String {
        if store.routeKind == .disconnected {
            return "未连接宿主机"
        }
        let host = store.hostDisplayName.isEmpty ? store.routeKind.label : store.hostDisplayName
        return "\(host) · \(store.personaActivity.localizedLabel)"
    }

    // MARK: - Empty State

    private var emptyConversationHero: some View {
        VStack(spacing: 14) {
            Spacer(minLength: 56)
            PersonaAvatarView(size: 56, activity: store.personaActivity)
            Text("你好，我是 Sunny")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.Text.primary)
            Text(store.routeKind == .disconnected
                 ? "宿主机暂未连接，请轻点右上角设置完成配对或重连。"
                 : "随时发文字、语音或图片文件给我，我会在电脑上直接替你处理。")
                .font(.system(size: 13.5))
                .foregroundStyle(Theme.Text.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
            if store.routeKind == .disconnected {
                Button {
                    SunnyHaptics.crystallineTick()
                    store.showPairingSheet = true
                } label: {
                    Text("连接宿主机")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 9)
                        .background(Theme.Palette.primary, in: Capsule())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
    }

    // MARK: - Message Rows

    @ViewBuilder
    private func messageRow(_ msg: ChatMessageItem, index: Int) -> some View {
        if msg.role == "user" {
            HStack {
                Spacer(minLength: 44)
                VStack(alignment: .trailing, spacing: 6) {
                    if !msg.attachments.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(msg.attachments) { att in
                                    Button {
                                        SunnyHaptics.crystallineTick()
                                        Task { await store.openQuickLook(forAttachment: att) }
                                    } label: {
                                        HStack(spacing: 5) {
                                            Image(systemName: att.isImage ? "photo" : "doc.text")
                                                .font(.system(size: 11, weight: .medium))
                                            Text(att.name)
                                                .font(.system(size: 11.5, weight: .medium))
                                                .lineLimit(1)
                                        }
                                        .foregroundStyle(Theme.Text.primary)
                                        .padding(.horizontal, 9)
                                        .padding(.vertical, 5)
                                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                                .stroke(Theme.Palette.border, lineWidth: 0.5)
                                        )
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }

                    if !msg.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        ProseFlowView(markdown: msg.markdown, isStreaming: false)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .background(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .fill(Theme.Bubble.user)
                            )
                            .contextMenu {
                                Button {
                                    UIPasteboard.general.string = msg.markdown
                                    SunnyHaptics.messageLaunch()
                                    markCopied(msg.id)
                                } label: {
                                    Label("复制 Markdown", systemImage: "doc.on.doc")
                                }
                            }
                    }
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 9) {
                // Assistant header
                HStack(spacing: 8) {
                    PersonaAvatarView(size: 22, activity: msg.isStreaming ? .thinking : .idle, showRing: false)
                    Text(msg.stewardName)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.Text.primary)
                    if let toolLabel = msg.toolGroupLabel, !toolLabel.isEmpty {
                        Text(toolLabel)
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(Theme.Palette.foreground2)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 2.5)
                            .background(Theme.Palette.secondary, in: Capsule())
                    }
                    Spacer()
                    if msg.isStreaming {
                        SunnyOrbView(activity: .thinking, displaySize: 16)
                    }
                }

                // Thinking / Reasoning disclosure bar with Auto effort badge + Apple Native Translation
                if hasThinkingSection(msg) {
                    thinkingDisclosureBlock(msg, index: index)
                }

                // Main Markdown prose
                if !msg.markdown.isEmpty {
                    ProseFlowView(markdown: msg.markdown, isStreaming: msg.isStreaming)
                }

                // Translated message prose (Apple Native Translation preserving full Markdown)
                if let translated = msg.translatedMarkdown, !translated.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 5) {
                            Image(systemName: "translate")
                                .font(.system(size: 10.5, weight: .medium))
                            Text("Apple 端侧译文")
                                .font(.system(size: 11, weight: .medium))
                            Spacer()
                            Button("收起") {
                                store.messages[index].translatedMarkdown = nil
                            }
                            .font(.system(size: 11))
                        }
                        .foregroundStyle(Theme.Text.secondary)

                        ProseFlowView(markdown: translated, isStreaming: false)
                    }
                    .padding(12)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(Theme.Palette.border, lineWidth: 0.5)
                    )
                }

                // Quiet assistant action row (Copy Markdown + Apple Translate)
                if !msg.isStreaming && !msg.markdown.isEmpty {
                    HStack(spacing: 14) {
                        Button {
                            UIPasteboard.general.string = msg.markdown
                            SunnyHaptics.messageLaunch()
                            markCopied(msg.id)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: copiedMessageId == msg.id ? "checkmark" : "doc.on.doc")
                                Text(copiedMessageId == msg.id ? "已复制" : "复制")
                            }
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Theme.Text.secondary)
                        }
                        .buttonStyle(.plain)

                        Button {
                            SunnyHaptics.crystallineTick()
                            translateMessageBody(at: index)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "translate")
                                Text(msg.translatedMarkdown == nil ? "翻译" : "原文")
                            }
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Theme.Text.secondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("chat.message.translate.\(msg.id)")
                    }
                    .padding(.top, 2)
                }

                // Quick follow-up suggestion chips
                if !msg.suggestions.isEmpty && !msg.isStreaming {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 7) {
                            ForEach(msg.suggestions, id: \.self) { s in
                                Button {
                                    dismissKeyboard()
                                    SunnyHaptics.crystallineTick()
                                    draft = s
                                } label: {
                                    Text(s)
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(Theme.Palette.foreground2)
                                        .padding(.horizontal, 11)
                                        .padding(.vertical, 6)
                                        .background(Theme.Palette.secondary, in: Capsule())
                                }
                                .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                            }
                        }
                    }
                }
            }
        }
    }

    private func hasThinkingSection(_ msg: ChatMessageItem) -> Bool {
        let hasText = !(msg.thinkingText ?? "").isEmpty || !(msg.thinkingSummary ?? "").isEmpty
        let hasEffort = !(msg.effortResolved ?? "").isEmpty
        return hasText || hasEffort
    }

    private func thinkingHeaderTitle(_ msg: ChatMessageItem) -> String {
        let base = msg.isStreaming ? "思考中" : "思考过程"
        guard let resolved = msg.effortResolved, !resolved.isEmpty else {
            return msg.isStreaming ? "思考中…" : "思考过程"
        }
        let label = ThinkingEffortPreference.chineseLabel(forResolved: resolved)
        if msg.effortMode == "auto" {
            return msg.isStreaming ? "思考中 · Auto (\(label))" : "思考过程 · Auto · \(label)"
        }
        return "\(base) · \(label)"
    }

    @ViewBuilder
    private func thinkingDisclosureBlock(_ msg: ChatMessageItem, index: Int) -> some View {
        let isExpanded = expandedThinkingIds.contains(msg.id)
        let rawThinking = (msg.thinkingText?.isEmpty == false ? msg.thinkingText : msg.thinkingSummary) ?? ""
        let showingTranslated = (msg.translatedThinking != nil) && !showOriginalThinkingIds.contains(msg.id)

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Button {
                    SunnyHaptics.crystallineTick()
                    withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                        if isExpanded {
                            expandedThinkingIds.remove(msg.id)
                        } else {
                            expandedThinkingIds.insert(msg.id)
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Theme.Text.secondary)
                        Text(thinkingHeaderTitle(msg))
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.Palette.foreground2)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat.thinking.toggle.\(msg.id)")

                Spacer(minLength: 6)

                if isExpanded, let reason = msg.effortReason, !reason.isEmpty {
                    let msSuffix = (msg.effortLatencyMs ?? 0) > 0 ? " · \(msg.effortLatencyMs!)ms" : ""
                    Text("\(reason)\(msSuffix)")
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }

                if !rawThinking.isEmpty {
                    Button {
                        SunnyHaptics.crystallineTick()
                        translateThinking(at: index)
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "translate")
                                .font(.system(size: 10.5, weight: .medium))
                            if msg.isTranslatingThinking {
                                ProgressView().controlSize(.mini)
                            } else if showingTranslated {
                                Text("译")
                                    .font(.system(size: 10, weight: .semibold))
                            }
                        }
                        .foregroundStyle(showingTranslated ? Theme.Text.primary : Theme.Text.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(Theme.Palette.secondary.opacity(0.8), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat.thinking.translate.\(msg.id)")
                }
            }

            if isExpanded && !rawThinking.isEmpty {
                let displayText = showingTranslated ? (msg.translatedThinking ?? rawThinking) : rawThinking
                Text(displayText)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.Text.secondary)
                    .lineSpacing(3)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(Theme.Palette.line2, lineWidth: 0.5)
                    )
            }
        }
    }

    // MARK: - Single Outer Composer Shell (Zero Duplicate matchedGeometryEffect isSource)

    private var composerArea: some View {
        VStack(spacing: 8) {
            if let banner = translator.statusBanner, !banner.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "info.circle")
                    Text(banner)
                        .font(.caption)
                    Spacer()
                    Button("关闭") { translator.statusBanner = nil }
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(Theme.Text.secondary)
                .padding(.horizontal, 14)
            }

            if isVoiceCapsuleOpen {
                VoiceDotWaveCapsuleView(
                    marqueeEnabled: store.marqueeOnVoiceListening,
                    isAuditMode: store.isUIAuditFixtureMode,
                    onCancel: {
                        SunnyHaptics.voiceCueStop()
                        withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                            isVoiceCapsuleOpen = false
                        }
                    },
                    onCommit: { transcript in
                        SunnyHaptics.voiceCueStop()
                        let clean = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !clean.isEmpty {
                            draft = draft.isEmpty ? clean : "\(draft) \(clean)"
                        }
                        withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                            isVoiceCapsuleOpen = false
                        }
                    }
                )
                .padding(.horizontal, 14)
                .transition(.opacity.combined(with: .scale(scale: 0.98)))
            } else {
                almaTwoRowComposerBar
                    .padding(.horizontal, 14)
                    .transition(.opacity.combined(with: .scale(scale: 0.98)))
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 10)
    }

    private var almaTwoRowComposerBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Scrollable pending attachment preview strip above text input
            if !pendingAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(pendingAttachments) { item in
                            pendingAttachmentChip(item)
                        }
                    }
                    .padding(.top, 2)
                }
                .accessibilityIdentifier("chat.composer.attachmentStrip")
            }

            // Row 1: Auto-growing transparent MarkdownPasteTextView
            ZStack(alignment: .topLeading) {
                if draft.isEmpty {
                    Text("向 Sunny 发消息…")
                        .font(.body)
                        .foregroundStyle(Theme.Text.secondary)
                        .padding(.top, 6)
                        .padding(.leading, 6)
                        .allowsHitTesting(false)
                }
                MarkdownPasteTextView(
                    text: $draft,
                    isFocused: $isComposerFocused,
                    placeholder: "向 Sunny 发消息…",
                    minLines: 1,
                    maxLines: 5,
                    onTextChange: { updated in
                        optimizer.syncDraft(updated)
                    }
                )
            }

            // Row 2: Explicit '+' Attachment button + Wand + Voice + Auto Effort + optional T3 micro-ring + Send
            HStack(spacing: 8) {
                // 1. Explicit '+' attachment picker menu (Photos / Camera / Files)
                Menu {
                    Button {
                        dismissKeyboard()
                        SunnyHaptics.crystallineTick()
                        showPhotoPicker = true
                    } label: {
                        Label("选择照片", systemImage: "photo.on.rectangle.angled")
                    }

                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button {
                            dismissKeyboard()
                            SunnyHaptics.crystallineTick()
                            showCameraSheet = true
                        } label: {
                            Label("拍照", systemImage: "camera")
                        }
                    }

                    Button {
                        dismissKeyboard()
                        SunnyHaptics.crystallineTick()
                        showFileImporter = true
                    } label: {
                        Label("选取文件", systemImage: "doc")
                    }
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.Palette.foreground)
                        .frame(width: 34, height: 34)
                        .background(Theme.Palette.secondary, in: Circle())
                }
                .accessibilityIdentifier("chat.composer.attachments")

                // 2. Magic wand prompt optimizer (icon-only)
                Button {
                    dismissKeyboard()
                    bumpOrigin(SIMD2<Float>(0.18, 0.76))
                    SunnyHaptics.cardMorphOpen()
                    triggerPromptOptimize()
                } label: {
                    Group {
                        if optimizer.isOptimizing {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "wand.and.stars")
                                .font(.system(size: 14.5, weight: .medium))
                        }
                    }
                    .foregroundStyle(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Theme.Text.secondary : Theme.Palette.foreground)
                    .frame(width: 34, height: 34)
                    .background(Theme.Palette.secondary, in: Circle())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (store.routeKind == .disconnected && !store.isUIAuditFixtureMode))
                .accessibilityIdentifier("chat.composer.optimize")

                // 3. Voice dot-wave capsule trigger
                Button {
                    openVoiceCapsule()
                } label: {
                    Image(systemName: "mic.fill")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Theme.Palette.foreground)
                        .frame(width: 34, height: 34)
                        .background(Theme.Palette.secondary, in: Circle())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                .accessibilityIdentifier("chat.composer.voice")

                // 3.5 Quick Model Switcher Capsule [◈ 模型名 ▾] (real-time linkage with effort)
                Button {
                    dismissKeyboard()
                    SunnyHaptics.crystallineTick()
                    store.showModelPickerSheet = true
                } label: {
                    HStack(spacing: 4) {
                        Text("◈")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Color(red: 0.847, green: 0.725, blue: 0.557))
                        Text(store.activeModelShortName)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                            .frame(maxWidth: 118, alignment: .leading)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8.5, weight: .semibold))
                            .foregroundStyle(Theme.Text.secondary)
                    }
                    .padding(.horizontal, 9)
                    .frame(height: 30)
                    .background(Theme.Personal.well, in: Capsule())
                    .overlay(Capsule().strokeBorder(Theme.Palette.border, lineWidth: 0.5))
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.94))
                .accessibilityIdentifier("chat.composer.modelPicker")

                // 4. Decision Auto thinking effort capsule (hidden for fixed_only models)
                if let tiers = supportedEfforts {
                    Menu {
                        ForEach(tiers, id: \.self) { tier in
                            Button {
                                SunnyHaptics.crystallineTick()
                                store.selectedEffort = tier
                            } label: {
                                HStack {
                                    Text(tier.chineseLabel)
                                    if store.selectedEffort == tier {
                                        Image(systemName: "checkmark")
                                    }
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 10.5, weight: .medium))
                            Text(store.selectedEffort.shortBadge)
                                .font(.system(size: 12, weight: .medium))
                        }
                        .foregroundStyle(Theme.Palette.foreground2)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Theme.Personal.well, in: Capsule())
                        .overlay(Capsule().stroke(Theme.Palette.border, lineWidth: 0.5))
                    }
                    .accessibilityIdentifier("chat.composer.effort")
                }

                Spacer(minLength: 4)

                // 5. Subtle 18pt T3 Code micro-ring (only when context >= 50% or quota <= 20%)
                let ring = shouldShowUsageMicroRing
                if ring.show {
                    Button {
                        dismissKeyboard()
                        SunnyHaptics.crystallineTick()
                        store.showUsageSheet = true
                    } label: {
                        ComposerUsageMicroRing(fillFraction: ring.fraction, isWarning: ring.warning)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat.composer.usageRing")
                }

                // 6. Send button
                Button {
                    sendCurrentDraft()
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(canSend ? Theme.Palette.primaryForeground : Theme.Text.secondary)
                        .frame(width: 34, height: 34)
                        .background(
                            Circle().fill(canSend ? Theme.Palette.primary : Theme.Palette.secondary)
                        )
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.90))
                .disabled(!canSend)
                .accessibilityIdentifier("chat.composer.send")
            }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .background(
            composerShape
                .fill(Theme.Personal.glass)
                .overlay(composerShape.stroke(Theme.Personal.glassEdge, lineWidth: 0.5))
                .shadow(color: Color.black.opacity(0.08), radius: 12, y: 4)
        )
        .maxminiMarqueeGlow(
            activity: composerMarqueeActivity,
            isEnabled: store.marqueeOnSunnyThinking,
            cornerRadius: 22,
            lineWidth: 1.85,
            glowFalloff: 5.5,
            triggerOrigin: marqueeOrigin
        )
        .accessibilityIdentifier("chat.composer.shell")
    }

    private func pendingAttachmentChip(_ item: PendingAttachmentDraft) -> some View {
        HStack(spacing: 7) {
            if item.isImage, let uiImg = UIImage(data: item.data) {
                Image(uiImage: uiImg)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 30, height: 30)
                    .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            } else {
                Image(systemName: item.isImage ? "photo" : "doc.text")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.Palette.foreground2)
                    .frame(width: 28, height: 28)
                    .background(Theme.Palette.secondary, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(item.name)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .frame(maxWidth: 120, alignment: .leading)
                Text(item.formattedSize)
                    .font(.system(size: 10))
                    .monospacedDigit()
                    .foregroundStyle(Theme.Text.secondary)
            }
            Button {
                SunnyHaptics.crystallineTick()
                pendingAttachments.removeAll { $0.id == item.id }
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.Text.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .stroke(Theme.Palette.border, lineWidth: 0.5)
        )
    }

    // MARK: - Actions

    private func openVoiceCapsule() {
        dismissKeyboard()
        bumpOrigin(SIMD2<Float>(0.28, 0.76))
        SunnyHaptics.voiceCueStart()
        withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
            isVoiceCapsuleOpen = true
        }
    }

    private func sendCurrentDraft() {
        guard canSend else { return }
        dismissKeyboard()
        bumpOrigin(SIMD2<Float>(0.93, 0.76))
        SunnyHaptics.messageLaunch()
        let textToSend = draft
        let attsToSend = pendingAttachments
        draft = ""
        pendingAttachments = []
        optimizer.clearUndo()
        Task {
            await store.sendMessageToSunny(textToSend, spaceId: store.activeSpaceId, pendingAttachments: attsToSend)
        }
    }

    private func triggerPromptOptimize() {
        let current = draft
        optimizer.toggleOptimize(
            draft: current,
            run: { text in
                if await MainActor.run(body: { store.isUIAuditFixtureMode }) {
                    return text + "（按规范核验并输出简洁中文结论）"
                }
                let res = try await store.client.optimizePrompt(draft: text, mode: "chat")
                return res.optimizedPrompt
            },
            currentText: { draft },
            apply: { optimized in
                draft = optimized
                SunnyHaptics.cardMorphOpen()
            }
        )
    }

    private func translateMessageBody(at index: Int) {
        guard store.messages.indices.contains(index) else { return }
        let msg = store.messages[index]
        if msg.translatedMarkdown != nil {
            store.messages[index].translatedMarkdown = nil
            return
        }
        let hostClient = store.client
        let isConnected = store.routeKind != .disconnected
        translator.requestMessageTranslation(
            messageId: msg.id,
            markdown: msg.markdown,
            isAuditMode: store.isUIAuditFixtureMode,
            hostFallback: isConnected ? { blocks, targetLang in
                try? await hostClient.utilityTranslate(blocks: blocks, targetLanguage: targetLang).translations.compactMap { $0 }
            } : nil
        ) { translated in
            if let idx = store.messages.firstIndex(where: { $0.id == msg.id }) {
                store.messages[idx].translatedMarkdown = translated
            }
        }
    }

    private func translateThinking(at index: Int) {
        guard store.messages.indices.contains(index) else { return }
        let msg = store.messages[index]
        expandedThinkingIds.insert(msg.id)

        if msg.translatedThinking != nil {
            if showOriginalThinkingIds.contains(msg.id) {
                showOriginalThinkingIds.remove(msg.id)
            } else {
                showOriginalThinkingIds.insert(msg.id)
            }
            return
        }

        let source = (msg.thinkingText?.isEmpty == false ? msg.thinkingText : msg.thinkingSummary) ?? ""
        guard !source.isEmpty else { return }
        store.messages[index].isTranslatingThinking = true
        let hostClient = store.client
        let isConnected = store.routeKind != .disconnected

        translator.requestThinkingTranslation(
            messageId: msg.id,
            thinkingText: source,
            isAuditMode: store.isUIAuditFixtureMode,
            hostFallback: isConnected ? { blocks, targetLang in
                try? await hostClient.utilityTranslate(blocks: blocks, targetLanguage: targetLang).translations.compactMap { $0 }
            } : nil
        ) { translated in
            if let idx = store.messages.firstIndex(where: { $0.id == msg.id }) {
                store.messages[idx].translatedThinking = translated
                store.messages[idx].isTranslatingThinking = false
                showOriginalThinkingIds.remove(msg.id)
            }
        }
    }

    private func ingestPhotoItems(_ items: [PhotosPickerItem]) async {
        for item in items {
            if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
                let name = "image-\(UUID().uuidString.prefix(6)).jpg"
                pendingAttachments.append(
                    PendingAttachmentDraft(name: name, mimeType: "image/jpeg", data: data, isImage: true)
                )
            }
        }
        selectedPhotoItems = []
        SunnyHaptics.crystallineTick()
    }

    private func handleFileImport(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result else { return }
        for url in urls {
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url), !data.isEmpty else { continue }
            if data.count > 20 * 1024 * 1024 {
                store.showToast("文件 \(url.lastPathComponent) 超过 20 MB 上限")
                continue
            }
            let ext = url.pathExtension.lowercased()
            let utType = UTType(filenameExtension: ext)
            let mime = utType?.preferredMIMEType ?? "application/octet-stream"
            let isImage = mime.hasPrefix("image/") || ["png", "jpg", "jpeg", "webp", "gif", "heic"].contains(ext)
            pendingAttachments.append(
                PendingAttachmentDraft(name: url.lastPathComponent, mimeType: mime, data: data, isImage: isImage)
            )
        }
        SunnyHaptics.crystallineTick()
    }

    private func seedAuditPendingAttachments() {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64))
        let imgData = renderer.pngData { ctx in
            UIColor(hex: 0x2A292E).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
            UIColor(hex: 0xE4C596).setFill()
            ctx.cgContext.fillEllipse(in: CGRect(x: 16, y: 16, width: 32, height: 32))
        }
        pendingAttachments = [
            PendingAttachmentDraft(name: "astrolabe-preview.png", mimeType: "image/png", data: imgData, isImage: true),
            PendingAttachmentDraft(name: "v3-release-notes.md", mimeType: "text/markdown", data: Data("# Sunny v0.3.0\n".utf8), isImage: false),
        ]
    }

    private func markCopied(_ id: String) {
        copiedMessageId = id
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            if copiedMessageId == id { copiedMessageId = nil }
        }
    }

    private func loadSessionSummary() async {
        if store.isUIAuditFixtureMode {
            sessionSummaryResult = UtilitySummarizeResultDTO(
                summary: "本段对话完成了 Magpie 自动接入核验与多模态附件链路验证。",
                bullets: ["Magpie 3425 端口已自动连通", "图片与日志文件真实进入多模态上下文", "Auto 判档已选定高推理深度"],
                suggestedNextSteps: ["核验 iOS 26 模拟器截图", "安装 SideStore 2-App-ID 打包"],
                estimatedTokensSaved: 1840,
                source: "remote-model",
                provider: "local-proxy",
                model: "deepseek-v4.1-flash-free",
                latencyMs: 210,
                fallbackReason: nil
            )
            showSummarySheet = true
            return
        }
        guard store.routeKind != .disconnected else {
            store.showToast("宿主机未连接")
            return
        }
        let msgs = store.messages.map { (role: $0.role, content: $0.markdown) }
        if let res = try? await store.client.summarizeSession(sessionId: store.mainSessionId, messages: msgs) {
            sessionSummaryResult = res
            showSummarySheet = true
        }
    }

    // MARK: - Approval & Questionnaire Cards + Auxiliary Sheets

    private func permissionCard(_ req: PendingPermissionDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "shield.lefthalf.filled")
                    .foregroundStyle(Theme.Status.waiting)
                Text("需要审批 · \(req.toolName)")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                if req.riskLevel.lowercased() == "high" {
                    Text("高危 · 仅单次")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.Status.failed)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Theme.Status.failed.opacity(0.14), in: Capsule())
                }
                Spacer()
            }
            Text(req.summary)
                .font(.footnote)
                .foregroundStyle(Theme.Palette.foreground2)
            if let cmd = req.commandLine, !cmd.isEmpty {
                Text(cmd)
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.primary)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            HStack(spacing: 8) {
                Button("批准一次") { Task { await store.decidePermission(req, decision: "allowOnce") } }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.Palette.primary)
                if req.canAllowAlways {
                    Button("本会话允许") { Task { await store.decidePermission(req, decision: "allowAlways") } }
                        .buttonStyle(.bordered)
                }
                Button("拒绝", role: .destructive) { Task { await store.decidePermission(req, decision: "deny") } }
                    .buttonStyle(.bordered)
            }
        }
        .padding(14)
        .background(Theme.Personal.glass, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.Personal.glassEdge, lineWidth: 0.5))
    }

    private func questionnaireCard(_ q: PendingQuestionnaireDTO) -> some View {
        let qId = q.requestId
        let allStepsAnswered = q.steps.allSatisfy { step in
            let sel = questionnaireSelections[qId]?[step.id] ?? []
            let ft = (questionnaireFreeText[qId]?[step.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return !sel.isEmpty || !ft.isEmpty
        }

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(q.title.isEmpty ? "请完成以下确认" : q.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("共 \(q.steps.count) 题")
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.secondary)
            }

            ForEach(Array(q.steps.enumerated()), id: \.element.id) { idx, step in
                let isMulti = step.selectionMode.lowercased() == "multiple"
                let currentSelected = questionnaireSelections[qId]?[step.id] ?? []
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 4) {
                        Text("\(idx + 1). \(step.question)")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                        if isMulti {
                            Text("多选")
                                .font(.caption2)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    ForEach(step.options) { opt in
                        let isSelected = currentSelected.contains(opt.id)
                        Button {
                            SunnyHaptics.crystallineTick()
                            var byStep = questionnaireSelections[qId] ?? [:]
                            if isMulti {
                                var list = byStep[step.id] ?? []
                                if let pos = list.firstIndex(of: opt.id) {
                                    list.remove(at: pos)
                                } else {
                                    list.append(opt.id)
                                }
                                byStep[step.id] = list
                            } else {
                                byStep[step.id] = [opt.id]
                            }
                            questionnaireSelections[qId] = byStep
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: isMulti ? (isSelected ? "checkmark.square.fill" : "square") : (isSelected ? "largecircle.fill.circle" : "circle"))
                                    .font(.system(size: 13))
                                    .foregroundStyle(isSelected ? Theme.Status.done : Theme.Text.secondary)
                                Text(opt.label)
                                    .font(.footnote.weight(isSelected ? .semibold : .regular))
                                    .foregroundStyle(Theme.Text.primary)
                                Spacer()
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(
                                isSelected ? Theme.Palette.secondary : Theme.Personal.well,
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(isSelected ? Theme.Palette.border : Color.clear, lineWidth: 0.75)
                            )
                        }
                        .buttonStyle(.plain)
                    }

                    TextField(
                        "可选：补充文字说明…",
                        text: Binding(
                            get: { questionnaireFreeText[qId]?[step.id] ?? "" },
                            set: { val in
                                var map = questionnaireFreeText[qId] ?? [:]
                                map[step.id] = val
                                questionnaireFreeText[qId] = map
                            }
                        )
                    )
                    .font(.caption)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
            }

            HStack(spacing: 10) {
                Button {
                    let payload = q.steps.map { step -> QuestionnaireReplyAnswerDTO in
                        let sel = questionnaireSelections[qId]?[step.id] ?? []
                        let ft = (questionnaireFreeText[qId]?[step.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                        return QuestionnaireReplyAnswerDTO(
                            stepId: step.id,
                            selectedOptionIds: sel,
                            freeText: ft.isEmpty ? nil : ft
                        )
                    }
                    Task {
                        let ok = await store.submitQuestionnaire(q, answers: payload)
                        if ok {
                            questionnaireSelections.removeValue(forKey: qId)
                            questionnaireFreeText.removeValue(forKey: qId)
                        }
                    }
                } label: {
                    Text("提交回答")
                        .font(.footnote.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.Palette.primary)
                .disabled(!allStepsAnswered)
                .accessibilityIdentifier("questionnaire.submit.\(qId)")
            }
        }
        .padding(14)
        .background(Theme.Personal.glass, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.Personal.glassEdge, lineWidth: 0.5))
    }

    private var promptGeneratorSheet: some View {
        NavigationStack {
            Form {
                Section("目标描述") {
                    TextField("例如：分析最近的崩溃日志并给出修复方案", text: $promptGoalInput, axis: .vertical)
                        .lineLimit(3...6)
                    Picker("类型", selection: $promptKind) {
                        Text("任务").tag("task")
                        Text("代码").tag("code")
                        Text("调研").tag("research")
                    }
                    .pickerStyle(.segmented)
                }
            }
            .navigationTitle("生成结构化提示词")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { showPromptGeneratorSheet = false }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("生成") {
                        isGeneratingPrompt = true
                        Task {
                            defer { isGeneratingPrompt = false }
                            if let res = try? await store.client.generatePrompt(goal: promptGoalInput, kind: promptKind) {
                                draft = res.prompt
                                SunnyHaptics.cardMorphOpen()
                                showPromptGeneratorSheet = false
                            } else {
                                store.showToast("宿主机未连接或生成失败")
                            }
                        }
                    }
                    .disabled(promptGoalInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isGeneratingPrompt)
                }
            }
        }
    }

    private var summarySheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let res = sessionSummaryResult {
                        Text(res.summary)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                        ForEach(res.bullets, id: \.self) { bullet in
                            Text("• \(bullet)")
                                .font(.footnote)
                                .foregroundStyle(Theme.Palette.foreground2)
                        }
                    }
                }
                .padding(18)
            }
            .navigationTitle("对话摘要")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") { showSummarySheet = false }
                }
            }
        }
    }
}

/// Minimal camera picker wrapper for taking a photo directly from SunnyChatView.
private struct SunnyCameraPickerSheet: UIViewControllerRepresentable {
    let onComplete: (Data?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onComplete: onComplete) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    @MainActor
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onComplete: (Data?) -> Void
        init(onComplete: @escaping (Data?) -> Void) { self.onComplete = onComplete }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let img = info[.originalImage] as? UIImage
            onComplete(img?.jpegData(compressionQuality: 0.86))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onComplete(nil)
        }
    }
}
