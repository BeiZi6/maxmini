import Foundation

struct BunnySpace: Decodable, Sendable, Identifiable {
    let id: String
    let name: String
    var archivedAtMs: Int? = nil
    var mergedInto: String? = nil
}

enum ModelRole: String, CaseIterable, Identifiable {
    case primary, subtask, utility, decision
    var id: String { rawValue }
    var label: String {
        switch self {
        case .primary: return "主对话模型"
        case .subtask: return "子任务默认模型"
        case .utility: return "辅助工具模型"
        case .decision: return "自动思考判档模型"
        }
    }
}

extension RoleModelBindingsDTO {
    func ref(for role: ModelRole) -> String {
        switch role {
        case .primary: return primary
        case .subtask: return subtask
        case .utility: return utility
        case .decision: return decision
        }
    }
}

extension ModelCatalogEntryDTO {
    func clamp(_ effort: ThinkingEffortPreference) -> ThinkingEffortPreference {
        guard reasoning, supportedEfforts.contains(effort.rawValue) || (effort == .xhigh && supportedEfforts.contains("max")) else { return .auto }
        return effort
    }
}

struct ChatSessionDTO: Decodable, Sendable, Identifiable, Equatable {
    let sessionId: String
    let title: String
    let spaceId: String?
    let isPrimary: Bool
    let messageCount: Int
    let modelRef: String?
    let effort: String?
    var id: String { sessionId }
}

struct SendReceiptDTO: Decodable, Sendable {
    let turnId: String
    let suggestedTitle: String?
    let accepted: Bool
    let runtimeStatus: String
    let steerOutcome: String?
    let deduplicated: Bool?
    let userMessage: SessionMessageDTO
}

struct QuestionnaireReceiptDTO: Decodable, Sendable {
    let ok: Bool
    let alreadyAnswered: Bool?
    let error: String?
}

extension PendingQuestionnaireDTO {
    func accepts(_ answers: [QuestionnaireReplyAnswerDTO]) -> Bool {
        guard !requestId.isEmpty, !sessionId.isEmpty, !steps.isEmpty, steps.count == answers.count,
              Set(steps.map(\.id)).count == steps.count else { return false }
        return steps.allSatisfy { step in
            guard let answer = answers.first(where: { $0.stepId == step.id }),
                  ["single", "multiple"].contains(step.selectionMode) else { return false }
            let ids = Set(answer.selectedOptionIds)
            let text = (answer.freeText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty && (step.allowFreeText == false || (step.allowFreeText != true && ids.isEmpty && !step.options.isEmpty)) { return false }
            return ids.count == answer.selectedOptionIds.count && ids.isSubset(of: Set(step.options.map(\.id)))
                && (step.selectionMode != "single" || ids.count <= 1)
                && (!ids.isEmpty || !text.isEmpty)
        }
    }
}

enum AssignmentAction: String, Identifiable {
    case append, stop, cancel, takeover
    case retryReview = "retry-review", claim = "claim-verdict", conclude, retryReport = "retry-report"
    var id: String { rawValue }
    var title: String {
        switch self {
        case .append: return "追加"
        case .stop: return "停止"
        case .cancel: return "取消任务"
        case .takeover: return "接手"
        case .retryReview: return "重新核验"
        case .claim: return "领取核验结论"
        case .conclude: return "确认通过并结案"
        case .retryReport: return "重新发送报告"
        }
    }
}

struct AssignmentDTO: Decodable, Sendable, Identifiable, Equatable {
    let sessionId: String
    let title: String
    let spaceId: String?
    let model: String?
    let state: String
    let verdict: String?
    let updatedAtMs: Int64
    var id: String { sessionId }
    let assignerSessionId, taskId, reportKey, review, verdictResult, completionReason, reportId: String?
    let generation, assignedAt, verdictRevision, verdictClaim, reportAttempts: Int?
    let reportPending: Bool?
    var identified: Bool {
        assignerSessionId?.isEmpty == false && taskId?.isEmpty == false && reportKey?.isEmpty == false && (generation ?? 0) > 0 && (assignedAt ?? 0) > 0
    }
    func allows(_ action: AssignmentAction) -> Bool {
        if action == .retryReport { return identified && reportPending == true && reportId != nil && (reportAttempts ?? 0) >= 6 }
        if completionReason != nil { return false }
        switch action {
        case .retryReview: return identified && (review == "failed" || review == "stopped")
        case .claim: return identified && review == "awaitingConclusion" && (verdictRevision ?? 0) > 0 && verdictClaim != verdictRevision
        case .conclude: return identified && review == "awaitingConclusion" && (verdictRevision ?? 0) > 0 && verdictClaim == verdictRevision && verdictResult == "pass"
        default: break
        }
        if review == "reviewing" || review == "verdictReviewing" { return action == .stop }
        if state == "queued" { return action == .cancel }
        switch AssignmentStateKind(rawValue: state) {
        case .cancelled, .takenOver, .unknown: return false
        case .completed, .failed, .stopped, .reviewFailed: return identified && (action == .append || action == .takeover)
        case .queued, .running, .stalled, .waitingAnswer, .waitingApproval: return true
        }
    }
}

extension AssignmentStateKind {
    var label: String {
        switch self {
        case .queued: return "排队中"
        case .running: return "运行中"
        case .stalled: return "已停滞"
        case .waitingApproval: return "等待审批"
        case .waitingAnswer: return "等待回答"
        case .completed: return "已完成"
        case .failed: return "失败"
        case .stopped: return "已停止"
        case .reviewFailed: return "核验未通过"
        case .takenOver: return "已接手"
        case .cancelled: return "已取消"
        case .unknown(let raw): return "未知状态（\(raw)）"
        }
    }
}

struct GovernanceRequestDTO: Codable, Sendable, Equatable {
    let operationId, sourceSpaceId, opKind: String
    let targetSpaceId: String?
    let sessionIds: [String]?
    let targetName, targetSummary: String?
    var preview = true
    var sourceRevision: Int?
    var targetRevision: Int?
    var sourceContextRevision: String?
    var targetContextRevision: String?

    func confirmed(by receipt: GovernanceReceiptDTO) -> Self? {
        guard preview, receipt.ok, receipt.preview == true, receipt.deduplicated != true,
              receipt.operationId == operationId, receipt.sourceSpaceId == sourceSpaceId,
              let revision = receipt.sourceRevision, revision >= 0, let impact = receipt.impact,
              !impact.sourceContextRevision.isEmpty else { return nil }
        if opKind == "split" {
            guard let id = receipt.targetSpaceId, !id.isEmpty, id != sourceSpaceId,
                  let sessionIds, !sessionIds.isEmpty, Set(sessionIds) == Set(impact.sessionIds) else { return nil }
        } else if receipt.targetSpaceId != targetSpaceId { return nil }
        if targetSpaceId != nil {
            guard let revision = receipt.targetRevision, revision >= 0,
                  impact.targetContextRevision?.isEmpty == false else { return nil }
        }
        var request = self
        request.preview = false
        request.sourceRevision = revision
        request.targetRevision = receipt.targetRevision
        request.sourceContextRevision = impact.sourceContextRevision
        request.targetContextRevision = impact.targetContextRevision
        return request
    }
}

struct GovernanceReceiptDTO: Decodable, Sendable {
    struct Impact: Decodable, Sendable {
        let sessionIds, active, pending, schedules, reports, artifacts, dependencies: [String]
        let sourceContextRevision: String
        let targetContextRevision: String?
    }
    let ok: Bool
    let operationId, sourceSpaceId: String
    let targetSpaceId, error: String?
    let sourceRevision, targetRevision: Int?
    let impact: Impact?
    let preview, deduplicated: Bool?
}

struct LedgerEventDTO: Decodable, Identifiable, Sendable {
    struct Payload: Decodable, Sendable {
        let content: String?
        let reason: String?
        let updatedBy: String?
        let source: String?
    }
    let id: String
    let entryId: String
    let action: String
    let payload: Payload
    let createdAtMs: Int64
}

struct ReminderDTO: Decodable, Identifiable, Sendable {
    let jobId: String
    let spaceId: String?
    let name: String
    let enabled: Bool
    let timezone: String
    var id: String { jobId }
}

struct ReminderRunDTO: Decodable, Identifiable, Sendable {
    let runId: String
    let jobId: String
    let status: String
    let startedAtMs: Int64
    var id: String { runId }
}
