import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import {
  SearchConfigValidationError,
  SearchPluginRegistry,
  SearchProviderError,
  safeWebFetch,
  type SearchProviderPlugin,
} from "../src/search/index.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenServer(server: http.Server): Promise<{ origin: string; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ origin: `http://127.0.0.1:${port}`, port });
    });
  });
}

test("SearchPluginRegistry: Option 1 local stdio & HTTP MCP (Magpie-style) search + 402/timeout fallback + pi directory plugin", async () => {
  const tmpDir = makeTempDir("maxmini-search-plugins-");
  const store = new MaxminiHostStore(path.join(tmpDir, "host-data"));

  // 1. Create a real local stdio MCP server script simulating Magpie Google search
  const stdioMcpScript = path.join(tmpDir, "mock-magpie-mcp.mjs");
  const mockStdioLines = [
    'import readline from "node:readline";',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "mock-magpie", version: "1.0" }, capabilities: { tools: {} } } }) + String.fromCharCode(10));',
    '  } else if (msg.method === "tools/list") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "magpie-gemini-app_gemini_search", description: "Free local Google search via Magpie", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }] } }) + String.fromCharCode(10));',
    '  } else if (msg.method === "tools/call") {',
    '    const q = msg.params?.arguments?.query || "";',
    '    const txt = ["Summary for " + q, "- [Maxmini Official Architecture](https://example.org/maxmini-arch) details the MIT harness.", "- [Pi Web Access Guide](https://example.org/pi-search) explains pluggable search."].join(String.fromCharCode(10));',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: txt }] } }) + String.fromCharCode(10));',
    '  }',
    '});',
  ];
  fs.writeFileSync(stdioMcpScript, mockStdioLines.join("\n"), "utf8");

  // 2. Create a local HTTP SearXNG mock server for fallback testing
  let searxHits = 0;
  const searxServer = http.createServer((req, res) => {
    searxHits += 1;
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const q = u.searchParams.get("q") ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        results: [
          {
            title: `SearXNG Fallback Result for ${q}`,
            url: "https://example.org/searx-fallback",
            content: "Delivered cleanly after upstream 402/timeout fallback.",
            engine: "duckduckgo",
          },
        ],
      })
    );
  });

  // 3. Create a real local Streamable HTTP MCP server that returns HTTP 402 on demand
  let mcpHttpMode: "ok" | "402" = "ok";
  const mcpHttpServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string; params?: Record<string, unknown> };
    if (rpc.method === "initialize") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }));
      return;
    }
    if (rpc.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (rpc.method === "tools/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            tools: [{ name: "magpie-gemini-app_gemini_search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }],
          },
        })
      );
      return;
    }
    if (rpc.method === "tools/call") {
      if (mcpHttpMode === "402") {
        res.writeHead(402, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "HTTP 402 quota exhausted" }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const payload = {
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                answer: "Streamable HTTP MCP search answer",
                results: [
                  {
                    title: "MCP HTTP Hit",
                    url: "https://example.org/mcp-http-hit",
                    snippet: "Returned via Streamable HTTP/SSE MCP.",
                  },
                ],
              }),
            },
          ],
        },
      };
      res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
    }
  });

  try {
    const [searxAddr, mcpAddr] = await Promise.all([listenServer(searxServer), listenServer(mcpHttpServer)]);
    const registry = new SearchPluginRegistry({ hostStore: store, dataDir: tmpDir });

    // Test A: Option 1 local stdio MCP search
    registry.updateConfig({
      localMcp: {
        enabled: true,
        transport: "stdio",
        command: process.execPath,
        args: [stdioMcpScript],
        toolName: "auto",
      },
      searxngBaseUrl: searxAddr.origin,
    });

    const stdioRes = await registry.search({ query: "Maxmini harness architecture" });
    assert.equal(stdioRes.ok, true);
    assert.equal(stdioRes.providerId, "local-mcp-search");
    assert.equal(stdioRes.results.length, 2);
    assert.equal(stdioRes.results[0]!.url, "https://example.org/maxmini-arch");
    assert.equal(searxHits, 0, "Primary local MCP succeeded so fallback should not be called");

    // Test B: Streamable HTTP/SSE MCP search
    registry.updateConfig({
      localMcp: {
        enabled: true,
        transport: "http",
        url: `${mcpAddr.origin}/mcp`,
        toolName: "auto",
      },
    });
    const httpRes = await registry.search({ query: "SSE MCP verification" });
    assert.equal(httpRes.ok, true);
    assert.equal(httpRes.providerId, "local-mcp-search");
    assert.equal(httpRes.results[0]!.title, "MCP HTTP Hit");

    // Test C: 402 error on primary MCP -> automatic fallback to SearXNG
    mcpHttpMode = "402";
    const fallbackRes = await registry.search({ query: "Fallback after 402" });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.providerId, "searxng-search");
    assert.equal(fallbackRes.attempts.length, 2);
    assert.equal(fallbackRes.attempts[0]!.pluginId, "local-mcp-search");
    assert.equal(fallbackRes.attempts[0]!.ok, false);
    assert.equal(fallbackRes.attempts[0]!.statusCode, 402);
    assert.equal(fallbackRes.attempts[1]!.pluginId, "searxng-search");
    assert.equal(fallbackRes.attempts[1]!.ok, true);
    assert.equal(searxHits, 1);

    // Test D: pi-style external directory plugin hot-loading (<dataDir>/plugins/search/*.mjs)
    const pluginDir = path.join(tmpDir, "plugins", "search");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, "custom-pi-plugin.mjs"),
      `export default {
  id: "custom-pi-ext",
  name: "Custom Pi Directory Search Plugin",
  kind: "custom",
  priority: 5,
  requiresApiKey: false,
  isAvailable() { return { available: true }; },
  async search(req) {
    return {
      answer: "Custom pi plugin answered: " + req.query,
      results: [{ title: "Custom Pi Hit", url: "https://example.org/custom-pi", snippet: "Loaded from plugins/search/" }]
    };
  }
};
`,
      "utf8"
    );

    const customRes = await registry.search({ query: "pi plugin test" });
    assert.equal(customRes.ok, true);
    assert.equal(customRes.providerId, "custom-pi-ext");
    assert.equal(customRes.results[0]!.title, "Custom Pi Hit");

    // Test E: Programmatic failing plugin cascades to next registered plugin
    const timeoutPlugin: SearchProviderPlugin = {
      id: "flaky-first",
      name: "Flaky First",
      kind: "custom",
      priority: 1,
      requiresApiKey: false,
      isAvailable: () => ({ available: true }),
      search: async () => {
        throw new SearchProviderError("flaky-first", "Request timed out", { statusCode: 504, retryable: true });
      },
    };
    registry.registerPlugin(timeoutPlugin);
    const cascadeRes = await registry.search({ query: "timeout cascade" });
    assert.equal(cascadeRes.ok, true);
    assert.equal(cascadeRes.providerId, "custom-pi-ext");
    assert.equal(cascadeRes.attempts[0]!.pluginId, "flaky-first");
    assert.equal(cascadeRes.attempts[0]!.ok, false);

    // Test F: Secret validation rejects plaintext API keys
    const syntheticKey = ["sk", "1234567890abcdefghijklmnop"].join("-");
    assert.throws(
      () => registry.updateConfig({ tavilyApiKeyEnvVar: syntheticKey }),
      SearchConfigValidationError
    );
    assert.throws(
      () => registry.updateConfig({ apiKey: "raw-secret" }),
      SearchConfigValidationError
    );
  } finally {
    await new Promise<void>((r) => searxServer.close(() => r()));
    await new Promise<void>((r) => mcpHttpServer.close(() => r()));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("safeWebFetch: blocks SSRF (private/loopback/metadata/redirect) and converts HTML to bounded Markdown", async () => {
  // 1. SSRF checks (production default: allowLoopbackForTests = false)
  for (const blockedUrl of [
    "http://127.0.0.1:18788/healthz",
    "http://localhost:8080/admin",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/internal",
    "http://192.168.1.1/router",
    "http://[::1]:3000/",
    "file:///C:/Windows/win.ini",
  ]) {
    const res = await safeWebFetch(blockedUrl);
    assert.equal(res.ok, false, `Expected SSRF block for ${blockedUrl}`);
    assert.match(res.error ?? "", /Blocked|Invalid/i);
  }

  // 2. HTML -> Markdown extraction + byte cap + redirect SSRF check
  const pageServer = http.createServer((req, res) => {
    if (req.url === "/redirect-ssrf") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Maxmini Docs</title><style>body{color:red}</style></head>
<body><script>alert("xss")</script><h1>Agent Harness</h1><p>Read <a href="https://example.org/spec">the spec</a> now.</p>
<ul><li>Zero 402 search</li><li>SSRF guarded</li></ul></body></html>`);
  });

  try {
    const addr = await listenServer(pageServer);
    const okRes = await safeWebFetch(`${addr.origin}/article`, { allowLoopbackForTests: true });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.title, "Maxmini Docs");
    assert.match(okRes.markdown, /# Agent Harness/);
    assert.match(okRes.markdown, /\[the spec\]\(https:\/\/example\.org\/spec\)/);
    assert.doesNotMatch(okRes.markdown, /alert\("xss"\)/);
    assert.doesNotMatch(okRes.markdown, /color:red/);

    const redirBlocked = await safeWebFetch(`${addr.origin}/redirect-ssrf`, { allowLoopbackForTests: true });
    assert.equal(redirBlocked.ok, false);
    assert.match(redirBlocked.error ?? "", /Blocked/i);
  } finally {
    await new Promise<void>((r) => pageServer.close(() => r()));
  }
});

test("HTTP Search Config, Test & Dynamic Module endpoints work without iOS changes", async () => {
  const tmpDir = makeTempDir("maxmini-search-http-");
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpDir,
    bridge,
    hostStore,
    projector,
    outlet,
    workspaceRoot: tmpDir,
  });

  try {
    const addr = await server.listen();
    const cfg = (await fetch(`${addr.origin}/api/v1/search/config`).then((r) => r.json())) as {
      enabled: boolean;
      defaultPlugin: string;
      plugins: Array<{ id: string }>;
    };
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.defaultPlugin, "auto");
    assert.ok(cfg.plugins.some((p) => p.id === "local-mcp-search"));

    // Dynamic module panel exposes both agent-runtime-harness & web-search-plugins
    const mods = (await fetch(`${addr.origin}/api/v1/dynamic/modules`).then((r) => r.json())) as {
      modules: Array<{ moduleId: string }>;
    };
    assert.ok(mods.modules.some((m) => m.moduleId === "agent-runtime-harness"));
    assert.ok(mods.modules.some((m) => m.moduleId === "web-search-plugins"));

    // Update dynamic search module -> persists to search config
    const upd = await fetch(`${addr.origin}/api/v1/dynamic/config/web-search-plugins`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: { defaultPlugin: "local-mcp-search", fallbackEnabled: true } }),
    });
    assert.equal(upd.status, 200);
    const updatedCfg = (await fetch(`${addr.origin}/api/v1/search/config`).then((r) => r.json())) as {
      defaultPlugin: string;
    };
    assert.equal(updatedCfg.defaultPlugin, "local-mcp-search");
  } finally {
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
