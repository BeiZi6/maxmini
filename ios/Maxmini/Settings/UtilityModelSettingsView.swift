import SwiftUI

/// Independent Utility / Helper Model Settings Panel (Alma monochrome grouped list styling).
struct UtilityModelSettingsView: View {
    @Environment(AppStore.self) private var store

    @State private var draft: UtilityModelConfigDTO = .defaultLocal
    @State private var baseUrlText = ""
    @State private var translateBaseUrlText = ""
    @State private var isSaving = false
    @State private var isTesting = false
    @State private var statusBanner: String?

    private let providers = ["openai", "anthropic", "google", "openai-compatible", "local-fallback"]
    private let thinkingModes = ["off", "minimal", "auto"]

    var body: some View {
        Form {
            Section {
                Picker("Provider", selection: $draft.provider) {
                    ForEach(providers, id: \.self) { p in Text(p).tag(p) }
                }
                TextField("Model ID (e.g. gpt-4o-mini)", text: $draft.model)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                TextField("Custom Base URL (optional)", text: $baseUrlText)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.footnote.monospaced())
                TextField("API Key Env Var Name", text: $draft.apiKeyEnvVar)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.footnote.monospaced())
                Picker("Thinking Effort", selection: $draft.thinkingMode) {
                    ForEach(thinkingModes, id: \.self) { m in Text(m).tag(m) }
                }
                LabeledContent("Active Mode") {
                    Text(draft.effectiveMode ?? "local-fallback")
                        .foregroundStyle(draft.effectiveMode == "remote-model" ? Theme.Status.done : Theme.Text.secondary)
                }
            } header: {
                Text("Utility / Helper Model")
            } footer: {
                Text("Decoupled from Sunny's primary model. Secrets are read strictly from host environment variables.")
            }
            .listRowBackground(Theme.Surface.cell)

            Section("Live Translation Model Override") {
                Toggle("Use Dedicated Translation Model", isOn: $draft.translationOverride.enabled)
                    .tint(Theme.Status.done)
                if draft.translationOverride.enabled {
                    Picker("Provider", selection: $draft.translationOverride.provider) {
                        ForEach(providers, id: \.self) { p in Text(p).tag(p) }
                    }
                    TextField("Translation Model ID", text: $draft.translationOverride.model)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Base URL (optional)", text: $translateBaseUrlText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote.monospaced())
                    TextField("API Key Env Var", text: $draft.translationOverride.apiKeyEnvVar)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.footnote.monospaced())
                }
            }
            .listRowBackground(Theme.Surface.cell)

            Section("Utility Capabilities (10 Features)") {
                Toggle("Auto-Generate & Regenerate Titles", isOn: $draft.features.autoTitle).tint(Theme.Status.done)
                Toggle("Composer Prompt Optimization + Undo", isOn: $draft.features.promptOptimize).tint(Theme.Status.done)
                Toggle("Structured Prompt Generation", isOn: $draft.features.promptGenerate).tint(Theme.Status.done)
                Toggle("Post-Turn Quick Reply Suggestions", isOn: $draft.features.quickSuggestions).tint(Theme.Status.done)
                Toggle("Session Summary & Context Compaction", isOn: $draft.features.sessionSummary).tint(Theme.Status.done)
                Toggle("Voice Dictation Transcript Polish", isOn: $draft.features.dictationPolish).tint(Theme.Status.done)
                Toggle("Live Markdown Block Translation", isOn: $draft.features.liveTranslate).tint(Theme.Status.done)
                Toggle("Tool-Call Group Concise Summary", isOn: $draft.features.toolGroupSummary).tint(Theme.Status.done)
                Toggle("Git Commit Message & Branch Slug", isOn: $draft.features.gitCommitAndSlug).tint(Theme.Status.done)
                Toggle("Memory / Skill Extract & Bash Risk", isOn: $draft.features.memoryAndSkillExtract).tint(Theme.Status.done)
            }
            .listRowBackground(Theme.Surface.cell)

            Section {
                Button {
                    Task { await saveConfig() }
                } label: {
                    HStack {
                        Spacer()
                        if isSaving { ProgressView() } else { Text("Save Utility Model Config").fontWeight(.semibold) }
                        Spacer()
                    }
                }
                .foregroundStyle(Theme.Text.primary)
                .disabled(isSaving)

                Button {
                    Task { await testConnection() }
                } label: {
                    HStack {
                        Spacer()
                        if isTesting { ProgressView() } else { Label("Test Connectivity", systemImage: "bolt.horizontal.circle") }
                        Spacer()
                    }
                }
                .foregroundStyle(Theme.Text.secondary)
                .disabled(isTesting)

                if let statusBanner {
                    Text(statusBanner)
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            .listRowBackground(Theme.Surface.cell)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .navigationTitle("Utility Model")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            draft = store.utilityConfig
            baseUrlText = draft.baseUrl ?? ""
            translateBaseUrlText = draft.translationOverride.baseUrl ?? ""
        }
    }

    private func saveConfig() async {
        isSaving = true
        defer { isSaving = false }
        draft.baseUrl = baseUrlText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : baseUrlText.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.translationOverride.baseUrl = translateBaseUrlText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : translateBaseUrlText.trimmingCharacters(in: .whitespacesAndNewlines)
        store.utilityConfig = draft

        guard store.routeKind != .disconnected else {
            statusBanner = "Saved locally (offline preview)."
            return
        }
        do {
            let updated = try await store.client.updateUtilityConfig(draft)
            store.utilityConfig = updated
            draft = updated
            statusBanner = "Saved to host (\(updated.effectiveMode ?? "local-fallback"))."
        } catch {
            statusBanner = "Save failed: \(error.localizedDescription)"
        }
    }

    private func testConnection() async {
        isTesting = true
        defer { isTesting = false }
        guard store.routeKind != .disconnected else {
            statusBanner = "Host offline: deterministic local fallback active."
            return
        }
        do {
            let res = try await store.client.testUtilityModel()
            statusBanner = "[\(res.source), \(res.latencyMs)ms] \(res.message)"
        } catch {
            statusBanner = "Test failed: \(error.localizedDescription)"
        }
    }
}
