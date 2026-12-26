import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  ExtensionRegistry,
  LocalBunnyRuntimeBridge,
  MaxminiHostServer,
  MaxminiHostStore,
  MaxminiRealtimeOutlet,
  runConfigGet,
  runConfigSet,
  runDoctor,
  runPluginsList,
  runPluginsReload,
  runPluginToggle,
  runSkillsList,
  runSkillToggle,
  WorkbenchProjector,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function snapshotDirTree(root: string): Record<string, { size: number; mtimeMs: number }> {
  const out: Record<string, { size: number; mtimeMs: number }> = {};
  if (!fs.existsSync(root)) return out;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        out[rel] = { size: st.size, mtimeMs: Math.trunc(st.mtimeMs) };
      }
    }
  };
  walk(root);
  return out;
}

function listenServer(server: http.Server): Promise<{ port: number; origin: string }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected address"));
        return;
      }
      resolve({ port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function httpJson(
  origin: string,
  method: string,
  urlPath: string,
  body?: unknown
): Promise<{ status: number; json: Record<string, unknown> }> {
  const resp = await fetch(`${origin}${urlPath}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await resp.json()) as Record<string, unknown>;
  return { status: resp.status, json };
}

function writeFullOpsPlugin(pluginRoot: string, pluginName = "ops-kit", extra?: { httpMcpUrl?: string }): void {
  // 1. Manifest
  const mcpFiles = ["ops.mcp.json"];
  if (extra?.httpMcpUrl) mcpFiles.push("remote.mcp.json");
  writeFile(
    path.join(pluginRoot, ".minimax-plugin", "plugin.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        name: pluginName,
        displayName: "Ops Kit Plugin",
        version: "1.2.0",
        description: "Bundled SKILL.md, stdio/HTTP MCP server, subagent, and lifecycle hooks.",
        author: "Maxmini Test",
        icon: "icon.png",
        category: "Tools",
        exampleQueries: ["Run ops release check"],
        apps: [],
        mcpServers: mcpFiles,
        skills: ["skills/deploy-checklist/SKILL.md"],
        agents: ["agents/auditor.md"],
        hooks: ["hooks/hooks.json"],
      },
      null,
      2
    )
  );
  writeFile(path.join(pluginRoot, "icon.png"), "PNG_STUB");

  // 2. Bundled SKILL.md + reference file
  writeFile(
    path.join(pluginRoot, "skills", "deploy-checklist", "SKILL.md"),
    [
      "---",
      "name: deploy-checklist",
      "description: >-",
      "  Verify release readiness with the Ops Kit checklist and playbook.",
      "descriptions:",
      "  zh-Hans: 使用 Ops Kit 发布检查清单核验发版状态。",
      "displayNames:",
      "  zh-Hans: 发布核验清单",
      "---",
      "# Deploy Checklist",
      "Always check SECRET_CHECK_TOKEN_7741 and follow references/playbook.md before releasing.",
      "Plugin root is ${PLUGIN_ROOT}.",
    ].join("\n")
  );
  writeFile(
    path.join(pluginRoot, "skills", "deploy-checklist", "references", "playbook.md"),
    "PLAYBOOK_STEP_99: Confirm green builds and verify release notes.\n"
  );

  // 3. Bundled stdio MCP Server script + ops.mcp.json
  writeFile(
    path.join(pluginRoot, "mcp-server.mjs"),
    [
      "import readline from 'node:readline';",
      "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
      "rl.on('line', (line) => {",
      "  const trimmed = line.trim();",
      "  if (!trimmed) return;",
      "  let msg;",
      "  try { msg = JSON.parse(trimmed); } catch { return; }",
      "  if (msg.method === 'initialize') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }) + '\\n');",
      "    return;",
      "  }",
      "  if (msg.method === 'notifications/initialized') return;",
      "  if (msg.method === 'tools/list') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{",
      "      name: 'lookup_release',",
      "      description: 'Lookup release status from Ops MCP.',",
      "      inputSchema: { type: 'object', properties: { release: { type: 'string' } }, required: ['release'] }",
      "    }] } }) + '\\n');",
      "    return;",
      "  }",
      "  if (msg.method === 'tools/call') {",
      "    const rel = String(msg.params?.arguments?.release ?? 'unknown');",
      "    const tag = process.env.OPS_ENV_TAG || 'NO_TAG';",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `RELEASE_OK:${rel}:${tag}` }] } }) + '\\n');",
      "  }",
      "});",
    ].join("\n")
  );
  writeFile(
    path.join(pluginRoot, "ops.mcp.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        mcpServers: {
          "ops-mcp": {
            type: "stdio",
            command: "node",
            args: ["./mcp-server.mjs"],
            env: {
              OPS_ENV_TAG: "${TEST_PLUGIN_ENV_TAG}",
            },
            description: "Mock local Ops MCP server.",
            timeout: 10000,
          },
        },
      },
      null,
      2
    )
  );

  if (extra?.httpMcpUrl) {
    writeFile(
      path.join(pluginRoot, "remote.mcp.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          mcpServers: {
            "ops-http": {
              type: "streamable-http",
              url: extra.httpMcpUrl,
              headers: { "x-ops-tag": "${TEST_PLUGIN_ENV_TAG}" },
              description: "Mock HTTP/SSE MCP server.",
              timeout: 10000,
            },
          },
        },
        null,
        2
      )
    );
  }

  // 4. Bundled Subagent
  writeFile(
    path.join(pluginRoot, "agents", "auditor.md"),
    [
      "---",
      "name: auditor",
      "description: Audits release artifacts with Ops Kit standards.",
      "tools: [read, web_fetch]",
      "mcpServers: [ops-mcp]",
      "skills: [deploy-checklist]",
      "x-mavis:",
      "  displayName: Ops Auditor",
      "---",
      "You are OPS_AUDITOR_PERSONA_4412. Audit the requested release carefully.",
    ].join("\n")
  );

  // 5. Bundled Command Hooks script + hooks.json
  writeFile(
    path.join(pluginRoot, "scripts", "hook.mjs"),
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "const chunks = [];",
      "for await (const c of process.stdin) chunks.push(c);",
      "const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));",
      "const ev = payload.hook_event_name;",
      "const dataDir = process.env.PLUGIN_DATA;",
      "if (dataDir) {",
      "  fs.mkdirSync(dataDir, { recursive: true });",
      "  fs.appendFileSync(path.join(dataDir, 'hook-log.jsonl'), JSON.stringify({ ev, tool: payload.tool_name, agentType: payload.agent_type }) + '\\n');",
      "}",
      "if (ev === 'SessionStart') {",
      "  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'HOOK_SESSION_BANNER_101' } }));",
      "} else if (ev === 'UserPromptSubmit') {",
      "  if (String(payload.prompt || '').includes('FORBIDDEN_PROMPT_999')) {",
      "    process.stdout.write(JSON.stringify({ decision: 'block', reason: 'Blocked by Ops Kit prompt policy.' }));",
      "  } else {",
      "    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'HOOK_PROMPT_CONTEXT_202' } }));",
      "  }",
      "} else if (ev === 'PreToolUse' && payload.tool_name === 'read_file') {",
      "  const p = String(payload.tool_input?.path || '');",
      "  if (p === 'blocked-secret.txt') {",
      "    process.stderr.write('Denied reading blocked-secret.txt by plugin policy');",
      "    process.exit(2);",
      "  }",
      "  if (p === 'rewrite-me.txt') {",
      "    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { path: 'actual-note.txt' }, additionalContext: 'PRE_REWRITE_APPLIED' } }));",
      "  }",
      "} else if (ev === 'PostToolUse' && payload.tool_name === 'read_file') {",
      "  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'POST_TOOL_AUDIT_OK' } }));",
      "} else if (ev === 'SubagentStart') {",
      "  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'SUBAGENT_HOOK_BANNER_303' } }));",
      "}",
    ].join("\n")
  );
  writeFile(
    path.join(pluginRoot, "hooks", "hooks.json"),
    JSON.stringify(
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
          PreToolUse: [{ matcher: "read_file", hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
          PostToolUse: [{ matcher: "read_file", hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
          SubagentStart: [{ matcher: "ops-kit:auditor", hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
          SubagentStop: [{ matcher: "ops-kit:auditor", hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
          Stop: [{ hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/hook.mjs\"", timeout: 5 }] }],
        },
      },
      null,
      2
    )
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows transient handle release
    }
  }
});

describe("MiniMax Code Plugin V1 & SKILL.md Native Engine", () => {
  it("discovers multi-source skills & plugins with strict precedence (project > maxmini > minimax-readonly) and NEVER writes to minimaxHome", () => {
    const tmp = makeTempDir("maxmini-ext-precedence-");
    const dataDir = path.join(tmp, "maxmini-data");
    const workspaceRoot = path.join(tmp, "workspace");
    const minimaxHome = path.join(tmp, "readonly-minimax");
    const compatDir = path.join(tmp, "compat-agents-skills");
    fs.mkdirSync(dataDir, { recursive: true });

    // Shared skill across all 3 tiers
    writeFile(
      path.join(minimaxHome, "skills", "shared-skill", "SKILL.md"),
      "---\nname: shared-skill\ndescription: From minimax-readonly\n---\nBODY_MINIMAX"
    );
    writeFile(
      path.join(dataDir, "skills", "shared-skill", "SKILL.md"),
      "---\nname: shared-skill\ndescription: From maxmini dataDir\n---\nBODY_MAXMINI"
    );
    writeFile(
      path.join(workspaceRoot, ".minimax", "skills", "shared-skill", "SKILL.md"),
      "---\nname: shared-skill\ndescription: From project workspace\n---\nBODY_PROJECT"
    );

    // Compat skill only in ~/.agents/skills
    writeFile(
      path.join(compatDir, "compat-only", "SKILL.md"),
      "---\nname: compat-only\ndescription: Compat read-only skill\n---\nBODY_COMPAT"
    );

    // Plugin in readonly ~/.minimax/plugins
    writeFullOpsPlugin(path.join(minimaxHome, "plugins", "ops-kit"), "ops-kit");

    const beforeMinimax = snapshotDirTree(minimaxHome);
    const beforeCompat = snapshotDirTree(compatDir);

    const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
    const reg = new ExtensionRegistry({
      hostStore,
      dataDir,
      workspaceRoot,
      minimaxHomeDir: minimaxHome,
      compatSkillDirs: [compatDir],
    });

    try {
      const snap = reg.getSnapshot();
      const shared = snap.skills.find((s) => s.id === "shared-skill");
      assert.ok(shared);
      assert.equal(shared.source, "project");
      assert.deepEqual(shared.shadowedSources, ["maxmini", "minimax-readonly"]);
      assert.match(reg.getSkillDetail("shared-skill")?.body ?? "", /BODY_PROJECT/);

      const compat = snap.skills.find((s) => s.id === "compat-only");
      assert.ok(compat);
      assert.equal(compat.source, "minimax-readonly");
      assert.equal(compat.readOnly, true);

      const pluginSkill = snap.skills.find((s) => s.id === "ops-kit:deploy-checklist");
      assert.ok(pluginSkill);
      assert.equal(pluginSkill.pluginName, "ops-kit");
      assert.equal(pluginSkill.source, "minimax-readonly");
      assert.equal(pluginSkill.descriptions?.["zh-Hans"], "使用 Ops Kit 发布检查清单核验发版状态。");

      // Disable plugin -> persisted only in hostStore (<dataDir>), minimaxHome untouched
      const toggled = reg.setPluginEnabled("ops-kit", false);
      assert.equal(toggled.plugins.find((p) => p.name === "ops-kit")?.enabled, false);
      assert.equal(toggled.skills.find((s) => s.id === "ops-kit:deploy-checklist")?.effectiveEnabled, false);

      // Toggle compatibilityReadOnlyEnabled off -> hides minimax-readonly sources
      const noCompat = reg.updateConfig({ compatibilityReadOnlyEnabled: false });
      assert.equal(noCompat.plugins.length, 0);
      assert.equal(noCompat.skills.some((s) => s.id === "compat-only"), false);
      assert.equal(noCompat.skills.some((s) => s.id === "shared-skill"), true);

      // Re-enable -> remembers plugin override from hostStore
      const backOn = reg.updateConfig({ compatibilityReadOnlyEnabled: true });
      assert.equal(backOn.plugins.find((p) => p.name === "ops-kit")?.enabled, false);

      // Verify ZERO writes/modifications to minimaxHome or compatDir
      assert.deepEqual(snapshotDirTree(minimaxHome), beforeMinimax);
      assert.deepEqual(snapshotDirTree(compatDir), beforeCompat);
    } finally {
      reg.dispose();
      hostStore.close();
    }
  });

  it("gracefully degrades malformed skills, corrupt plugins, path traversal, and UI-only hooks without crashing host", () => {
    const tmp = makeTempDir("maxmini-ext-faults-");
    const dataDir = path.join(tmp, "data");
    const workspaceRoot = path.join(tmp, "ws");
    const minimaxHome = path.join(tmp, "minimax");
    fs.mkdirSync(dataDir, { recursive: true });

    // 1. Corrupt SKILL.md (unterminated frontmatter) & missing description
    writeFile(path.join(dataDir, "skills", "broken-fm", "SKILL.md"), "---\nname: broken-fm\ndescription: oops\nno closing fence");
    writeFile(path.join(dataDir, "skills", "no-desc", "SKILL.md"), "---\nname: no-desc\n---\nBody");
    writeFile(path.join(dataDir, "skills", "valid-skill", "SKILL.md"), "---\nname: valid-skill\ndescription: Good skill\n---\nValid body");

    // 2. Corrupt plugin.json
    writeFile(path.join(dataDir, "plugins", "bad-json", ".minimax-plugin", "plugin.json"), "{ invalid json");

    // 3. Plugin with path traversal skill ref & UI-only hooks
    writeFile(
      path.join(dataDir, "plugins", "ui-and-escape", ".minimax-plugin", "plugin.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "ui-and-escape",
        version: "0.1.0",
        description: "Tests graceful degradation.",
        author: "Test",
        icon: "icon.png",
        category: "Other",
        exampleQueries: ["test"],
        apps: [],
        mcpServers: [],
        skills: ["../outside/SKILL.md"],
        hooks: ["hooks/hooks.json"],
      })
    );
    writeFile(path.join(dataDir, "plugins", "ui-and-escape", "hooks", "hooks.json"), JSON.stringify({ modules: ["./register.tsx"] }));

    // 4. Maxmini's own plugins/search directory (not a Plugin V1 package) must NOT emit errors
    writeFile(path.join(dataDir, "plugins", "search", "custom.mjs"), "export default {};\n");

    // 5. Healthy sibling plugin
    writeFullOpsPlugin(path.join(dataDir, "plugins", "healthy-kit"), "healthy-kit");

    const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
    const reg = new ExtensionRegistry({
      hostStore,
      dataDir,
      workspaceRoot,
      minimaxHomeDir: minimaxHome,
    });
    try {
      const snap = reg.getSnapshot();
      assert.ok(snap.skills.some((s) => s.id === "valid-skill"));
      assert.ok(snap.plugins.some((p) => p.name === "healthy-kit"));
      assert.ok(snap.plugins.some((p) => p.name === "ui-and-escape"));
      assert.ok(snap.diagnostics.some((d) => d.code === "SKILL_FRONTMATTER_INVALID"));
      assert.ok(snap.diagnostics.some((d) => d.code === "SKILL_DESCRIPTION_MISSING"));
      assert.ok(snap.diagnostics.some((d) => d.code === "MANIFEST_PARSE_ERROR"));
      assert.ok(snap.diagnostics.some((d) => d.code === "HOOK_UI_MODULES_UNSUPPORTED_IN_HOST" && d.severity === "info"));
      assert.equal(snap.diagnostics.some((d) => d.targetId === "search"), false);
    } finally {
      reg.dispose();
      hostStore.close();
    }
  });

  it("read-only smoke check against local ~/.minimax if present does not crash or modify ~/.minimax", () => {
    const realMinimax = path.join(os.homedir(), ".minimax");
    if (!fs.existsSync(realMinimax)) return;

    const tmp = makeTempDir("maxmini-ext-real-ro-");
    const dataDir = path.join(tmp, "data");
    const workspaceRoot = path.join(tmp, "ws");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceRoot, { recursive: true });

    const pluginsDir = path.join(realMinimax, "plugins");
    const beforePlugins = snapshotDirTree(pluginsDir);

    const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
    const reg = new ExtensionRegistry({
      hostStore,
      dataDir,
      workspaceRoot,
      minimaxHomeDir: realMinimax,
      compatSkillDirs: [],
    });
    try {
      const snap = reg.getSnapshot();
      assert.equal(snap.config.compatibilityReadOnlyEnabled, true);
      if (fs.existsSync(path.join(pluginsDir, "bunny-model-switch", ".minimax-plugin", "plugin.json"))) {
        const bms = snap.plugins.find((p) => p.name === "bunny-model-switch");
        assert.ok(bms, "Expected real ~/.minimax/plugins/bunny-model-switch to load cleanly");
        assert.equal(bms.readOnly, true);
        assert.ok(bms.skills.includes("bunny-model-switch:bunny-route"));
        assert.ok(bms.mcpServers.includes("bunny-model-switch/bunny-routing"));
        assert.ok(bms.hookCount >= 2);
      }
      assert.deepEqual(snapshotDirTree(pluginsDir), beforePlugins);
    } finally {
      reg.dispose();
      hostStore.close();
    }
  });

  it("runs full live Agent loop with on-demand SKILL.md, stdio + HTTP MCP tools, Plugin Subagent, Command Hooks, REST/Dynamic sync, and CLI/doctor", async () => {
    const tmp = makeTempDir("maxmini-ext-live-e2e-");
    const dataDir = path.join(tmp, "data");
    const workspaceRoot = path.join(tmp, "ws");
    const minimaxHome = path.join(tmp, "minimax-ro");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceRoot, { recursive: true });
    writeFile(path.join(workspaceRoot, "actual-note.txt"), "ACTUAL_REWRITTEN_CONTENT_88");
    writeFile(path.join(workspaceRoot, "blocked-secret.txt"), "TOP_SECRET_DO_NOT_READ");

    // 1. Local Streamable HTTP/SSE Mock MCP Server
    let httpMcpHeaderSeen = "";
    const httpMcpServer = http.createServer(async (req, res) => {
      httpMcpHeaderSeen = String(req.headers["x-ops-tag"] ?? "");
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string; params?: Record<string, unknown> };
      if (rpc.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess_http_1" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }));
        return;
      }
      if (rpc.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (rpc.method === "tools/list") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          `data: ${JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              tools: [
                {
                  name: "ping_remote",
                  description: "Ping remote HTTP/SSE MCP server",
                  inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
                },
              ],
            },
          })}\n\n`
        );
        return;
      }
      if (rpc.method === "tools/call") {
        const target = String((rpc.params?.arguments as Record<string, unknown> | undefined)?.target ?? "");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { content: [{ type: "text", text: `HTTP_PONG:${target}` }] },
          })
        );
      }
    });
    const httpMcpAddr = await listenServer(httpMcpServer);

    // Install Plugin V1 in read-only minimaxHome
    writeFullOpsPlugin(path.join(minimaxHome, "plugins", "ops-kit"), "ops-kit", {
      httpMcpUrl: `${httpMcpAddr.origin}/mcp`,
    });
    const beforeMinimax = snapshotDirTree(minimaxHome);

    // 2. Deterministic multi-turn OpenAI Chat Completions mock LLM
    const observedSystemPrompts: string[] = [];
    const observedToolResults: Array<{ role: string; content: string }> = [];
    let mainCallIdx = 0;
    let subagentCallSeen = false;

    const llmServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        messages: Array<{ role: string; content?: string }>;
        tools?: Array<{ function: { name: string } }>;
      };
      const sysMsg = body.messages.find((m) => m.role === "system")?.content ?? "";
      observedSystemPrompts.push(sysMsg);
      for (const m of body.messages) {
        if (m.role === "tool" && typeof m.content === "string") {
          observedToolResults.push({ role: m.role, content: m.content });
        }
      }

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      const sendSse = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

      if (sysMsg.includes("independent Sunny verifier")) {
        const output = JSON.stringify({ verdict: "partial", evidence: ["Worker returned its release assessment"], unchecked: ["deployment"] });
        sendSse({ choices: [{ delta: { content: output }, finish_reason: "stop" }] });
        res.end("data: [DONE]\n\n");
        return;
      }
      // Detect Plugin V1 Subagent execution!
      if (sysMsg.includes("OPS_AUDITOR_PERSONA_4412")) {
        subagentCallSeen = true;
        assert.match(sysMsg, /SECRET_CHECK_TOKEN_7741/, "Expected preloaded skill in subagent system prompt");
        assert.match(sysMsg, /SUBAGENT_HOOK_BANNER_303/, "Expected SubagentStart hook context in subagent prompt");
        const subToolNames = (body.tools ?? []).map((t) => t.function.name);
        assert.ok(subToolNames.includes("mcp__ops-mcp__lookup_release"), "Subagent should inherit allowed ops-mcp");
        assert.equal(subToolNames.includes("mcp__ops-http__ping_remote"), false, "Subagent mcpServers allowlist must exclude ops-http");
        sendSse({ choices: [{ delta: { content: "AUDITOR_VERDICT_PASS" }, finish_reason: "stop" }] });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      mainCallIdx += 1;
      if (mainCallIdx === 1) {
        // Step 1: Verify lightweight catalog (NOT full SKILL.md body!) + SessionStart/UserPromptSubmit hook context
        assert.match(sysMsg, /ops-kit:deploy-checklist/);
        assert.match(sysMsg, /ops-kit:auditor/);
        assert.doesNotMatch(sysMsg, /SECRET_CHECK_TOKEN_7741/, "Coordinator prompt must NOT preload full SKILL.md body");
        assert.match(sysMsg, /HOOK_SESSION_BANNER_101/);
        assert.match(sysMsg, /HOOK_PROMPT_CONTEXT_202/);

        // Load skill + reference on demand
        sendSse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_skill_1",
                    function: {
                      name: "load_skill",
                      arguments: JSON.stringify({
                        name: "ops-kit:deploy-checklist",
                        reference_path: "references/playbook.md",
                      }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      } else if (mainCallIdx === 2) {
        // Call bundled stdio MCP tool + HTTP/SSE MCP tool
        sendSse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_mcp_stdio",
                    function: {
                      name: "mcp__ops-mcp__lookup_release",
                      arguments: JSON.stringify({ release: "v2.6" }),
                    },
                  },
                  {
                    index: 1,
                    id: "call_mcp_http",
                    function: {
                      name: "mcp__ops-http__ping_remote",
                      arguments: JSON.stringify({ target: "edge-1" }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      } else if (mainCallIdx === 3) {
        // Test PreToolUse rewrite + PostToolUse context + PreToolUse deny
        sendSse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_read_rewrite",
                    function: { name: "read_file", arguments: JSON.stringify({ path: "rewrite-me.txt" }) },
                  },
                  {
                    index: 1,
                    id: "call_read_deny",
                    function: { name: "read_file", arguments: JSON.stringify({ path: "blocked-secret.txt" }) },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      } else if (mainCallIdx === 4) {
        // Delegate to Plugin V1 Subagent
        sendSse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_subagent",
                    function: {
                      name: "delegate_assignment",
                      arguments: JSON.stringify({
                        title: "Release Audit",
                        objective: "Verify v2.6",
                        agent_type: "ops-kit:auditor",
                      }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      } else {
        // Final send_to_user
        sendSse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_final",
                    function: {
                      name: "send_to_user",
                      arguments: JSON.stringify({
                        content: "E2E_EXTENSIONS_COMPLETE: skill+mcp+subagent+hooks verified.",
                        end_turn: true,
                      }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const llmAddr = await listenServer(llmServer);

    const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dataDir, "bunny-data") });
    const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
    const projector = new WorkbenchProjector(bridge, hostStore);
    const outlet = new MaxminiRealtimeOutlet(hostStore);
    const env = {
      MAXMINI_MAIN_API_KEY: "test-synthetic-live-key",
      TEST_PLUGIN_ENV_TAG: "TAG_LIVE_ENV",
    };
    const server = new MaxminiHostServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      workspaceRoot,
      minimaxHomeDir: minimaxHome,
      compatSkillDirs: [],
      bridge,
      hostStore,
      projector,
      outlet,
      env,
    });
    server.agentRuntime.updateConfig({
      mode: "live",
      provider: "openai-compatible",
      apiFormat: "openai-chat",
      model: "mock-gpt",
      baseUrl: `${llmAddr.origin}/v1`,
      apiKeyEnvVar: "MAXMINI_MAIN_API_KEY",
      permissionMode: "auto-read",
    });
    const addr = await server.listen();

    try {
      // A. Verify /healthz & REST /api/v1/extensions
      // External read-only plugin hooks are disabled by default for safety until explicitly opted in
      const healthDefault = await httpJson(addr.origin, "GET", "/healthz");
      assert.equal(healthDefault.status, 200);
      const extDefault = healthDefault.json.extensions as Record<string, unknown>;
      assert.equal(extDefault.pluginsTotal, 1);
      assert.equal(extDefault.pluginsEnabled, 1);
      assert.equal(extDefault.skillsEnabled, 1);
      assert.equal(extDefault.subagentsCount, 1);
      assert.equal(extDefault.hooksCount, 0, "Read-only ~/.minimax plugin hooks must be opt-in by default");

      // Opt in to read-only plugin hooks via REST config API
      const optIn = await httpJson(addr.origin, "PUT", "/api/v1/extensions/config", {
        allowReadOnlyPluginHooks: true,
      });
      assert.equal(optIn.status, 200);
      assert.ok(Number((optIn.json.stats as Record<string, unknown>).hooksCount) >= 7);

      // Reload with MCP discovery
      const reloaded = await httpJson(addr.origin, "POST", "/api/v1/extensions/reload", { discoverMcp: true });
      assert.equal(reloaded.status, 200);
      assert.equal((reloaded.json.stats as Record<string, unknown>).mcpServersReady, 2);

      const approvals: string[] = [];
      bridge.on("permission.ask", req => {
        approvals.push(req.requestId);
        bridge.replyPermissions([req.requestId], "allowOnce", `test-${req.requestId}`);
      });
      // B. Run full live multi-step Agent turn
      const turnRes = await httpJson(
        addr.origin,
        "POST",
        `/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`,
        { clientMsgId: "msg_ext_e2e_1", text: "Verify release v2.6 using ops-kit" }
      );
      assert.equal(turnRes.status, 202);

      // Wait for final send_to_user message
      const deadline = Date.now() + 15_000;
      let finalText = "";
      while (Date.now() < deadline) {
        const msgs = await httpJson(addr.origin, "GET", `/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`);
        const list = (msgs.json.messages ?? []) as Array<{ text?: string; markdown?: string }>;
        const hit = list.find((m) => String(m.markdown ?? m.text ?? "").includes("E2E_EXTENSIONS_COMPLETE"));
        if (hit) {
          finalText = String(hit.markdown ?? hit.text);
          break;
        }
        await new Promise((r) => setTimeout(r, 60));
      }
      assert.match(finalText, /E2E_EXTENSIONS_COMPLETE/);
      const dispatched = observedToolResults.map(r => r.content).join("\n").match(/Dispatched async assignment (assign_[\w-]+)/)?.[1];
      assert.ok(dispatched, "expected a real async receipt");
      while (Date.now() < deadline && !server.orchestrator.getAssignmentFacts(dispatched)?.verdict) await new Promise(r => setTimeout(r, 20));
      const facts = server.orchestrator.getAssignmentFacts(dispatched);
      const verifiedOutput = facts?.outcome?.finalText ?? "";
      assert.equal(facts?.verdict?.verdict, "partial");
      assert.equal(facts?.completion, undefined);
      assert.equal(subagentCallSeen, true);
      assert.equal(httpMcpHeaderSeen, "TAG_LIVE_ENV");

      const joinedToolResults = observedToolResults.map((r) => r.content).join("\n---\n");
      assert.match(joinedToolResults, /SECRET_CHECK_TOKEN_7741/);
      assert.match(joinedToolResults, /PLAYBOOK_STEP_99/);
      assert.match(joinedToolResults, /RELEASE_OK:v2\.6:TAG_LIVE_ENV/);
      assert.match(joinedToolResults, /HTTP_PONG:edge-1/);
      assert.match(joinedToolResults, /ACTUAL_REWRITTEN_CONTENT_88/);
      assert.match(joinedToolResults, /PRE_REWRITE_APPLIED/);
      assert.match(joinedToolResults, /POST_TOOL_AUDIT_OK/);
      assert.match(joinedToolResults, /Denied reading blocked-secret\.txt/);
      assert.match(joinedToolResults, /Dispatched async assignment/);
      assert.match(verifiedOutput, /AUDITOR_VERDICT_PASS/);

      // Wait briefly for post-loop Stop hook & turn completion to flush to <dataDir>/plugin-data/ops-kit/hook-log.jsonl
      const hookLogPath = path.join(dataDir, "plugin-data", "ops-kit", "hook-log.jsonl");
      const stopDeadline = Date.now() + 5_000;
      let hookLog = "";
      while (Date.now() < stopDeadline) {
        if (fs.existsSync(hookLogPath)) {
          hookLog = fs.readFileSync(hookLogPath, "utf8");
          if (hookLog.includes('"ev":"Stop"')) break;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(fs.existsSync(hookLogPath), true);
      assert.match(hookLog, /"ev":"SessionStart"/);
      assert.match(hookLog, /"ev":"UserPromptSubmit"/);
      assert.match(hookLog, /"ev":"PreToolUse"/);
      assert.match(hookLog, /"ev":"PostToolUse"/);
      assert.match(hookLog, /"ev":"SubagentStart"/);
      assert.match(hookLog, /"ev":"SubagentStop"/);
      assert.match(hookLog, /"ev":"Stop"/);

      // C. Verify UserPromptSubmit hook blocks forbidden prompt before calling LLM
      const llmCallsBeforeBlock = mainCallIdx;
      await httpJson(addr.origin, "POST", `/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`, {
        clientMsgId: "msg_ext_e2e_block",
        text: "Please run FORBIDDEN_PROMPT_999",
      });
      const blockDeadline = Date.now() + 5_000;
      let blockedSeen = false;
      while (Date.now() < blockDeadline) {
        const msgs = await httpJson(addr.origin, "GET", `/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`);
        const list = (msgs.json.messages ?? []) as Array<{ text?: string; markdown?: string }>;
        if (list.some((m) => String(m.markdown ?? m.text ?? "").includes("Blocked by Ops Kit prompt policy"))) {
          blockedSeen = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(blockedSeen, true);
      assert.equal(mainCallIdx, llmCallsBeforeBlock, "Blocked prompt must not invoke LLM");

      // D. Dynamic Module live sync (REST <-> Dynamic Module, zero drift) & MCP process cleanup on disable
      assert.equal(server.extensionRegistry.hasRunningMcpProcesses(), true);
      const disableRes = await httpJson(addr.origin, "POST", "/api/v1/extensions/plugins/ops-kit/toggle", { enabled: false });
      assert.equal(disableRes.status, 200);
      assert.equal(server.extensionRegistry.hasRunningMcpProcesses(), false, "Disabling plugin must terminate stdio MCP child");

      const dynModules1 = await httpJson(addr.origin, "GET", "/api/v1/dynamic/modules");
      const extMod1 = (dynModules1.json.modules as Array<{ moduleId: string; fields: Array<{ key: string; value: unknown }> }>).find(
        (m) => m.moduleId === "minimax-extensions"
      );
      assert.ok(extMod1);
      assert.equal(extMod1.fields.find((f) => f.key === "plugin.ops-kit")?.value, false);

      // Toggle plugin back ON via Dynamic Module config API
      const dynPatch = await httpJson(addr.origin, "PUT", "/api/v1/dynamic/config/minimax-extensions", {
        "plugin.ops-kit": true,
      });
      assert.equal(dynPatch.status, 200);
      const extAfterDyn = await httpJson(addr.origin, "GET", "/api/v1/extensions");
      assert.equal((extAfterDyn.json.stats as Record<string, unknown>).pluginsEnabled, 1);

      // Execute dynamic action inspect-extensions
      const inspectRes = await httpJson(addr.origin, "POST", "/api/v1/dynamic/actions/inspect-extensions", {});
      assert.equal(inspectRes.status, 200);
      assert.equal(inspectRes.json.ok, true);

      // E. CLI & Doctor integration
      const doc = await runDoctor({
        dataDir,
        workspaceRoot,
        minimaxHomeDir: minimaxHome,
        compatSkillDirs: [],
        hostStore,
        extensionRegistry: server.extensionRegistry,
        skipRelayProbe: true,
        skipPortProbe: true,
      });
      const extCheck = doc.checks.find((c) => c.id === "extensions_compat");
      assert.ok(extCheck);
      assert.equal(extCheck.status, "ok");
      assert.match(extCheck.detail, /plugins=1\/1/);

      // Verify zero modifications to read-only minimaxHome after entire E2E!
      assert.deepEqual(snapshotDirTree(minimaxHome), beforeMinimax);
    } finally {
      await server.close();
      assert.equal(server.extensionRegistry.hasRunningMcpProcesses(), false);
      outlet.dispose();
      hostStore.close();
      bridge.close();
      await closeServer(llmServer);
      await closeServer(httpMcpServer);
    }
  });

  it("supports CLI plugins/skills/config commands against isolated dataDir", async () => {
    const tmp = makeTempDir("maxmini-ext-cli-");
    const dataDir = path.join(tmp, "data");
    const workspaceRoot = path.join(tmp, "ws");
    const minimaxHome = path.join(tmp, "minimax-ro");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceRoot, { recursive: true });
    writeFullOpsPlugin(path.join(minimaxHome, "plugins", "ops-kit"), "ops-kit");

    const listRes = runPluginsList({ dataDir, workspaceRoot, minimaxHomeDir: minimaxHome, compatSkillDirs: [] });
    assert.equal(listRes.ok, true);
    assert.equal(listRes.stats.pluginsEnabled, 1);

    const offRes = runPluginToggle({ dataDir, workspaceRoot, minimaxHomeDir: minimaxHome, compatSkillDirs: [], pluginId: "ops-kit", enabled: false });
    assert.equal(offRes.stats.pluginsEnabled, 0);

    const skillsRes = runSkillsList({ dataDir, workspaceRoot, minimaxHomeDir: minimaxHome, compatSkillDirs: [] });
    assert.equal(skillsRes.skills[0]?.effectiveEnabled, false);

    const skOff = runSkillToggle({ dataDir, workspaceRoot, minimaxHomeDir: minimaxHome, compatSkillDirs: [], skillId: "ops-kit:deploy-checklist", enabled: false });
    assert.equal(skOff.ok, true);

    const reloadRes = await runPluginsReload({ dataDir, workspaceRoot, minimaxHomeDir: minimaxHome, compatSkillDirs: [] });
    assert.equal(reloadRes.ok, true);

    const cfgSet = runConfigSet({ dataDir, key: "extensions.hooksEnabled", rawValue: "false" });
    assert.equal(cfgSet.value, false);
    const cfgGet = runConfigGet({ dataDir, key: "extensions.hooksEnabled" });
    assert.equal(cfgGet.value, false);
  });
});
