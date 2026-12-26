import SwiftUI
import ThinkingOrbsKit

/// Sunny "My items" Workbench combining Bunny Workbench's 4-layer hierarchy with
/// Alma's authentic monochrome hairline design system (`Theme.swift` / `PersonalGlass`).
struct WorkbenchView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var headerActionSize: CGFloat = 34

    @State private var searchText = ""
    @State private var isSearching = false
    @State private var collapsedSpaces: Set<String> = []
    @Namespace private var zoomNS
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
            Theme.Surface.workbenchCanvas.ignoresSafeArea()

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    Color.clear.frame(height: 56)

                    // Header row matching reference screenshot & Alma typography
                    HStack(spacing: 12) {
                        Text("我的事项")
                            .font(.title2.weight(.bold))
                            .foregroundStyle(Theme.Text.primary)

                        Spacer()

                        Button {
                            SunnyHaptics.lightTap()
                            withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
                                isSearching.toggle()
                            }
                        } label: {
                            Image(systemName: "magnifyingglass")
                                .font(.body.weight(.medium))
                                .foregroundStyle(Theme.Palette.control)
                                .frame(width: headerActionSize, height: headerActionSize)
                        }
                        .buttonStyle(TactilePressableStyle(pressedScale: 0.92))

                        Button {
                            SunnyHaptics.lightTap()
                            store.activeSpaceId = nil
                            store.selectedTab = .sunny
                        } label: {
                            Image(systemName: "plus")
                                .font(.body.weight(.medium))
                                .foregroundStyle(Theme.Palette.control)
                                .frame(width: headerActionSize, height: headerActionSize)
                        }
                        .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)

                    if isSearching {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .font(.footnote)
                                .foregroundStyle(Theme.Text.secondary)
                            TextField("Search items or subtasks…", text: $searchText)
                                .font(.subheadline)
                                .foregroundStyle(Theme.Text.primary)
                            if !searchText.isEmpty {
                                Button {
                                    searchText = ""
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .foregroundStyle(Theme.Text.secondary)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .padding(.horizontal, Theme.Spacing.gutter)
                    }

                    if !store.pendingPermissions.isEmpty || !store.pendingQuestionnaires.isEmpty {
                        pendingActionStrip
                            .padding(.horizontal, Theme.Spacing.gutter)
                    }

                    if store.routeKind == .disconnected {
                        unpairedAgentOnboardingBanner
                            .padding(.horizontal, Theme.Spacing.gutter)
                    }

                    if !filteredInProgress.isEmpty {
                        Text("进行中")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.secondary)
                            .padding(.horizontal, Theme.Spacing.gutter + 2)
                            .padding(.top, 2)

                        ForEach(filteredInProgress) { space in
                            WorkbenchSpaceCard(
                                space: space,
                                isCollapsed: collapsedSpaces.contains(space.spaceId),
                                onToggleCollapse: {
                                    SunnyHaptics.lightTap()
                                    withAnimation(MotionTokens.resolve(MotionTokens.morphSpring, reduceMotion: reduceMotion)) {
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
                            .padding(.horizontal, Theme.Spacing.gutter)
                        }
                    }

                    if !filteredInactive.isEmpty {
                        Text("近期无活动")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.secondary)
                            .padding(.horizontal, Theme.Spacing.gutter + 2)
                            .padding(.top, 6)

                        VStack(spacing: 8) {
                            ForEach(filteredInactive) { item in
                                Button {
                                    store.activeSpaceId = item.spaceId
                                    store.conversationTitle = item.name
                                    store.selectedTab = .sunny
                                } label: {
                                    HStack(spacing: 8) {
                                        HStack(spacing: 5) {
                                            Text(item.name)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(Theme.Text.primary)
                                                .lineLimit(1)
                                            Text("· \(item.totalTaskCount)")
                                                .font(.subheadline)
                                                .foregroundStyle(Theme.Text.secondary)
                                            Image(systemName: "chevron.right")
                                                .font(.system(size: 10, weight: .semibold))
                                                .foregroundStyle(Theme.Text.tertiary)
                                        }
                                        Spacer(minLength: 8)
                                        Text(relativeTimeLabel(item.lastActivityAtMs))
                                            .font(.caption)
                                            .monospacedDigit()
                                            .foregroundStyle(Theme.Text.secondary)
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 13)
                                    .almaCard(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                                .buttonStyle(TactilePressableStyle(pressedScale: 0.978, triggerHaptic: true))
                            }
                        }
                        .padding(.horizontal, Theme.Spacing.gutter)
                    }

                    Spacer(minLength: 104)
                }
            }
            .scrollEdgeEffectStyle(.soft, for: .top)
            .refreshable {
                await store.connectAndSync()
            }
            .overlay(alignment: .bottom) {
                LinearGradient(
                    stops: [
                        .init(color: Theme.Surface.workbenchCanvas.opacity(0.0), location: 0.0),
                        .init(color: Theme.Surface.workbenchCanvas.opacity(0.92), location: 0.45),
                        .init(color: Theme.Surface.workbenchCanvas, location: 0.72),
                        .init(color: Theme.Surface.workbenchCanvas, location: 1.0)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 92)
                .ignoresSafeArea(edges: .bottom)
                .allowsHitTesting(false)
            }

            topGlassHeader
                .background {
                    LinearGradient(
                        stops: [
                            .init(color: Theme.Surface.workbenchCanvas, location: 0.0),
                            .init(color: Theme.Surface.workbenchCanvas.opacity(0.95), location: 0.72),
                            .init(color: Theme.Surface.workbenchCanvas.opacity(0.0), location: 1.0)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
                }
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
                                .font(.footnote)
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
            .navigationTransition(.zoom(sourceID: space.spaceId, in: zoomNS))
        }
        .sheet(item: $selectedTaskForDetail) { task in
            TaskSessionDetailSheet(task: task)
                .environment(store)
        }
    }

    private var unpairedAgentOnboardingBanner: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("交给电脑上的 AI Agent 一键配置")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("推荐")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(Theme.Palette.foreground2)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Theme.Palette.muted, in: Capsule())
            }
            Text("复制配置指令贴给电脑端 Agent，自动初始化宿主机并弹出扫码 / 6 位短码。")
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
            HStack(spacing: 8) {
                Button {
                    store.copyAgentSetupPrompt()
                    copiedPromptInline = true
                    store.showPairingSheet = true
                } label: {
                    Label(copiedPromptInline ? "已复制 · 进入配对" : "复制 Prompt", systemImage: "doc.on.doc")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)

                Button {
                    store.showPairingSheet = true
                } label: {
                    Text("手动配置")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .almaCard(RoundedRectangle(cornerRadius: 15, style: .continuous))
    }

    private var topGlassHeader: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    store.showStewardStatusCard = true
                } label: {
                    HStack(spacing: 8) {
                        PersonaAvatarView(size: 24, activity: store.personaActivity, showRing: true)
                        Text("Sunny workbench")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                        Circle()
                            .fill(store.routeKind == .disconnected ? Theme.Status.waiting : Theme.Status.done)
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
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .maxminiFloatingGlass(in: Circle(), interactive: true)
                    .accessibilityIdentifier("workbench.button.pairing")

                    Button {
                        store.showSettingsSheet = true
                    } label: {
                        Image(systemName: "gearshape")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .maxminiFloatingGlass(in: Circle(), interactive: true)
                    .accessibilityIdentifier("workbench.button.settings")
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 6)
        }
    }

    /// Compact, calm Alma-style hairline pending action strip (replaces loud colored boxes).
    private var pendingActionStrip: some View {
        HStack(spacing: 8) {
            if let perm = store.pendingPermissions.first {
                Button {
                    store.activeApprovalSheet = perm
                } label: {
                    HStack(spacing: 7) {
                        Circle()
                            .fill(Theme.Status.waiting)
                            .frame(width: 7, height: 7)
                        Text("审批 · \(perm.toolName)")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                        Spacer(minLength: 2)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Theme.Text.tertiary)
                    }
                    .padding(.horizontal, 11)
                    .padding(.vertical, 9)
                    .almaCard(RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.978, triggerHaptic: true))
                .accessibilityIdentifier("workbench.pending.approval")
            }

            if let q = store.pendingQuestionnaires.first {
                Button {
                    store.activeQuestionnaireSheet = q
                } label: {
                    HStack(spacing: 7) {
                        Circle()
                            .fill(Theme.Palette.primary)
                            .frame(width: 7, height: 7)
                        Text("问卷 · \(q.title)")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                        Spacer(minLength: 2)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Theme.Text.tertiary)
                    }
                    .padding(.horizontal, 11)
                    .padding(.vertical, 9)
                    .almaCard(RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.978, triggerHaptic: true))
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

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .subheadline) private var rowOrbSize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var rowHeight: CGFloat = 52

    private var headerTitleButton: some View {
        Button(action: onToggleCollapse) {
            HStack(spacing: 4) {
                Text(space.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    .multilineTextAlignment(.leading)
                    .layoutPriority(1)
                Text("· \(space.totalTaskCount)")
                    .font(.subheadline)
                    .monospacedDigit()
                    .foregroundStyle(Theme.Text.secondary)
                    .fixedSize()
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .rotationEffect(.degrees(isCollapsed ? -90 : 0))
                    .animation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion), value: isCollapsed)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("workbench.collapse.\(space.spaceId)")
    }

    private var headerStatusMeta: some View {
        HStack(spacing: 5) {
            if space.runningCount > 0 || space.awaitingCount > 0 {
                SunnyOrbView(
                    orbState: space.awaitingCount > 0 ? .awaiting : .weaving,
                    size: .px20,
                    displaySize: 13
                )
                Text(space.awaitingCount > 0 ? "\(space.awaitingCount) awaiting" : "\(space.runningCount) running")
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(space.awaitingCount > 0 ? Theme.Status.waiting : Theme.Text.secondary)
                    .fixedSize()
            }
            Text(relativeTimeLabel(space.lastActivityAtMs))
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(Theme.Text.tertiary)
                .fixedSize()
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Layer 1: Adaptive item header + running count + relative time (wraps cleanly at AX large type)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 6) {
                    headerTitleButton
                    Spacer(minLength: 6)
                    headerStatusMeta
                }
                VStack(alignment: .leading, spacing: 5) {
                    headerTitleButton
                    headerStatusMeta
                }
            }

            // Layer 2: Context progress brief
            if !space.latestProgress.isEmpty {
                Button(action: onOpenSpace) {
                    Text(space.latestProgress)
                        .font(.footnote)
                        .foregroundStyle(Theme.Palette.foreground2)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
            }

            if !isCollapsed {
                // Quiet monochrome suggested next steps chips
                if !space.nextStepChips.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(space.nextStepChips, id: \.self) { step in
                                Button {
                                    onTapNextStep(step)
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "arrow.turn.down.right")
                                            .font(.caption2)
                                            .foregroundStyle(Theme.Text.secondary)
                                        Text(step)
                                            .font(.caption)
                                            .foregroundStyle(Theme.Palette.foreground2)
                                            .lineLimit(1)
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5.5)
                                    .background(Theme.Personal.well, in: Capsule())
                                    .overlay(Capsule().strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5))
                                }
                                .buttonStyle(TactilePressableStyle(pressedScale: 0.96, triggerHaptic: true))
                            }
                        }
                    }
                    .padding(.bottom, 2)
                }

                // Layer 3: Nested active subtask tree inside recessed well (continuous 1pt trunk line)
                if !space.activeTasks.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(space.activeTasks.enumerated()), id: \.element.id) { idx, task in
                            let isLast = idx == space.activeTasks.count - 1
                            Button {
                                onTapTask(task)
                            } label: {
                                HStack(alignment: .center, spacing: 10) {
                                    SubtaskTreeBranch(isFirst: idx == 0, isLast: isLast)
                                        .frame(width: 14, height: rowHeight)

                                    SunnyOrbView(orbState: task.orbState, size: .px20, displaySize: min(rowOrbSize, 22))

                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(task.title)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(Theme.Text.primary)
                                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

                                        if let deliverable = task.latestDeliverableName, !deliverable.isEmpty {
                                            HStack(spacing: 4) {
                                                Image(systemName: "doc.text")
                                                    .font(.caption2)
                                                Text(deliverable)
                                                    .font(.caption)
                                                    .lineLimit(1)
                                                    .truncationMode(.middle)
                                            }
                                            .foregroundStyle(Theme.Text.secondary)
                                        } else {
                                            Text(task.state.capitalized)
                                                .font(.caption)
                                                .foregroundStyle(Theme.Text.secondary)
                                        }
                                    }

                                    Spacer(minLength: 6)

                                    Text(relativeTimeLabel(task.updatedAtMs))
                                        .font(.caption)
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.Text.tertiary)
                                }
                                .padding(.horizontal, 12)
                            }
                            .buttonStyle(TactilePressableStyle(pressedScale: 0.982, triggerHaptic: true))
                            .transition(
                                reduceMotion
                                    ? .opacity
                                    : .opacity.combined(with: .offset(y: 8))
                            )
                            .animation(
                                MotionTokens.resolve(MotionTokens.settleSpring, reduceMotion: reduceMotion)
                                    .delay(reduceMotion ? 0 : MotionTokens.staggerDelay(index: idx)),
                                value: isCollapsed
                            )
                        }
                    }
                    .padding(.vertical, 4)
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                // Layer 4: Ended tasks footer bar
                if space.endedCount > 0 {
                    Button(action: onTapEnded) {
                        HStack(spacing: 5) {
                            Text("Ended · \(space.endedCount)")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.Text.secondary)
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Theme.Text.tertiary)
                            Spacer()
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.978, triggerHaptic: true))
                    .accessibilityIdentifier("workbench.ended.\(space.spaceId)")
                }
            }
        }
        .padding(14)
        .almaCard(RoundedRectangle(cornerRadius: Theme.Spacing.cardRadius, style: .continuous))
    }
}

/// Continuous 1pt trunk + 4pt curved elbow branch anchored strictly to the Orb vertical center.
private struct SubtaskTreeBranch: View {
    let isFirst: Bool
    let isLast: Bool
    @Environment(\.colorScheme) private var colorScheme

    private var strokeColor: Color {
        colorScheme == .dark ? Theme.Palette.border : Color(red: 0.784, green: 0.784, blue: 0.824)
    }

    var body: some View {
        Canvas { ctx, size in
            let x: CGFloat = 4.5
            let midY = size.height * 0.5
            let radius: CGFloat = 4.0
            let startY: CGFloat = isFirst ? 8 : 0

            var path = Path()
            path.move(to: CGPoint(x: x, y: startY))
            if isLast {
                path.addLine(to: CGPoint(x: x, y: max(startY, midY - radius)))
                path.addQuadCurve(
                    to: CGPoint(x: x + radius, y: midY),
                    control: CGPoint(x: x, y: midY)
                )
                path.addLine(to: CGPoint(x: size.width, y: midY))
            } else {
                path.addLine(to: CGPoint(x: x, y: size.height))
                path.move(to: CGPoint(x: x, y: max(startY, midY - radius)))
                path.addQuadCurve(
                    to: CGPoint(x: x + radius, y: midY),
                    control: CGPoint(x: x, y: midY)
                )
                path.addLine(to: CGPoint(x: size.width, y: midY))
            }
            ctx.stroke(path, with: .color(strokeColor), lineWidth: 1.0)
        }
    }
}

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
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Color.clear.frame(height: 1).id("__task_top__")

                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                SunnyOrbView(orbState: task.orbState, size: .px20, displaySize: 16)
                                Text(task.state.uppercased())
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Theme.Text.primary)
                                Spacer()
                                if let model = task.model {
                                    Text(model)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(Theme.Text.secondary)
                                }
                            }
                            if let ws = task.workspaceDir {
                                Label(ws, systemImage: "folder")
                                    .font(.caption.monospaced())
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                            if let deliv = task.latestDeliverableName {
                                Label(deliv, systemImage: "doc.text")
                                    .font(.caption)
                                    .foregroundStyle(Theme.Status.done)
                            }
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .almaCard(RoundedRectangle(cornerRadius: 14, style: .continuous))

                        VStack(alignment: .leading, spacing: 10) {
                            Text("LATEST EXECUTION TRACE")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                            ProseFlowView(
                                markdown: "### \(task.title)\n\n- **Session ID**: `\(task.sessionId)`\n- **State**: `\(task.state)`\n- **Host Version**: `v\(store.hostVersion)` (Protocol `v\(store.hostProtocolVersion)`)\n\nSunny is tracking this subtask in real time via `/ws/bunny/events`.",
                                isStreaming: task.stateKind == .running
                            )
                        }
                        .id("__task_latest_answer__")
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { h in
                            latestBlockHeight = h
                        }

                        Color.clear.frame(height: 16).id("__task_bottom__")
                    }
                    .padding(Theme.Spacing.gutter)
                }
                .background(Theme.Surface.background)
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
                    withAnimation(MotionTokens.criticallyDamped) {
                        proxy.scrollTo(target.id, anchor: target.anchor)
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    HStack {
                        Spacer(minLength: 0)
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
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)

                    HStack(spacing: 10) {
                        Button {
                            store.conversationTitle = task.title
                            store.selectedTab = .sunny
                            dismiss()
                        } label: {
                            Label("Sunny Chat", systemImage: "bubble.left")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Palette.primaryForeground)
                                .frame(maxWidth: .infinity)
                                .frame(height: 44)
                                .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(.plain)

                        Button {
                            store.openRemoteDesktop(targetHint: task.title)
                            dismiss()
                        } label: {
                            Label("单窗口远控", systemImage: "macwindow")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                                .frame(maxWidth: .infinity)
                                .frame(height: 44)
                                .almaCard(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.bottom, 10)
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
