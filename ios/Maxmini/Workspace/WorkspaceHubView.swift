import SwiftUI
import UIKit

/// Workspace Hub styled strictly on Alma's `WorkspacePageView` (`Theme.Surface.grouped` + `Theme.Surface.cell`).
struct WorkspaceHubView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var segmentNS

    @State private var selectedSection = 0
    @State private var diffSummaryInput = ""
    @State private var gitCommitResult: UtilityGitCommitResultDTO?
    @State private var slugInput = ""
    @State private var slugResult: UtilitySlugResultDTO?
    @State private var bashCheckInput = ""
    @State private var extractResult: UtilityExtractResultDTO?
    @State private var terminalOutput: [String] = [
        "Sunny Host Terminal · Ready",
        "Connect to your Windows 11 Sunny host to open a live PTY session."
    ]
    @State private var terminalCommandInput = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                workspaceSegmentControl
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.vertical, 10)

                switch selectedSection {
                case 0:
                    deliverablesList
                case 1:
                    hostFilesList
                case 2:
                    utilityWorkspaceTools
                default:
                    hostTerminalView
                }
            }
            .background(Theme.Surface.grouped.ignoresSafeArea())
            .navigationTitle("Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await store.connectAndSync() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .foregroundStyle(Theme.Text.primary)
                    }
                }
            }
        }
    }

    private var workspaceSegmentControl: some View {
        let items: [(Int, String)] = [(0, "Deliverables"), (1, "Files"), (2, "AI Tools"), (3, "Terminal")]
        return HStack(spacing: 4) {
            ForEach(items, id: \.0) { idx, title in
                let active = selectedSection == idx
                Button {
                    guard selectedSection != idx else { return }
                    SunnyHaptics.selectionChanged()
                    withAnimation(MotionTokens.resolve(MotionTokens.snappySpring, reduceMotion: reduceMotion)) {
                        selectedSection = idx
                    }
                } label: {
                    Text(title)
                        .font(.caption.weight(active ? .semibold : .medium))
                        .foregroundStyle(active ? Theme.Text.primary : Theme.Text.secondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .background {
                            if active {
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .fill(Theme.Surface.cell)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                                            .strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5)
                                    )
                                    .matchedGeometryEffect(id: "workspace.segment.pill", in: segmentNS)
                            }
                        }
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
            }
        }
        .padding(3)
        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Theme.Personal.hairline, lineWidth: 0.5)
        )
    }

    private var deliverablesList: some View {
        List {
            if store.artifacts.isEmpty {
                ContentUnavailableView(
                    "No Deliverables Yet",
                    systemImage: "doc.richtext",
                    description: Text("Files delivered by Sunny or background tasks appear here.")
                )
                .listRowBackground(Color.clear)
            } else {
                Section("Recent Deliverables") {
                    ForEach(store.artifacts) { art in
                        HStack(spacing: 12) {
                            Image(systemName: iconName(for: art.name))
                                .font(.system(size: 16, weight: .regular))
                                .foregroundStyle(Theme.Palette.control)
                                .frame(width: 24)

                            VStack(alignment: .leading, spacing: 3) {
                                Text(art.name)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Theme.Text.primary)
                                    .lineLimit(2)
                                    .truncationMode(.tail)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text(art.path)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(Theme.Text.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            .layoutPriority(1)

                            Spacer(minLength: 8)

                            VStack(alignment: .trailing, spacing: 2) {
                                Text(formattedSize(art.size))
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(Theme.Text.secondary)
                                Text(art.role.lowercased())
                                    .font(.caption2)
                                    .foregroundStyle(Theme.Text.tertiary)
                            }
                            .fixedSize()
                        }
                        .padding(.vertical, 3)
                        .listRowBackground(Theme.Surface.cell)
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
    }

    private var hostFilesList: some View {
        List {
            if store.hostFiles.isEmpty {
                ContentUnavailableView(
                    "Workspace Files",
                    systemImage: "folder",
                    description: Text("Pair and connect to your Windows 11 host to browse workspace files.")
                )
                .listRowBackground(Color.clear)
            } else {
                Section("Repository Root") {
                    ForEach(store.hostFiles) { entry in
                        Label(
                            entry.name,
                            systemImage: entry.kind == "dir" ? "folder" : "doc"
                        )
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.primary)
                        .listRowBackground(Theme.Surface.cell)
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
    }

    private var utilityWorkspaceTools: some View {
        List {
            Section("AI Git Commit Message") {
                TextField("Summarize staged diff…", text: $diffSummaryInput, axis: .vertical)
                    .lineLimit(2...4)
                Button("Generate Commit Message") {
                    Task { await runGitCommit() }
                }
                .foregroundStyle(Theme.Text.primary)
                .disabled(diffSummaryInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.utilityConfig.features.gitCommitAndSlug)

                if let commit = gitCommitResult {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(commit.subject)
                            .font(.subheadline.monospaced().weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                        if !commit.body.isEmpty {
                            Text(commit.body)
                                .font(.caption.monospaced())
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        Button("Copy Commit Message") {
                            UIPasteboard.general.string = commit.fullMessage
                        }
                        .font(.caption.weight(.medium))
                    }
                }
            }
            .listRowBackground(Theme.Surface.cell)

            Section("Worktree / Branch Slug & Goal") {
                TextField("Describe feature or bug fix…", text: $slugInput)
                Button("Generate Branch Slug") {
                    Task { await runSlugGen() }
                }
                .foregroundStyle(Theme.Text.primary)
                .disabled(slugInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.utilityConfig.features.gitCommitAndSlug)

                if let slug = slugResult {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(slug.branchName)
                            .font(.subheadline.monospaced().weight(.medium))
                            .foregroundStyle(Theme.Status.done)
                        Text(slug.goal)
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                }
            }
            .listRowBackground(Theme.Surface.cell)

            Section("Memory / Skill Extract & Bash Risk Check") {
                TextField("Optional shell command to pre-check…", text: $bashCheckInput)
                    .font(.footnote.monospaced())
                Button("Analyze Recent Session & Command") {
                    Task { await runExtract() }
                }
                .foregroundStyle(Theme.Text.primary)
                .disabled(!store.utilityConfig.features.memoryAndSkillExtract)

                if let ext = extractResult {
                    if let risk = ext.bashRisk {
                        HStack {
                            Text("Risk: \(risk.level.uppercased())")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(risk.level == "high" ? Theme.Status.failed : Theme.Status.done)
                            Text(risk.reason)
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    ForEach(ext.memories) { mem in
                        Text("[\(mem.kind)] \(mem.content)")
                            .font(.caption)
                    }
                }
            }
            .listRowBackground(Theme.Surface.cell)
        }
        .scrollContentBackground(.hidden)
    }

    private var hostTerminalView: some View {
        VStack(spacing: 10) {
            HStack {
                Label(
                    store.terminalSessions.last?.shell ?? "pwsh",
                    systemImage: "terminal"
                )
                .font(.caption.monospaced().weight(.medium))
                .foregroundStyle(Theme.Palette.foreground2)
                Spacer()
                Button("New Session") {
                    Task { await openTerminalSession() }
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .almaCard(Capsule())
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 4)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(terminalOutput.enumerated()), id: \.offset) { _, line in
                        Text(line)
                            .font(.caption.monospaced())
                            .foregroundStyle(Theme.Text.primary)
                            .textSelection(.enabled)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Theme.Surface.codeBlock, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
            )
            .padding(.horizontal, Theme.Spacing.gutter)

            HStack(spacing: 8) {
                TextField("Command for Sunny / Host…", text: $terminalCommandInput)
                    .font(.footnote.monospaced())
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .almaCard(Capsule())
                Button {
                    let cmd = terminalCommandInput.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !cmd.isEmpty else { return }
                    terminalCommandInput = ""
                    terminalOutput.append("$ \(cmd)")
                    Task {
                        await store.sendMessageToSunny("Run on host terminal: \(cmd)")
                        terminalOutput.append("→ Dispatched to Sunny for governed execution.")
                    }
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .frame(width: 34, height: 34)
                        .background(Theme.Palette.primary, in: Circle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, 12)
        }
    }

    private func iconName(for fileName: String) -> String {
        if fileName.hasSuffix(".ipa") { return "shippingbox" }
        if fileName.hasSuffix(".md") { return "doc.text" }
        return "doc"
    }

    private func formattedSize(_ bytes: Int) -> String {
        if bytes >= 1_048_576 {
            return String(format: "%.1f MB", Double(bytes) / 1_048_576.0)
        }
        if bytes >= 1024 {
            return String(format: "%.1f KB", Double(bytes) / 1024.0)
        }
        return "\(bytes) B"
    }

    private func openTerminalSession() async {
        if store.routeKind == .disconnected {
            terminalOutput.append("Host offline: preview terminal ready once LAN/Relay pairs.")
            return
        }
        if let sess = try? await store.client.createTerminalSession() {
            store.terminalSessions.append(sess)
            terminalOutput.append("[connected] \(sess.sessionId) (\(sess.shell) @ \(sess.cwd))")
        }
    }

    private func runGitCommit() async {
        let summary = diffSummaryInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !summary.isEmpty else { return }
        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
            gitCommitResult = UtilityGitCommitResultDTO(
                subject: "feat: \(String(summary.prefix(50)))",
                body: "",
                fullMessage: "feat: \(String(summary.prefix(50)))",
                source: "local-fallback"
            )
            return
        }
        gitCommitResult = try? await store.client.generateGitCommit(diffSummary: summary, files: [])
    }

    private func runSlugGen() async {
        let text = slugInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
            let clean = text.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
            let slug = clean.isEmpty ? "sunny-task" : String(clean.prefix(32))
            slugResult = UtilitySlugResultDTO(slug: slug, branchName: "feat/\(slug)", goal: text, source: "local-fallback")
            return
        }
        slugResult = try? await store.client.generateSlug(text: text, prefix: "feat")
    }

    private func runExtract() async {
        let pairs = store.messages.map { (role: $0.role, content: $0.markdown) }
        let cmd = bashCheckInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
            let high = cmd.contains("rm -rf") || cmd.contains("--force")
            extractResult = UtilityExtractResultDTO(
                memories: store.workingState.prefix(2).map { .init(kind: $0.kind, content: $0.content) },
                skillCandidates: [],
                bashRisk: cmd.isEmpty ? nil : .init(level: high ? "high" : "low", reason: high ? "Destructive pattern detected locally." : "Standard command."),
                source: "local-fallback"
            )
            return
        }
        extractResult = try? await store.client.extractMemoryAndSkills(messages: pairs, bashCommand: cmd.isEmpty ? nil : cmd)
    }
}
