/**
 * Plugin V1 Bundled MCP Server Lifecycle Manager.
 * Reuses Maxmini's zero-dependency GenericMcpClient (stdio + streamable-http/sse) to expose
 * enabled Plugin V1 MCP tools to LiveBunnyHarnessRuntime with strict subprocess cleanup,
 * timeout/abort handling, and environment-variable expansion without persisting secrets.
 */

import { createHash } from "node:crypto";
import type { PluginMcpServerSummary } from "../../../../protocol/types.js";
import { matchesMcpSchema } from "./mcp-schema.js";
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
  discovering?: Promise<void>;
}

function sanitizeToolSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_");
}

function nameSuffix(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 12);
}

export class PluginMcpManager {
  private readonly states = new Map<string, ManagedServerState>();
  private readonly env?: Record<string, string | undefined>;
  private readonly workspaceRoot: string;
  private readonly fetchImpl?: typeof fetch;
  private globalEnabled = true;
  private oauthTokenProvider?: (serverId: string, forceRefresh: boolean) => Promise<string | null>;
  private readonly refreshRequired = new Set<string>();

  constructor(options: { workspaceRoot: string; env?: Record<string, string | undefined>; fetchImpl?: typeof fetch }) {
    this.workspaceRoot = options.workspaceRoot;
    this.env = options.env;
    this.fetchImpl = options.fetchImpl;
  }

  setOAuthTokenProvider(provider: (serverId: string, forceRefresh: boolean) => Promise<string | null>): void {
    this.oauthTokenProvider = provider;
  }

  syncDefinitions(defs: Array<{ def: LoadedPluginMcpServerDef; enabled: boolean }>, globalEnabled: boolean): void {
    this.globalEnabled = globalEnabled;
    const nextIds = new Set(defs.map((d) => d.def.id));

    // Dispose any removed servers
    for (const [id, st] of this.states.entries()) {
      if (!nextIds.has(id)) {
        st.client?.dispose();
        this.states.delete(id);
        this.refreshRequired.delete(id);
      }
    }

    for (const { def, enabled } of defs) {
      const effectiveEnabled = globalEnabled && enabled;
      const existing = this.states.get(def.id);
      // Rescans construct fresh definitions, even if the command text is unchanged.
      if (existing?.def === def && existing.enabled === effectiveEnabled) continue;
      existing?.client?.dispose();
      this.states.set(def.id, {
        def,
        enabled: effectiveEnabled,
        client: null,
        status: effectiveEnabled ? "idle" : "disabled",
        tools: [],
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
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers);
        const provider = this.oauthTokenProvider;
        if (provider) {
          const refresh = this.refreshRequired.has(def.id);
          const token = await provider(def.id, refresh).catch(() => { throw new Error('MCP authorization unavailable'); });
          if (refresh && !token) throw new Error('MCP reauthorization required');
          if (token) headers.set('Authorization', `Bearer ${token}`);
        }
        init?.signal?.throwIfAborted();
        const current = this.states.get(def.id);
        if (current?.def !== def || !current.enabled) throw new Error('MCP server disabled');
        const res = await (this.fetchImpl ?? fetch)(url, {...init, headers, redirect:'error'});
        if (this.states.get(def.id) === current) {
          if (res.status === 401 || res.status === 403) this.refreshRequired.add(def.id);
          else if (res.ok) this.refreshRequired.delete(def.id);
        }
        return res;
      },
    });
  }

  private allowedServers(names?: string[]): Set<string> {
    const allowed = new Set<string>();
    const servers = [...this.states.values()];
    for (const { def, enabled } of servers) {
      if (!enabled) continue;
      if (!names || names.includes(def.id) || (names.includes(def.serverName) &&
          !servers.some(s => s.def.id !== def.id && s.def.serverName === def.serverName))) {
        allowed.add(def.id);
      }
    }
    return allowed;
  }

  private registeredTools(def: LoadedPluginMcpServerDef, infos: McpToolInfo[]): ManagedServerState["tools"] {
    const server = sanitizeToolSegment(def.serverName);
    const sameServer = [...this.states.values()].filter(s => sanitizeToolSegment(s.def.serverName) === server);
    const plugin = sanitizeToolSegment(def.pluginName);
    let prefix = sameServer.length === 1 ? server : `${plugin}__${server}`;
    if (sameServer.some(s => s.def.id !== def.id && sanitizeToolSegment(s.def.pluginName) === plugin)) {
      prefix += `_${nameSuffix(def.id)}`;
    }
    // Keep literal tool names and disambiguate aliases independently of discovery order.
    const segments = infos.map(info => sanitizeToolSegment(info.name));
    const collisions = new Set<string>();
    const used = new Set<string>();
    for (const segment of segments) {
      if (used.has(segment)) collisions.add(segment);
      used.add(segment);
    }
    used.clear();
    return infos.map((info, i) => {
      let segment = segments[i]!;
      if (collisions.has(segment) && segment !== info.name) segment += `_${nameSuffix(info.name)}`;
      if (used.has(segment)) throw new Error(`Ambiguous MCP tool '${info.name}'.`);
      used.add(segment);
      return { info, registeredName: `mcp__${prefix}__${segment}` };
    });
  }

  async discoverServer(serverId: string, signal?: AbortSignal, force = false): Promise<void> {
    const st = this.states.get(serverId);
    if (!st?.enabled || !this.globalEnabled || signal?.aborted) return;
    if (!force && st.status === "ready" && st.client?.isRunning()) return;
    if (!force && st.discovering) return st.discovering;

    st.client?.dispose();
    st.status = "idle";
    st.tools = [];
    const client = st.client = this.buildClient(st.def);
    st.discovering = client.listTools(signal).then(infos => {
      if (st.client !== client || this.states.get(serverId) !== st) return;
      st.tools = this.registeredTools(st.def, infos);
      st.status = "ready";
      st.lastError = undefined;
    }).catch(err => {
      if (st.client !== client || this.states.get(serverId) !== st) return;
      st.status = "error";
      st.lastError = err instanceof Error ? err.message : String(err);
      client.dispose();
    }).finally(() => {
      if (st.client === client) st.discovering = undefined;
    });
    return st.discovering;
  }

  async ensureToolsDiscovered(signal?: AbortSignal, force = false, allowServers?: string[]): Promise<void> {
    if (!this.globalEnabled) return;
    const ids = this.allowedServers(allowServers);
    await Promise.all([...ids].map(id => this.discoverServer(id, signal, force)));
  }

  getAgentTools(filter?: { allowServers?: string[]; disallowedTools?: string[] }): AgentTool[] {
    if (!this.globalEnabled) return [];
    const denySet = new Set(filter?.disallowedTools ?? []);
    const out: AgentTool[] = [];

    for (const id of this.allowedServers(filter?.allowServers)) {
      const st = this.states.get(id)!;
      const client = st.client;
      if (st.status !== "ready" || !client?.isRunning()) continue;
      const current = () => this.states.get(id) === st && st.client === client && client.isRunning();
      for (const item of st.tools) {
        if (denySet.has(item.registeredName) || denySet.has(item.info.name)) continue;
        const schema = item.info.inputSchema ?? { type: "object" };
        const parameters = structuredClone({ ...schema, type: "object", properties: schema.properties ?? {} }) as AgentTool["parameters"];
        const destructive = item.info.annotations?.destructiveHint === true ||
          /(?:^|[._-])(?:delete|remove|drop|destroy|erase|purge|wipe)(?:$|[._-])/i.test(item.info.name);
        out.push({
          name: item.registeredName,
          label: `${st.def.pluginName}:${st.def.serverName}/${item.info.name}`,
          description:
            item.info.description?.trim() ||
            `Plugin '${st.def.pluginName}' MCP tool '${item.info.name}' from server '${st.def.serverName}'.`,
          riskLevel: destructive ? "high" : "medium",
          requiresApproval: true,
          parameters,
          execute: async (_toolCallId, params, signal) => {
            if (!current() || signal?.aborted) {
              return { content: [{ type: "text", text: `MCP tool '${item.registeredName}' is stale or disabled.` }], isError: true };
            }
            if (!matchesMcpSchema(schema, params)) {
              return { content: [{ type: "text", text: `Invalid input for MCP tool '${item.registeredName}'.` }], isError: true };
            }
            try {
              const res = await client.callTool(item.info.name, params, signal);
              if (!current()) throw new Error("MCP connection changed during execution.");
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
              if (st.client === client) {
                st.lastError = msg;
                if (!client.isRunning()) {
                  st.status = "error";
                  st.tools = [];
                }
              }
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
    for (const st of this.states.values()) st.client?.dispose();
    this.states.clear();
  }
}
