import SwiftUI
import ThinkingOrbsKit

struct WorkbenchView: View {
    @Environment(AppStore.self) private var store

    @State private var searchText = ""
    @State private var isSearching = false
    @State private var collapsedSpaces: Set<String> = []
    @State private var selectedSpaceForEnded: SpaceWorkbenchCardDTO?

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
                                onTapEnded: {
                                    selectedSpaceForEnded = space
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
    }

    private var topGlassHeader: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 10) {
                Button {
                    store.showStewardStatusCard = true
                } label: {
                    HStack(spacing: 8) {
                        PersonaAvatarView(size: 26, activity: store.personaActivity, showRing: true)
                        Text("Maxmini")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.primaryText)
                        Circle()
                            .fill(store.routeKind == .disconnected ? MaxminiPalette.awaitingGold : MaxminiPalette.listeningGreen)
                            .frame(width: 7, height: 7)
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
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.glass)

                    Button {
                        store.showSettingsSheet = true
                    } label: {
                        Image(systemName: "gearshape")
                            .font(.subheadline.weight(.medium))
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.glass)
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
    let onTapEnded: () -> Void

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

                Spacer(minLength: 8)

                HStack(spacing: 6) {
                    if space.runningCount > 0 || space.awaitingCount > 0 {
                        SunnyOrbView(
                            orbState: space.awaitingCount > 0 ? .awaiting : .weaving,
                            size: .px20,
                            displaySize: 14
                        )
                        Text(space.awaitingCount > 0 ? "\(space.awaitingCount) awaiting" : "\(space.runningCount) running")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(space.awaitingCount > 0 ? MaxminiPalette.awaitingGold : MaxminiPalette.secondaryText)
                    }
                    Text(relativeTimeLabel(space.lastActivityAtMs))
                        .font(.caption)
                        .foregroundStyle(MaxminiPalette.mutedText)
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
                            Button(action: onOpenSpace) {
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

private func relativeTimeLabel(_ timestampMs: Int64) -> String {
    let deltaSec = max(0, Int(Date().timeIntervalSince1970) - Int(timestampMs / 1000))
    if deltaSec < 60 { return "Now" }
    if deltaSec < 3600 { return "\(deltaSec / 60)m ago" }
    if deltaSec < 86_400 { return "\(deltaSec / 3600)h ago" }
    return "\(deltaSec / 86_400)d ago"
}
