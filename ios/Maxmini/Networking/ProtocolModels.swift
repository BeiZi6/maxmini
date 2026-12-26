import Foundation
import CoreFoundation

/// JSONSerialization bridges numeric JSON to NSNumber, including booleans.
enum WireNumber {
    static func integer(_ raw: Any?) -> Int64? {
        guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let value = Int64(exactly: number) else { return nil }
        return value
    }
}

enum MaxminiProtocolConstants {
    static let clientProtocolVersion: Int = 2
    static let iosAppTrack: String = "ios-v*"
    static let hostTrack: String = "host-v*"
    static let bonjourServiceType: String = "_maxmini._tcp"
}

// MARK: - Forward-Compatible Protocol Enums (Never Crash on Unknown Future Values)

enum MaxminiOrbState: Codable, Sendable, Equatable, Hashable {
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
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "idle": self = .idle
        case "thinking": self = .thinking
        case "searching": self = .searching
        case "working": self = .working
        case "solving": self = .solving
        case "shaping": self = .shaping
        case "awaiting": self = .awaiting
        case "done": self = .done
        case "error": self = .error
        case "connecting": self = .connecting
        case "listening": self = .listening
        case "weaving": self = .weaving
        case "composing": self = .composing
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .idle: return "idle"
        case .thinking: return "thinking"
        case .searching: return "searching"
        case .working: return "working"
        case .solving: return "solving"
        case .shaping: return "shaping"
        case .awaiting: return "awaiting"
        case .done: return "done"
        case .error: return "error"
        case .connecting: return "connecting"
        case .listening: return "listening"
        case .weaving: return "weaving"
        case .composing: return "composing"
        case .unknown(let raw): return raw
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self)) ?? "idle"
        self = MaxminiOrbState(rawValue: raw)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

enum AssignmentStateKind: Codable, Sendable, Equatable {
    case queued
    case running
    case completed
    case failed
    case stopped
    case waitingApproval
    case waitingAnswer
    case reviewFailed
    case cancelled, takenOver, stalled
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "queued": self = .queued
        case "running": self = .running
        case "completed": self = .completed
        case "failed": self = .failed
        case "stopped": self = .stopped
        case "waiting_approval": self = .waitingApproval
        case "waiting_answer": self = .waitingAnswer
        case "review_failed": self = .reviewFailed
        case "cancelled": self = .cancelled
        case "taken_over": self = .takenOver
        case "stalled": self = .stalled
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .queued: return "queued"
        case .running: return "running"
        case .completed: return "completed"
        case .failed: return "failed"
        case .stopped: return "stopped"
        case .waitingApproval: return "waiting_approval"
        case .waitingAnswer: return "waiting_answer"
        case .reviewFailed: return "review_failed"
        case .cancelled: return "cancelled"
        case .takenOver: return "taken_over"
        case .stalled: return "stalled"
        case .unknown(let v): return v
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        self = AssignmentStateKind(rawValue: (try? c.decode(String.self)) ?? "queued")
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

enum WorkingStateKindDTO: Codable, Sendable, Equatable {
    case correction
    case constraint
    case openQuestion
    case contextGap
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "correction": self = .correction
        case "constraint": self = .constraint
        case "open_question": self = .openQuestion
        case "context_gap": self = .contextGap
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .correction: return "correction"
        case .constraint: return "constraint"
        case .openQuestion: return "open_question"
        case .contextGap: return "context_gap"
        case .unknown(let v): return v
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        self = WorkingStateKindDTO(rawValue: (try? c.decode(String.self)) ?? "constraint")
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

enum PermissionRiskLevelDTO: Codable, Sendable, Equatable {
    case low
    case medium
    case high
    case unknown(String)

    init(rawValue: String) {
        switch rawValue.lowercased() {
        case "low": self = .low
        case "medium": self = .medium
        case "high": self = .high
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .low: return "low"
        case .medium: return "medium"
        case .high: return "high"
        case .unknown(let v): return v
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        self = PermissionRiskLevelDTO(rawValue: (try? c.decode(String.self)) ?? "medium")
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

enum DynamicFieldKindDTO: Codable, Sendable, Equatable {
    case boolean
    case enumField
    case string
    case number
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "boolean": self = .boolean
        case "enum": self = .enumField
        case "string": self = .string
        case "number": self = .number
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .boolean: return "boolean"
        case .enumField: return "enum"
        case .string: return "string"
        case .number: return "number"
        case .unknown(let v): return v
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        self = DynamicFieldKindDTO(rawValue: (try? c.decode(String.self)) ?? "string")
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

enum DynamicActionStyleDTO: Codable, Sendable, Equatable {
    case primary
    case secondary
    case destructive
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "primary": self = .primary
        case "secondary": self = .secondary
        case "destructive": self = .destructive
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .primary: return "primary"
        case .secondary: return "secondary"
        case .destructive: return "destructive"
        case .unknown(let v): return v
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        self = DynamicActionStyleDTO(rawValue: (try? c.decode(String.self)) ?? "secondary")
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

struct ChatTurn: Hashable, Sendable {
    let sessionId: String
    let turnId: String

    init?(sessionId: String, turnId: String) {
        guard !sessionId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        self.sessionId = sessionId
        self.turnId = turnId
    }
}

enum BunnyEventKind: Sendable, Equatable {
    case turnStarted, turnEnded, responseDiscarded
    case messageDelta
    case messageCommitted
    case deliverablesAttached
    case workbenchSpaceUpdated
    case workbenchTaskUpdated
    case permissionAsk
    case permissionResolved
    case questionnaireAsk
    case questionnaireState
    case typing
    case seqExpired
    case threadTitleUpdated
    case utilityConfigUpdated
    case dynamicModulesUpdated
    case thinkingDelta
    case effortDecided
    case toolProgress
    case usageUpdated
    case magpieStatus
    case sessionsUpdated
    case modelsUpdated
    case failoverNotice
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "bunny.turn.started": self = .turnStarted
        case "bunny.turn.ended": self = .turnEnded
        case "bunny.assistant.response_discarded": self = .responseDiscarded
        case "bunny.message.delta": self = .messageDelta
        case "bunny.message.committed": self = .messageCommitted
        case "bunny.deliverables.attached": self = .deliverablesAttached
        case "bunny.workbench.space_updated": self = .workbenchSpaceUpdated
        case "bunny.workbench.task_updated": self = .workbenchTaskUpdated
        case "bunny.permission.ask": self = .permissionAsk
        case "bunny.permission.resolved": self = .permissionResolved
        case "bunny.questionnaire.ask": self = .questionnaireAsk
        case "bunny.questionnaire.state": self = .questionnaireState
        case "bunny.typing": self = .typing
        case "bunny.seq_expired": self = .seqExpired
        case "bunny.thread.title_updated": self = .threadTitleUpdated
        case "bunny.utility.config_updated": self = .utilityConfigUpdated
        case "bunny.dynamic.modules_updated": self = .dynamicModulesUpdated
        case "bunny.models.updated": self = .modelsUpdated
        case "bunny.turn.failover_notice": self = .failoverNotice
        case "bunny.turn.thinking_delta": self = .thinkingDelta
        case "bunny.turn.effort_decided": self = .effortDecided
        case "bunny.turn.tool_progress": self = .toolProgress
        case "bunny.usage.updated": self = .usageUpdated
        case "bunny.magpie.status": self = .magpieStatus
        case "bunny.sessions.updated": self = .sessionsUpdated
        default: self = .unknown(rawValue)
        }
    }
}

enum HostCompatibilityStatus: Sendable, Equatable {
    case unknown
    case compatible(hostVersion: String)
    case forwardCompatibleNewerHost(hostProtocol: Int, hostVersion: String)
    case upgradeRequired(minClientProtocol: Int, hostVersion: String)

    static func evaluate(hostProtocol: Int, minClientProtocol: Int, hostVersion: String) -> HostCompatibilityStatus {
        if minClientProtocol > MaxminiProtocolConstants.clientProtocolVersion {
            return .upgradeRequired(minClientProtocol: minClientProtocol, hostVersion: hostVersion)
        }
        if hostProtocol > MaxminiProtocolConstants.clientProtocolVersion {
            return .forwardCompatibleNewerHost(hostProtocol: hostProtocol, hostVersion: hostVersion)
        }
        return .compatible(hostVersion: hostVersion)
    }

    var requiresSideStoreUpgrade: Bool {
        if case .upgradeRequired = self { return true }
        return false
    }
}

// MARK: - Workbench & Bunny DTOs (Resilient Forward-Compatible Decoding)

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
    var review, verdictResult, completionReason: String?
    var reportPending, awaitingSync: Bool?
    var stateKind: AssignmentStateKind { AssignmentStateKind(rawValue: state) }
    var displayStatus: String {
        if completionReason == "stalled" { return "异常停滞，已释放" }
        if completionReason != nil { return stateKind.label }
        switch review {
        case "awaitingConclusion": return verdictResult == "partial" || verdictResult == "fail" ? "待返工" : "待确认结论"
        case "reviewing", "verdictReviewing": return "核验中"
        case "failed": return "核验失败"
        case "stopped": return "核验已中止"
        default: break
        }
        if reportPending == true { return "待回传" }
        if awaitingSync == true { return "待同步" }
        return stateKind.label
    }

    init(
        sessionId: String,
        assignerSessionId: String,
        title: String,
        state: String,
        orbState: MaxminiOrbState,
        model: String?,
        workspaceDir: String?,
        latestDeliverableName: String?,
        updatedAtMs: Int64
    ) {
        self.sessionId = sessionId
        self.assignerSessionId = assignerSessionId
        self.title = title
        self.state = state
        self.orbState = orbState
        self.model = model
        self.workspaceDir = workspaceDir
        self.latestDeliverableName = latestDeliverableName
        self.updatedAtMs = updatedAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        assignerSessionId = (try? c.decodeIfPresent(String.self, forKey: .assignerSessionId)) ?? ""
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? "未命名任务"
        state = (try? c.decodeIfPresent(String.self, forKey: .state)) ?? "unknown"
        orbState = (try? c.decodeIfPresent(MaxminiOrbState.self, forKey: .orbState)) ?? .working
        model = try? c.decodeIfPresent(String.self, forKey: .model)
        workspaceDir = try? c.decodeIfPresent(String.self, forKey: .workspaceDir)
        latestDeliverableName = try? c.decodeIfPresent(String.self, forKey: .latestDeliverableName)
        review = try? c.decodeIfPresent(String.self, forKey: .review)
        verdictResult = try? c.decodeIfPresent(String.self, forKey: .verdictResult)
        completionReason = try? c.decodeIfPresent(String.self, forKey: .completionReason)
        reportPending = try? c.decodeIfPresent(Bool.self, forKey: .reportPending)
        awaitingSync = try? c.decodeIfPresent(Bool.self, forKey: .awaitingSync)
        updatedAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .updatedAtMs)) ?? 0
    }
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
    var endedTasks: [ActiveTaskNodeDTO] = []
    var failedCount: Int = 0
    var stalledCount: Int = 0
    var releasedCount = 0
    var reviewPassedCount = 0
    var reportPendingCount = 0
    var reviewingCount = 0
    var stoppedCount = 0
    let lastActivityAtMs: Int64

    var id: String { spaceId }

    init(
        spaceId: String,
        name: String,
        goal: String,
        uiColor: String?,
        latestProgress: String,
        suggestedNextSteps: String,
        totalTaskCount: Int,
        runningCount: Int,
        awaitingCount: Int,
        endedCount: Int,
        activeTasks: [ActiveTaskNodeDTO],
        lastActivityAtMs: Int64
    ) {
        self.spaceId = spaceId
        self.name = name
        self.goal = goal
        self.uiColor = uiColor
        self.latestProgress = latestProgress
        self.suggestedNextSteps = suggestedNextSteps
        self.totalTaskCount = totalTaskCount
        self.runningCount = runningCount
        self.awaitingCount = awaitingCount
        self.endedCount = endedCount
        self.activeTasks = activeTasks
        self.lastActivityAtMs = lastActivityAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        spaceId = try c.decode(String.self, forKey: .spaceId)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? "未命名事项"
        goal = (try? c.decodeIfPresent(String.self, forKey: .goal)) ?? ""
        uiColor = try? c.decodeIfPresent(String.self, forKey: .uiColor)
        latestProgress = (try? c.decodeIfPresent(String.self, forKey: .latestProgress)) ?? ""
        suggestedNextSteps = (try? c.decodeIfPresent(String.self, forKey: .suggestedNextSteps)) ?? ""
        totalTaskCount = (try? c.decodeIfPresent(Int.self, forKey: .totalTaskCount)) ?? 0
        runningCount = (try? c.decodeIfPresent(Int.self, forKey: .runningCount)) ?? 0
        awaitingCount = (try? c.decodeIfPresent(Int.self, forKey: .awaitingCount)) ?? 0
        endedCount = (try? c.decodeIfPresent(Int.self, forKey: .endedCount)) ?? 0
        activeTasks = try c.decode([ActiveTaskNodeDTO].self, forKey: .activeTasks)
        endedTasks = try c.decodeIfPresent([ActiveTaskNodeDTO].self, forKey: .endedTasks) ?? []
        failedCount = try c.decodeIfPresent(Int.self, forKey: .failedCount) ?? 0
        stalledCount = try c.decodeIfPresent(Int.self, forKey: .stalledCount) ?? 0
        releasedCount = try c.decodeIfPresent(Int.self, forKey: .releasedCount) ?? 0
        reviewPassedCount = try c.decodeIfPresent(Int.self, forKey: .reviewPassedCount) ?? 0
        reportPendingCount = try c.decodeIfPresent(Int.self, forKey: .reportPendingCount) ?? 0
        reviewingCount = try c.decodeIfPresent(Int.self, forKey: .reviewingCount) ?? 0
        stoppedCount = try c.decodeIfPresent(Int.self, forKey: .stoppedCount) ?? 0
        lastActivityAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .lastActivityAtMs)) ?? 0
    }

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

    init(
        spaceId: String,
        name: String,
        uiColor: String?,
        latestProgress: String,
        totalTaskCount: Int,
        endedCount: Int,
        lastActivityAtMs: Int64
    ) {
        self.spaceId = spaceId
        self.name = name
        self.uiColor = uiColor
        self.latestProgress = latestProgress
        self.totalTaskCount = totalTaskCount
        self.endedCount = endedCount
        self.lastActivityAtMs = lastActivityAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        spaceId = try c.decode(String.self, forKey: .spaceId)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? "Space"
        uiColor = try? c.decodeIfPresent(String.self, forKey: .uiColor)
        latestProgress = (try? c.decodeIfPresent(String.self, forKey: .latestProgress)) ?? ""
        totalTaskCount = (try? c.decodeIfPresent(Int.self, forKey: .totalTaskCount)) ?? 0
        endedCount = (try? c.decodeIfPresent(Int.self, forKey: .endedCount)) ?? 0
        lastActivityAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .lastActivityAtMs)) ?? 0
    }
}

struct WorkbenchSnapshotDTO: Codable, Sendable, Equatable {
    var asOfMs: Int64?
    var stale = false
    var partial = false
    let inProgressSpaces: [SpaceWorkbenchCardDTO]
    let inactiveSpaces: [SpaceCompactItemDTO]
    let asOfSeq: Int64

    init(inProgressSpaces: [SpaceWorkbenchCardDTO], inactiveSpaces: [SpaceCompactItemDTO], asOfSeq: Int64) {
        self.inProgressSpaces = inProgressSpaces
        self.inactiveSpaces = inactiveSpaces
        self.asOfSeq = asOfSeq
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        inProgressSpaces = try c.decode([SpaceWorkbenchCardDTO].self, forKey: .inProgressSpaces)
        inactiveSpaces = try c.decode([SpaceCompactItemDTO].self, forKey: .inactiveSpaces)
        asOfSeq = try c.decode(Int64.self, forKey: .asOfSeq)
        asOfMs = try c.decodeIfPresent(Int64.self, forKey: .asOfMs)
        stale = try c.decodeIfPresent(Bool.self, forKey: .stale) ?? false
        partial = try c.decodeIfPresent(Bool.self, forKey: .partial) ?? false
    }
}

struct WorkingStateItemDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let kind: String
    let content: String
    let status: String
    let createdAtMs: Int64
    let updatedAtMs: Int64

    var kindEnum: WorkingStateKindDTO { WorkingStateKindDTO(rawValue: kind) }

    init(id: String, kind: String, content: String, status: String, createdAtMs: Int64, updatedAtMs: Int64) {
        self.id = id
        self.kind = kind
        self.content = content
        self.status = status
        self.createdAtMs = createdAtMs
        self.updatedAtMs = updatedAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? UUID().uuidString
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? "constraint"
        content = (try? c.decodeIfPresent(String.self, forKey: .content)) ?? ""
        status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? "active"
        createdAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .createdAtMs)) ?? 0
        updatedAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .updatedAtMs)) ?? 0
    }
}

struct PendingPermissionDTO: Codable, Sendable, Identifiable, Equatable {
    let requestId: String
    let sessionId: String
    let spaceId: String?
    let fingerprint: String
    let toolName: String
    let summary: String
    let riskLevel: String
    let commandLine: String?
    let allowAlwaysSupported: Bool?
    let version: Int?
    var expiresAtMs: Int64?
    var canonicalScope: String?
    let createdAtMs: Int64

    var canAllowAlways: Bool {
        (riskKind == .low || riskKind == .medium) && allowAlwaysSupported == true
            && canonicalScope?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }

    var id: String { requestId }
    var riskKind: PermissionRiskLevelDTO { PermissionRiskLevelDTO(rawValue: riskLevel) }

    init(
        requestId: String,
        sessionId: String,
        spaceId: String?,
        fingerprint: String,
        toolName: String,
        summary: String,
        riskLevel: String,
        createdAtMs: Int64
    ) {
        self.requestId = requestId
        self.sessionId = sessionId
        self.spaceId = spaceId
        self.fingerprint = fingerprint
        self.toolName = toolName
        self.summary = summary
        self.riskLevel = riskLevel
        self.commandLine = nil
        self.allowAlwaysSupported = nil
        self.version = nil
        self.createdAtMs = createdAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try c.decode(String.self, forKey: .requestId)
        sessionId = (try? c.decodeIfPresent(String.self, forKey: .sessionId)) ?? ""
        spaceId = try? c.decodeIfPresent(String.self, forKey: .spaceId)
        fingerprint = (try? c.decodeIfPresent(String.self, forKey: .fingerprint)) ?? ""
        toolName = (try? c.decodeIfPresent(String.self, forKey: .toolName)) ?? "tool"
        summary = (try? c.decodeIfPresent(String.self, forKey: .summary)) ?? ""
        riskLevel = (try? c.decodeIfPresent(String.self, forKey: .riskLevel)) ?? "unknown"
        commandLine = try? c.decodeIfPresent(String.self, forKey: .commandLine)
        allowAlwaysSupported = try? c.decodeIfPresent(Bool.self, forKey: .allowAlwaysSupported)
        version = try? c.decodeIfPresent(Int.self, forKey: .version)
        expiresAtMs = try c.decodeIfPresent(Int64.self, forKey: .expiresAtMs)
        canonicalScope = try c.decodeIfPresent(String.self, forKey: .canonicalScope)
        createdAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .createdAtMs)) ?? 0
    }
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
    var allowFreeText: Bool? = nil
}

struct PendingQuestionnaireDTO: Codable, Sendable, Identifiable, Equatable {
    let requestId: String
    let agentName: String
    let sessionId: String
    let spaceId: String?
    let title: String
    let steps: [QuestionnaireStepDTO]
    var version: Int? = nil
    var `async`: Bool? = nil
    var originTaskId: String? = nil
    var expiresAtMs: Int64? = nil
    let createdAtMs: Int64

    var id: String { requestId }
}

struct QuestionnaireReplyAnswerDTO: Codable, Sendable {
    let stepId: String
    let selectedOptionIds: [String]
    let freeText: String?
}

struct SunnyArtifactGrant: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let expiresAtMs: Int64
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
    var version: String? = nil
    var revision: Int? = nil
    var readVersion: String? = nil
    var revoked: Bool? = nil
    var superseded: Bool? = nil
    var grantState: String? = nil
    var grants: [SunnyArtifactGrant]? = nil
    var available: Bool { revoked != true && superseded != true && version?.count == 16 }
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
    var turnId: String? = nil
    let role: String // "user" | "assistant"
    let stewardName: String
    var markdown: String
    var isStreaming: Bool
    var thinkingSummary: String?
    var thinkingText: String? = nil
    var translatedThinking: String? = nil
    var isTranslatingThinking: Bool = false
    var effortMode: String? = nil
    var effortResolved: String? = nil
    var effortReason: String? = nil
    var effortLatencyMs: Int? = nil
    var toolGroupLabel: String?
    var translatedMarkdown: String?
    var attachments: [MessageAttachmentDTO] = []
    var suggestions: [String]
    let createdAtMs: Int64
}

struct ScreenStatusDTO: Codable, Sendable, Equatable {
    struct Target: Codable, Sendable, Equatable {
        let kind: String
        let id: Int64?
        let appName: String?
        let title: String?

        init(kind: String, id: Int64? = nil, appName: String?, title: String?) {
            self.kind = kind
            self.id = id
            self.appName = appName
            self.title = title
        }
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
    let curtainActive: Bool?
    let transport: String?
    let fps: Int?
    let quality: Int?
    let rttMs: Int64?
    let secdeskReady: Bool?

    init(
        type: String,
        epochId: Int,
        target: Target,
        sourceSize: SourceSize,
        secureDesktop: Bool,
        cursorHiddenInStream: Bool,
        codecs: [String],
        curtainActive: Bool? = nil,
        transport: String? = nil,
        fps: Int? = nil,
        quality: Int? = nil,
        rttMs: Int64? = nil,
        secdeskReady: Bool? = nil
    ) {
        self.type = type
        self.epochId = epochId
        self.target = target
        self.sourceSize = sourceSize
        self.secureDesktop = secureDesktop
        self.cursorHiddenInStream = cursorHiddenInStream
        self.codecs = codecs
        self.curtainActive = curtainActive
        self.transport = transport
        self.fps = fps
        self.quality = quality
        self.rttMs = rttMs
        self.secdeskReady = secdeskReady
    }
}

struct ScreenInputAckDTO: Codable, Sendable, Equatable {
    let type: String
    let seq: Int
    let ok: Bool?
    let dropped: String?
    let currentEpochId: Int?

    init(type: String, seq: Int, ok: Bool? = nil, dropped: String?, currentEpochId: Int?) {
        self.type = type
        self.seq = seq
        self.ok = ok
        self.dropped = dropped
        self.currentEpochId = currentEpochId
    }
}

struct ScreenTargetsResponseDTO: Codable, Sendable, Equatable {
    let type: String?
    let displays: [ScreenStatusDTO.Target]
    let windows: [ScreenStatusDTO.Target]
}

struct ScreenWebRTCAnswerDTO: Codable, Sendable, Equatable {
    let type: String
    let accepted: Bool
    let codec: String
    let fallback: String
    let reason: String?
    let epochId: Int?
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

    init(
        autoTitle: Bool,
        promptOptimize: Bool,
        promptGenerate: Bool,
        quickSuggestions: Bool,
        sessionSummary: Bool,
        dictationPolish: Bool,
        liveTranslate: Bool,
        toolGroupSummary: Bool,
        gitCommitAndSlug: Bool,
        memoryAndSkillExtract: Bool
    ) {
        self.autoTitle = autoTitle
        self.promptOptimize = promptOptimize
        self.promptGenerate = promptGenerate
        self.quickSuggestions = quickSuggestions
        self.sessionSummary = sessionSummary
        self.dictationPolish = dictationPolish
        self.liveTranslate = liveTranslate
        self.toolGroupSummary = toolGroupSummary
        self.gitCommitAndSlug = gitCommitAndSlug
        self.memoryAndSkillExtract = memoryAndSkillExtract
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        autoTitle = (try? c.decodeIfPresent(Bool.self, forKey: .autoTitle)) ?? true
        promptOptimize = (try? c.decodeIfPresent(Bool.self, forKey: .promptOptimize)) ?? true
        promptGenerate = (try? c.decodeIfPresent(Bool.self, forKey: .promptGenerate)) ?? true
        quickSuggestions = (try? c.decodeIfPresent(Bool.self, forKey: .quickSuggestions)) ?? true
        sessionSummary = (try? c.decodeIfPresent(Bool.self, forKey: .sessionSummary)) ?? true
        dictationPolish = (try? c.decodeIfPresent(Bool.self, forKey: .dictationPolish)) ?? true
        liveTranslate = (try? c.decodeIfPresent(Bool.self, forKey: .liveTranslate)) ?? true
        toolGroupSummary = (try? c.decodeIfPresent(Bool.self, forKey: .toolGroupSummary)) ?? true
        gitCommitAndSlug = (try? c.decodeIfPresent(Bool.self, forKey: .gitCommitAndSlug)) ?? true
        memoryAndSkillExtract = (try? c.decodeIfPresent(Bool.self, forKey: .memoryAndSkillExtract)) ?? true
    }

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
// MARK: - V3 Contracts (Magpie Bridge, T3 Usage, Decision Effort, Real Attachments, Host Terminal)

extension WorkbenchSnapshotDTO {
    static let empty = WorkbenchSnapshotDTO(inProgressSpaces: [], inactiveSpaces: [], asOfSeq: 0)
}

enum ThinkingEffortPreference: String, Codable, CaseIterable, Sendable {
    case auto
    case off
    case minimal
    case low
    case medium
    case high
    case xhigh

    var chineseLabel: String {
        switch self {
        case .auto: return "自动（推荐）"
        case .off: return "关闭"
        case .minimal: return "最低"
        case .low: return "低"
        case .medium: return "中"
        case .high: return "高"
        case .xhigh: return "超高"
        }
    }

    var shortBadge: String {
        switch self {
        case .auto: return "自动"
        case .off: return "关"
        case .minimal: return "最低"
        case .low: return "低"
        case .medium: return "中"
        case .high: return "高"
        case .xhigh: return "超高"
        }
    }

    static func chineseLabel(forResolved raw: String?) -> String {
        switch (raw ?? "").lowercased() {
        case "off": return "关闭"
        case "on": return "开启"
        case "minimal": return "最低"
        case "low": return "低"
        case "medium": return "中"
        case "high": return "高"
        case "xhigh": return "超高"
        default: return raw ?? ""
        }
    }
}

struct ModelEffortCapabilityDTO: Codable, Sendable, Equatable {
    let kind: String // "multi_tier" | "binary" | "fixed_only"
    let supportedEfforts: [String]
    let supportsEffortControl: Bool
    let defaultEffort: String?
}

struct RuntimeConfigViewDTO: Codable, Sendable, Equatable {
    let mode: String
    let provider: String
    let model: String
    let baseUrl: String?
    let effort: String?
    let ready: Bool
    let missingReason: String?
    let effortCapability: ModelEffortCapabilityDTO?
}

struct DecisionModelConfigDTO: Codable, Sendable, Equatable {
    let enabled: Bool
    let provider: String
    let model: String
    let baseUrl: String?
    let timeoutMs: Int
}

struct MagpieBridgeStatusDTO: Codable, Sendable, Equatable {
    let detected: Bool
    let online: Bool
    let configDirFound: Bool
    let endpoint: String?
    let version: String?
    let hostName: String?
    let routedPrimaryModel: String?
    let routedUtilityModel: String?
    let routedDecisionModel: String?
    let mcpSearchReady: Bool
    let modelCount: Int
    let checkedAtMs: Int64
    let error: String?
}

struct MagpieProbeResponseDTO: Codable, Sendable {
    let status: MagpieBridgeStatusDTO
    let boundPrimaryModel: String?
    let boundUtilityModel: String?
    let boundDecisionModel: String?
    let boundMcpSearch: Bool?
    let runtime: RuntimeConfigViewDTO?
    let decision: DecisionModelConfigDTO?
}

struct SessionContextFillDTO: Codable, Sendable, Equatable {
    let sessionId: String
    let usedTokens: Int64
    let limitTokens: Int64
    let fillPercent: Double
}

struct QuotaPoolSummaryDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let provider: String
    let label: String
    let plan: String?
    let balance: String?
    let remainingPercent: Double
    let usedPercent: Double
    let resetsAt: String?
    let resetInSeconds: Int64?
}

struct UsageWindowAggregateDTO: Codable, Sendable, Equatable {
    let inputTokens: Int64
    let outputTokens: Int64
    let cacheReadTokens: Int64
    let cacheWriteTokens: Int64
    let totalTokens: Int64
    let estimatedCostUsd: Double
    let turns: Int
}

struct UsageModelBreakdownDTO: Codable, Sendable, Identifiable, Equatable {
    let model: String
    let provider: String
    let totalTokens: Int64
    let estimatedCostUsd: Double
    let sharePercent: Double
    var id: String { "\(provider):\(model)" }
}

struct UsageSummaryDTO: Codable, Sendable, Equatable {
    struct Windows: Codable, Sendable, Equatable {
        let today: UsageWindowAggregateDTO
        let week: UsageWindowAggregateDTO
        let days30: UsageWindowAggregateDTO
    }
    let sessionContext: SessionContextFillDTO
    let quotaPools: [QuotaPoolSummaryDTO]
    let windows: Windows
    let byModel: [UsageModelBreakdownDTO]
    let updatedAtMs: Int64
}

struct MessageAttachmentDTO: Codable, Sendable, Identifiable, Equatable {
    let attachmentId: String
    let name: String
    let mimeType: String
    let sizeBytes: Int
    let localPath: String
    let isImage: Bool
    let uploadedAtMs: Int64?

    var id: String { attachmentId }

    init(
        attachmentId: String = "att_\(UUID().uuidString.prefix(8))",
        name: String,
        mimeType: String = "application/octet-stream",
        sizeBytes: Int = 0,
        localPath: String = "",
        isImage: Bool = false,
        uploadedAtMs: Int64? = nil
    ) {
        self.attachmentId = attachmentId
        self.name = name
        self.mimeType = mimeType
        self.sizeBytes = sizeBytes
        self.localPath = localPath
        self.isImage = isImage
        self.uploadedAtMs = uploadedAtMs
    }

    init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(), let rawName = try? single.decode(String.self) {
            self.init(name: rawName, localPath: rawName)
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let mime = try c.decodeIfPresent(String.self, forKey: .mimeType) ?? "application/octet-stream"
        self.init(
            attachmentId: try c.decode(String.self, forKey: .attachmentId),
            name: try c.decode(String.self, forKey: .name),
            mimeType: mime,
            sizeBytes: try c.decodeIfPresent(Int.self, forKey: .sizeBytes) ?? 0,
            localPath: try c.decodeIfPresent(String.self, forKey: .localPath) ?? "",
            isImage: try c.decodeIfPresent(Bool.self, forKey: .isImage) ?? mime.hasPrefix("image/"),
            uploadedAtMs: try c.decodeIfPresent(Int64.self, forKey: .uploadedAtMs)
        )
    }
}

struct PendingAttachmentDraft: Identifiable, Sendable, Equatable {
    let id: UUID
    let name: String
    let mimeType: String
    let data: Data
    let isImage: Bool

    init(id: UUID = UUID(), name: String, mimeType: String, data: Data, isImage: Bool) {
        self.id = id
        self.name = name
        self.mimeType = mimeType
        self.data = data
        self.isImage = isImage
    }

    var formattedSize: String {
        let bytes = data.count
        if bytes >= 1_048_576 {
            return String(format: "%.1f MB", Double(bytes) / 1_048_576.0)
        }
        if bytes >= 1024 {
            return "\((bytes + 512) / 1024) KB"
        }
        return "\(bytes) B"
    }
}

struct SessionMessageDTO: Codable, Sendable {
    let id: String
    let sessionId: String?
    let turnId: String?
    let role: String
    let stewardName: String?
    let markdown: String?
    let text: String?
    let createdAtMs: Int64?
    let attachments: [MessageAttachmentDTO]?
}

struct HostTerminalExecResultDTO: Codable, Sendable, Equatable {
    let ok: Bool
    let command: String
    let cwd: String
    let exitCode: Int
    let stdout: String
    let stderr: String
    let timedOut: Bool
    let truncated: Bool
    let durationMs: Int
}

struct SpaceContextDocumentDTO: Codable, Sendable, Equatable {
    let spaceId: String
    let content: String
    let revision: String
    let sections: [String: String]?
}

enum UsageFormatters {
    static func compactTokens(_ count: Int64) -> String {
        if count >= 1_000_000 {
            return String(format: "%.1fM", Double(count) / 1_000_000.0)
        }
        if count >= 1_000 {
            return String(format: "%.1fk", Double(count) / 1_000.0)
        }
        return "\(count)"
    }

    static func resetCountdown(_ seconds: Int64?) -> String? {
        guard let seconds, seconds > 0 else { return nil }
        let days = seconds / 86_400
        let hours = (seconds % 86_400) / 3_600
        let mins = (seconds % 3_600) / 60
        if days > 0 {
            return "\(days)天 \(hours)小时后重置"
        }
        if hours > 0 {
            return "\(hours)小时 \(mins)分钟后重置"
        }
        return "\(max(1, mins))分钟后重置"
    }
}


struct UtilityTranslationOverrideDTO: Codable, Sendable, Equatable {
    var enabled: Bool
    var provider: String
    var model: String
    var baseUrl: String?
    var apiKeyEnvVar: String

    init(enabled: Bool, provider: String, model: String, baseUrl: String?, apiKeyEnvVar: String) {
        self.enabled = enabled
        self.provider = provider
        self.model = model
        self.baseUrl = baseUrl
        self.apiKeyEnvVar = apiKeyEnvVar

    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = (try? c.decodeIfPresent(Bool.self, forKey: .enabled)) ?? false
        provider = (try? c.decodeIfPresent(String.self, forKey: .provider)) ?? "openai-compatible"
        model = (try? c.decodeIfPresent(String.self, forKey: .model)) ?? ""
        baseUrl = try? c.decodeIfPresent(String.self, forKey: .baseUrl)
        apiKeyEnvVar = (try? c.decodeIfPresent(String.self, forKey: .apiKeyEnvVar)) ?? "MAXMINI_TRANSLATE_API_KEY"
    }
}

// MARK: - V3 Magpie Model Catalog & Full Usage Dashboard DTOs

struct ModelProviderDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let name: String
    let preset: String
    let protocolKind: String
    let baseUrl: String
    let authMode: String
    let credentialConfigured: Bool
    let maskedTail: String?
    let enabled: Bool
    let builtin: Bool
    let pickedFromCount: Int
    let enabledModels: [String]
    let lastLatencyMs: Int?

    enum CodingKeys: String, CodingKey {
        case id, name, preset, baseUrl, authMode, credentialConfigured, maskedTail, enabled, builtin, pickedFromCount, enabledModels, lastLatencyMs
        case protocolKind = "protocol"
    }
}

struct ModelCatalogEntryDTO: Codable, Sendable, Identifiable, Equatable {
    let ref: String
    let providerId: String
    let providerName: String
    let subProvider: String?
    let modelId: String
    let displayName: String
    let isGroup: Bool
    let enabled: Bool
    let protocolKind: String
    let contextWindow: Int
    let maxOutputTokens: Int
    let modalities: [String]
    let reasoning: Bool
    let supportedEfforts: [String]
    let quotaRemainingPercent: Double?
    let latencyMs: Int?

    var id: String { ref }

    enum CodingKeys: String, CodingKey {
        case ref, providerId, providerName, subProvider, modelId, displayName, isGroup, enabled, contextWindow, maxOutputTokens, modalities, reasoning, supportedEfforts, quotaRemainingPercent, latencyMs
        case protocolKind = "protocol"
    }
}

struct ModelRoutingGroupDTO: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let ref: String
    let name: String
    let source: String
    let members: [String]
    let routing: String
    let sinkOnRateLimit: Bool
    let defaultEffort: String
}

struct RoleModelBindingsDTO: Codable, Sendable, Equatable {
    let primary: String
    let subtask: String
    let utility: String
    let decision: String
    let defaultEffort: String
}

struct ModelCatalogSnapshotDTO: Codable, Sendable, Equatable {
    let magpieStatus: MagpieBridgeStatusDTO
    let providers: [ModelProviderDTO]
    let models: [ModelCatalogEntryDTO]
    let groups: [ModelRoutingGroupDTO]
    let roleBindings: RoleModelBindingsDTO
    let quotaPools: [QuotaPoolSummaryDTO]
    let updatedAtMs: Int64
}

struct ExtendedUsageWindowDTO: Codable, Sendable, Equatable {
    let inputTokens: Int64
    let outputTokens: Int64
    let cacheReadTokens: Int64
    let cacheWriteTokens: Int64
    let totalTokens: Int64
    let estimatedCostUsd: Double
    let turns: Int
    let reasoningTokens: Int64
    let decisionTokens: Int64
    let cacheHitRatePercent: Double
}

struct UsageDailyPointDTO: Codable, Sendable, Identifiable, Equatable {
    let dayKey: String
    let inputTokens: Int64
    let outputTokens: Int64
    let cacheReadTokens: Int64
    let reasoningTokens: Int64
    let totalTokens: Int64
    var id: String { dayKey }
}

struct UsageProviderBreakdownDTO: Codable, Sendable, Identifiable, Equatable {
    let providerId: String
    let providerName: String
    let totalTokens: Int64
    let cacheHitRatePercent: Double
    let sharePercent: Double
    var id: String { providerId }
}

struct UsageSourceBreakdownDTO: Codable, Sendable, Identifiable, Equatable {
    let sourceKind: String
    let label: String
    let totalTokens: Int64
    let turns: Int
    let sharePercent: Double
    var id: String { sourceKind }
}

struct FullUsageDashboardDTO: Codable, Sendable, Equatable {
    struct Windows: Codable, Sendable, Equatable {
        let today: ExtendedUsageWindowDTO
        let week: ExtendedUsageWindowDTO
        let days30: ExtendedUsageWindowDTO
    }
    let sessionContext: SessionContextFillDTO
    let quotaPools: [QuotaPoolSummaryDTO]
    let windows: Windows
    let byModel: [UsageModelBreakdownDTO]
    let dailySeries: [UsageDailyPointDTO]
    let byProvider: [UsageProviderBreakdownDTO]
    let bySource: [UsageSourceBreakdownDTO]
    let updatedAtMs: Int64
}

struct PermissionReplyResultDTO: Codable, Sendable, Equatable {
    let resolvedIds: [String]
    let decision: String
    let deduplicated: Bool?
    let conflict: Bool?
    let authoritativeDecision: String?
    let rejectedReason: String?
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

    init(
        provider: String,
        model: String,
        baseUrl: String?,
        apiKeyEnvVar: String,
        thinkingMode: String,
        timeoutMs: Int,
        translationOverride: UtilityTranslationOverrideDTO,
        features: UtilityFeatureFlagsDTO,
        updatedAtMs: Int64?,
        apiKeyConfigured: Bool?,
        translationApiKeyConfigured: Bool?,
        effectiveMode: String?
    ) {
        self.provider = provider
        self.model = model
        self.baseUrl = baseUrl
        self.apiKeyEnvVar = apiKeyEnvVar
        self.thinkingMode = thinkingMode
        self.timeoutMs = timeoutMs
        self.translationOverride = translationOverride
        self.features = features
        self.updatedAtMs = updatedAtMs
        self.apiKeyConfigured = apiKeyConfigured
        self.translationApiKeyConfigured = translationApiKeyConfigured
        self.effectiveMode = effectiveMode
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = (try? c.decodeIfPresent(String.self, forKey: .provider)) ?? "openai-compatible"
        model = (try? c.decodeIfPresent(String.self, forKey: .model)) ?? ""
        baseUrl = try? c.decodeIfPresent(String.self, forKey: .baseUrl)
        apiKeyEnvVar = (try? c.decodeIfPresent(String.self, forKey: .apiKeyEnvVar)) ?? "MAXMINI_UTILITY_API_KEY"
        thinkingMode = (try? c.decodeIfPresent(String.self, forKey: .thinkingMode)) ?? "off"
        timeoutMs = (try? c.decodeIfPresent(Int.self, forKey: .timeoutMs)) ?? 30_000
        translationOverride = (try? c.decodeIfPresent(UtilityTranslationOverrideDTO.self, forKey: .translationOverride))
            ?? UtilityTranslationOverrideDTO(enabled: false, provider: "openai-compatible", model: "", baseUrl: nil, apiKeyEnvVar: "MAXMINI_TRANSLATE_API_KEY")
        features = (try? c.decodeIfPresent(UtilityFeatureFlagsDTO.self, forKey: .features)) ?? .allEnabled
        updatedAtMs = try? c.decodeIfPresent(Int64.self, forKey: .updatedAtMs)
        apiKeyConfigured = try? c.decodeIfPresent(Bool.self, forKey: .apiKeyConfigured)
        translationApiKeyConfigured = try? c.decodeIfPresent(Bool.self, forKey: .translationApiKeyConfigured)
        effectiveMode = try? c.decodeIfPresent(String.self, forKey: .effectiveMode)
    }

    static let defaultLocal = UtilityModelConfigDTO(
        provider: "openai-compatible",
        model: "",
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

// MARK: - M2.5 Decoupled Updates, Dynamic Modules & Pairing DTOs

struct ReleaseTracksDTO: Codable, Sendable, Equatable {
    let hostTrack: String
    let iosTrack: String
    let hostVersion: String
    let iosMinVersion: String
    let decoupledUpdates: Bool

    init(
        hostTrack: String = "host-v*",
        iosTrack: String = "ios-v*",
        hostVersion: String = "0.2.5",
        iosMinVersion: String = "0.2.0",
        decoupledUpdates: Bool = true
    ) {
        self.hostTrack = hostTrack
        self.iosTrack = iosTrack
        self.hostVersion = hostVersion
        self.iosMinVersion = iosMinVersion
        self.decoupledUpdates = decoupledUpdates
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hostTrack = (try? c.decodeIfPresent(String.self, forKey: .hostTrack)) ?? "host-v*"
        iosTrack = (try? c.decodeIfPresent(String.self, forKey: .iosTrack)) ?? "ios-v*"
        hostVersion = (try? c.decodeIfPresent(String.self, forKey: .hostVersion)) ?? "0.2.5"
        iosMinVersion = (try? c.decodeIfPresent(String.self, forKey: .iosMinVersion)) ?? "0.2.0"
        decoupledUpdates = (try? c.decodeIfPresent(Bool.self, forKey: .decoupledUpdates)) ?? true
    }
}

enum DynamicValueDTO: Codable, Sendable, Equatable, Hashable {
    case bool(Bool)
    case string(String)
    case number(Double)
    case unknown

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else {
            self = .unknown
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .bool(let b): try c.encode(b)
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .unknown: try c.encodeNil()
        }
    }

    var boolValue: Bool {
        if case .bool(let b) = self { return b }
        return false
    }

    var stringValue: String {
        switch self {
        case .string(let s): return s
        case .bool(let b): return b ? "true" : "false"
        case .number(let n): return String(n)
        case .unknown: return ""
        }
    }

    var doubleValue: Double {
        if case .number(let n) = self { return n }
        return 0
    }
}

struct DynamicFieldOptionDTO: Codable, Sendable, Equatable, Identifiable {
    let value: String
    let label: String
    var id: String { value }
}

struct DynamicFieldDTO: Codable, Sendable, Equatable, Identifiable {
    let key: String
    let label: String
    let description: String?
    let kind: DynamicFieldKindDTO
    var value: DynamicValueDTO
    let options: [DynamicFieldOptionDTO]?
    let placeholder: String?
    let min: Double?
    let max: Double?
    let step: Double?

    var id: String { key }

    init(
        key: String,
        label: String,
        description: String? = nil,
        kind: DynamicFieldKindDTO,
        value: DynamicValueDTO,
        options: [DynamicFieldOptionDTO]? = nil,
        placeholder: String? = nil,
        min: Double? = nil,
        max: Double? = nil,
        step: Double? = nil
    ) {
        self.key = key
        self.label = label
        self.description = description
        self.kind = kind
        self.value = value
        self.options = options
        self.placeholder = placeholder
        self.min = min
        self.max = max
        self.step = step
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = (try? c.decodeIfPresent(String.self, forKey: .key)) ?? UUID().uuidString
        label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? key
        description = try? c.decodeIfPresent(String.self, forKey: .description)
        kind = (try? c.decodeIfPresent(DynamicFieldKindDTO.self, forKey: .kind)) ?? .unknown("unknown")
        value = (try? c.decodeIfPresent(DynamicValueDTO.self, forKey: .value)) ?? .unknown
        options = try? c.decodeIfPresent([DynamicFieldOptionDTO].self, forKey: .options)
        placeholder = try? c.decodeIfPresent(String.self, forKey: .placeholder)
        min = try? c.decodeIfPresent(Double.self, forKey: .min)
        max = try? c.decodeIfPresent(Double.self, forKey: .max)
        step = try? c.decodeIfPresent(Double.self, forKey: .step)
    }
}

struct DynamicActionDTO: Codable, Sendable, Equatable, Identifiable {
    let actionId: String
    let label: String
    let description: String?
    let icon: String?
    let style: DynamicActionStyleDTO

    var id: String { actionId }

    init(
        actionId: String,
        label: String,
        description: String? = nil,
        icon: String? = nil,
        style: DynamicActionStyleDTO = .secondary
    ) {
        self.actionId = actionId
        self.label = label
        self.description = description
        self.icon = icon
        self.style = style
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        actionId = (try? c.decodeIfPresent(String.self, forKey: .actionId)) ?? UUID().uuidString
        label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? actionId
        description = try? c.decodeIfPresent(String.self, forKey: .description)
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        style = (try? c.decodeIfPresent(DynamicActionStyleDTO.self, forKey: .style)) ?? .secondary
    }
}

struct DynamicModuleDTO: Codable, Sendable, Equatable, Identifiable {
    let moduleId: String
    let title: String
    let subtitle: String?
    let category: String
    let icon: String?
    let version: String
    let minClientProtocolVersion: Int
    var fields: [DynamicFieldDTO]
    let actions: [DynamicActionDTO]
    let updatedAtMs: Int64

    var id: String { moduleId }

    init(
        moduleId: String,
        title: String,
        subtitle: String? = nil,
        category: String,
        icon: String? = nil,
        version: String = "1.0.0",
        minClientProtocolVersion: Int = 1,
        fields: [DynamicFieldDTO],
        actions: [DynamicActionDTO],
        updatedAtMs: Int64 = 0
    ) {
        self.moduleId = moduleId
        self.title = title
        self.subtitle = subtitle
        self.category = category
        self.icon = icon
        self.version = version
        self.minClientProtocolVersion = minClientProtocolVersion
        self.fields = fields
        self.actions = actions
        self.updatedAtMs = updatedAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        moduleId = (try? c.decodeIfPresent(String.self, forKey: .moduleId)) ?? UUID().uuidString
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? moduleId
        subtitle = try? c.decodeIfPresent(String.self, forKey: .subtitle)
        category = (try? c.decodeIfPresent(String.self, forKey: .category)) ?? "General"
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        version = (try? c.decodeIfPresent(String.self, forKey: .version)) ?? "1.0.0"
        minClientProtocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .minClientProtocolVersion)) ?? 1
        fields = (try? c.decodeIfPresent([DynamicFieldDTO].self, forKey: .fields)) ?? []
        actions = (try? c.decodeIfPresent([DynamicActionDTO].self, forKey: .actions)) ?? []
        updatedAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .updatedAtMs)) ?? 0
    }
}

struct DynamicModulesResponseDTO: Codable, Sendable {
    let protocolVersion: Int
    let minClientProtocolVersion: Int
    let hostVersion: String
    let modules: [DynamicModuleDTO]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        protocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .protocolVersion)) ?? 1
        minClientProtocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .minClientProtocolVersion)) ?? 1
        hostVersion = (try? c.decodeIfPresent(String.self, forKey: .hostVersion)) ?? "0.2.5"
        modules = (try? c.decodeIfPresent([DynamicModuleDTO].self, forKey: .modules)) ?? []
    }
}

struct DynamicActionResultDTO: Codable, Sendable, Equatable {
    let ok: Bool
    let actionId: String
    let moduleId: String
    let message: String
    let executedAtMs: Int64

    init(ok: Bool, actionId: String, moduleId: String, message: String, executedAtMs: Int64) {
        self.ok = ok
        self.actionId = actionId
        self.moduleId = moduleId
        self.message = message
        self.executedAtMs = executedAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = (try? c.decodeIfPresent(Bool.self, forKey: .ok)) ?? false
        actionId = (try? c.decodeIfPresent(String.self, forKey: .actionId)) ?? ""
        moduleId = (try? c.decodeIfPresent(String.self, forKey: .moduleId)) ?? ""
        message = (try? c.decodeIfPresent(String.self, forKey: .message)) ?? "Done"
        executedAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .executedAtMs)) ?? 0
    }
}

struct PairingRedeemResponseDTO: Codable, Sendable {
    let hostDeviceId: String
    let hostName: String
    let primaryRelayOrigin: String
    let backupRelayOrigin: String?
    let lanAddress: String?
    let pairingSecretB64Url: String
    let pairingUri: String
    let protocolVersion: Int
    let hostVersion: String

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hostDeviceId = (try? c.decodeIfPresent(String.self, forKey: .hostDeviceId)) ?? "host"
        hostName = (try? c.decodeIfPresent(String.self, forKey: .hostName)) ?? "Sunny Host"
        primaryRelayOrigin = (try? c.decodeIfPresent(String.self, forKey: .primaryRelayOrigin)) ?? "wss://relay.example.com"
        backupRelayOrigin = try? c.decodeIfPresent(String.self, forKey: .backupRelayOrigin)
        lanAddress = try? c.decodeIfPresent(String.self, forKey: .lanAddress)
        pairingSecretB64Url = (try? c.decodeIfPresent(String.self, forKey: .pairingSecretB64Url)) ?? ""
        pairingUri = (try? c.decodeIfPresent(String.self, forKey: .pairingUri)) ?? ""
        protocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .protocolVersion)) ?? 2
        hostVersion = (try? c.decodeIfPresent(String.self, forKey: .hostVersion)) ?? "0.2.5"
    }
}

struct DiscoveryBeaconDTO: Codable, Sendable {
    let service: String
    let hostName: String
    let deviceId: String?
    let lanAddress: String?
    let hostVersion: String
    let protocolVersion: Int
    let minClientProtocolVersion: Int
    let pairingReady: Bool
    let pairingCodeActive: Bool

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        service = (try? c.decodeIfPresent(String.self, forKey: .service)) ?? MaxminiProtocolConstants.bonjourServiceType
        hostName = (try? c.decodeIfPresent(String.self, forKey: .hostName)) ?? "Sunny Host"
        deviceId = try? c.decodeIfPresent(String.self, forKey: .deviceId)
        lanAddress = try? c.decodeIfPresent(String.self, forKey: .lanAddress)
        hostVersion = (try? c.decodeIfPresent(String.self, forKey: .hostVersion)) ?? "0.2.5"
        protocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .protocolVersion)) ?? 1
        minClientProtocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .minClientProtocolVersion)) ?? 1
        pairingReady = (try? c.decodeIfPresent(Bool.self, forKey: .pairingReady)) ?? true
        pairingCodeActive = (try? c.decodeIfPresent(Bool.self, forKey: .pairingCodeActive)) ?? false
    }
}

struct HostVersionStatusDTO: Codable, Sendable {
    let hostVersion: String
    let protocolVersion: Int
    let minClientProtocolVersion: Int
    let capabilities: [String]
    let releaseTracks: ReleaseTracksDTO
    let updateStatus: String
    let checkedAtMs: Int64

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hostVersion = (try? c.decodeIfPresent(String.self, forKey: .hostVersion)) ?? "0.2.5"
        protocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .protocolVersion)) ?? 1
        minClientProtocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .minClientProtocolVersion)) ?? 1
        capabilities = (try? c.decodeIfPresent([String].self, forKey: .capabilities)) ?? []
        releaseTracks = (try? c.decodeIfPresent(ReleaseTracksDTO.self, forKey: .releaseTracks)) ?? ReleaseTracksDTO()
        updateStatus = (try? c.decodeIfPresent(String.self, forKey: .updateStatus)) ?? "up-to-date"
        checkedAtMs = (try? c.decodeIfPresent(Int64.self, forKey: .checkedAtMs)) ?? 0
    }
}

struct AgentSetupPromptResponseDTO: Codable, Sendable {
    let version: String
    let promptText: String
    let hostVersion: String?
}

struct BootstrapResponseDTO: Decodable, Sendable {
    let hostName: String?
    let protocolVersion: Int
    let minClientProtocolVersion: Int
    let hostVersion: String
    let capabilities: [String]
    let dynamicModules: [DynamicModuleDTO]?
    let mainSessionId: String
    let sessions: [ChatSessionDTO]?
    let activeModels: [String]
    let utilityModel: UtilityModelConfigDTO?
    let runtime: RuntimeConfigViewDTO?
    let decision: DecisionModelConfigDTO?
    let magpie: MagpieBridgeStatusDTO?
    let modelCatalog: ModelCatalogSnapshotDTO?
    let usageSummary: UsageSummaryDTO?
    let usageDashboard: FullUsageDashboardDTO?
    let workbench: WorkbenchSnapshotDTO
    let pendingPermissions: [PendingPermissionDTO]
    let pendingQuestionnaires: [PendingQuestionnaireDTO]
    let serverEpoch: String?
    let cursorSeq: Int64
}

struct HostRoutesResponseDTO: Codable, Sendable {
    let stewardName: String
    let directChannelPrimary: Bool
    let fallbackChannels: [String]
    let protocolVersion: Int
    let minClientProtocolVersion: Int
    let hostVersion: String
    let capabilities: [String]
    let utilityModel: UtilityModelConfigDTO?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stewardName = (try? c.decodeIfPresent(String.self, forKey: .stewardName)) ?? "Sunny"
        directChannelPrimary = (try? c.decodeIfPresent(Bool.self, forKey: .directChannelPrimary)) ?? true
        fallbackChannels = (try? c.decodeIfPresent([String].self, forKey: .fallbackChannels)) ?? []
        protocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .protocolVersion)) ?? 1
        minClientProtocolVersion = (try? c.decodeIfPresent(Int.self, forKey: .minClientProtocolVersion)) ?? 1
        hostVersion = (try? c.decodeIfPresent(String.self, forKey: .hostVersion)) ?? "0.2.0"
        capabilities = (try? c.decodeIfPresent([String].self, forKey: .capabilities)) ?? []
        utilityModel = try? c.decodeIfPresent(UtilityModelConfigDTO.self, forKey: .utilityModel)
    }
}
