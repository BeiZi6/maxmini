import SwiftUI
import ThinkingOrbsKit

struct WorkbenchView: View {
    @Environment(AppStore.self) private var store

    @State private var searchText = ""
    @State private var isSearching = false
    @State private var collapsedSpaces: Set<String> = []
    @State private var selectedSpaceForEnded: SpaceWorkbenchCardDTO?
    @State private var selectedTaskForDetail: ActiveTaskNodeDTO?
    @State private var copiedPromptInline = false

    private var filteredInProgress: [SpaceWorkbenchCardDTO] {
        guard !searchText.trimmingCharacters(in: .whitespaces).isEmpty else {
            return store.workbench.inProgressSpaces
        }
        let q = searchText.lowercased()
        return store.workbench.inProgressSpaces.filter {
            $0.name.lowercased().contains(q)
                || $0.latestProgress.lowercased().contains(q)
                || $0.activeTasks.contains(where: { $0.title.lowercased().contains(q) })
        }
    }

    private var filteredInactive: [SpaceCompactItemDTO] {
        guard !searchText.trimmingCharacters(in: .whitespaces).isEmpty else {
            return store.workbench.inactiveSpaces
        }
        let q = searchText.lowercased()
        return store.workbench.inactiveSpaces.filter {
            $0.name.lowercased().contains(q) || $0.latestProgress.lowercased().contains(q)
        }
    }

    var body: some View {
        ZStack(alignment: .top) {
            MaxminiPalette.canvasBackground.ignoresSafeArea()

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    Color.clear.frame(height: 58)

                    HStack(spacing: 12) {
                        Text("My items")
                            .font(.title2.weight(.bold))
                            .foregroundStyle(MaxminiPalette.primaryText)

                        Spacer()

                        Button {
                            withAnimation(.snappy) { isSearching.toggle() }
                        } label: {
                            Image(systemName: "magnifyingglass")
                                .font(.body.weight(.medium))
                                .foregroundStyle(MaxminiPalette.secondaryText)
                                .frame(width: 34, height: 34)
                        }
                        .buttonStyle(.plain)

                        Button {
                            store.activeSpaceId = nil
                            store.selectedTab = .sunny
                        } label: {
                            Image(systemName: "plus")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.secondaryText)
                                .frame(width: 34, height: 34)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, 18)

                    if isSearching {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .foregroundStyle(MaxminiPalette.mutedText)
                            TextField("Search items or subtasks…", text: $searchText)
                                .foregroundStyle(MaxminiPalette.primaryText)
                            if !searchText.isEmpty {
                                Button {
                                    searchText = ""
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .foregroundStyle(MaxminiPalette.mutedText)
                                }
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .padding(.horizontal, 18)
                    }

                    if !store.pendingPermissions.isEmpty || !store.pendingQuestionnaires.isEmpty {
                        pendingActionStrip
                            .padding(.horizontal, 18)
                    }

                    if store.routeKind == .disconnected {
                        unpairedAgentOnboardingBanner
                            .padding(.horizontal, 16)
                    }

                    if !filteredInProgress.isEmpty {
                        Text("In progress")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(MaxminiPalette.secondaryText)
                            .padding(.horizontal, 18)
                            .padding(.top, 4)

                        ForEach(filteredInProgress) { space in
                            WorkbenchSpaceCard(
                                space: space,
                                isCollapsed: collapsedSpaces.contains(space.spaceId),
                                onToggleCollapse: {
                                    withAnimation(.snappy(duration: 0.24)) {
                                        if collapsedSpaces.contains(space.spaceId) {
                                            collapsedSpaces.remove(space.spaceId)
                                        } else {
                                            collapsedSpaces.insert(space.spaceId)
                                        }
                                    }
                                },
                                onOpenSpace: {
                                    store.activeSpaceId = space.spaceId
                                    store.conversationTitle = space.name
                                    store.selectedTab = .sunny
                                },
                                onTapNextStep: { step in
                                    store.activeSpaceId = space.spaceId
                                    store.conversationTitle = space.name
                                    store.selectedTab = .sunny
                                    Task { await store.sendMessageToSunny(step, spaceId: space.spaceId) }
                                },
                                onTapTask: { task in
                                    selectedTaskForDetail = task
                                },
                                onTapEnded: {
                                    selectedSpaceForEnded = space
                                },
                                onOpenRemoteWindow: {
                                    store.openRemoteDesktop(targetHint: space.name)
                                }
                            )
                            .padding(.horizontal, 16)
                        }
                    }

                    if !filteredInactive.isEmpty {
                        Text("No recent activity")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(MaxminiPalette.secondaryText)
                            .padding(.horizontal, 18)
                            .padding(.top, 8)

                        VStack(spacing: 10) {
                            ForEach(filteredInactive) { item in
                                Button {
                                    store.activeSpaceId = item.spaceId
                                    store.conversationTitle = item.name
                                    store.selectedTab = .sunny
                                } label: {
                                    HStack(spacing: 10) {
                                        HStack(spacing: 5) {
                                            Text(item.name)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(MaxminiPalette.primaryText)
                                                .lineLimit(1)
                                            Text("· \(item.totalTaskCount)")
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(MaxminiPalette.mutedText)
                                            Image(systemName: "chevron.right")
                                                .font(.caption2.weight(.semibold))
                                                .foregroundStyle(MaxminiPalette.mutedText)
                                        }
                                        Spacer(minLength: 8)
                                        Text(relativeTimeLabel(item.lastActivityAtMs))
                                            .font(.caption)
                                            .foregroundStyle(MaxminiPalette.mutedText)
                                    }
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 15)
                                    .background(
                                        MaxminiPalette.cardSurface,
                                        in: RoundedRectangle(cornerRadius: 15, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 15, style: .continuous)
                                            .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 16)
                    }

                    Spacer(minLength: 48)
                }
            }
            .scrollEdgeEffectStyle(.soft, for: .top)
            .refreshable {
                await store.connectAndSync()
            }

            topGlassHeader
        }
        .sheet(item: $selectedSpaceForEnded) { space in
            NavigationStack {
                List {
                    Section("Goal") {
                        Text(space.goal.isEmpty ? "No goal recorded." : space.goal)
                            .font(.subheadline)
                    }
                    Section("Ended Summary") {
                        Label("\(space.endedCount) ended assignments in this item", systemImage: "checkmark.circle")
                        if !space.latestProgress.isEmpty {
                            Text(space.latestProgress)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .navigationTitle(space.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { selectedSpaceForEnded = nil }
                    }
                }
            }
            .presentationDetents([.medium])
        }
        .sheet(item: $selectedTaskForDetail) { task in
            TaskSessionDetailSheet(task: task)
                .environment(store)
        }
    }

    private var unpairedAgentOnboardingBanner: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .foregroundStyle(MaxminiPalette.iceBlue)
                Text("交给电脑上的 AI Agent 一键配置")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(MaxminiPalette.primaryText)
                Spacer()
                Text("推荐")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(MaxminiPalette.iceBlue)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(MaxminiPalette.iceBlue.opacity(0.16), in: Capsule())
            }
            Text("一键复制 Prompt 交给 Claude Code / Codex / Cursor / MiniMax Code 自动配好宿主机，再通过「双星引力对接」扫码、浮球或 6 位短码秒连。")
                .font(.caption)
                .foregroundStyle(MaxminiPalette.secondaryText)
            HStack(spacing: 10) {
                Button {
                    store.copyAgentSetupPrompt()
                    copiedPromptInline = true
                    store.showPairingSheet = true
                } label: {
                    Label(copiedPromptInline ? "已复制 · 进入配对" : "一键复制 Prompt", systemImage: "doc.on.doc.fill")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.glassProminent)
                .tint(MaxminiPalette.iceBlue)

                Button {
                    store.showPairingSheet = true
                } label: {
                    Text("双星对接 / 手动配置")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.glass)
            }
        }
        .padding(14)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(MaxminiPalette.iceBlue.opacity(0.28), lineWidth: 1)
        )
    }

    private var topGlassHeader: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 10) {
                Button {
                    store.showStewardStatusCard = true
                } label: {
                    HStack(spacing: 8) {
                        PersonaAvatarView(size: 24, activity: store.personaActivity, showRing: true)
                        Text("Sunny workbench")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.primaryText)
                        Circle()
                            .fill(store.routeKind == .disconnected ? MaxminiPalette.awaitingGold : MaxminiPalette.listeningGreen)
                            .frame(width: 6, height: 6)
                    }
                    .padding(.leading, 6)
                    .padding(.trailing, 12)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.plain)
                .maxminiFloatingCapsuleGlass(interactive: true)

                Spacer()

                HStack(spacing: 6) {
                    Button {
                        store.showPairingSheet = true
                    } label: {
                        Image(systemName: "qrcode.viewfinder")
                            .font(.subheadline.weight(.medium))
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("workbench.button.pairing")

                    Button {
                        store.showSettingsSheet = true
                    } label: {
                        Image(systemName: "gearshape")
                            .font(.subheadline.weight(.medium))
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("workbench.button.settings")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
        }
    }

    private var pendingActionStrip: some View {
        VStack(spacing: 8) {
            ForEach(store.pendingPermissions) { perm in
                Button {
                    store.activeApprovalSheet = perm
                } label: {
                    HStack(spacing: 10) {
                        SunnyOrbView(orbState: .awaiting, size: .px20, displaySize: 16)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Approval needed · \(perm.toolName)")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.awaitingGold)
                            Text(perm.summary)
                                .font(.caption2)
                                .foregroundStyle(MaxminiPalette.secondaryText)
                                .lineLimit(1)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption2)
                            .foregroundStyle(MaxminiPalette.mutedText)
                    }
                    .padding(12)
                    .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(MaxminiPalette.awaitingGold.opacity(0.45), lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("workbench.pending.approval")
            }

            ForEach(store.pendingQuestionnaires) { q in
                Button {
                    store.activeQuestionnaireSheet = q
                } label: {
                    HStack(spacing: 10) {
                        SunnyOrbView(orbState: .shaping, size: .px20, displaySize: 16)
                        Text("Sunny asks: \(q.title)")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.iceBlue)
                            .lineLimit(1)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption2)
                            .foregroundStyle(MaxminiPalette.mutedText)
                    }
                    .padding(12)
                    .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(MaxminiPalette.iceBlue.opacity(0.45), lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("workbench.pending.questionnaire")
            }
        }
    }
}

private struct WorkbenchSpaceCard: View {
    let space: SpaceWorkbenchCardDTO
    let isCollapsed: Bool
    let onToggleCollapse: () -> Void
    let onOpenSpace: () -> Void
    let onTapNextStep: (String) -> Void
    let onTapTask: (ActiveTaskNodeDTO) -> Void
    let onTapEnded: () -> Void
    let onOpenRemoteWindow: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .center, spacing: 8) {
                Button(action: onToggleCollapse) {
                    HStack(spacing: 5) {
                        Text(space.name)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(MaxminiPalette.primaryText)
                            .lineLimit(1)
                        Text("· \(space.totalTaskCount)")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(MaxminiPalette.mutedText)
                        Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.mutedText)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("workbench.collapse.\(space.spaceId)")

                Spacer(minLength: 8)

                HStack(spacing: 6) {
                    if space.runningCount > 0 || space.awaitingCount > 0 {
                        SunnyOrbView(
                            orbState: space.awaitingCount > 0 ? .awaiting : .weaving,
                            size: .px20,
                            displaySize: 13
                        )
                        Text(space.awaitingCount > 0 ? "\(space.awaitingCount) awaiting" : "\(space.runningCount) running")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(space.awaitingCount > 0 ? MaxminiPalette.awaitingGold : MaxminiPalette.secondaryText)
                            .lineLimit(1)
                            .fixedSize()
                    }
                    Text(relativeTimeLabel(space.lastActivityAtMs))
                        .font(.caption)
                        .foregroundStyle(MaxminiPalette.mutedText)
                        .lineLimit(1)
                        .fixedSize()
                }
            }

            if !space.latestProgress.isEmpty {
                Button(action: onOpenSpace) {
                    Text(space.latestProgress)
                        .font(.caption)
                        .foregroundStyle(MaxminiPalette.secondaryText)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
            }

            if !isCollapsed {
                if !space.nextStepChips.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(space.nextStepChips, id: \.self) { step in
                                Button {
                                    onTapNextStep(step)
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "arrow.turn.down.right")
                                            .font(.caption2)
                                        Text(step)
                                            .font(.caption2.weight(.medium))
                                            .lineLimit(1)
                                    }
                                    .foregroundStyle(MaxminiPalette.coolSilver)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(MaxminiPalette.innerRecessedSurface, in: Capsule())
                                    .overlay(Capsule().stroke(MaxminiPalette.iceBlue.opacity(0.28), lineWidth: 0.8))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                if !space.activeTasks.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(space.activeTasks.enumerated()), id: \.element.id) { idx, task in
                            let isLast = idx == space.activeTasks.count - 1
                            Button {
                                onTapTask(task)
                            } label: {
                                HStack(alignment: .center, spacing: 10) {
                                    SubtaskTreeBranch(isFirst: idx == 0, isLast: isLast)
                                        .frame(width: 14, height: 50)

                                    SunnyOrbView(orbState: task.orbState, size: .px20, displaySize: 15)

                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(task.title)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(MaxminiPalette.primaryText)
                                            .lineLimit(1)

                                        if let deliverable = task.latestDeliverableName, !deliverable.isEmpty {
                                            HStack(spacing: 4) {
                                                Image(systemName: "doc.text")
                                                    .font(.caption2)
                                                Text(deliverable)
                                                    .font(.caption)
                                                    .lineLimit(1)
                                            }
                                            .foregroundStyle(MaxminiPalette.secondaryText)
                                        } else {
                                            Text(task.state.capitalized)
                                                .font(.caption)
                                                .foregroundStyle(MaxminiPalette.secondaryText)
                                        }
                                    }

                                    Spacer(minLength: 6)

                                    Text(relativeTimeLabel(task.updatedAtMs))
                                        .font(.caption)
                                        .foregroundStyle(MaxminiPalette.mutedText)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 4)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.vertical, 6)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                }

                if space.endedCount > 0 {
                    Button(action: onTapEnded) {
                        HStack(spacing: 6) {
                            Text("Ended · \(space.endedCount)")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(MaxminiPalette.secondaryText)
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.mutedText)
                            Spacer()
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .background(MaxminiPalette.footerBarSurface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("workbench.ended.\(space.spaceId)")
                }
            }
        }
        .padding(14)
        .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
        )
    }
}

private struct SubtaskTreeBranch: View {
    let isFirst: Bool
    let isLast: Bool

    var body: some View {
        Canvas { ctx, size in
            let x: CGFloat = 4
            let midY = size.height * 0.5
            let radius: CGFloat = 6

            var path = Path()
            let startY: CGFloat = isFirst ? 6 : 0
            path.move(to: CGPoint(x: x, y: startY))
            if isLast {
                path.addLine(to: CGPoint(x: x, y: max(startY, midY - radius)))
                path.addQuadCurve(
                    to: CGPoint(x: size.width, y: midY),
                    control: CGPoint(x: x, y: midY)
                )
            } else {
                path.addLine(to: CGPoint(x: x, y: size.height))
                path.move(to: CGPoint(x: x, y: max(startY, midY - radius)))
                path.addQuadCurve(
                    to: CGPoint(x: size.width, y: midY),
                    control: CGPoint(x: x, y: midY)
                )
            }
            ctx.stroke(path, with: .color(MaxminiPalette.treeTrunkLine), lineWidth: 1.0)
        }
    }
}

/// Subtask / Session Detail sheet with MiniMax Code style SmartScrollJumpButton.
private struct TaskSessionDetailSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let task: ActiveTaskNodeDTO

    @State private var scrollMetrics: SmartScrollMetrics = .initial
    @State private var latestBlockHeight: CGFloat = 0
    @State private var scrollActionToken = UUID()
    @State private var pendingScrollTarget: (id: String, anchor: UnitPoint)?

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                MaxminiPalette.canvasBackground.ignoresSafeArea()

                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            Color.clear.frame(height: 1).id("__task_top__")

                            VStack(alignment: .leading, spacing: 8) {
                                HStack(spacing: 8) {
                                    SunnyOrbView(orbState: task.orbState, size: .px20, displaySize: 18)
                                    Text(task.state.uppercased())
                                        .font(.caption.weight(.bold))
                                        .foregroundStyle(MaxminiPalette.iceBlue)
                                    Spacer()
                                    if let model = task.model {
                                        Text(model)
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(MaxminiPalette.secondaryText)
                                    }
                                }
                                if let ws = task.workspaceDir {
                                    Label(ws, systemImage: "folder")
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(MaxminiPalette.secondaryText)
                                }
                                if let deliv = task.latestDeliverableName {
                                    Label("Latest Deliverable: \(deliv)", systemImage: "doc.text.fill")
                                        .font(.caption)
                                        .foregroundStyle(MaxminiPalette.listeningGreen)
                                }
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))

                            VStack(alignment: .leading, spacing: 10) {
                                Text("LATEST EXECUTION TRACE")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(MaxminiPalette.secondaryText)
                                ProseFlowView(
                                    markdown: "### \(task.title)\n\n- **Session ID**: `\(task.sessionId)`\n- **State**: `\(task.state)`\n- **Host Version**: `v\(store.hostVersion)` (Protocol `v\(store.hostProtocolVersion)`)\n\nSunny is tracking this subtask in real time via `/ws/bunny/events`. Tap **Open in Sunny** below to send follow-up instructions or inspect deliverables directly.",
                                    isStreaming: task.stateKind == .running
                                )
                            }
                            .id("__task_latest_answer__")
                            .padding(16)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { h in
                                latestBlockHeight = h
                            }

                            Color.clear.frame(height: 110).id("__task_bottom__")
                        }
                        .padding(16)
                    }
                    .onScrollGeometryChange(for: SmartScrollMetrics.self) { geo in
                        SmartScrollMetrics(
                            offsetY: geo.contentOffset.y + geo.contentInsets.top,
                            contentHeight: geo.contentSize.height,
                            containerHeight: geo.containerSize.height
                        )
                    } action: { _, m in
                        scrollMetrics = m
                    }
                    .onChange(of: scrollActionToken) { _, _ in
                        guard let target = pendingScrollTarget else { return }
                        withAnimation(.easeInOut(duration: 0.28)) {
                            proxy.scrollTo(target.id, anchor: target.anchor)
                        }
                    }
                }

                VStack(spacing: 10) {
                    SmartScrollJumpButton(
                        metrics: scrollMetrics,
                        latestReplyOverflowsViewport: latestBlockHeight > max(scrollMetrics.containerHeight * 0.65, 220),
                        hasAssistantReply: true,
                        onJumpToAnswerStart: {
                            pendingScrollTarget = ("__task_latest_answer__", .top)
                            scrollActionToken = UUID()
                        },
                        onJumpToTop: {
                            pendingScrollTarget = ("__task_top__", .top)
                            scrollActionToken = UUID()
                        },
                        onJumpToBottom: {
                            pendingScrollTarget = ("__task_bottom__", .bottom)
                            scrollActionToken = UUID()
                        }
                    )

                    HStack(spacing: 10) {
                        Button {
                            store.conversationTitle = task.title
                            store.selectedTab = .sunny
                            dismiss()
                        } label: {
                            Label("Sunny Chat", systemImage: "sparkles")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)
                        .tint(MaxminiPalette.iceBlue)

                        Button {
                            store.openRemoteDesktop(targetHint: task.title)
                            dismiss()
                        } label: {
                            Label("单窗口远控", systemImage: "macwindow.on.rectangle")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glass)
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
                }
            }
            .navigationTitle(task.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}

private func relativeTimeLabel(_ timestampMs: Int64) -> String {
    let deltaSec = max(0, Int(Date().timeIntervalSince1970) - Int(timestampMs / 1000))
    if deltaSec < 60 { return "Now" }
    if deltaSec < 3600 { return "\(deltaSec / 60)m ago" }
    if deltaSec < 86_400 { return "\(deltaSec / 3600)h ago" }
    return "\(deltaSec / 86_400)d ago"
}
