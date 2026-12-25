import SwiftUI
import UIKit

/// Workspace Hub: Deliverables, Host File Browser, AI Git Commit & Branch Slug Generator,
/// Memory/Skill Extractor + Bash Safety Check, and Native Host Terminal.
struct WorkspaceHubView: View {
    @Environment(AppStore.self) private var store

    @State private var selectedSection = 0
    @State private var diffSummaryInput = ""
    @State private var gitCommitResult: UtilityGitCommitResultDTO?
    @State private var slugInput = ""
    @State private var slugResult: UtilitySlugResultDTO?
    @State private var bashCheckInput = ""
    @State private var extractResult: UtilityExtractResultDTO?
    @State private var terminalOutput: [String] = [
        "Maxmini Host Terminal · Ready",
        "Connect to Windows 11 maxmini-host to open a live PTY session."
    ]
    @State private var terminalCommandInput = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Section", selection: $selectedSection) {
                    Text("Deliverables").tag(0)
                    Text("Files").tag(1)
                    Text("AI Tools").tag(2)
                    Text("Terminal").tag(3)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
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
            .background(MaxminiPalette.canvasBackground.ignoresSafeArea())
            .navigationTitle("Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await store.connectAndSync() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                }
            }
        }
    }

    private var deliverablesList: some View {
        List {
            if store.artifacts.isEmpty {
                ContentUnavailableView(
                    "No Deliverables Yet",
                    systemImage: "doc.richtext",
                    description: Text("Files delivered by Sunny or background tasks appear here.")
                )
            } else {
                ForEach(store.artifacts) { art in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Image(systemName: "doc.text.fill")
                                .foregroundStyle(MaxminiPalette.iceBlue)
                            Text(art.name)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(MaxminiPalette.primaryText)
                            Spacer()
                            Text(art.role.uppercased())
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(MaxminiPalette.secondaryText)
                        }
                        Text(art.path)
                            .font(.caption2.monospaced())
                            .foregroundStyle(MaxminiPalette.mutedText)
                            .lineLimit(1)
                    }
                    .listRowBackground(MaxminiPalette.cardSurface)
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
            } else {
                ForEach(store.hostFiles) { entry in
                    Label(
                        entry.name,
                        systemImage: entry.kind == "dir" ? "folder.fill" : "doc"
                    )
                    .foregroundStyle(entry.kind == "dir" ? MaxminiPalette.iceBlue : MaxminiPalette.primaryText)
                    .listRowBackground(MaxminiPalette.cardSurface)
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
                .disabled(diffSummaryInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.utilityConfig.features.gitCommitAndSlug)

                if let commit = gitCommitResult {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(commit.subject)
                            .font(.subheadline.monospaced().weight(.semibold))
                            .foregroundStyle(MaxminiPalette.iceBlue)
                        if !commit.body.isEmpty {
                            Text(commit.body)
                                .font(.caption.monospaced())
                                .foregroundStyle(MaxminiPalette.secondaryText)
                        }
                        Button("Copy Commit Message") {
                            UIPasteboard.general.string = commit.fullMessage
                        }
                        .font(.caption.weight(.semibold))
                    }
                }
            }
            .listRowBackground(MaxminiPalette.cardSurface)

            Section("Worktree / Branch Slug & Goal") {
                TextField("Describe feature or bug fix…", text: $slugInput)
                Button("Generate Branch Slug") {
                    Task { await runSlugGen() }
                }
                .disabled(slugInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.utilityConfig.features.gitCommitAndSlug)

                if let slug = slugResult {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(slug.branchName)
                            .font(.subheadline.monospaced().weight(.semibold))
                            .foregroundStyle(MaxminiPalette.listeningGreen)
                        Text(slug.goal)
                            .font(.caption)
                            .foregroundStyle(MaxminiPalette.secondaryText)
                    }
                }
            }
            .listRowBackground(MaxminiPalette.cardSurface)

            Section("Memory / Skill Extract & Bash Risk Check") {
                TextField("Optional shell command to pre-check…", text: $bashCheckInput)
                    .font(.footnote.monospaced())
                Button("Analyze Recent Session & Command") {
                    Task { await runExtract() }
                }
                .disabled(!store.utilityConfig.features.memoryAndSkillExtract)

                if let ext = extractResult {
                    if let risk = ext.bashRisk {
                        HStack {
                            Text("Risk: \(risk.level.uppercased())")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(risk.level == "high" ? MaxminiPalette.awaitingCoral : MaxminiPalette.iceBlue)
                            Text(risk.reason)
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.secondaryText)
                        }
                    }
                    ForEach(ext.memories) { mem in
                        Text("[\(mem.kind)] \(mem.content)")
                            .font(.caption)
                    }
                }
            }
            .listRowBackground(MaxminiPalette.cardSurface)
        }
        .scrollContentBackground(.hidden)
    }

    private var hostTerminalView: some View {
        VStack(spacing: 10) {
            HStack {
                Label(
                    store.terminalSessions.last?.shell ?? "pwsh",
                    systemImage: "terminal.fill"
                )
                .font(.caption.monospaced().weight(.semibold))
                .foregroundStyle(MaxminiPalette.iceBlue)
                Spacer()
                Button("New Session") {
                    Task { await openTerminalSession() }
                }
                .buttonStyle(.glass)
            }
            .padding(.horizontal, 16)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(terminalOutput.enumerated()), id: \.offset) { _, line in
                        Text(line)
                            .font(.caption.monospaced())
                            .foregroundStyle(MaxminiPalette.coolSilver)
                            .textSelection(.enabled)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
            )
            .padding(.horizontal, 16)

            HStack(spacing: 8) {
                TextField("Command for Sunny / Host…", text: $terminalCommandInput)
                    .font(.footnote.monospaced())
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(MaxminiPalette.cardSurface, in: Capsule())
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
                    Image(systemName: "play.fill")
                        .frame(width: 36, height: 36)
                }
                .buttonStyle(.glassProminent)
                .tint(MaxminiPalette.iceBlue)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
        }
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
        if store.routeKind == .disconnected {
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
        if store.routeKind == .disconnected {
            let clean = text.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
            let slug = clean.isEmpty ? "maxmini-task" : String(clean.prefix(32))
            slugResult = UtilitySlugResultDTO(slug: slug, branchName: "feat/\(slug)", goal: text, source: "local-fallback")
            return
        }
        slugResult = try? await store.client.generateSlug(text: text, prefix: "feat")
    }

    private func runExtract() async {
        let pairs = store.messages.map { (role: $0.role, content: $0.markdown) }
        let cmd = bashCheckInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if store.routeKind == .disconnected {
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
