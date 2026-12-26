/**
 * Idempotent JSON CLI commands for maxmini-host:
 *   - maxmini doctor --json
 *   - maxmini setup --non-interactive --json
 *   - maxmini config get/set --json
 *   - maxmini pair --qr --json
 *   - maxmini prompt --json
 *
 * Designed for deterministic execution by external desktop AI Agents (Claude Code, Codex,
 * Cursor, MiniMax Code, Gemini CLI) while enforcing strict security & isolation boundaries.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAXMINI_HOST_VERSION,
  MAXMINI_MIN_CLIENT_PROTOCOL_VERSION,
  MAXMINI_PROTOCOL_VERSION,
  type DoctorCheckItem,
  type DoctorReport,
  type PairingShortCodePayload,
} from "../../../protocol/types.js";
import { MaxminiHostStore } from "./db/host-store.js";
import { generatePairingSecretB64Url } from "./e2e-crypto.js";
import { detectLanIpv4Addresses } from "./lan-discovery.js";
import { formatShortCode, renderAsciiQr } from "./qr-ascii.js";
import { buildPairingDeepLink, normalizeRelayOrigin } from "./relay-agent.js";
import {
  discoverScreenBinary,
  probeWindowsSecdeskReadiness,
  ScreenSupervisor,
} from "./screen-supervisor.js";
import { DecisionModelService } from "./agent/decision-model-service.js";
import { AgentRuntimeConfigService } from "./agent/runtime-config.js";
import { ExtensionRegistry } from "./extensions/extension-registry.js";
import { MagpieBridgeService, type MagpieBindResult } from "./magpie/magpie-bridge.js";
import { SearchPluginRegistry } from "./search/search-registry.js";
import { UtilityModelService } from "./utility-model-service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const AGENT_SETUP_PROMPT_VERSION = "3.0" as const;

export class HostConfigSecretError extends Error {
  readonly code = "PLAINTEXT_SECRET_FORBIDDEN";
  constructor(message: string) {
    super(message);
    this.name = "HostConfigSecretError";
  }
}

export class HostIsolationError extends Error {
  readonly code = "PROTECTED_DATA_DIR_FORBIDDEN";
  constructor(message: string) {
    super(message);
    this.name = "HostIsolationError";
  }
}

export const DEFAULT_HOST_CONFIG: Record<string, unknown> = {
  host: "0.0.0.0",
  port: 18788,
  primaryRelayOrigin: "wss://relay.example.com",
  backupRelayOrigin: null,
  lanDiscovery: true,
  wechatFallbackEnabled: true,
  stewardName: "Sunny",
  releaseTrack: "host-v*",
};

const ALLOWED_CONFIG_KEYS = new Set([
  "host",
  "port",
  "hostName",
  "primaryRelayOrigin",
  "backupRelayOrigin",
  "lanDiscovery",
  "wechatFallbackEnabled",
  "wechatWebhookEnvVar",
  "utility.provider",
  "utility.model",
  "utility.baseUrl",
  "utility.apiKeyEnvVar",
  "utility.thinkingMode",
  "utility.timeoutMs",
  "utility.translationOverride.enabled",
  "utility.translationOverride.provider",
  "utility.translationOverride.model",
  "utility.translationOverride.baseUrl",
  "utility.translationOverride.apiKeyEnvVar",
  "runtime.mode",
  "runtime.provider",
  "runtime.apiFormat",
  "runtime.model",
  "runtime.baseUrl",
  "runtime.apiKeyEnvVar",
  "runtime.allowKeylessLocalBaseUrl",
  "runtime.maxTurns",
  "runtime.timeoutMs",
  "runtime.permissionMode",
  "runtime.effort",
  "decision.enabled",
  "decision.provider",
  "decision.apiFormat",
  "decision.model",
  "decision.baseUrl",
  "decision.apiKeyEnvVar",
  "decision.allowKeylessLocalBaseUrl",
  "decision.timeoutMs",
  "search.enabled",
  "search.defaultPlugin",
  "search.fallbackEnabled",
  "search.timeoutMs",
  "search.maxResults",
  "search.localMcp.enabled",
  "search.localMcp.transport",
  "search.localMcp.command",
  "search.localMcp.args",
  "search.localMcp.url",
  "search.localMcp.toolName",
  "search.localMcp.queryArgName",
  "search.localMcp.timeoutMs",
  "search.localMcp.headersEnvVar",
  "search.searxngBaseUrl",
  "search.localCliCommand",
  "search.tavilyApiKeyEnvVar",
  "search.braveApiKeyEnvVar",
  "search.exaApiKeyEnvVar",
  "extensions.compatibilityReadOnlyEnabled",
  "extensions.includeCompatSkillDirs",
  "extensions.mcpEnabled",
  "extensions.hooksEnabled",
  "extensions.allowReadOnlyPluginHooks",
]);

const FORBIDDEN_SECRET_KEY_REGEX = /(?:api[_-]?key|secret|token|password|credential|private[_-]?key)$/i;
const ENV_VAR_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PLAINTEXT_SECRET_VALUE_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /^Bearer\s+.+/i,
];

export function resolveIsolatedDataDir(explicitDir?: string): string {
  const resolved = path.resolve(explicitDir ?? path.join(os.homedir(), ".maxmini-host"));
  const normalized = resolved.replace(/\\/g, "/").toLowerCase();
  const protectedMinimax = path.resolve(os.homedir(), ".minimax").replace(/\\/g, "/").toLowerCase();
  if (normalized === protectedMinimax || normalized.startsWith(`${protectedMinimax}/`)) {
    throw new HostIsolationError(
      `Refusing to use protected ~/.minimax state directory (${resolved}). Use an isolated directory such as ~/.maxmini-host.`
    );
  }
  return resolved;
}

export function assertSafeConfigWrite(key: string, value: unknown): void {
  const trimmedKey = key.trim();
  if (FORBIDDEN_SECRET_KEY_REGEX.test(trimmedKey) && !trimmedKey.endsWith("EnvVar")) {
    throw new HostConfigSecretError(
      `Refusing to store plaintext secret under '${trimmedKey}'. Pass an environment variable name via an '*EnvVar' key (e.g. utility.apiKeyEnvVar=MAXMINI_UTILITY_API_KEY).`
    );
  }
  if (!ALLOWED_CONFIG_KEYS.has(trimmedKey)) {
    throw new Error(
      `Unsupported config key '${trimmedKey}'. Allowed keys: ${Array.from(ALLOWED_CONFIG_KEYS).join(", ")}`
    );
  }
  if (typeof value === "string") {
    for (const pat of PLAINTEXT_SECRET_VALUE_PATTERNS) {
      if (pat.test(value)) {
        throw new HostConfigSecretError(
          `Refusing to write plaintext credential/secret value to '${trimmedKey}'. Configure an environment variable name instead.`
        );
      }
    }
    if (trimmedKey.endsWith("EnvVar") && value.trim().length > 0 && !ENV_VAR_NAME_REGEX.test(value.trim())) {
      throw new HostConfigSecretError(
        `Key '${trimmedKey}' expects an uppercase environment variable name (e.g. MAXMINI_UTILITY_API_KEY), not a raw API key.`
      );
    }
  }
}

export function getAgentSetupPrompt(): {
  version: string;
  markdown: string;
  promptText: string;
  sourcePath: string | null;
} {
  const candidates = [
    path.resolve(__dirname, "../../../docs/AGENT_SETUP_PROMPT.md"),
    path.resolve(__dirname, "../../../../docs/AGENT_SETUP_PROMPT.md"),
    path.resolve(__dirname, "../../../../../docs/AGENT_SETUP_PROMPT.md"),
    path.resolve(process.cwd(), "docs/AGENT_SETUP_PROMPT.md"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const markdown = fs.readFileSync(candidate, "utf8");
      const match = markdown.match(/```text\r?\n([\s\S]*?)\r?\n```/);
      return {
        version: AGENT_SETUP_PROMPT_VERSION,
        markdown,
        promptText: match?.[1] ? match[1].trim() : markdown.trim(),
        sourcePath: candidate,
      };
    }
  }
  const fallback = "配置 Sunny 宿主机请运行 maxmini setup --non-interactive --json && maxmini doctor --json && maxmini pair --qr --json";
  return {
    version: AGENT_SETUP_PROMPT_VERSION,
    markdown: fallback,
    promptText: fallback,
    sourcePath: null,
  };
}

async function checkPortAvailable(host: string, port: number): Promise<{ available: boolean; detail: string }> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.unref();
    tester.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        resolve({ available: false, detail: `Port ${port} is currently in use on ${host}.` });
      } else {
        resolve({ available: true, detail: `Probe warning (${err.code ?? err.message}); port ${port} not confirmed busy.` });
      }
    });
    tester.once("listening", () => {
      tester.close(() => resolve({ available: true, detail: `Port ${port} is free on ${host}.` }));
    });
    tester.listen(port, host === "0.0.0.0" ? "127.0.0.1" : host);
  });
}

async function checkRelayReachable(wsOrigin: string | null | undefined, skipNetworkProbe?: boolean): Promise<DoctorCheckItem> {
  if (!wsOrigin || wsOrigin.includes("relay.example.com")) {
    return {
      id: "relay",
      label: "Cloud Relay Reachability",
      status: "warn",
      detail: "No custom cloud relay configured yet (LAN Direct + Orbital Pairing works without cloud relay).",
      hint: "Set with: maxmini config set primaryRelayOrigin wss://your-relay.example --json",
    };
  }
  if (skipNetworkProbe) {
    return {
      id: "relay",
      label: "Cloud Relay Reachability",
      status: "ok",
      detail: `Relay configured: ${wsOrigin} (network probe skipped).`,
    };
  }
  try {
    const httpUrl = wsOrigin.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:").replace(/\/$/, "") + "/healthz";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(httpUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (resp.ok) {
      return {
        id: "relay",
        label: "Cloud Relay Reachability",
        status: "ok",
        detail: `Relay ${wsOrigin} responded HTTP ${resp.status}.`,
      };
    }
    return {
      id: "relay",
      label: "Cloud Relay Reachability",
      status: "warn",
      detail: `Relay ${wsOrigin} returned HTTP ${resp.status}.`,
      hint: "Check relay deployment or rely on LAN direct / backup relay.",
    };
  } catch (err) {
    return {
      id: "relay",
      label: "Cloud Relay Reachability",
      status: "warn",
      detail: `Relay ${wsOrigin} unreachable (${err instanceof Error ? err.message : "timeout"}).`,
      hint: "LAN Direct and WeChat parallel fallback remain available.",
    };
  }
}

function getFirewallHint(platform: NodeJS.Platform, port: number): string {
  if (platform === "win32") {
    return `If iPhone cannot reach LAN direct on port ${port}, allow TCP ${port} & UDP 5353 (mDNS) for Private networks in Windows Defender Firewall.`;
  }
  if (platform === "darwin") {
    return `Ensure macOS Application Firewall allows Node to accept incoming connections on TCP ${port}.`;
  }
  return `Ensure firewall (ufw/firewalld) allows LAN TCP ${port} and mDNS UDP 5353.`;
}

export async function runDoctor(options: {
  dataDir?: string;
  workspaceRoot?: string;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
  extensionRegistry?: ExtensionRegistry;
  port?: number;
  primaryRelayOrigin?: string;
  skipRelayProbe?: boolean;
  skipPortProbe?: boolean;
  skipMagpieProbe?: boolean;
  hostStore?: MaxminiHostStore;
  screenBinaryPath?: string;
  screenListenAddr?: string;
  screenAuthToken?: string;
} = {}): Promise<DoctorReport> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const ownsStore = !options.hostStore;
  const hostStore = options.hostStore ?? new MaxminiHostStore(path.join(dataDir, "host-data"));

  try {
    const checks: DoctorCheckItem[] = [];

    const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
    const supported = (major === 22 && minor >= 19) || (major === 24 && minor >= 2) || major === 25 || major === 26;
    checks.push({
      id: "node",
      label: "Node.js Runtime",
      status: supported ? "ok" : "fail",
      detail: `Node.js v${process.versions.node} (>=22.19 <23 || >=24.2 <27)`,
      hint: supported ? undefined : "请使用 Sunny 随包提供的 Node.js 24 运行时。",
    });

    let gitVersion: string | null = null;
    try {
      gitVersion = execFileSync("git", ["--version"], { encoding: "utf8", timeout: 3000 }).trim();
    } catch {
      gitVersion = null;
    }
    checks.push({
      id: "git",
      label: "Git CLI",
      status: gitVersion ? "ok" : "warn",
      detail: gitVersion ?? "git not found on PATH",
      hint: gitVersion ? undefined : "Install Git to enable automatic repository updates and git utility features.",
    });

    checks.push({
      id: "isolation",
      label: "Isolated Data Directory",
      status: "ok",
      detail: `Using isolated directory ${dataDir} (protected ~/.minimax untouched).`,
    });

    const savedPort = Number(hostStore.getHostConfigValue<number>("port") ?? DEFAULT_HOST_CONFIG.port);
    const port = options.port ?? savedPort;
    const bindHost = String(hostStore.getHostConfigValue<string>("host") ?? DEFAULT_HOST_CONFIG.host);
    if (options.skipPortProbe) {
      checks.push({
        id: "port",
        label: "Host Listen Port",
        status: "ok",
        detail: `Configured port ${port} (probe skipped while host is active).`,
      });
    } else {
      const portCheck = await checkPortAvailable(bindHost, port);
      checks.push({
        id: "port",
        label: "Host Listen Port",
        status: portCheck.available ? "ok" : "warn",
        detail: portCheck.detail,
        hint: portCheck.available ? undefined : `Switch port with: maxmini config set port ${port + 10} --json`,
      });
    }

    const relayOrigin =
      options.primaryRelayOrigin ?? (hostStore.getHostConfigValue<string>("primaryRelayOrigin") ?? undefined);
    checks.push(await checkRelayReachable(relayOrigin, options.skipRelayProbe));

    const rtCfgSvc = new AgentRuntimeConfigService({ hostStore });
    const rtView = rtCfgSvc.getConfigView([
      "send_to_user",
      "web_search",
      "web_fetch",
      "read_file",
      "write_file",
      "search_files",
      "run_command",
      "ask_user",
      "manage_space",
      "working_state",
      "delegate_assignment",
      "record_deliverable",
    ]);
    checks.push({
      id: "agent_runtime",
      label: "Sunny Agent Harness Runtime (minimax-code)",
      status: rtView.ready ? "ok" : "warn",
      detail:
        rtView.effectiveMode === "contract"
          ? "Running in lightweight contract-only mode."
          : rtView.ready
            ? `Live Harness ready (${rtView.provider}/${rtView.model}, ${rtView.loadedTools.length} tools loaded, upstream ${rtView.upstreamHarness.tag}).`
            : `Live Harness awaiting credentials (${rtView.provider}/${rtView.model}): ${rtView.missingReason}`,
      hint: rtView.ready
        ? undefined
        : `Set ${rtView.apiKeyEnvVar} in your environment or configure via: maxmini config set runtime.provider openai-compatible --json`,
    });

    const searchReg = new SearchPluginRegistry({ hostStore, dataDir });
    await searchReg.loadDirectoryPlugins();
    const searchView = searchReg.getConfigView();
    checks.push({
      id: "web_search",
      label: "Pluggable WebSearch Plugins (pi-style / Local MCP First)",
      status: searchView.ready ? "ok" : "warn",
      detail: searchView.ready
        ? `WebSearch ready (${searchView.availablePlugins.length} active plugin(s): ${searchView.availablePlugins.join(", ")}; default=${searchView.defaultPlugin}).`
        : `No search plugin currently active (registered: ${searchView.plugins.map((p) => p.id).join(", ")}). Hosted 402 search is bypassed.`,
      hint: searchView.ready
        ? undefined
        : "Option 1 (free): configure local MCP/Magpie via 'maxmini config set search.localMcp.command <cmd>' or 'search.localMcp.url <url>'.",
    });

    const utilSvc = new UtilityModelService({ hostStore });
    const utilCfg = utilSvc.getConfigView();
    checks.push({
      id: "utility_model",
      label: "Utility / Helper Model Env",
      status: utilCfg.apiKeyConfigured ? "ok" : "warn",
      detail: utilCfg.apiKeyConfigured
        ? `Env var ${utilCfg.apiKeyEnvVar} is set (${utilCfg.provider}/${utilCfg.model}, remote mode active).`
        : `Env var ${utilCfg.apiKeyEnvVar} is not set; local deterministic fallback is active.`,
      hint: utilCfg.apiKeyConfigured
        ? undefined
        : `Export ${utilCfg.apiKeyEnvVar} in your shell environment to enable remote utility models.`,
    });

    const wechatEnabled = Boolean(hostStore.getHostConfigValue<boolean>("wechatFallbackEnabled") ?? true);
    const wechatEnvVar = String(hostStore.getHostConfigValue<string>("wechatWebhookEnvVar") ?? "MAXMINI_WECHAT_WEBHOOK");
    const wechatEnvSet = Boolean(process.env[wechatEnvVar]?.trim());
    checks.push({
      id: "wechat_fallback",
      label: "WeChat Parallel Backup Channel",
      status: wechatEnabled ? "ok" : "warn",
      detail: wechatEnabled
        ? `WeChat backup enabled (${wechatEnvSet ? `${wechatEnvVar} configured` : "standby local adapter"}).`
        : "WeChat parallel fallback disabled by config.",
    });

    const screenBin = discoverScreenBinary(options.screenBinaryPath);
    let screenLiveDetail: string | null = null;
    if (options.screenListenAddr) {
      const probeSup = new ScreenSupervisor({
        external: true,
        listenAddr: options.screenListenAddr,
        localAuthToken: options.screenAuthToken,
      });
      const h = await probeSup.probeHealth(1000);
      if (h.ok) {
        screenLiveDetail = `maxmini-screen healthy at ${options.screenListenAddr} (backend=${h.backend ?? "native"}, epoch=${h.epochId ?? 1}).`;
      }
    }
    checks.push({
      id: "screen_sidecar",
      label: "Remote Desktop Service (maxmini-screen)",
      status: screenLiveDetail || screenBin ? "ok" : "warn",
      detail:
        screenLiveDetail ??
        (screenBin
          ? `Found maxmini-screen binary at ${screenBin}.`
          : "maxmini-screen Go binary not built/found on PATH; /ws/screen runs in contract standby."),
      hint:
        screenLiveDetail || screenBin
          ? undefined
          : "Build with: (cd services/maxmini-screen && go build -o maxmini-screen.exe ./cmd/maxmini-screen) or set MAXMINI_SCREEN_BIN.",
    });

    const secdeskStatus = await probeWindowsSecdeskReadiness();
    checks.push({
      id: "secdesk_service",
      label: "Windows Secure Desktop (secdesk) Readiness",
      status: !secdeskStatus.supported || secdeskStatus.running ? "ok" : "warn",
      detail: secdeskStatus.detail,
      hint:
        secdeskStatus.supported && !secdeskStatus.running
          ? "Optional for Lock/UAC remote control: run elevated 'maxmini-screen service install' (strict SDDL SY+BA)."
          : undefined,
    });

    const ownsExt = !options.extensionRegistry;
    const extReg =
      options.extensionRegistry ??
      new ExtensionRegistry({
        hostStore,
        dataDir,
        workspaceRoot: options.workspaceRoot ?? process.cwd(),
        minimaxHomeDir: options.minimaxHomeDir,
        compatSkillDirs: options.compatSkillDirs,
      });
    try {
      const extStats = extReg.getHealthSummary();
      checks.push({
        id: "extensions_compat",
        label: "MiniMax Code Plugin V1 & SKILL.md Engine",
        status: extStats.diagnosticsErrorCount > 0 ? "warn" : "ok",
        detail: `compatReadOnly=${extStats.compatibilityReadOnlyEnabled}, plugins=${extStats.pluginsEnabled}/${extStats.pluginsTotal}, skills=${extStats.skillsEnabled}/${extStats.skillsTotal}, subagents=${extStats.subagentsCount}, hooks=${extStats.hooksCount}, errors=${extStats.diagnosticsErrorCount} (writes strictly isolated in ${dataDir}).`,
        hint:
          extStats.diagnosticsErrorCount > 0
            ? "Run 'maxmini plugins list --json' or GET /api/v1/extensions to inspect scan diagnostics."
            : undefined,
      });
    } finally {
      if (ownsExt) extReg.dispose();
    }

    if (!options.skipMagpieProbe) {
      const magpieBridge = new MagpieBridgeService({ allowDefaultPortProbe: !options.skipRelayProbe });
      const magpieStatus = await magpieBridge.probe();
      checks.push({
        id: "magpie_bridge",
        label: "Local Magpie Read-Only Bridge",
        status: magpieStatus.online ? "ok" : "warn",
        detail: magpieStatus.online
          ? `Magpie v${magpieStatus.version ?? "local"} online at ${magpieStatus.endpoint} (${magpieStatus.modelCount} models, primary=${magpieStatus.routedPrimaryModel ?? "none"}, utility=${magpieStatus.routedUtilityModel ?? "none"}, mcp=${magpieStatus.mcpSearchReady}).`
          : `Local Magpie gateway not detected/online (${magpieStatus.error ?? "standby"}). BYOK env-var routing remains available.`,
        hint: magpieStatus.online
          ? undefined
          : "Start local Magpie or run 'maxmini config auto --json' after Magpie is online.",
      });
    }

    const lanIps = detectLanIpv4Addresses();
    checks.push({
      id: "firewall",
      label: "LAN Discovery & Firewall",
      status: "ok",
      detail:
        lanIps.length > 0
          ? `Detected LAN IPv4: ${lanIps.join(", ")} (mDNS _maxmini._tcp).`
          : "No non-loopback IPv4 interface detected; localhost/relay modes remain available.",
      hint: getFirewallHint(process.platform, port),
    });

    const hasFail = checks.some((c) => c.status === "fail");
    return {
      ok: !hasFail,
      hostVersion: MAXMINI_HOST_VERSION,
      protocolVersion: MAXMINI_PROTOCOL_VERSION,
      platform: process.platform,
      nodeVersion: process.versions.node,
      dataDir,
      checks,
      checkedAtMs: Date.now(),
    };
  } finally {
    if (ownsStore) hostStore.close();
  }
}

export interface SetupCommandResult {
  ok: boolean;
  idempotentReused: boolean;
  dataDir: string;
  deviceId: string;
  hostName: string;
  host: string;
  port: number;
  protocolVersion: number;
  minClientProtocolVersion: number;
  hostVersion: string;
  config: Record<string, unknown>;
  doctor: DoctorReport;
}

export async function runSetup(options: {
  dataDir?: string;
  host?: string;
  port?: number;
  hostName?: string;
  primaryRelayOrigin?: string;
  backupRelayOrigin?: string;
  rotateSecret?: boolean;
  skipMagpieProbe?: boolean;
  minimaxHomeDir?: string;
  workspaceRoot?: string;
  compatSkillDirs?: string[];
  skipRelayProbe?: boolean;
  skipPortProbe?: boolean;
} = {}): Promise<SetupCommandResult> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  fs.mkdirSync(path.join(dataDir, "host-data"), { recursive: true });
  fs.mkdirSync(path.join(dataDir, "bunny-data"), { recursive: true });

  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    for (const [k, v] of Object.entries(DEFAULT_HOST_CONFIG)) {
      if (hostStore.getHostConfigValue(k) === null) {
        hostStore.setHostConfigValue(k, v);
      }
    }
    if (options.host) hostStore.setHostConfigValue("host", options.host);
    if (options.port !== undefined && Number.isFinite(options.port)) {
      hostStore.setHostConfigValue("port", options.port);
    }
    if (options.hostName) hostStore.setHostConfigValue("hostName", options.hostName);
    if (options.primaryRelayOrigin) hostStore.setHostConfigValue("primaryRelayOrigin", options.primaryRelayOrigin);
    if (options.backupRelayOrigin) hostStore.setHostConfigValue("backupRelayOrigin", options.backupRelayOrigin);

    const hostName = String(hostStore.getHostConfigValue<string>("hostName") ?? os.hostname());
    hostStore.setHostConfigValue("hostName", hostName);

    const existingDevices = hostStore.listPairedDevices();
    const firstExisting = existingDevices[0];
    let idempotentReused = false;
    let deviceId: string;
    if (firstExisting && !options.rotateSecret) {
      idempotentReused = true;
      deviceId = firstExisting.deviceId;
      hostStore.upsertPairedDevice({
        ...firstExisting,
        label: hostName,
        lastSeenAtMs: Date.now(),
      });
    } else {
      deviceId = existingDevices[0]?.deviceId ?? `host-${crypto.randomUUID().slice(0, 8)}`;
      const secret = generatePairingSecretB64Url();
      const now = Date.now();
      hostStore.upsertPairedDevice({
        deviceId,
        label: hostName,
        pairingSecretB64Url: secret,
        createdAtMs: now,
        lastSeenAtMs: now,
      });
    }

    const config = hostStore.getAllHostConfig();
    const port = Number(config.port ?? DEFAULT_HOST_CONFIG.port);
    const host = String(config.host ?? DEFAULT_HOST_CONFIG.host);

    const doctor = await runDoctor({
      dataDir,
      port,
      hostStore,
      workspaceRoot: options.workspaceRoot,
      minimaxHomeDir: options.minimaxHomeDir,
      compatSkillDirs: options.compatSkillDirs,
      skipMagpieProbe: options.skipMagpieProbe,
      skipRelayProbe: options.skipRelayProbe ?? true,
      skipPortProbe: options.skipPortProbe,
    });

    return {
      ok: doctor.ok,
      idempotentReused,
      dataDir,
      deviceId,
      hostName,
      host,
      port,
      protocolVersion: MAXMINI_PROTOCOL_VERSION,
      minClientProtocolVersion: MAXMINI_MIN_CLIENT_PROTOCOL_VERSION,
      hostVersion: MAXMINI_HOST_VERSION,
      config,
      doctor,
    };
  } finally {
    hostStore.close();
  }
}

export function runConfigGet(options: { dataDir?: string; key?: string } = {}): {
  ok: boolean;
  dataDir: string;
  key?: string;
  value?: unknown;
  config?: Record<string, unknown>;
} {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    const utilSvc = new UtilityModelService({ hostStore });
    const rtSvc = new AgentRuntimeConfigService({ hostStore });
    const searchReg = new SearchPluginRegistry({ hostStore, dataDir });
    const extReg = new ExtensionRegistry({ hostStore, dataDir, workspaceRoot: process.cwd() });
    try {
      const merged: Record<string, unknown> = {
        ...DEFAULT_HOST_CONFIG,
        ...hostStore.getAllHostConfig(),
        runtime: rtSvc.getConfigView(),
        decision: new DecisionModelService({ hostStore }).getConfig(),
        search: searchReg.getConfigView(),
        extensions: extReg.getConfig(),
        utility: utilSvc.getConfigView(),
      };
      if (options.key) {
        for (const prefix of ["utility.", "runtime.", "decision.", "search.", "extensions."] as const) {
          if (options.key.startsWith(prefix)) {
            const rootKey = prefix.slice(0, -1);
            const parts = options.key.slice(prefix.length).split(".");
            let cur: unknown = merged[rootKey];
            for (const p of parts) {
              cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[p] : undefined;
            }
            return { ok: true, dataDir, key: options.key, value: cur ?? null };
          }
        }
        return { ok: true, dataDir, key: options.key, value: merged[options.key] ?? null };
      }
      return { ok: true, dataDir, config: merged };
    } finally {
      extReg.dispose();
    }
  } finally {
    hostStore.close();
  }
}

const INTEGER_CONFIG_KEYS = new Set([
  "port",
  "utility.timeoutMs",
  "runtime.maxTurns",
  "runtime.timeoutMs",
  "decision.timeoutMs",
  "search.timeoutMs",
  "search.maxResults",
  "search.localMcp.timeoutMs",
]);

const BOOLEAN_CONFIG_KEYS = new Set([
  "lanDiscovery",
  "wechatFallbackEnabled",
  "utility.translationOverride.enabled",
  "runtime.allowKeylessLocalBaseUrl",
  "decision.enabled",
  "decision.allowKeylessLocalBaseUrl",
  "search.enabled",
  "search.fallbackEnabled",
  "search.localMcp.enabled",
  "extensions.compatibilityReadOnlyEnabled",
  "extensions.includeCompatSkillDirs",
  "extensions.mcpEnabled",
  "extensions.hooksEnabled",
  "extensions.allowReadOnlyPluginHooks",
]);

function parseTypedConfigValue(key: string, raw: string): unknown {
  const trimmed = raw.trim();
  if (INTEGER_CONFIG_KEYS.has(key)) {
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(`Key '${key}' requires a positive integer.`);
    }
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num) || num <= 0) {
      throw new Error(`Key '${key}' requires a positive integer.`);
    }
    return num;
  }
  if (BOOLEAN_CONFIG_KEYS.has(key)) {
    const lower = trimmed.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    throw new Error(`Key '${key}' requires true or false.`);
  }
  if (trimmed === "null") return null;
  return raw;
}

export function runConfigSet(options: { dataDir?: string; key: string; rawValue: string }): {
  ok: boolean;
  dataDir: string;
  key: string;
  value: unknown;
} {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const typedVal = parseTypedConfigValue(options.key, options.rawValue);
  assertSafeConfigWrite(options.key, typedVal);

  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    if (options.key.startsWith("utility.")) {
      const utilSvc = new UtilityModelService({ hostStore });
      const sub = options.key.slice("utility.".length);
      if (sub.startsWith("translationOverride.")) {
        const ovKey = sub.slice("translationOverride.".length);
        utilSvc.updateConfig({ translationOverride: { [ovKey]: typedVal } });
      } else {
        utilSvc.updateConfig({ [sub]: typedVal });
      }
    } else if (options.key.startsWith("runtime.")) {
      const rtSvc = new AgentRuntimeConfigService({ hostStore });
      const sub = options.key.slice("runtime.".length);
      rtSvc.updateConfig({ [sub]: typedVal });
    } else if (options.key.startsWith("decision.")) {
      const decSvc = new DecisionModelService({ hostStore });
      const sub = options.key.slice("decision.".length);
      decSvc.updateConfig({ [sub]: typedVal });
    } else if (options.key.startsWith("search.")) {
      const searchReg = new SearchPluginRegistry({ hostStore, dataDir });
      const sub = options.key.slice("search.".length);
      if (sub.startsWith("localMcp.")) {
        const mcpKey = sub.slice("localMcp.".length);
        const val =
          mcpKey === "args" && typeof typedVal === "string"
            ? typedVal.split(",").map((s) => s.trim()).filter(Boolean)
            : typedVal;
        searchReg.updateConfig({ localMcp: { [mcpKey]: val } });
      } else {
        searchReg.updateConfig({ [sub]: typedVal });
      }
    } else if (options.key.startsWith("extensions.")) {
      const extReg = new ExtensionRegistry({ hostStore, dataDir, workspaceRoot: process.cwd() });
      try {
        const sub = options.key.slice("extensions.".length) as
          | "compatibilityReadOnlyEnabled"
          | "includeCompatSkillDirs"
          | "mcpEnabled"
          | "hooksEnabled"
          | "allowReadOnlyPluginHooks";
        extReg.updateConfig({ [sub]: Boolean(typedVal) });
      } finally {
        extReg.dispose();
      }
    } else {
      hostStore.setHostConfigValue(options.key, typedVal);
    }
    return { ok: true, dataDir, key: options.key, value: typedVal };
  } finally {
    hostStore.close();
  }
}

export function runPluginsList(options: {
  dataDir?: string;
  workspaceRoot?: string;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
} = {}) {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const extReg = new ExtensionRegistry({
    hostStore,
    dataDir,
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    minimaxHomeDir: options.minimaxHomeDir,
    compatSkillDirs: options.compatSkillDirs,
  });
  try {
    const snap = extReg.getSnapshot();
    return { ok: true, dataDir, ...snap };
  } finally {
    extReg.dispose();
    hostStore.close();
  }
}

export function runPluginToggle(options: {
  dataDir?: string;
  workspaceRoot?: string;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
  pluginId: string;
  enabled: boolean;
}) {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const extReg = new ExtensionRegistry({
    hostStore,
    dataDir,
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    minimaxHomeDir: options.minimaxHomeDir,
    compatSkillDirs: options.compatSkillDirs,
  });
  try {
    const snap = extReg.setPluginEnabled(options.pluginId, options.enabled);
    return { ok: true, dataDir, pluginId: options.pluginId, enabled: options.enabled, stats: snap.stats };
  } finally {
    extReg.dispose();
    hostStore.close();
  }
}

export async function runPluginsReload(options: {
  dataDir?: string;
  workspaceRoot?: string;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
  discoverMcp?: boolean;
} = {}) {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const extReg = new ExtensionRegistry({
    hostStore,
    dataDir,
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    minimaxHomeDir: options.minimaxHomeDir,
    compatSkillDirs: options.compatSkillDirs,
  });
  try {
    const snap = await extReg.reload({ discoverMcp: options.discoverMcp ?? false });
    return { ok: true, dataDir, ...snap };
  } finally {
    extReg.dispose();
    hostStore.close();
  }
}

export function runSkillsList(options: {
  dataDir?: string;
  workspaceRoot?: string;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
} = {}) {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const extReg = new ExtensionRegistry({
    hostStore,
    dataDir,
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    minimaxHomeDir: options.minimaxHomeDir,
    compatSkillDirs: options.compatSkillDirs,
  });
  try {
    const snap = extReg.getSnapshot();
    return { ok: true, dataDir, skills: snap.skills, diagnostics: snap.diagnostics, stats: snap.stats, sources: snap.sources };
  } finally {
    extReg.dispose();
    hostStore.close();
  }
}

export function runSkillToggle(options: {
  dataDir?: string;
  workspaceRoot?: string;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
  skillId: string;
  enabled: boolean;
}) {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const extReg = new ExtensionRegistry({
    hostStore,
    dataDir,
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    minimaxHomeDir: options.minimaxHomeDir,
    compatSkillDirs: options.compatSkillDirs,
  });
  try {
    const snap = extReg.setSkillEnabled(options.skillId, options.enabled);
    return { ok: true, dataDir, skillId: options.skillId, enabled: options.enabled, stats: snap.stats };
  } finally {
    extReg.dispose();
    hostStore.close();
  }
}

export function generateSixDigitShortCode(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

export function mintPairingBundle(
  hostStore: MaxminiHostStore,
  opts: {
    primaryRelayOrigin?: string;
    backupRelayOrigin?: string | null;
    lanAddress?: string | null;
    ttlSeconds?: number;
    hostName?: string;
  } = {}
): PairingShortCodePayload & { pairingSecretB64Url: string; asciiQr: string } {
  let device = hostStore.listPairedDevices()[0];
  const hostName = opts.hostName ?? String(hostStore.getHostConfigValue<string>("hostName") ?? os.hostname());
  if (!device) {
    const now = Date.now();
    device = {
      deviceId: `host-${crypto.randomUUID().slice(0, 8)}`,
      label: hostName,
      pairingSecretB64Url: generatePairingSecretB64Url(),
      createdAtMs: now,
      lastSeenAtMs: now,
    };
    hostStore.upsertPairedDevice(device);
  }

  const primaryRelayOrigin = normalizeRelayOrigin(
    opts.primaryRelayOrigin ??
      String(hostStore.getHostConfigValue<string>("primaryRelayOrigin") ?? DEFAULT_HOST_CONFIG.primaryRelayOrigin)
  );
  const backupRelayOrigin =
    opts.backupRelayOrigin !== undefined
      ? opts.backupRelayOrigin
      : (hostStore.getHostConfigValue<string | null>("backupRelayOrigin") ?? null);
  const port = Number(hostStore.getHostConfigValue<number>("port") ?? DEFAULT_HOST_CONFIG.port);
  const detectedIp = detectLanIpv4Addresses()[0] ?? "127.0.0.1";
  const lanAddress = opts.lanAddress ?? `${detectedIp}:${port}`;

  const ttlSeconds = Math.max(60, Math.min(3600, opts.ttlSeconds ?? 600));
  const now = Date.now();
  const expiresAtMs = now + ttlSeconds * 1000;
  const code = generateSixDigitShortCode();
  const formattedCode = formatShortCode(code);

  const pairingUri = buildPairingDeepLink({
    primaryRelayOrigin,
    backupRelayOrigin: backupRelayOrigin ?? undefined,
    hostDeviceId: device.deviceId,
    pairingSecretB64Url: device.pairingSecretB64Url,
    lanAddress: lanAddress ?? undefined,
    shortCode: code,
  });

  hostStore.savePairingCode({
    code,
    deviceId: device.deviceId,
    hostName,
    pairingUri,
    pairingSecretB64Url: device.pairingSecretB64Url,
    primaryRelay: primaryRelayOrigin,
    backupRelay: backupRelayOrigin,
    lanAddress,
    expiresAtMs,
    createdAtMs: now,
  });

  const asciiQr = renderAsciiQr(pairingUri);
  return {
    code,
    formattedCode,
    deviceId: device.deviceId,
    hostName,
    pairingUri,
    primaryRelayOrigin,
    backupRelayOrigin,
    lanAddress,
    expiresAtMs,
    ttlSeconds,
    pairingSecretB64Url: device.pairingSecretB64Url,
    asciiQr,
  };
}

export async function runPair(options: {
  dataDir?: string;
  qr?: boolean;
  ttlSeconds?: number;
  primaryRelayOrigin?: string;
  backupRelayOrigin?: string;
  lanAddress?: string;
} = {}): Promise<{
  ok: boolean;
  dataDir: string;
  deviceId: string;
  hostName: string;
  pairingUri: string;
  shortCode: string;
  formattedShortCode: string;
  expiresAtMs: number;
  ttlSeconds: number;
  lanAddress: string | null;
  primaryRelayOrigin: string;
  backupRelayOrigin: string | null;
  asciiQr?: string;
}> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  fs.mkdirSync(path.join(dataDir, "host-data"), { recursive: true });
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    const bundle = mintPairingBundle(hostStore, {
      primaryRelayOrigin: options.primaryRelayOrigin,
      backupRelayOrigin: options.backupRelayOrigin,
      lanAddress: options.lanAddress,
      ttlSeconds: options.ttlSeconds,
    });
    return {
      ok: true,
      dataDir,
      deviceId: bundle.deviceId,
      hostName: bundle.hostName,
      pairingUri: bundle.pairingUri,
      shortCode: bundle.code,
      formattedShortCode: bundle.formattedCode,
      expiresAtMs: bundle.expiresAtMs,
      ttlSeconds: bundle.ttlSeconds,
      lanAddress: bundle.lanAddress ?? null,
      primaryRelayOrigin: bundle.primaryRelayOrigin,
      backupRelayOrigin: bundle.backupRelayOrigin ?? null,
      ...(options.qr ? { asciiQr: bundle.asciiQr } : {}),
    };
  } finally {
    hostStore.close();
  }
}

export function runDevicesList(options: { dataDir?: string } = {}): {
  ok: boolean;
  dataDir: string;
  devices: Array<{
    clientDeviceId: string;
    clientName: string;
    createdAtMs: number;
    lastSeenAtMs: number;
    revokedAtMs: number | null;
    status: "active" | "revoked";
  }>;
  activeCount: number;
  revokedCount: number;
} {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  fs.mkdirSync(path.join(dataDir, "host-data"), { recursive: true });
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    const devices = hostStore.listClientPairedDevices().map((row) => ({
      clientDeviceId: row.clientDeviceId,
      clientName: row.clientName,
      createdAtMs: row.createdAtMs,
      lastSeenAtMs: row.lastSeenAtMs,
      revokedAtMs: row.revokedAtMs,
      status: (row.revokedAtMs === null ? "active" : "revoked") as "active" | "revoked",
    }));
    const activeCount = devices.filter((d) => d.status === "active").length;
    return {
      ok: true,
      dataDir,
      devices,
      activeCount,
      revokedCount: devices.length - activeCount,
    };
  } finally {
    hostStore.close();
  }
}

export function runDeviceRevoke(options: { dataDir?: string; clientDeviceId: string }): {
  ok: boolean;
  dataDir: string;
  clientDeviceId: string;
  revokedAtMs: number | null;
  error?: string;
} {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  fs.mkdirSync(path.join(dataDir, "host-data"), { recursive: true });
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    const revoked = hostStore.revokeClientPairedDevice(options.clientDeviceId);
    if (!revoked) {
      return {
        ok: false,
        dataDir,
        clientDeviceId: options.clientDeviceId,
        revokedAtMs: null,
        error: "device_not_found",
      };
    }
    return {
      ok: true,
      dataDir,
      clientDeviceId: revoked.clientDeviceId,
      revokedAtMs: revoked.revokedAtMs,
    };
  } finally {
    hostStore.close();
  }
}

export async function runMagpieProbe(options: {
  configDir?: string;
  endpointOverride?: string;
  fetchImpl?: typeof fetch;
} = {}) {
  const bridge = new MagpieBridgeService({
    configDir: options.configDir,
    endpointOverride: options.endpointOverride,
    fetchImpl: options.fetchImpl,
  });
  const status = await bridge.probe();
  const quotaPools = bridge.readQuotaPools();
  return {
    ok: status.online,
    status,
    quotaPools,
  };
}

export async function runMagpieBindAuto(options: {
  dataDir?: string;
  configDir?: string;
  endpointOverride?: string;
  fetchImpl?: typeof fetch;
  force?: boolean;
} = {}): Promise<{ ok: boolean; dataDir: string; result: MagpieBindResult }> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  fs.mkdirSync(path.join(dataDir, "host-data"), { recursive: true });
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  try {
    const bridge = new MagpieBridgeService({
      configDir: options.configDir,
      endpointOverride: options.endpointOverride,
      fetchImpl: options.fetchImpl,
    });
    const runtimeConfigService = new AgentRuntimeConfigService({ hostStore });
    const utilityService = new UtilityModelService({ hostStore });
    const decisionService = new DecisionModelService({ hostStore });
    const searchRegistry = new SearchPluginRegistry({ hostStore, dataDir });
    const result = await bridge.probeAndBind({
      runtimeConfigService,
      utilityService,
      decisionService,
      searchRegistry,
      force: options.force,
    });
    return {
      ok: result.status.online,
      dataDir,
      result,
    };
  } finally {
    hostStore.close();
  }
}

export async function runConfigAuto(options: {
  dataDir?: string;
  configDir?: string;
  endpointOverride?: string;
  fetchImpl?: typeof fetch;
  force?: boolean;
  skipRelayProbe?: boolean;
  skipPortProbe?: boolean;
} = {}) {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const setup = await runSetup({
    dataDir,
    skipRelayProbe: options.skipRelayProbe ?? true,
    skipPortProbe: options.skipPortProbe ?? true,
  });
  const magpieBind = await runMagpieBindAuto({
    dataDir,
    configDir: options.configDir,
    endpointOverride: options.endpointOverride,
    fetchImpl: options.fetchImpl,
    force: options.force,
  });
  const doctor = await runDoctor({
    dataDir,
    port: setup.port,
    skipRelayProbe: options.skipRelayProbe ?? true,
    skipPortProbe: options.skipPortProbe ?? true,
  });
  const currentConfig = runConfigGet({ dataDir });
  return {
    ok: doctor.ok,
    dataDir,
    deviceId: setup.deviceId,
    hostName: setup.hostName,
    magpie: magpieBind.result,
    config: currentConfig.config,
    doctor,
  };
}
