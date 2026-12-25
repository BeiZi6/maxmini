/**
 * Plugin V1 Bundled MCP Server Lifecycle Manager.
 * Reuses Maxmini's zero-dependency GenericMcpClient (stdio + streamable-http/sse) to expose
 * enabled Plugin V1 MCP tools to LiveBunnyHarnessRuntime with strict subprocess cleanup,
 * timeout/abort handling, and environment-variable expansion without persisting secrets.
 */

import type { PluginMcpServerSummary } from "../../../../protocol/types.js";
import { GenericMcpClient, type McpToolInfo } from "../search/mcp-client.js";
import type { AgentTool } from "../vendor-upstream/minimax-code/index.js";
import { expandPluginPlaceholders } from "./path-safety.js";

export interface LoadedPluginMcpServerDef {
  id: string; // `<pluginName>/<serverName>`
  pluginName: string;
  serverName: string;
  pluginRoot: string;
  pluginDataDir: string; // isolated under <dataDir>/plugin-data/<pluginName>
  transport: "stdio" | "streamable-http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  description?: string;
  timeoutMs: number;
  sourceFile: string;
}

interface ManagedServerState {
  def: LoadedPluginMcpServerDef;
  enabled: boolean;
  client: GenericMcpClient | null;
  status: "idle" | "ready" | "error" | "disabled";
  tools: Array<{ info: McpToolInfo; registeredName: string }>;
  lastError?: string;
  discoveredOnce: boolean;
}

function sanitizeToolSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_");
}

export class PluginMcpManager {
  private readonly states = new Map<string, ManagedServerState>();
  private readonly env?: Record<string, string | undefined>;
  private readonly workspaceRoot: string;
  private readonly fetchImpl?: typeof fetch;
  private globalEnabled = true;

  constructor(options: { workspaceRoot: string; env?: Record<string, string | undefined>; fetchImpl?: typeof fetch }) {
    this.workspaceRoot = options.workspaceRoot;
    this.env = options.env;
    this.fetchImpl = options.fetchImpl;
  }

  syncDefinitions(defs: Array<{ def: LoadedPluginMcpServerDef; enabled: boolean }>, globalEnabled: boolean): void {
    this.globalEnabled = globalEnabled;
    const nextIds = new Set(defs.map((d) => d.def.id));

    // Dispose any removed servers
    for (const [id, st] of this.states.entries()) {
      if (!nextIds.has(id)) {
        st.client?.dispose();
        this.states.delete(id);
      }
    }

    for (const { def, enabled } of defs) {
      const effectiveEnabled = globalEnabled && enabled;
      const existing = this.states.get(def.id);
      const configChanged =
        existing &&
        (existing.def.transport !== def.transport ||
          existing.def.command !== def.command ||
          JSON.stringify(existing.def.args ?? []) !== JSON.stringify(def.args ?? []) ||
          existing.def.url !== def.url ||
          existing.def.timeoutMs !== def.timeoutMs ||
          existing.def.pluginRoot !== def.pluginRoot);

      if (existing && !configChanged) {
        existing.def = def;
        existing.enabled = effectiveEnabled;
        if (!effectiveEnabled) {
          existing.client?.dispose();
          existing.client = null;
          existing.status = "disabled";
          existing.tools = [];
          existing.discoveredOnce = false;
          existing.lastError = undefined;
        } else if (existing.status === "disabled") {
          existing.status = "idle";
        }
        continue;
      }

      existing?.client?.dispose();
      this.states.set(def.id, {
        def,
        enabled: effectiveEnabled,
        client: null,
        status: effectiveEnabled ? "idle" : "disabled",
        tools: [],
        discoveredOnce: false,
      });
    }
  }

  private buildClient(def: LoadedPluginMcpServerDef): GenericMcpClient {
    const vars = {
      pluginRoot: def.pluginRoot,
      pluginData: def.pluginDataDir,
      projectDir: this.workspaceRoot,
      env: this.env,
    };

    const expandedEnv: Record<string, string> = {};
    if (def.env) {
      for (const [k, v] of Object.entries(def.env)) {
        expandedEnv[k] = expandPluginPlaceholders(v, vars);
      }
    }
    expandedEnv.PLUGIN_ROOT = def.pluginRoot;
    expandedEnv.MINIMAX_PLUGIN_ROOT = def.pluginRoot;
    expandedEnv.PLUGIN_DATA = def.pluginDataDir;
    expandedEnv.MINIMAX_PROJECT_DIR = this.workspaceRoot;

    const expandedHeaders: Record<string, string> = {};
    if (def.headers) {
      for (const [k, v] of Object.entries(def.headers)) {
        expandedHeaders[k] = expandPluginPlaceholders(v, vars);
      }
    }

    return new GenericMcpClient({
      transport: def.transport,
      command: def.command ? expandPluginPlaceholders(def.command, vars) : undefined,
      args: (def.args ?? []).map((a) => expandPluginPlaceholders(a, vars)),
      cwd: def.pluginRoot,
      env: expandedEnv,
      url: def.url ? expandPluginPlaceholders(def.url, vars) : undefined,
      headers: expandedHeaders,
      timeoutMs: def.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
  }

  private computeRegisteredToolName(def: LoadedPluginMcpServerDef, toolName: string): string {
    // Check if another active plugin defines the same serverName
    let duplicates = 0;
    for (const st of this.states.values()) {
      if (st.def.serverName === def.serverName) duplicates += 1;
    }
    const safeServer = sanitizeToolSegment(def.serverName);
    const safeTool = sanitizeToolSegment(toolName);
    if (duplicates > 1) {
      return `mcp__${sanitizeToolSegment(def.pluginName)}__${safeServer}__${safeTool}`;
    }
    return `mcp__${safeServer}__${safeTool}`;
  }

  async discoverServer(serverId: string, signal?: AbortSignal, force = false): Promise<void> {
    const st = this.states.get(serverId);
    if (!st || !st.enabled || !this.globalEnabled) return;
    if (st.discoveredOnce && !force && st.status === "ready") return;

    try {
      if (force && st.client) {
        st.client.dispose();
        st.client = null;
      }
      if (!st.client) {
        st.client = this.buildClient(st.def);
      }
      const infos = await st.client.listTools(signal);
      st.tools = infos.map((info) => ({
        info,
        registeredName: this.computeRegisteredToolName(st.def, info.name),
      }));
      st.status = "ready";
      st.lastError = undefined;
      st.discoveredOnce = true;
    } catch (err) {
      st.status = "error";
      st.lastError = err instanceof Error ? err.message : String(err);
      st.discoveredOnce = true;
      st.tools = [];
      // Clean up broken stdio child process on failure
      st.client?.dispose();
      st.client = null;
    }
  }

  async ensureToolsDiscovered(signal?: AbortSignal, force = false): Promise<void> {
    if (!this.globalEnabled) return;
    const ids = Array.from(this.states.values())
      .filter((s) => s.enabled && (force || !s.discoveredOnce))
      .map((s) => s.def.id);
    await Promise.all(ids.map((id) => this.discoverServer(id, signal, force)));
  }

  getAgentTools(filter?: { allowServers?: string[]; disallowedTools?: string[] }): AgentTool[] {
    if (!this.globalEnabled) return [];
    const allowSet = filter?.allowServers ? new Set(filter.allowServers) : null;
    const denySet = new Set(filter?.disallowedTools ?? []);
    const out: AgentTool[] = [];

    for (const st of this.states.values()) {
      if (!st.enabled || st.status !== "ready") continue;
      if (allowSet && !allowSet.has(st.def.serverName) && !allowSet.has(st.def.id)) {
        continue;
      }
      for (const item of st.tools) {
        if (denySet.has(item.registeredName) || denySet.has(item.info.name)) continue;
        const schema = item.info.inputSchema;
        const parameters = {
          type: "object" as const,
          properties:
            schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object"
              ? (schema.properties as Record<string, Record<string, unknown>>)
              : {},
          ...(schema && Array.isArray(schema.required) ? { required: schema.required as string[] } : {}),
        };
        out.push({
          name: item.registeredName,
          label: `${st.def.pluginName}:${st.def.serverName}/${item.info.name}`,
          description:
            item.info.description?.trim() ||
            `Plugin '${st.def.pluginName}' MCP tool '${item.info.name}' from server '${st.def.serverName}'.`,
          riskLevel: "medium",
          parameters,
          execute: async (_toolCallId, params, signal) => {
            if (!st.enabled || !this.globalEnabled) {
              return {
                content: [{ type: "text", text: `Plugin MCP server '${st.def.id}' is currently disabled.` }],
                isError: true,
              };
            }
            if (!st.client) {
              st.client = this.buildClient(st.def);
            }
            try {
              const res = await st.client.callTool(item.info.name, params, signal);
              const textParts: string[] = [];
              for (const block of res.content) {
                if (block.type === "text" && typeof block.text === "string") {
                  textParts.push(block.text);
                } else {
                  textParts.push(JSON.stringify(block));
                }
              }
              if (textParts.length === 0 && res.structuredContent) {
                textParts.push(JSON.stringify(res.structuredContent, null, 2));
              }
              const text = textParts.join("\n") || JSON.stringify(res.raw);
              return {
                content: [{ type: "text", text: text.slice(0, 32_768) }],
                details: {
                  pluginName: st.def.pluginName,
                  serverName: st.def.serverName,
                  toolName: item.info.name,
                  structuredContent: res.structuredContent,
                },
                isError: res.isError === true,
              };
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              st.lastError = msg;
              return {
                content: [{ type: "text", text: `MCP tool '${item.registeredName}' failed: ${msg}` }],
                isError: true,
              };
            }
          },
        });
      }
    }
    return out;
  }

  listSummaries(): PluginMcpServerSummary[] {
    return Array.from(this.states.values()).map((st) => ({
      id: st.def.id,
      pluginName: st.def.pluginName,
      serverName: st.def.serverName,
      transport: st.def.transport,
      description: st.def.description,
      timeoutMs: st.def.timeoutMs,
      command: st.def.command,
      url: st.def.url,
      envKeys: Object.keys(st.def.env ?? {}),
      headerKeys: Object.keys(st.def.headers ?? {}),
      enabled: st.enabled,
      status: st.status,
      tools: st.tools.map((t) => ({
        name: t.info.name,
        registeredName: t.registeredName,
        description: t.info.description,
      })),
      lastError: st.lastError,
    }));
  }

  hasRunningProcesses(): boolean {
    for (const st of this.states.values()) {
      if (st.client?.isRunning()) return true;
    }
    return false;
  }

  dispose(): void {
    for (const st of this.states.values()) {
      st.client?.dispose();
      st.client = null;
      if (st.enabled) { 
        st.status = "idle";
      }
    }
  }
}
