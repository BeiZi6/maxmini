/**
 * Vendored & adapted from MiniMax-AI/minimax-code@v0.8.5 (commit bafeb38276f881d152fbb17848f81f3b063cdc9a)
 * Upstream path: third_party/pi-mono/packages/agent/src/types.ts
 * License: MIT (MiniMax Code / Pi contributors)
 */

import type { AssistantMessageEventStream } from "./event-stream.js";

export interface TextContent {
  type: "text";
  text: string;
}

export interface ImageContent {
  type: "image";
  mimeType: string;
  dataBase64: string;
  name?: string;
}

export type UserContentBlock = TextContent | ImageContent;

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
}

export interface ToolCallContent {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type AssistantContentBlock = TextContent | ThinkingContent | ToolCallContent;
export type ToolResultContentBlock = TextContent;

export type StopReason = "stop" | "toolUse" | "length" | "aborted" | "error";

export interface UsageMetrics {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  estimated?: boolean;
}

export interface UserMessage {
  role: "user";
  content: string | UserContentBlock[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  provider: string;
  model: string;
  stopReason: StopReason;
  errorMessage?: string;
  usage?: UsageMetrics;
  timestamp: number;
}

export interface ToolResultMessage<TDetails = Record<string, unknown>> {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: ToolResultContentBlock[];
  details?: TDetails;
  isError: boolean;
  timestamp: number;
}

export type LlmMessage = UserMessage | AssistantMessage | ToolResultMessage;
export type AgentMessage = LlmMessage;

export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchemaObject;
}

export interface AgentToolResult<TDetails = Record<string, unknown>> {
  content: ToolResultContentBlock[];
  details?: TDetails;
  isError?: boolean;
  terminate?: boolean;
}

export type AgentToolUpdateCallback<TDetails = Record<string, unknown>> = (
  partialResult: AgentToolResult<TDetails>
) => void;

export interface AgentTool<TParams = Record<string, unknown>, TDetails = Record<string, unknown>>
  extends ToolDefinition {
  label: string;
  riskLevel?: "low" | "medium" | "high";
  requiresApproval?: boolean;
  execute(
    toolCallId: string,
    params: TParams,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>
  ): Promise<AgentToolResult<TDetails>>;
}

export interface AgentToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface AgentContext {
  systemPrompt: string;
  messages: AgentMessage[];
  tools: AgentTool[];
}

export interface LlmContext {
  systemPrompt: string;
  messages: LlmMessage[];
  tools: ToolDefinition[];
}

export interface ModelSpec {
  provider: string;
  model: string;
  baseUrl: string | null;
  apiFormat: "auto" | "openai-responses" | "openai-chat" | "anthropic-messages" | "google-generate";
  resolvedEffort?: "off" | "on" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
  effortCapabilityKind?: "multi_tier" | "binary" | "fixed_only";
}

export type AssistantMessageEvent =
  | { type: "start"; partial: AssistantMessage }
  | { type: "text_delta"; delta: string; partial: AssistantMessage }
  | { type: "thinking_delta"; delta: string; partial: AssistantMessage }
  | { type: "toolcall_start"; toolCall: ToolCallContent; partial: AssistantMessage }
  | { type: "toolcall_end"; toolCall: ToolCallContent; partial: AssistantMessage }
  | { type: "done"; reason: StopReason; message: AssistantMessage }
  | { type: "error"; reason: "error" | "aborted"; error: AssistantMessage };

export type StreamFn = (
  model: ModelSpec,
  context: LlmContext,
  options?: { signal?: AbortSignal; apiKey?: string | null; timeoutMs?: number }
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export interface BeforeToolCallContext {
  assistantMessage: AssistantMessage;
  toolCall: AgentToolCall;
  args: Record<string, unknown>;
  context: AgentContext;
}

export interface BeforeToolCallResult {
  block?: boolean;
  reason?: string;
  updatedArgs?: Record<string, unknown>;
}

export interface AfterToolCallContext {
  assistantMessage: AssistantMessage;
  toolCall: AgentToolCall;
  args: Record<string, unknown>;
  result: AgentToolResult;
  isError: boolean;
  context: AgentContext;
}

export interface AfterToolCallResult {
  content?: ToolResultContentBlock[];
  details?: Record<string, unknown>;
  isError?: boolean;
  terminate?: boolean;
}

export type ToolExecutionMode = "sequential" | "parallel";

export interface AgentLoopConfig {
  model: ModelSpec;
  apiKey?: string | null;
  timeoutMs?: number;
  maxTurns?: number;
  toolExecution?: ToolExecutionMode;
  convertToLlm?: (messages: AgentMessage[]) => LlmMessage[] | Promise<LlmMessage[]>;
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
  getSteeringMessages?: () => Promise<AgentMessage[]>;
  discardPreemptedResponse?: (message: AssistantMessage) => boolean;
  getFollowUpMessages?: () => Promise<AgentMessage[]>;
  beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
  onToolExecutionStart?: (context: BeforeToolCallContext) => void;
  afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
  missingToolMessage?: (toolName: string) => string | undefined;
}

export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[] }
  | { type: "turn_start"; turnIndex: number }
  | { type: "turn_end"; turnIndex: number; message: AssistantMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: AgentMessage }
  | { type: "message_update"; message: AssistantMessage; assistantMessageEvent: AssistantMessageEvent }
  | { type: "message_end"; message: AgentMessage }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; args: Record<string, unknown>; partialResult: AgentToolResult }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result: AgentToolResult; isError: boolean };
