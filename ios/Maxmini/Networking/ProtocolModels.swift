import Foundation

enum MaxminiOrbState: String, Codable, Sendable, CaseIterable {
    case idle
    case thinking
    case searching
    case working
    case solving
    case shaping
    case awaiting
    case done
    case error
    case connecting
    case listening
    case weaving
    case composing

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self)) ?? "idle"
        self = MaxminiOrbState(rawValue: raw) ?? .working
    }
}

struct ActiveTaskNodeDTO: Codable, Sendable, Identifiable, Equatable {
    let sessionId: String
    let assignerSessionId: String
    let title: String
    let state: String
    let orbState: MaxminiOrbState
    let model: String?
    let workspaceDir: String?
    let latestDeliverableName: String?
    let updatedAtMs: Int64

    var id: String { sessionId }
}

struct SpaceWorkbenchCardDTO: Codable, Sendable, Identifiable, Equatable {
    let spaceId: String
    let name: String
    let goal: String
    let uiColor: String?
    let latestProgress: String
    let suggestedNextSteps: String
    let totalTaskCount: Int
    let runningCount: Int
    let awaitingCount: Int
    let endedCount: Int
    let activeTasks: [ActiveTaskNodeDTO]
    let lastActivityAtMs: Int64

    var id: String { spaceId }

    var nextStepChips: [String] {
        suggestedNextSteps
            .split(whereSeparator: { $0 == "\n" || $0 == "；" || $0 == ";" })
            .map {
                $0.trimmingCharacters(in: .whitespacesAndNewlines)
                    .replacingOccurrences(of: #"^[-*•\d.)\s]+"#, with: "", options: .regularExpression)
            }
            .filter { !$0.isEmpty }
    }
}

struct SpaceCompactItemDTO: Codable, Sendable, Identifiable, Equatable {
    let spaceId: String
    let name: String
    let uiColor: String?
    let latestProgress: String
    let totalTaskCount: Int
    let endedCount: Int
    let lastActivityAtMs: Int64

    var id: String { spaceId }
}

struct WorkbenchSnapshotDTO: Codable, Sendable, Equatable {
    let inProgressSpaces: [SpaceWorkbenchCardDTO]
    let inactiveSpaces: [SpaceCompactItemDTO]
    let asOfSeq: Int
}

struct WorkingStateItemDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let kind: String
    let content: String
    let status: String
    let createdAtMs: Int64
    let updatedAtMs: Int64
}

struct PendingPermissionDTO: Codable, Sendable, Identifiable, Equatable {
    let requestId: String
    let sessionId: String
    let spaceId: String?
    let fingerprint: String
    let toolName: String
    let summary: String
    let riskLevel: String
    let createdAtMs: Int64

    var id: String { requestId }
}

struct QuestionnaireOptionDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let label: String
    let description: String?
    let recommended: Bool?
}

struct QuestionnaireStepDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let question: String
    let selectionMode: String
    let options: [QuestionnaireOptionDTO]
}

struct PendingQuestionnaireDTO: Codable, Sendable, Identifiable, Equatable {
    let requestId: String
    let agentName: String
    let sessionId: String
    let spaceId: String?
    let title: String
    let steps: [QuestionnaireStepDTO]
    let createdAtMs: Int64

    var id: String { requestId }
}

struct QuestionnaireReplyAnswerDTO: Codable, Sendable {
    let stepId: String
    let selectedOptionIds: [String]
    let freeText: String?
}

struct ArtifactRecordDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let spaceId: String?
    let sessionId: String
    let turnId: String?
    let name: String
    let path: String
    let role: String
    let mimeType: String
    let size: Int
    let deliveredAtMs: Int64
}

struct HostFileEntryDTO: Codable, Sendable, Identifiable, Equatable {
    let name: String
    let kind: String
    var id: String { "\(kind):\(name)" }
}

struct HostFilesResponseDTO: Codable, Sendable {
    let dir: String
    let entries: [HostFileEntryDTO]
}

struct TerminalSessionDTO: Codable, Sendable, Identifiable {
    let sessionId: String
    let shell: String
    let cwd: String
    let status: String
    var id: String { sessionId }
}

struct ChatMessageItem: Identifiable, Sendable, Equatable {
    let id: String
    let role: String // "user" | "assistant"
    let stewardName: String
    var markdown: String
    var isStreaming: Bool
    var thinkingSummary: String?
    var toolGroupLabel: String?
    var translatedMarkdown: String?
    var suggestions: [String]
    let createdAtMs: Int64
}

struct ScreenStatusDTO: Codable, Sendable, Equatable {
    struct Target: Codable, Sendable, Equatable {
        let kind: String
        let appName: String?
        let title: String?
    }
    struct SourceSize: Codable, Sendable, Equatable {
        let w: Double
        let h: Double
        let scale: Double
    }
    let type: String
    let epochId: Int
    let target: Target
    let sourceSize: SourceSize
    let secureDesktop: Bool
    let cursorHiddenInStream: Bool
    let codecs: [String]
}

struct ScreenInputAckDTO: Codable, Sendable, Equatable {
    let type: String
    let seq: Int
    let dropped: String?
    let currentEpochId: Int?
}

// MARK: - M2 Utility / Helper Model DTOs

struct UtilityFeatureFlagsDTO: Codable, Sendable, Equatable {
    var autoTitle: Bool
    var promptOptimize: Bool
    var promptGenerate: Bool
    var quickSuggestions: Bool
    var sessionSummary: Bool
    var dictationPolish: Bool
    var liveTranslate: Bool
    var toolGroupSummary: Bool
    var gitCommitAndSlug: Bool
    var memoryAndSkillExtract: Bool

    static let allEnabled = UtilityFeatureFlagsDTO(
        autoTitle: true,
        promptOptimize: true,
        promptGenerate: true,
        quickSuggestions: true,
        sessionSummary: true,
        dictationPolish: true,
        liveTranslate: true,
        toolGroupSummary: true,
        gitCommitAndSlug: true,
        memoryAndSkillExtract: true
    )
}

struct UtilityTranslationOverrideDTO: Codable, Sendable, Equatable {
    var enabled: Bool
    var provider: String
    var model: String
    var baseUrl: String?
    var apiKeyEnvVar: String
}

struct UtilityModelConfigDTO: Codable, Sendable, Equatable {
    var provider: String
    var model: String
    var baseUrl: String?
    var apiKeyEnvVar: String
    var thinkingMode: String
    var timeoutMs: Int
    var translationOverride: UtilityTranslationOverrideDTO
    var features: UtilityFeatureFlagsDTO
    var updatedAtMs: Int64?
    var apiKeyConfigured: Bool?
    var translationApiKeyConfigured: Bool?
    var effectiveMode: String?

    static let defaultLocal = UtilityModelConfigDTO(
        provider: "openai-compatible",
        model: "gpt-4o-mini",
        baseUrl: nil,
        apiKeyEnvVar: "MAXMINI_UTILITY_API_KEY",
        thinkingMode: "off",
        timeoutMs: 30_000,
        translationOverride: UtilityTranslationOverrideDTO(
            enabled: false,
            provider: "openai-compatible",
            model: "",
            baseUrl: nil,
            apiKeyEnvVar: "MAXMINI_TRANSLATE_API_KEY"
        ),
        features: .allEnabled,
        updatedAtMs: nil,
        apiKeyConfigured: false,
        translationApiKeyConfigured: false,
        effectiveMode: "local-fallback"
    )
}

struct UtilityTestResultDTO: Codable, Sendable {
    let ok: Bool
    let source: String
    let provider: String
    let model: String
    let latencyMs: Int
    let fallbackReason: String?
    let message: String
}

struct UtilityTitleResultDTO: Codable, Sendable {
    let title: String
    let source: String
    let provider: String
    let model: String
    let latencyMs: Int
}

struct UtilityPromptOptimizeResultDTO: Codable, Sendable {
    let originalDraft: String
    let optimizedPrompt: String
    let preservedTokens: [String]
    let source: String
    let model: String
}

struct UtilityPromptGenerateResultDTO: Codable, Sendable {
    let prompt: String
    let kind: String
    let source: String
    let model: String
}

struct UtilitySuggestionsResultDTO: Codable, Sendable {
    let suggestions: [String]
    let source: String
}

struct UtilitySummarizeResultDTO: Codable, Sendable {
    let summary: String
    let bullets: [String]
    let suggestedNextSteps: [String]
    let estimatedTokensSaved: Int
    let source: String
}

struct UtilityDictationPolishResultDTO: Codable, Sendable {
    let originalTranscript: String
    let polishedText: String
    let source: String
}

struct UtilityTranslateResultDTO: Codable, Sendable {
    let targetLanguage: String
    let translations: [String?]
    let source: String
    let model: String
}

struct UtilityToolGroupSummaryResultDTO: Codable, Sendable {
    let label: String
    let count: Int
    let source: String
}

struct UtilityGitCommitResultDTO: Codable, Sendable {
    let subject: String
    let body: String
    let fullMessage: String
    let source: String
}

struct UtilitySlugResultDTO: Codable, Sendable {
    let slug: String
    let branchName: String
    let goal: String
    let source: String
}

struct UtilityExtractResultDTO: Codable, Sendable {
    struct MemoryCandidate: Codable, Sendable, Identifiable {
        let kind: String
        let content: String
        var id: String { "\(kind):\(content)" }
    }
    struct SkillCandidate: Codable, Sendable, Identifiable {
        let name: String
        let trigger: String
        let summary: String
        var id: String { name }
    }
    struct BashRisk: Codable, Sendable {
        let level: String
        let reason: String
    }
    let memories: [MemoryCandidate]
    let skillCandidates: [SkillCandidate]
    let bashRisk: BashRisk?
    let source: String
}

struct BootstrapResponseDTO: Codable, Sendable {
    let stewardName: String
    let mainSessionId: String
    let permissionMode: String
    let activeModels: [String]
    let utilityModel: UtilityModelConfigDTO?
    let workbench: WorkbenchSnapshotDTO
    let pendingPermissions: [PendingPermissionDTO]
    let pendingQuestionnaires: [PendingQuestionnaireDTO]
    let cursorSeq: Int
}

struct HostRoutesResponseDTO: Codable, Sendable {
    let stewardName: String
    let directChannelPrimary: Bool
    let fallbackChannels: [String]
    let utilityModel: UtilityModelConfigDTO?
}
