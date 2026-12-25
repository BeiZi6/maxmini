/**
 * Shared Maxmini cross-platform protocol types (Host <-> Dual Relay <-> iOS 26.0+).
 * User-facing steward display name is always "Sunny"; internal runtime agent stays "bunny".
 * Outbound turn completion field is standardized as `endTurn`.
 */

export const MAXMINI_E2E_MARKER = "__maxmini_e2e__" as const;
export const MAXMINI_STEWARD_NAME = "Sunny" as const;
export const INTERNAL_BUNNY_AGENT_NAME = "bunny" as const;

export type AssignmentState =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "stopped"
  | "waiting_approval"
  | "waiting_answer"
  | "review_failed";

export type OrbState =
  | "idle"
  | "thinking"
  | "searching"
  | "working"
  | "solving"
  | "shaping"
  | "awaiting"
  | "done"
  | "error";

export type WorkingStateKind = "correction" | "constraint" | "open_question" | "context_gap";

export type ArtifactRole = "deliverable" | "evidence";

export type PermissionDecision = "allowOnce" | "allowAlways" | "deny";

export type DeliveryLedgerStatus = "pending" | "sent" | "failed";

export interface SpaceRecord {
  id: string;
  name: string;
  goal: string;
  uiColor?: string | null;
  projects: string[];
  context: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SpaceContextDocument {
  spaceId: string;
  content: string;
  revision: number;
  sections: Record<string, string>;
}

export interface WorkingStateEntry {
  id: string;
  kind: WorkingStateKind;
  content: string;
  status: "active" | "closed" | "superseded" | "expired";
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AssignmentRecord {
  sessionId: string;
  assignerSessionId: string;
  spaceId: string | null;
  title: string;
  state: AssignmentState;
  model: string | null;
  workspaceDir: string | null;
  verdict: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ArtifactRecord {
  id: string;
  spaceId: string | null;
  sessionId: string;
  turnId?: string | null;
  name: string;
  path: string;
  role: ArtifactRole;
  mimeType: string;
  size: number;
  deliveredAtMs: number;
}

export interface ActiveTaskNode {
  sessionId: string;
  assignerSessionId: string;
  title: string;
  state: AssignmentState;
  orbState: OrbState;
  model: string | null;
  workspaceDir: string | null;
  latestDeliverableName: string | null;
  updatedAtMs: number;
}

export interface SpaceWorkbenchCard {
  spaceId: string;
  name: string;
  goal: string;
  uiColor: string | null;
  latestProgress: string;
  suggestedNextSteps: string;
  totalTaskCount: number;
  runningCount: number;
  awaitingCount: number;
  endedCount: number;
  activeTasks: ActiveTaskNode[];
  lastActivityAtMs: number;
}

export interface SpaceCompactItem {
  spaceId: string;
  name: string;
  uiColor: string | null;
  latestProgress: string;
  totalTaskCount: number;
  endedCount: number;
  lastActivityAtMs: number;
}

export interface WorkbenchSnapshot {
  inProgressSpaces: SpaceWorkbenchCard[];
  inactiveSpaces: SpaceCompactItem[];
  asOfSeq: number;
}

export interface PendingPermissionRequest {
  requestId: string;
  sessionId: string;
  spaceId: string | null;
  fingerprint: string;
  toolName: string;
  summary: string;
  riskLevel: "low" | "medium" | "high";
  createdAtMs: number;
}

export interface QuestionnaireOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface QuestionnaireStep {
  id: string;
  question: string;
  selectionMode: "single" | "multiple";
  options: QuestionnaireOption[];
}

export interface PendingQuestionnaire {
  requestId: string;
  agentName: string;
  sessionId: string;
  spaceId: string | null;
  title: string;
  steps: QuestionnaireStep[];
  createdAtMs: number;
}

export interface AskQuestionnaireReplyAnswer {
  stepId: string;
  selectedOptionIds: string[];
  freeText?: string;
}

export interface SendToUserBoundaryEvent {
  sessionId: string;
  turnId: string;
  toolCallId: string;
  messages: string[];
  quoteQuestion?: boolean;
  endTurn: boolean;
  linkedTaskIds?: string[];
}

export interface MainTurnEndedEvent {
  sessionId: string;
  turnId: string;
  status: "completed" | "failed" | "cancelled";
  committedMessages: Array<{
    toolCallId: string;
    segmentIndex: number;
    markdown: string;
    endTurn: boolean;
    linkedTaskIds?: string[];
  }>;
  plainTextEndingFollowUp?: string | null;
  terminalError?: string | null;
  turnDeliverables: ArtifactRecord[];
}

export interface BunnyEventFrame<TPayload = Record<string, unknown>> {
  seq: number;
  ts: number;
  type:
    | "bunny.message.delta"
    | "bunny.message.committed"
    | "bunny.deliverables.attached"
    | "bunny.workbench.space_updated"
    | "bunny.workbench.task_updated"
    | "bunny.permission.ask"
    | "bunny.permission.resolved"
    | "bunny.questionnaire.ask"
    | "bunny.questionnaire.state"
    | "bunny.typing"
    | "bunny.seq_expired";
  idempotencyKey?: string;
  payload: TPayload;
}

export interface ScreenStatusFrame {
  type: "status";
  epochId: number;
  target: { kind: "display" | "window"; id: number | string; appName?: string; title?: string };
  sourceSize: { w: number; h: number; scale: number };
  secureDesktop: boolean;
  cursorHiddenInStream: boolean;
  codecs: Array<"video/H265" | "video/H264" | "image/jpeg">;
}

export interface ScreenInputAckFrame {
  type: "input_ack";
  seq: number;
  dropped?: "epoch_mismatch" | "secure_desktop_blocked" | "timeout";
  currentEpochId?: number;
}

export interface E2EInitiatorHi {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "hi";
  v: 1;
  deviceId: string;
  epk_i: string;
  n_i: string;
}

export interface E2EResponderHi {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "hi";
  v: 1;
  hostName: string;
  stewardName: typeof MAXMINI_STEWARD_NAME;
  epk_r: string;
  n_r: string;
  cr: string;
}

export interface E2EInitiatorOk {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "ok";
  ci: string;
}

export interface E2EEncryptedEnvelope {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "data";
  nonce: number;
  ct: string;
  tag: string;
}
