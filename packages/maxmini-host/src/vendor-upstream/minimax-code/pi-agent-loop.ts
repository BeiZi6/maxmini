/**
 * Vendored & adapted from MiniMax-AI/minimax-code@v0.8.5 (commit bafeb38276f881d152fbb17848f81f3b063cdc9a)
 * Upstream path: third_party/pi-mono/packages/agent/src/agent-loop.ts
 * License: MIT (MiniMax Code / Pi contributors)
 *
 * Authentic multi-turn Pi Agent loop supporting:
 *   - Streaming assistant responses with real-time delta events
 *   - Sequential or parallel tool call execution with beforeToolCall (permission gate) & afterToolCall hooks
 *   - Steering & follow-up message injection
 *   - Early termination (terminate: true) for send_to_user(end_turn=true)
 *   - Clean AbortSignal cancellation
 */

import { EventStream } from "./event-stream.js";
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolCall,
  AgentToolResult,
  AssistantMessage,
  LlmContext,
  StreamFn,
  ToolResultMessage,
} from "./pi-agent-types.js";

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void;

export function agentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  streamFn: StreamFn,
  signal?: AbortSignal
): EventStream<AgentEvent, AgentMessage[]> {
  const stream = new EventStream<AgentEvent, AgentMessage[]>(
    (event) => event.type === "agent_end",
    (event) => (event.type === "agent_end" ? event.messages : [])
  );

  void runAgentLoop(
    prompts,
    context,
    config,
    async (event) => {
      stream.push(event);
    },
    streamFn,
    signal
  )
    .then((messages) => {
      stream.end(messages);
    })
    .catch(() => {
      stream.end([]);
    });

  return stream;
}

export async function runAgentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  streamFn: StreamFn,
  signal?: AbortSignal
): Promise<AgentMessage[]> {
  const newMessages: AgentMessage[] = [...prompts];
  const currentContext: AgentContext = {
    ...context,
    messages: [...context.messages, ...prompts],
  };

  await emit({ type: "agent_start" });
  for (const prompt of prompts) {
    await emit({ type: "message_start", message: prompt });
    await emit({ type: "message_end", message: prompt });
  }

  await runLoop(currentContext, newMessages, config, emit, streamFn, signal);
  return newMessages;
}

async function runLoop(
  currentContext: AgentContext,
  newMessages: AgentMessage[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
  streamFn: StreamFn,
  signal?: AbortSignal
): Promise<void> {
  const maxTurns = Math.max(1, config.maxTurns ?? 12);
  let turnIndex = 0;
  let pendingMessages: AgentMessage[] = (await config.getSteeringMessages?.()) ?? [];

  while (turnIndex < maxTurns) {
    let hasMoreToolCalls = true;

    while ((hasMoreToolCalls || pendingMessages.length > 0) && turnIndex < maxTurns) {
      if (signal?.aborted) {
        const abortedMsg: AssistantMessage = {
          role: "assistant",
          content: [],
          provider: config.model.provider,
          model: config.model.model,
          stopReason: "aborted",
          errorMessage: "Turn aborted",
          timestamp: Date.now(),
        };
        await emit({ type: "turn_end", turnIndex, message: abortedMsg, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      await emit({ type: "turn_start", turnIndex });

      if (pendingMessages.length > 0) {
        for (const msg of pendingMessages) {
          await emit({ type: "message_start", message: msg });
          await emit({ type: "message_end", message: msg });
          currentContext.messages.push(msg);
          newMessages.push(msg);
        }
        pendingMessages = [];
      }

      const assistantMsg = await streamAssistantResponse(currentContext, config, emit, streamFn, signal);
      if (config.discardPreemptedResponse?.(assistantMsg) && !signal?.aborted) {
        pendingMessages = (await config.getSteeringMessages?.()) ?? [];
        continue;
      }
      currentContext.messages.push(assistantMsg);
      newMessages.push(assistantMsg);

      if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
        await emit({ type: "turn_end", turnIndex, message: assistantMsg, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      const toolCalls = assistantMsg.content.filter((block): block is AgentToolCall => block.type === "toolCall");
      hasMoreToolCalls = toolCalls.length > 0;
      const toolResults: ToolResultMessage[] = [];
      let terminatedEarly = false;

      if (toolCalls.length > 0) {
        const execution = await executeToolCalls(
          currentContext,
          assistantMsg,
          toolCalls,
          config,
          emit,
          signal
        );
        for (const tr of execution.toolResults) {
          toolResults.push(tr);
          currentContext.messages.push(tr);
          newMessages.push(tr);
        }
        terminatedEarly = execution.terminated;
      }

      await emit({ type: "turn_end", turnIndex, message: assistantMsg, toolResults });
      turnIndex += 1;

      if (terminatedEarly) {
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      pendingMessages = turnIndex < maxTurns ? (await config.getSteeringMessages?.()) ?? [] : [];
    }

    const followUps = (await config.getFollowUpMessages?.()) ?? [];
    if (followUps.length > 0 && turnIndex < maxTurns) {
      pendingMessages = followUps;
      continue;
    }
    break;
  }

  await emit({ type: "agent_end", messages: newMessages });
}

async function streamAssistantResponse(
  context: AgentContext,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  streamFn: StreamFn,
  signal?: AbortSignal
): Promise<AssistantMessage> {
  let messages = context.messages;
  if (config.transformContext) {
    messages = await config.transformContext(messages, signal);
  }
  const llmMessages = config.convertToLlm ? await config.convertToLlm(messages) : messages;
  const llmContext: LlmContext = {
    systemPrompt: context.systemPrompt,
    messages: llmMessages,
    tools: context.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    })),
  };

  let started = false;
  let finalMessage: AssistantMessage | null = null;

  try {
    const responseStream = await streamFn(config.model, llmContext, {
      signal,
      apiKey: config.apiKey,
      timeoutMs: config.timeoutMs,
    });

    for await (const event of responseStream) {
      switch (event.type) {
        case "start": {
          started = true;
          await emit({ type: "message_start", message: event.partial });
          break;
        }
        case "text_delta":
        case "thinking_delta":
        case "toolcall_start":
        case "toolcall_end": {
          if (!started) {
            started = true;
            await emit({ type: "message_start", message: event.partial });
          }
          await emit({ type: "message_update", message: event.partial, assistantMessageEvent: event });
          break;
        }
        case "done": {
          finalMessage = event.message;
          if (!started) {
            started = true;
            await emit({ type: "message_start", message: finalMessage });
          }
          await emit({ type: "message_end", message: finalMessage });
          break;
        }
        case "error": {
          finalMessage = event.error;
          if (!started) {
            started = true;
            await emit({ type: "message_start", message: finalMessage });
          }
          await emit({ type: "message_end", message: finalMessage });
          break;
        }
      }
    }

    if (!finalMessage) {
      finalMessage = await responseStream.result();
      if (!started) {
        await emit({ type: "message_start", message: finalMessage });
      }
      await emit({ type: "message_end", message: finalMessage });
    }
    return finalMessage;
  } catch (err) {
    const isAborted = Boolean(signal?.aborted) || (err instanceof Error && err.name === "AbortError");
    const errorMsg: AssistantMessage = {
      role: "assistant",
      content: [],
      provider: config.model.provider,
      model: config.model.model,
      stopReason: isAborted ? "aborted" : "error",
      errorMessage: err instanceof Error ? err.message : String(err),
      timestamp: Date.now(),
    };
    if (!started) {
      await emit({ type: "message_start", message: errorMsg });
    }
    await emit({ type: "message_end", message: errorMsg });
    return errorMsg;
  }
}

function validateRequiredToolArgs(tool: AgentTool, rawArgs: Record<string, unknown>): string | null {
  const required = tool.parameters.required ?? [];
  for (const key of required) {
    if (rawArgs[key] === undefined || rawArgs[key] === null) {
      return `Missing required argument '${key}' for tool '${tool.name}'.`;
    }
  }
  return null;
}

async function executeSingleToolCall(
  context: AgentContext,
  assistantMessage: AssistantMessage,
  toolCall: AgentToolCall,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal?: AbortSignal
): Promise<{ message: ToolResultMessage; terminate: boolean }> {
  const tool = context.tools.find((t) => t.name === toolCall.name);
  const args = toolCall.arguments && typeof toolCall.arguments === "object" ? toolCall.arguments : {};

  if (!tool) {
    const missingText =
      config.missingToolMessage?.(toolCall.name) ?? `Tool '${toolCall.name}' is not registered in this harness.`;
    const result: AgentToolResult = { content: [{ type: "text", text: missingText }], isError: true };
    await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args });
    await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError: true });
    const msg: ToolResultMessage = {
      role: "toolResult",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      content: result.content,
      isError: true,
      timestamp: Date.now(),
    };
    await emit({ type: "message_start", message: msg });
    await emit({ type: "message_end", message: msg });
    return { message: msg, terminate: false };
  }

  const argErr = validateRequiredToolArgs(tool, args);
  if (argErr) {
    const result: AgentToolResult = { content: [{ type: "text", text: argErr }], isError: true };
    await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args });
    await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError: true });
    const msg: ToolResultMessage = {
      role: "toolResult",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      content: result.content,
      isError: true,
      timestamp: Date.now(),
    };
    await emit({ type: "message_start", message: msg });
    await emit({ type: "message_end", message: msg });
    return { message: msg, terminate: false };
  }

  let effectiveArgs = args;
  const hookCtx = { assistantMessage, toolCall, args: effectiveArgs, context };
  if (config.beforeToolCall) {
    const gate = await config.beforeToolCall(hookCtx, signal);
    if (gate?.block) {
      const reason = gate.reason ?? `Tool '${toolCall.name}' execution was blocked by policy or user denial.`;
      const result: AgentToolResult = { content: [{ type: "text", text: reason }], isError: true };
      await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: effectiveArgs });
      await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError: true });
      const msg: ToolResultMessage = {
        role: "toolResult",
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        content: result.content,
        details: { blocked: true, reason },
        isError: true,
        timestamp: Date.now(),
      };
      await emit({ type: "message_start", message: msg });
      await emit({ type: "message_end", message: msg });
      return { message: msg, terminate: false };
    }
    if (gate?.updatedArgs && typeof gate.updatedArgs === "object" && !Array.isArray(gate.updatedArgs)) {
      const recheckErr = validateRequiredToolArgs(tool, gate.updatedArgs);
      if (recheckErr) {
        const result: AgentToolResult = {
          content: [{ type: "text", text: `Rewritten tool args failed validation: ${recheckErr}` }],
          isError: true,
        };
        await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: gate.updatedArgs });
        await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError: true });
        const msg: ToolResultMessage = {
          role: "toolResult",
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          content: result.content,
          isError: true,
          timestamp: Date.now(),
        };
        await emit({ type: "message_start", message: msg });
        await emit({ type: "message_end", message: msg });
        return { message: msg, terminate: false };
      }
      effectiveArgs = gate.updatedArgs;
    }
  }

  const effectiveHookCtx = { assistantMessage, toolCall, args: effectiveArgs, context };
  config.onToolExecutionStart?.(effectiveHookCtx);
  await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: effectiveArgs });

  let result: AgentToolResult;
  let isError = false;
  try {
    result = await tool.execute(toolCall.id, effectiveArgs, signal, (partialResult) => {
      void emit({
        type: "tool_execution_update",
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        args: effectiveArgs,
        partialResult,
      });
    });
    isError = Boolean(result.isError);
  } catch (err) {
    isError = true;
    result = {
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      isError: true,
    };
  }

  let terminate = Boolean(result.terminate);
  if (config.afterToolCall) {
    const override = await config.afterToolCall(
      { assistantMessage, toolCall, args: effectiveArgs, result, isError, context },
      signal
    );
    if (override) {
      result = {
        content: override.content ?? result.content,
        details: override.details ?? result.details,
        isError: override.isError ?? isError,
        terminate: override.terminate ?? terminate,
      };
      isError = Boolean(result.isError);
      terminate = Boolean(result.terminate);
    }
  }

  await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError });

  const msg: ToolResultMessage = {
    role: "toolResult",
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    content: result.content,
    details: result.details,
    isError,
    timestamp: Date.now(),
  };
  await emit({ type: "message_start", message: msg });
  await emit({ type: "message_end", message: msg });

  return { message: msg, terminate };
}

async function executeToolCalls(
  context: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal?: AbortSignal
): Promise<{ toolResults: ToolResultMessage[]; terminated: boolean }> {
  const mode = config.toolExecution ?? "sequential";
  const toolResults: ToolResultMessage[] = [];
  let terminated = false;

  if (mode === "parallel" && toolCalls.length > 1) {
    const settled = await Promise.all(
      toolCalls.map((tc) => executeSingleToolCall(context, assistantMessage, tc, config, emit, signal))
    );
    for (const item of settled) {
      toolResults.push(item.message);
      if (item.terminate) terminated = true;
    }
    return { toolResults, terminated };
  }

  for (const tc of toolCalls) {
    const item = await executeSingleToolCall(context, assistantMessage, tc, config, emit, signal);
    toolResults.push(item.message);
    if (item.terminate) {
      terminated = true;
      break;
    }
  }
  return { toolResults, terminated };
}
