/**
 * Native MiniMax Code Plugin V1 & SKILL.md Multi-Source Registry.
 *
 * Discovery precedence (highest wins on exact ID collision):
 *   1. Project workspace:   <workspaceRoot>/.minimax/{plugins,skills}
 *   2. Maxmini isolated:    <dataDir>/{plugins,skills}
 *   3. MiniMax read-only:   ~/.minimax/{plugins,skills} (+ optional ~/.agents/skills, ~/.claude/skills)
 *
 * Strict Isolation Redline:
 *   - Read-only sources (~/.minimax, ~/.agents, ~/.claude, project .minimax) are NEVER written to.
 *   - All enable/disable overrides and settings persist exclusively in MaxminiHostStore (<dataDir>).
 *   - Plugin writable PLUGIN_DATA lives exclusively under <dataDir>/plugin-data/<pluginName>/.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ExtensionDiagnostic,
  ExtensionsConfig,
  ExtensionsHealthSummary,
  ExtensionsSnapshot,
  ExtensionSourceKind,
  ExtensionSourceSummary,
  PluginHookEventName,
  PluginHookSummary,
  PluginMcpServerSummary,
  PluginSubagentSummary,
  PluginSummary,
  SkillDetail,
  SkillSummary,
} from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { AgentTool } from "../vendor-upstream/minimax-code/index.js";
import {
  extractStringArray,
  extractStringRecord,
  parseFrontmatterDocument,
} from "./frontmatter.js";
import {
  assertPathOutsideProtectedMinimax,
  expandPluginPlaceholders,
  MAX_TEXT_DOC_BYTES,
  PLUGIN_V1_AGENT_REL_REGEX,
  PLUGIN_V1_NAME_REGEX,
  PLUGIN_V1_SKILL_REL_REGEX,
  resolveContainedFile,
  safeReadTextFile,
  validatePackageTreeBounds,
} from "./path-safety.js";
import {
  compileSafeHookMatcher,
  MAX_HOOK_HANDLERS_PER_PLUGIN,
  PluginHookRunner,
  SUPPORTED_HOOK_EVENTS,
  type AggregatedHookOutcome,
  type HookExecutionPayload,
  type LoadedPluginHookHandler,
} from "./plugin-hook-runner.js";
import { PluginMcpManager, type LoadedPluginMcpServerDef } from "./plugin-mcp-manager.js";

const HOST_CONFIG_KEY = "extensions.config";
const KNOWN_MANIFEST_FIELDS = new Set([
  "$schema",
  "schemaVersion",
  "name",
  "displayName",
  "version",
  "description",
  "author",
  "icon",
  "darkIcon",
  "category",
  "exampleQueries",
  "apps",
  "mcpServers",
  "skills",
  "agents",
  "hooks",
  "appearance",
]);

export class ExtensionNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = "EXTENSION_NOT_FOUND";
  constructor(message: string) {
    super(message);
    this.name = "ExtensionNotFoundError";
  }
}

export class ExtensionValidationError extends Error {
  readonly statusCode = 400;
  readonly code = "EXTENSION_VALIDATION_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "ExtensionValidationError";
  }
}

export interface LoadedSkillRecord {
  summary: SkillSummary;
  body: string;
  referenceFiles: string[];
  pluginRoot?: string;
  pluginDataDir?: string;
}

export interface LoadedPluginSubagent {
  summary: PluginSubagentSummary;
  promptBody: string;
  pluginRoot: string;
  pluginDataDir: string;
  contextWindow?: number;
  maxOutputTokens?: number;
}

interface LoadedPluginRecord {
  summary: PluginSummary;
  pluginDataDir: string;
  skills: LoadedSkillRecord[];
  mcpServers: LoadedPluginMcpServerDef[];
  subagents: LoadedPluginSubagent[];
  hooks: LoadedPluginHookHandler[];
}

export interface ExtensionRegistryOptions {
  mcpOAuthTokenProvider?: (serverId: string, forceRefresh: boolean) => Promise<string | null>;
  hostStore?: MaxminiHostStore;
  dataDir: string;
  workspaceRoot: string;
  /** Override ~/.minimax path (strictly read-only; useful for tests). */
  minimaxHomeDir?: string;
  /** Override additional read-only compat skill directories (defaults to ~/.agents/skills & ~/.claude/skills when minimaxHomeDir is not overridden). */
  compatSkillDirs?: string[];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

type StoredExtensionsConfig = ExtensionsConfig & { mcpOverrides: Record<string, boolean> };
type ExtensionSwitches = Pick<ExtensionsConfig, "compatibilityReadOnlyEnabled" | "includeCompatSkillDirs" | "mcpEnabled" | "hooksEnabled" | "allowReadOnlyPluginHooks">;

export function createDefaultExtensionsConfig(): StoredExtensionsConfig {
  return {
    compatibilityReadOnlyEnabled: true,
    includeCompatSkillDirs: true,
    mcpEnabled: true,
    hooksEnabled: true,
    allowReadOnlyPluginHooks: false,
    pluginOverrides: {},
    skillOverrides: {},
    mcpOverrides: {},
    updatedAtMs: Date.now(),
  };
}

function listSkillReferenceFiles(baseDir: string, maxFiles = 64): string[] {
  const out: string[] = [];
  const scanDirs = ["references", "scripts", "assets"];
  const walk = (dir: string, relPrefix: string, depth: number) => {
    if (depth > 4 || out.length >= maxFiles || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const rel = `${relPrefix}/${entry.name}`;
      if (st.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (st.isFile()) {
        out.push(rel);
      }
    }
  };
  for (const sub of scanDirs) {
    walk(path.join(baseDir, sub), sub, 0);
  }
  return out;
}

function parseSkillFile(
  filePath: string,
  baseDir: string,
  expectedName: string,
  source: ExtensionSourceKind,
  sourceLabel: string,
  readOnly: boolean,
  pluginCtx?: { pluginName: string; pluginRoot: string; pluginDataDir: string; projectDir: string; env?: Record<string, string | undefined> }
): { skill?: LoadedSkillRecord; diagnostics: ExtensionDiagnostic[] } {
  const diagnostics: ExtensionDiagnostic[] = [];
  let raw: string;
  try {
    raw = safeReadTextFile(filePath, MAX_TEXT_DOC_BYTES);
  } catch (err) {
    diagnostics.push({
      severity: "error",
      code: "SKILL_READ_FAILED",
      message: err instanceof Error ? err.message : String(err),
      source,
      path: filePath,
      targetId: pluginCtx ? `${pluginCtx.pluginName}:${expectedName}` : expectedName,
    });
    return { diagnostics };
  }

  let parsed;
  try {
    parsed = parseFrontmatterDocument(raw);
  } catch (err) {
    diagnostics.push({
      severity: "error",
      code: "SKILL_FRONTMATTER_INVALID",
      message: `Failed to parse SKILL.md frontmatter: ${err instanceof Error ? err.message : String(err)}`,
      source,
      path: filePath,
      targetId: pluginCtx ? `${pluginCtx.pluginName}:${expectedName}` : expectedName,
    });
    return { diagnostics };
  }

  if (!parsed.hasFrontmatter) {
    diagnostics.push({
      severity: "error",
      code: "SKILL_FRONTMATTER_MISSING",
      message: "SKILL.md is missing YAML frontmatter (--- ... ---).",
      source,
      path: filePath,
      targetId: pluginCtx ? `${pluginCtx.pluginName}:${expectedName}` : expectedName,
    });
    return { diagnostics };
  }

  const rawName = typeof parsed.data.name === "string" ? parsed.data.name.trim() : "";
  const rawDesc = typeof parsed.data.description === "string" ? parsed.data.description.trim() : "";
  const descriptions = extractStringRecord(parsed.data.descriptions);
  const displayNames = extractStringRecord(parsed.data.displayNames);
  const effectiveDesc = rawDesc || (descriptions ? Object.values(descriptions)[0] ?? "" : "");

  if (!effectiveDesc) {
    diagnostics.push({
      severity: "error",
      code: "SKILL_DESCRIPTION_MISSING",
      message: "SKILL.md frontmatter requires a non-empty 'description'.",
      source,
      path: filePath,
      targetId: pluginCtx ? `${pluginCtx.pluginName}:${expectedName}` : expectedName,
    });
    return { diagnostics };
  }

  const skillName = rawName || expectedName;
  if (pluginCtx && rawName && rawName !== expectedName) {
    diagnostics.push({
      severity: "warn",
      code: "SKILL_NAME_MISMATCH",
      message: `Plugin skill frontmatter name '${rawName}' differs from directory '${expectedName}'; using directory name.`,
      source,
      path: filePath,
      targetId: `${pluginCtx.pluginName}:${expectedName}`,
    });
  }

  const finalName = pluginCtx ? expectedName : skillName;
  const id = pluginCtx ? `${pluginCtx.pluginName}:${finalName}` : finalName;
  const refFiles = listSkillReferenceFiles(baseDir);
  const expandedBody = pluginCtx
    ? expandPluginPlaceholders(parsed.body, {
        pluginRoot: pluginCtx.pluginRoot,
        pluginData: pluginCtx.pluginDataDir,
        projectDir: pluginCtx.projectDir,
        env: pluginCtx.env,
      })
    : parsed.body;

  return {
    skill: {
      summary: {
        id,
        name: finalName,
        pluginName: pluginCtx?.pluginName,
        description: effectiveDesc,
        descriptions,
        displayNames,
        source,
        sourceLabel,
        readOnly,
        enabled: true,
        effectiveEnabled: true,
        filePath,
        baseDir,
        referenceCount: refFiles.length,
      },
      body: expandedBody,
      referenceFiles: refFiles,
      pluginRoot: pluginCtx?.pluginRoot,
      pluginDataDir: pluginCtx?.pluginDataDir,
    },
    diagnostics,
  };
}

export class ExtensionRegistry {
  private readonly policyListeners = new Set<() => void>();
  onPolicyChange(listener: () => void): () => void {
    this.policyListeners.add(listener);
    return () => { this.policyListeners.delete(listener); };
  }
  private readonly hostStore?: MaxminiHostStore;
  private readonly dataDir: string;
  private readonly workspaceRoot: string;
  private readonly minimaxHomeDir: string;
  private readonly compatSkillDirs: string[];
  private readonly env?: Record<string, string | undefined>;
  private readonly mcpManager: PluginMcpManager;
  private readonly hookRunner: PluginHookRunner;

  private config: StoredExtensionsConfig;
  private disposed = false;
  private plugins = new Map<string, LoadedPluginRecord>();
  private skills = new Map<string, LoadedSkillRecord>();
  private subagents = new Map<string, LoadedPluginSubagent>();
  private hooks: LoadedPluginHookHandler[] = [];
  private diagnostics: ExtensionDiagnostic[] = [];
  private sources: ExtensionSourceSummary[] = [];
  private loadedAtMs = 0;

  constructor(options: ExtensionRegistryOptions) {
    this.hostStore = options.hostStore;
    this.dataDir = path.resolve(options.dataDir);
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    const customMinimaxHome = Boolean(options.minimaxHomeDir);
    this.minimaxHomeDir = path.resolve(options.minimaxHomeDir ?? path.join(os.homedir(), ".minimax"));
    this.compatSkillDirs = (options.compatSkillDirs ?? (customMinimaxHome ? [] : [
      path.join(os.homedir(), ".agents", "skills"),
      path.join(os.homedir(), ".claude", "skills"),
    ])).map((d) => path.resolve(d));
    this.env = options.env;
    this.mcpManager = new PluginMcpManager({
      workspaceRoot: this.workspaceRoot,
      env: options.env,
      fetchImpl: options.fetchImpl,
    });
    if (options.mcpOAuthTokenProvider) this.mcpManager.setOAuthTokenProvider(options.mcpOAuthTokenProvider);
    this.hookRunner = new PluginHookRunner({
      minimaxHomeDir: this.minimaxHomeDir,
      env: options.env,
    });
    this.config = this.loadPersistedConfig();
    this.scanAllSourcesSync();
  }

  private loadPersistedConfig(): StoredExtensionsConfig {
    const defaults = createDefaultExtensionsConfig();
    const saved = this.hostStore?.getHostConfigValue<Partial<StoredExtensionsConfig>>(HOST_CONFIG_KEY);
    if (!saved || typeof saved !== "object") return defaults;
    return {
      compatibilityReadOnlyEnabled:
        typeof saved.compatibilityReadOnlyEnabled === "boolean"
          ? saved.compatibilityReadOnlyEnabled
          : defaults.compatibilityReadOnlyEnabled,
      includeCompatSkillDirs:
        typeof saved.includeCompatSkillDirs === "boolean"
          ? saved.includeCompatSkillDirs
          : defaults.includeCompatSkillDirs,
      mcpEnabled: typeof saved.mcpEnabled === "boolean" ? saved.mcpEnabled : defaults.mcpEnabled,
      hooksEnabled: typeof saved.hooksEnabled === "boolean" ? saved.hooksEnabled : defaults.hooksEnabled,
      allowReadOnlyPluginHooks:
        typeof saved.allowReadOnlyPluginHooks === "boolean"
          ? saved.allowReadOnlyPluginHooks
          : defaults.allowReadOnlyPluginHooks,
      pluginOverrides:
        saved.pluginOverrides && typeof saved.pluginOverrides === "object" && !Array.isArray(saved.pluginOverrides)
          ? Object.fromEntries(
              Object.entries(saved.pluginOverrides).filter(([, v]) => typeof v === "boolean")
            )
          : {},
      skillOverrides:
        saved.skillOverrides && typeof saved.skillOverrides === "object" && !Array.isArray(saved.skillOverrides)
          ? Object.fromEntries(
              Object.entries(saved.skillOverrides).filter(([, v]) => typeof v === "boolean")
            )
          : {},
      mcpOverrides: saved.mcpOverrides && typeof saved.mcpOverrides === "object" && !Array.isArray(saved.mcpOverrides)
        ? Object.fromEntries(Object.entries(saved.mcpOverrides).filter(([, v]) => typeof v === "boolean"))
        : {},
      updatedAtMs: typeof saved.updatedAtMs === "number" ? saved.updatedAtMs : defaults.updatedAtMs,
    };
  }

  private resolvePluginDataDir(pluginName: string): string {
    const target = path.join(this.dataDir, "plugin-data", pluginName);
    return assertPathOutsideProtectedMinimax(target, this.minimaxHomeDir);
  }

  private isPluginEnabled(pluginName: string): boolean {
    const ov = this.config.pluginOverrides[pluginName];
    return typeof ov === "boolean" ? ov : true;
  }

  private isSkillEnabled(skillId: string): boolean {
    const ov = this.config.skillOverrides[skillId];
    return typeof ov === "boolean" ? ov : true;
  }

  private scanAllSourcesSync(): void {
    this.plugins.clear();
    this.skills.clear();
    this.subagents.clear();
    this.hooks = [];
    this.diagnostics = [];

    const projectPluginsDir = path.join(this.workspaceRoot, ".minimax", "plugins");
    const projectSkillsDir = path.join(this.workspaceRoot, ".minimax", "skills");
    const maxminiPluginsDir = path.join(this.dataDir, "plugins");
    const maxminiSkillsDir = path.join(this.dataDir, "skills");
    const minimaxPluginsDir = path.join(this.minimaxHomeDir, "plugins");
    const minimaxSkillsDir = path.join(this.minimaxHomeDir, "skills");

    const minimaxPaths = [minimaxPluginsDir, minimaxSkillsDir];
    if (this.config.includeCompatSkillDirs) { 
      minimaxPaths.push(...this.compatSkillDirs);
    }

    this.sources = [
      {
        kind: "project",
        label: "Project Workspace (.minimax)",
        readOnly: true,
        active: true,
        paths: [projectPluginsDir, projectSkillsDir],
      },
      {
        kind: "maxmini",
        label: "Maxmini Isolated DataDir",
        readOnly: false,
        active: true,
        paths: [maxminiPluginsDir, maxminiSkillsDir],
      },
      {
        kind: "minimax-readonly",
        label: "Local MiniMax Code (Read-Only)",
        readOnly: true,
        active: this.config.compatibilityReadOnlyEnabled,
        paths: minimaxPaths,
      },
    ];

    // 1. Scan Plugins in precedence order: project > maxmini > minimax-readonly
    this.scanPluginDirectory(projectPluginsDir, "project", "Project (.minimax/plugins)", true);
    this.scanPluginDirectory(maxminiPluginsDir, "maxmini", "Maxmini (<dataDir>/plugins)", false);
    if (this.config.compatibilityReadOnlyEnabled) {
      this.scanPluginDirectory(minimaxPluginsDir, "minimax-readonly", "MiniMax Code (~/.minimax/plugins)", true);
    }

    // 2. Scan Standalone Skills in precedence order: project > maxmini > minimax-readonly
    this.scanStandaloneSkillsDirectory(projectSkillsDir, "project", "Project (.minimax/skills)", true);
    this.scanStandaloneSkillsDirectory(maxminiSkillsDir, "maxmini", "Maxmini (<dataDir>/skills)", false);
    if (this.config.compatibilityReadOnlyEnabled) {
      this.scanStandaloneSkillsDirectory(minimaxSkillsDir, "minimax-readonly", "MiniMax Code (~/.minimax/skills)", true);
      if (this.config.includeCompatSkillDirs) {
        for (const compatDir of this.compatSkillDirs) {
          const label = `Compat Skills (${path.basename(path.dirname(compatDir))}/${path.basename(compatDir)})`;
          this.scanStandaloneSkillsDirectory(compatDir, "minimax-readonly", label, true);
        }
      }
    }

    // 3. Materialize plugin-bundled skills, subagents, hooks, and MCP servers
    this.applyEnablementAndSyncManagers();
    this.loadedAtMs = Date.now();
  }

  private applyEnablementAndSyncManagers(): void {
    for (const listener of this.policyListeners) listener();
    this.subagents.clear();
    this.hooks = [];

    // Remove stale plugin-bundled skills before re-registering
    for (const [id, rec] of this.skills.entries()) {
      if (rec.summary.pluginName) {
        this.skills.delete(id);
      }
    }

    // Recompute standalone skill enablement
    for (const rec of this.skills.values()) {
      const enabled = this.isSkillEnabled(rec.summary.id);
      rec.summary.enabled = enabled;
      rec.summary.effectiveEnabled = enabled;
    }

    const mcpDefs: Array<{ def: LoadedPluginMcpServerDef; enabled: boolean }> = [];

    for (const plugin of this.plugins.values()) {
      const pluginEnabled = this.isPluginEnabled(plugin.summary.name);
      plugin.summary.enabled = pluginEnabled;

      for (const sk of plugin.skills) {
        const skillOwnEnabled = this.isSkillEnabled(sk.summary.id);
        sk.summary.enabled = skillOwnEnabled;
        sk.summary.effectiveEnabled = pluginEnabled && skillOwnEnabled;
        this.skills.set(sk.summary.id, sk);
      }

      for (const sub of plugin.subagents) {
        sub.summary.enabled = pluginEnabled;
        this.subagents.set(sub.summary.id, sub);
      }

      for (const hook of plugin.hooks) {
        const sourceAllowed = hook.source !== "minimax-readonly" || this.config.allowReadOnlyPluginHooks;
        hook.enabled = pluginEnabled && this.config.hooksEnabled && sourceAllowed;
        this.hooks.push(hook);
      }

      for (const mcpDef of plugin.mcpServers) {
        mcpDefs.push({ def: mcpDef, enabled: pluginEnabled && this.config.mcpOverrides[mcpDef.id] !== false });
      }
    }

    this.mcpManager.syncDefinitions(mcpDefs, this.config.mcpEnabled);
  }

  private scanStandaloneSkillsDirectory(
    dir: string,
    source: ExtensionSourceKind,
    sourceLabel: string,
    readOnly: boolean
  ): void {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      this.diagnostics.push({
        severity: "warn",
        code: "SKILL_DIR_UNREADABLE",
        message: `Unable to read skills directory '${dir}': ${err instanceof Error ? err.message : String(err)}`,
        source,
        path: dir,
      });
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullDir = path.join(dir, entry.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(fullDir);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        this.diagnostics.push({
          severity: "warn",
          code: "SKILL_SYMLINK_SKIPPED",
          message: `Skipped symlinked skill directory '${entry.name}'.`,
          source,
          path: fullDir,
          targetId: entry.name,
        });
        continue;
      }
      if (!st.isDirectory()) continue;

      const skillMdPath = path.join(fullDir, "SKILL.md");
      if (!fs.existsSync(skillMdPath)) {
        this.diagnostics.push({
          severity: "warn",
          code: "SKILL_MD_MISSING",
          message: `Skill directory '${entry.name}' does not contain SKILL.md.`,
          source,
          path: fullDir,
          targetId: entry.name,
        });
        continue;
      }

      const parsed = parseSkillFile(skillMdPath, fullDir, entry.name, source, sourceLabel, readOnly);
      this.diagnostics.push(...parsed.diagnostics);
      if (!parsed.skill) continue;

      const existing = this.skills.get(parsed.skill.summary.id);
      if (existing) {
        existing.summary.shadowedSources = [...(existing.summary.shadowedSources ?? []), source];
        continue;
      }
      this.skills.set(parsed.skill.summary.id, parsed.skill);
    }
  }

  private scanPluginDirectory(
    dir: string,
    source: ExtensionSourceKind,
    sourceLabel: string,
    readOnly: boolean
  ): void {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      this.diagnostics.push({
        severity: "warn",
        code: "PLUGIN_DIR_UNREADABLE",
        message: `Unable to read plugins directory '${dir}': ${err instanceof Error ? err.message : String(err)}`,
        source,
        path: dir,
      });
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const pluginRoot = path.join(dir, entry.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(pluginRoot);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        this.diagnostics.push({
          severity: "error",
          code: "PLUGIN_SYMLINK_REJECTED",
          message: `Rejected symlinked plugin directory '${entry.name}'.`,
          source,
          path: pluginRoot,
          targetId: entry.name,
        });
        continue;
      }
      if (!st.isDirectory()) continue;

      // Skip Maxmini's own SearchPluginRegistry directory (<dataDir>/plugins/search) if it has no Plugin V1 manifest
      const rootManifestCandidate = path.join(pluginRoot, "plugin.json");
      const minimaxManifestCandidate = path.join(pluginRoot, ".minimax-plugin", "plugin.json");
      if (source === "maxmini" && entry.name === "search" && !fs.existsSync(rootManifestCandidate) && !fs.existsSync(minimaxManifestCandidate)) {
        continue;
      }

      this.loadPluginPackage(pluginRoot, entry.name, source, sourceLabel, readOnly);
    }
  }

  private loadPluginPackage(
    pluginRoot: string,
    dirName: string,
    source: ExtensionSourceKind,
    sourceLabel: string,
    readOnly: boolean
  ): void {
    const pluginDiags: ExtensionDiagnostic[] = [];
    const pushDiag = (severity: ExtensionDiagnostic["severity"], code: string, message: string, filePath?: string) => {
      const d: ExtensionDiagnostic = { severity, code, message, source, path: filePath ?? pluginRoot, targetId: dirName };
      pluginDiags.push(d);
      this.diagnostics.push(d);
    };

    // 1. Validate V1 package tree bounds (no symlinks, no reserved names, bounded counts & sizes)
    const treeCheck = validatePackageTreeBounds(pluginRoot);
    if (!treeCheck.ok) {
      pushDiag("error", "PLUGIN_PACKAGE_INVALID", treeCheck.reason);
      return;
    }

    // 2. Select manifest (Agent Plugins V1 root plugin.json if valid schemaVersion=1, else .minimax-plugin/plugin.json)
    let manifestPath: string | null = null;
    let manifest: Record<string, unknown> | null = null;
    const rootManifestPath = path.join(pluginRoot, "plugin.json");
    const minimaxManifestPath = path.join(pluginRoot, ".minimax-plugin", "plugin.json");

    if (fs.existsSync(rootManifestPath)) {
      try {
        const parsed = JSON.parse(safeReadTextFile(rootManifestPath)) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as Record<string, unknown>).schemaVersion === 1) {
          manifestPath = rootManifestPath;
          manifest = parsed as Record<string, unknown>;
        }
      } catch {
        // Fall through to .minimax-plugin/plugin.json per V1 coexisting-manifest rule
      }
    }

    if (!manifest && fs.existsSync(minimaxManifestPath)) {
      try {
        const parsed = JSON.parse(safeReadTextFile(minimaxManifestPath)) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          pushDiag("error", "MANIFEST_SCHEMA_INVALID", "plugin.json must be a JSON object.", minimaxManifestPath);
          return;
        }
        manifestPath = minimaxManifestPath;
        manifest = parsed as Record<string, unknown>;
      } catch (err) {
        pushDiag(
          "error",
          "MANIFEST_PARSE_ERROR",
          `Failed to parse .minimax-plugin/plugin.json: ${err instanceof Error ? err.message : String(err)}`,
          minimaxManifestPath
        );
        return;
      }
    }

    if (!manifest || !manifestPath) {
      pushDiag("error", "MANIFEST_MISSING", `Plugin directory '${dirName}' has no valid .minimax-plugin/plugin.json.`);
      return;
    }

    // 3. Validate manifest fields
    for (const k of Object.keys(manifest)) {
      if (!KNOWN_MANIFEST_FIELDS.has(k)) {
        pushDiag("warn", "MANIFEST_UNKNOWN_FIELD", `Ignoring unknown manifest field '${k}'.`, manifestPath);
      }
    }

    if (manifest.schemaVersion !== 1) {
      pushDiag("error", "MANIFEST_SCHEMA_INVALID", `Unsupported schemaVersion '${String(manifest.schemaVersion)}' (expected 1).`, manifestPath);
      return;
    }
    const pluginName = typeof manifest.name === "string" ? manifest.name.trim() : "";
    if (!PLUGIN_V1_NAME_REGEX.test(pluginName)) {
      pushDiag("error", "MANIFEST_NAME_INVALID", `Plugin name '${pluginName}' violates Plugin V1 naming rules.`, manifestPath);
      return;
    }
    const version = typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : "0.0.0";
    const description = typeof manifest.description === "string" ? manifest.description.trim() : "";
    const author = typeof manifest.author === "string" ? manifest.author.trim() : "Unknown";
    const category = typeof manifest.category === "string" ? manifest.category.trim() : "Other";
    const displayName = typeof manifest.displayName === "string" && manifest.displayName.trim() ? manifest.displayName.trim() : undefined;
    const exampleQueries = Array.isArray(manifest.exampleQueries)
      ? manifest.exampleQueries.filter((q): q is string => typeof q === "string" && q.trim().length > 0)
      : [];

    // Check precedence collision before materializing
    const existingPlugin = this.plugins.get(pluginName);
    if (existingPlugin) {
      existingPlugin.summary.shadowedSources = [...(existingPlugin.summary.shadowedSources ?? []), source];
      return;
    }

    const pluginDataDir = this.resolvePluginDataDir(pluginName);
    const apps: string[] = [];
    const loadedSkills: LoadedSkillRecord[] = [];
    const loadedMcpServers: LoadedPluginMcpServerDef[] = [];
    const loadedSubagents: LoadedPluginSubagent[] = [];
    const loadedHooks: LoadedPluginHookHandler[] = [];

    // 4. Apps (*.app.json) - invalid app files degrade gracefully
    if (Array.isArray(manifest.apps)) {
      const seenProviders = new Set<string>();
      for (const rel of manifest.apps) {
        if (typeof rel !== "string" || !rel.endsWith(".app.json")) {
          pushDiag("warn", "APP_REF_INVALID", `Skipped invalid app reference '${String(rel)}'.`, manifestPath);
          continue;
        }
        try {
          const full = resolveContainedFile(pluginRoot, rel);
          const appObj = JSON.parse(safeReadTextFile(full)) as Record<string, unknown>;
          const provider = typeof appObj.provider === "string" ? appObj.provider.trim() : "";
          if (appObj.schemaVersion !== 1 || !/^[a-z0-9_-]{1,64}$/.test(provider) || seenProviders.has(provider)) {
            pushDiag("warn", "APP_FILE_INVALID", `Skipped invalid or duplicate app file '${rel}'.`, full);
            continue;
          }
          seenProviders.add(provider);
          apps.push(provider);
        } catch (err) {
          pushDiag("warn", "APP_FILE_INVALID", `Skipped unreadable app file '${rel}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 5. Bundled Skills (skills/<skill-name>/SKILL.md)
    if (Array.isArray(manifest.skills)) {
      for (const rel of manifest.skills) {
        if (typeof rel !== "string") {
          pushDiag("error", "SKILL_REF_INVALID", "Manifest skills entries must be strings.", manifestPath);
          continue;
        }
        const m = PLUGIN_V1_SKILL_REL_REGEX.exec(rel);
        if (!m) {
          pushDiag("error", "SKILL_REF_INVALID", `Skill reference '${rel}' must match skills/<skill-name>/SKILL.md.`, manifestPath);
          continue;
        }
        const skillDirName = m[1]!;
        try {
          const full = resolveContainedFile(pluginRoot, rel);
          const parsed = parseSkillFile(
            full,
            path.dirname(full),
            skillDirName,
            source,
            `${sourceLabel} (${pluginName})`,
            readOnly,
            {
              pluginName,
              pluginRoot,
              pluginDataDir,
              projectDir: this.workspaceRoot,
              env: this.env,
            }
          );
          pluginDiags.push(...parsed.diagnostics);
          this.diagnostics.push(...parsed.diagnostics);
          if (parsed.skill) {
            loadedSkills.push(parsed.skill);
          }
        } catch (err) {
          pushDiag("error", "SKILL_LOAD_FAILED", `Failed to load bundled skill '${rel}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 6. Bundled MCP Servers (*.mcp.json)
    if (Array.isArray(manifest.mcpServers)) {
      const seenServerNames = new Set<string>();
      for (const rel of manifest.mcpServers) {
        if (typeof rel !== "string" || !rel.endsWith(".mcp.json")) {
          pushDiag("error", "MCP_REF_INVALID", `Invalid MCP file reference '${String(rel)}'.`, manifestPath);
          continue;
        }
        try {
          const full = resolveContainedFile(pluginRoot, rel);
          const mcpDoc = JSON.parse(safeReadTextFile(full)) as Record<string, unknown>;
          if (mcpDoc.schemaVersion !== 1 || !mcpDoc.mcpServers || typeof mcpDoc.mcpServers !== "object" || Array.isArray(mcpDoc.mcpServers)) {
            pushDiag("error", "MCP_SCHEMA_INVALID", `MCP file '${rel}' must contain schemaVersion=1 and mcpServers object.`, full);
            continue;
          }
          for (const [serverName, rawCfg] of Object.entries(mcpDoc.mcpServers as Record<string, unknown>)) {
            if (!PLUGIN_V1_NAME_REGEX.test(serverName) || seenServerNames.has(serverName)) {
              pushDiag("warn", "MCP_SERVER_NAME_INVALID", `Skipped invalid or duplicate MCP server '${serverName}' in '${rel}'.`, full);
              continue;
            }
            if (!rawCfg || typeof rawCfg !== "object" || Array.isArray(rawCfg)) {
              pushDiag("warn", "MCP_SERVER_CONFIG_INVALID", `Skipped invalid MCP server config '${serverName}'.`, full);
              continue;
            }
            const cfg = rawCfg as Record<string, unknown>;
            const transport = cfg.type;
            if (transport !== "stdio" && transport !== "streamable-http" && transport !== "sse") {
              pushDiag("warn", "MCP_TRANSPORT_UNSUPPORTED", `Skipped MCP server '${serverName}' with unsupported type '${String(transport)}'.`, full);
              continue;
            }
            const timeoutMs = typeof cfg.timeout === "number" && Number.isInteger(cfg.timeout) && cfg.timeout > 0
              ? Math.min(cfg.timeout, 120_000)
              : 30_000;
            const desc = typeof cfg.description === "string" ? cfg.description.trim() : undefined;

            if (transport === "stdio") {
              const command = typeof cfg.command === "string" ? cfg.command.trim() : "";
              if (!command || command.includes("/") || command.includes("\\")) {
                pushDiag("error", "MCP_STDIO_COMMAND_INVALID", `MCP stdio command '${command}' in '${serverName}' must be a PATH-resolved executable without path separators.`, full);
                continue;
              }
              const args = Array.isArray(cfg.args) ? cfg.args.filter((a): a is string => typeof a === "string") : [];
              const envMap = extractStringRecord(cfg.env) ?? {};
              seenServerNames.add(serverName);
              loadedMcpServers.push({
                id: `${pluginName}/${serverName}`,
                pluginName,
                serverName,
                pluginRoot,
                pluginDataDir,
                transport,
                command,
                args,
                env: envMap,
                description: desc,
                timeoutMs,
                sourceFile: full,
              });
            } else {
              const url = typeof cfg.url === "string" ? cfg.url.trim() : "";
              if (!/^https?:\/\//i.test(url)) {
                pushDiag("error", "MCP_URL_INVALID", `MCP ${transport} server '${serverName}' requires an http(s) URL.`, full);
                continue;
              }
              const headers = extractStringRecord(cfg.headers) ?? {};
              seenServerNames.add(serverName);
              loadedMcpServers.push({
                id: `${pluginName}/${serverName}`,
                pluginName,
                serverName,
                pluginRoot,
                pluginDataDir,
                transport,
                url,
                headers,
                description: desc,
                timeoutMs,
                sourceFile: full,
              });
            }
          }
        } catch (err) {
          pushDiag("error", "MCP_LOAD_FAILED", `Failed to load MCP file '${rel}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 7. Bundled Subagents (agents/<agent-name>.md)
    if (Array.isArray(manifest.agents)) {
      for (const rel of manifest.agents) {
        if (typeof rel !== "string") {
          pushDiag("error", "AGENT_REF_INVALID", "Manifest agents entries must be strings.", manifestPath);
          continue;
        }
        const m = PLUGIN_V1_AGENT_REL_REGEX.exec(rel);
        if (!m) {
          pushDiag("error", "AGENT_REF_INVALID", `Agent reference '${rel}' must match agents/<agent-name>.md.`, manifestPath);
          continue;
        }
        const stem = m[1]!;
        try {
          const full = resolveContainedFile(pluginRoot, rel);
          const parsed = parseFrontmatterDocument(safeReadTextFile(full, MAX_TEXT_DOC_BYTES));
          if (!parsed.hasFrontmatter) {
            pushDiag("error", "AGENT_FRONTMATTER_MISSING", `Subagent '${rel}' is missing YAML frontmatter.`, full);
            continue;
          }
          const rawName = typeof parsed.data.name === "string" ? parsed.data.name.trim() : "";
          if (rawName && rawName !== stem) {
            pushDiag("warn", "AGENT_NAME_MISMATCH", `Subagent frontmatter name '${rawName}' differs from file stem '${stem}'; using '${stem}'.`, full);
          }
          const agentDesc = typeof parsed.data.description === "string" ? parsed.data.description.trim() : "";
          if (!agentDesc) {
            pushDiag("error", "AGENT_DESCRIPTION_MISSING", `Subagent '${rel}' requires a non-empty description.`, full);
            continue;
          }
          const xMavis = (parsed.data["x-mavis"] && typeof parsed.data["x-mavis"] === "object" && !Array.isArray(parsed.data["x-mavis"]))
            ? (parsed.data["x-mavis"] as Record<string, unknown>)
            : undefined;
          const toolsArr = extractStringArray(parsed.data.tools);
          const disallowedArr = extractStringArray(parsed.data.disallowedTools);
          const mcpServersArr = extractStringArray(parsed.data.mcpServers);
          const skillsArr = extractStringArray(parsed.data.skills);
          const model = typeof parsed.data.model === "string" && parsed.data.model.trim() ? parsed.data.model.trim() : undefined;
          const effort = typeof parsed.data.effort === "string" && parsed.data.effort.trim() ? parsed.data.effort.trim() : undefined;
          const agentDisplayName = typeof xMavis?.displayName === "string" && xMavis.displayName.trim() ? xMavis.displayName.trim() : undefined;
          const contextWindow = typeof xMavis?.contextWindow === "number" && Number.isInteger(xMavis.contextWindow) && xMavis.contextWindow > 0 ? xMavis.contextWindow : undefined;
          const maxOutputTokens = typeof xMavis?.maxOutputTokens === "number" && Number.isInteger(xMavis.maxOutputTokens) && xMavis.maxOutputTokens > 0 ? xMavis.maxOutputTokens : undefined;

          const promptBody = expandPluginPlaceholders(parsed.body, {
            pluginRoot,
            pluginData: pluginDataDir,
            projectDir: this.workspaceRoot,
            env: this.env,
          });

          loadedSubagents.push({
            summary: {
              id: `${pluginName}:${stem}`,
              pluginName,
              name: stem,
              displayName: agentDisplayName,
              description: agentDesc,
              tools: toolsArr,
              disallowedTools: disallowedArr,
              mcpServers: mcpServersArr,
              skills: skillsArr,
              model,
              effort,
              enabled: true,
              filePath: full,
            },
            promptBody,
            pluginRoot,
            pluginDataDir,
            contextWindow,
            maxOutputTokens,
          });
        } catch (err) {
          pushDiag("error", "AGENT_LOAD_FAILED", `Failed to load subagent '${rel}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 8. Bundled Command Hooks (hooks/<name>.json)
    let uiModulesDetected = false;
    if (Array.isArray(manifest.hooks)) {
      for (const rel of manifest.hooks) {
        if (typeof rel !== "string" || !rel.endsWith(".json")) {
          pushDiag("warn", "HOOK_REF_INVALID", `Skipped invalid hook reference '${String(rel)}'.`, manifestPath);
          continue;
        }
        try {
          const full = resolveContainedFile(pluginRoot, rel);
          const hookDoc = JSON.parse(safeReadTextFile(full, MAX_TEXT_DOC_BYTES)) as Record<string, unknown>;
          // Gracefully skip Desktop UI extension modules ({ modules: [...] })
          if (Array.isArray(hookDoc.modules) && !hookDoc.hooks) {
            uiModulesDetected = true;
            pushDiag("info", "HOOK_UI_MODULES_UNSUPPORTED_IN_HOST", `Skipped Desktop UI extension modules in '${rel}' (not a host command hook).`, full);
            continue;
          }
          const groupsObj = hookDoc.hooks;
          if (!groupsObj || typeof groupsObj !== "object" || Array.isArray(groupsObj)) {
            pushDiag("warn", "HOOK_SCHEMA_INVALID", `Hook file '${rel}' has no valid 'hooks' object.`, full);
            continue;
          }
          for (const [eventName, rawGroups] of Object.entries(groupsObj as Record<string, unknown>)) {
            if (!SUPPORTED_HOOK_EVENTS.has(eventName as PluginHookEventName)) {
              pushDiag("warn", "HOOK_EVENT_UNSUPPORTED", `Skipped unsupported hook event '${eventName}' in '${rel}'.`, full);
              continue;
            }
            if (!Array.isArray(rawGroups)) continue;
            for (const rawGroup of rawGroups) {
              if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup)) continue;
              const group = rawGroup as Record<string, unknown>;
              let matcher: string | undefined;
              let matcherRegex: RegExp | undefined;
              if (typeof group.matcher === "string" && group.matcher.trim()) {
                matcher = group.matcher.trim();
                const compiled = compileSafeHookMatcher(matcher);
                if (!compiled.ok) {
                  pushDiag("warn", "HOOK_MATCHER_INVALID", `Skipped hook group in '${rel}': ${compiled.reason}`, full);
                  continue;
                }
                matcherRegex = compiled.regex;
              }
              const handlers = Array.isArray(group.hooks) ? group.hooks : [];
              for (const rawHandler of handlers) {
                if (loadedHooks.length >= MAX_HOOK_HANDLERS_PER_PLUGIN) {
                  pushDiag("warn", "HOOK_LIMIT_EXCEEDED", `Plugin '${pluginName}' exceeded maximum ${MAX_HOOK_HANDLERS_PER_PLUGIN} command hook handlers.`, full);
                  break;
                }
                if (!rawHandler || typeof rawHandler !== "object" || Array.isArray(rawHandler)) continue;
                const h = rawHandler as Record<string, unknown>;
                if (h.type !== "command" || h.async === true || h.asyncRewake === true) {
                  pushDiag("warn", "HOOK_HANDLER_UNSUPPORTED", `Skipped non-synchronous or non-command hook handler in '${rel}'.`, full);
                  continue;
                }
                const command = typeof h.command === "string" ? h.command.trim() : "";
                if (!command) {
                  pushDiag("warn", "HOOK_COMMAND_MISSING", `Skipped command hook without command in '${rel}'.`, full);
                  continue;
                }
                const commandWindows =
                  typeof h.commandWindows === "string" && h.commandWindows.trim() ? h.commandWindows.trim() : undefined;
                const rawTimeout = typeof h.timeout === "number" && Number.isInteger(h.timeout) ? h.timeout : 5;
                const timeoutSec = Math.max(1, Math.min(10, rawTimeout));
                loadedHooks.push({
                  pluginName,
                  pluginRoot,
                  pluginDataDir,
                  source,
                  sourceFile: full,
                  event: eventName as PluginHookEventName,
                  matcher,
                  matcherRegex,
                  command,
                  commandWindows,
                  timeoutSec,
                  enabled: true,
                });
              }
            }
          }
        } catch (err) {
          pushDiag("warn", "HOOK_LOAD_FAILED", `Failed to load hook file '${rel}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    const totalCapabilities = apps.length + loadedSkills.length + loadedMcpServers.length + loadedSubagents.length + loadedHooks.length;
    if (totalCapabilities === 0 && !uiModulesDetected) {
      pushDiag("warn", "PLUGIN_NO_EFFECTIVE_CAPABILITIES", `Plugin '${pluginName}' declared no supported host capabilities.`, manifestPath);
    }

    const summary: PluginSummary = {
      id: pluginName,
      name: pluginName,
      displayName,
      version,
      description,
      author,
      category,
      exampleQueries,
      source,
      sourceLabel,
      readOnly,
      enabled: true,
      rootDir: pluginRoot,
      manifestPath,
      apps,
      skills: loadedSkills.map((s) => s.summary.id),
      mcpServers: loadedMcpServers.map((m) => m.id),
      subagents: loadedSubagents.map((a) => a.summary.id),
      hookCount: loadedHooks.length,
      diagnosticCount: pluginDiags.length,
    };

    this.plugins.set(pluginName, {
      summary,
      pluginDataDir,
      skills: loadedSkills,
      mcpServers: loadedMcpServers,
      subagents: loadedSubagents,
      hooks: loadedHooks,
    });
  }

  getConfig(): StoredExtensionsConfig {
    return {
      ...this.config,
      pluginOverrides: { ...this.config.pluginOverrides },
      skillOverrides: { ...this.config.skillOverrides },
      mcpOverrides: { ...this.config.mcpOverrides },
    };
  }

  getHealthSummary(): ExtensionsHealthSummary {
    const plugins = Array.from(this.plugins.values());
    const skills = Array.from(this.skills.values());
    const subagents = Array.from(this.subagents.values());
    const mcpSummaries = this.mcpManager.listSummaries();
    return {
      compatibilityReadOnlyEnabled: this.config.compatibilityReadOnlyEnabled,
      pluginsTotal: plugins.length,
      pluginsEnabled: plugins.filter((p) => p.summary.enabled).length,
      skillsTotal: skills.length,
      skillsEnabled: skills.filter((s) => s.summary.effectiveEnabled).length,
      mcpServersReady: mcpSummaries.filter((m) => m.enabled && m.status === "ready").length,
      subagentsCount: subagents.filter((a) => a.summary.enabled).length,
      hooksCount: this.hooks.filter((h) => h.enabled).length,
      diagnosticsErrorCount: this.diagnostics.filter((d) => d.severity === "error").length,
    };
  }

  getSnapshot(): ExtensionsSnapshot {
    const hookSummaries: PluginHookSummary[] = this.hooks.map((h) => ({
      pluginName: h.pluginName,
      event: h.event,
      matcher: h.matcher,
      timeoutSec: h.timeoutSec,
      sourceFile: h.sourceFile,
      enabled: h.enabled,
    }));
    return {
      config: this.getConfig(),
      sources: this.sources.map((s) => ({ ...s, paths: [...s.paths] })),
      plugins: Array.from(this.plugins.values()).map((p) => ({ ...p.summary })),
      skills: Array.from(this.skills.values()).map((s) => ({ ...s.summary })),
      subagents: Array.from(this.subagents.values()).map((a) => ({ ...a.summary })),
      mcpServers: this.mcpManager.listSummaries(),
      hooks: hookSummaries,
      diagnostics: [...this.diagnostics],
      stats: this.getHealthSummary(),
      loadedAtMs: this.loadedAtMs,
    };
  }

  updateConfig(
    patch: Partial<ExtensionSwitches>,
    overrides: Partial<Pick<StoredExtensionsConfig, "pluginOverrides" | "skillOverrides" | "mcpOverrides">> = {},
    dynamic?: { store: MaxminiHostStore; moduleId: string; state: Record<string, boolean | string | number> }
  ): ExtensionsSnapshot {
    if (this.disposed) throw new ExtensionValidationError("Extension registry is disposed.");
    const next = this.getConfig();
    for (const key of ["compatibilityReadOnlyEnabled", "includeCompatSkillDirs", "mcpEnabled", "hooksEnabled", "allowReadOnlyPluginHooks"] as const) {
      if (typeof patch[key] === "boolean") next[key] = patch[key];
    }
    const serverIds = new Set(this.mcpManager.listSummaries().map(s => s.id));
    for (const [kind, ids] of [["pluginOverrides", this.plugins], ["skillOverrides", this.skills], ["mcpOverrides", serverIds]] as const) {
      for (const [id, enabled] of Object.entries(overrides[kind] ?? {})) {
        if (!ids.has(id)) throw new ExtensionNotFoundError(`Unknown ${kind.replace("Overrides", "")} '${id}'.`);
        if (typeof enabled !== "boolean") throw new ExtensionValidationError(`Expected boolean for '${id}'.`);
        next[kind][id] = enabled;
      }
    }
    const rescan = next.compatibilityReadOnlyEnabled !== this.config.compatibilityReadOnlyEnabled ||
      next.includeCompatSkillDirs !== this.config.includeCompatSkillDirs;
    next.updatedAtMs = Date.now();
    if (dynamic) {
      // Commit both views before revoking approvals or disposing any running clients.
      const { store, moduleId, state } = dynamic;
      if (this.hostStore && this.hostStore !== store) throw new ExtensionValidationError("Extension stores differ.");
      store.db.exec("BEGIN IMMEDIATE");
      try {
        store.setHostConfigValue(HOST_CONFIG_KEY, next, next.updatedAtMs);
        store.saveDynamicModuleState(moduleId, state, next.updatedAtMs);
        store.db.exec("COMMIT");
      } catch (err) {
        store.db.exec("ROLLBACK");
        throw err;
      }
    } else {
      this.hostStore?.setHostConfigValue(HOST_CONFIG_KEY, next, next.updatedAtMs);
    }
    this.config = next;
    if (rescan) this.scanAllSourcesSync();
    else this.applyEnablementAndSyncManagers();
    return this.getSnapshot();
  }

  setPluginEnabled(pluginId: string, enabled: boolean): ExtensionsSnapshot {
    return this.updateConfig({}, { pluginOverrides: { [pluginId]: enabled } });
  }

  setSkillEnabled(skillId: string, enabled: boolean): ExtensionsSnapshot {
    return this.updateConfig({}, { skillOverrides: { [skillId]: enabled } });
  }

  async reload(options?: { discoverMcp?: boolean; signal?: AbortSignal }): Promise<ExtensionsSnapshot> {
    if (this.disposed) throw new ExtensionValidationError("Extension registry is disposed.");
    this.mcpManager.dispose();
    if (this.hostStore) this.config = this.loadPersistedConfig();
    this.scanAllSourcesSync();
    if (options?.discoverMcp) {
      await this.mcpManager.ensureToolsDiscovered(options.signal, true);
    }
    return this.getSnapshot();
  }

  getSkillDetail(skillId: string): SkillDetail | null {
    const rec = this.resolveSkillRecord(skillId);
    if (!rec) return null;
    return {
      ...rec.summary,
      body: rec.body,
      referenceFiles: [...rec.referenceFiles],
    };
  }

  private resolveSkillRecord(query: string): LoadedSkillRecord | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const exact = this.skills.get(trimmed);
    if (exact) return exact;
    // Unambiguous short-name fallback for plugin-scoped skills
    const matches = Array.from(this.skills.values()).filter((s) => s.summary.name === trimmed);
    if (matches.length === 1) return matches[0]!;
    return null;
  }

  loadEnabledSkillForAgent(name: string, referencePath?: string): {
    ok: boolean;
    skill?: SkillDetail;
    referenceContent?: string;
    error?: string;
  } {
    const rec = this.resolveSkillRecord(name);
    if (!rec) {
      return { ok: false, error: `Skill '${name}' was not found.` };
    }
    if (!rec.summary.effectiveEnabled) {
      return { ok: false, error: `Skill '${rec.summary.id}' is currently disabled.` };
    }
    let referenceContent: string | undefined;
    if (referencePath && referencePath.trim()) {
      try {
        const resolvedRef = resolveContainedFile(rec.summary.baseDir, referencePath.trim());
        referenceContent = safeReadTextFile(resolvedRef, MAX_TEXT_DOC_BYTES);
      } catch (err) {
        return {
          ok: false,
          error: `Failed to read reference '${referencePath}' for skill '${rec.summary.id}': ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
    return {
      ok: true,
      skill: {
        ...rec.summary,
        body: rec.body,
        referenceFiles: [...rec.referenceFiles],
      },
      referenceContent,
    };
  }

  buildEnabledSkillsCatalogSummary(maxChars = 6000, maxSkills = 80): string {
    const enabled = Array.from(this.skills.values())
      .filter((s) => s.summary.effectiveEnabled)
      .sort((a, b) => a.summary.id.localeCompare(b.summary.id));
    if (enabled.length === 0) return "";

    const lines: string[] = [
      "Available Skills (lightweight catalog — call `load_skill` with the exact `name` when a skill matches the user's request; do not guess full instructions):",
    ];
    let usedChars = lines[0]!.length;
    let included = 0;
    for (const sk of enabled) {
      if (included >= maxSkills) break;
      const shortDesc = sk.summary.description.replace(/\s+/g, " ").trim().slice(0, 180);
      const line = `- ${sk.summary.id}: ${shortDesc}`;
      if (usedChars + line.length + 1 > maxChars) break;
      lines.push(line);
      usedChars += line.length + 1;
      included += 1;
    }
    if (enabled.length > included) {
      lines.push(`... (${enabled.length - included} additional skills available via load_skill)`);
    }
    return lines.join("\n");
  }

  buildEnabledSubagentsCatalogSummary(): string {
    const enabled = Array.from(this.subagents.values())
      .filter((a) => a.summary.enabled)
      .sort((a, b) => a.summary.id.localeCompare(b.summary.id));
    if (enabled.length === 0) return "";
    const lines = [
      "Available Plugin Subagents (pass `agent_type` to `delegate_assignment` to invoke a specialized plugin subagent):",
      ...enabled.map(
        (a) => `- ${a.summary.id}${a.summary.displayName ? ` (${a.summary.displayName})` : ""}: ${a.summary.description.replace(/\s+/g, " ").slice(0, 180)}`
      ),
    ];
    return lines.join("\n");
  }

  getEnabledSubagent(scopedId: string): LoadedPluginSubagent | null {
    const rec = this.subagents.get(scopedId.trim());
    if (!rec || !rec.summary.enabled) return null;
    return rec;
  }

  async getMcpAgentTools(
    options?: { allowServers?: string[]; disallowedTools?: string[]; signal?: AbortSignal; forceDiscover?: boolean }
  ): Promise<AgentTool[]> {
    if (this.disposed || !this.config.mcpEnabled || options?.signal?.aborted) return [];
    await this.mcpManager.ensureToolsDiscovered(options?.signal, options?.forceDiscover ?? false, options?.allowServers);
    if (options?.signal?.aborted) return [];
    return this.mcpManager.getAgentTools({
      allowServers: options?.allowServers,
      disallowedTools: options?.disallowedTools,
    });
  }

  listCachedMcpToolNames(): string[] {
    return this.mcpManager.getAgentTools().map((t) => t.name);
  }

  hasRunningMcpProcesses(): boolean {
    return this.mcpManager.hasRunningProcesses();
  }

  async runHooks(
    event: PluginHookEventName,
    payload: HookExecutionPayload,
    signal?: AbortSignal
  ): Promise<AggregatedHookOutcome> {
    if (!this.config.hooksEnabled || this.hooks.length === 0) {
      return { blocked: false, additionalContext: [], diagnostics: [] };
    }
    const outcome = await this.hookRunner.executeEvent(event, this.hooks, payload, signal);
    if (outcome.diagnostics.length > 0) {
      // Keep bounded runtime hook diagnostics (latest 64)
      this.diagnostics.push(...outcome.diagnostics);
      if (this.diagnostics.length > 256) {
        this.diagnostics = this.diagnostics.slice(-256);
      }
    }
    return outcome;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const listener of this.policyListeners) listener();
    this.policyListeners.clear();
    this.plugins.clear();
    this.skills.clear();
    this.subagents.clear();
    this.hooks.length = 0;
    this.mcpManager.dispose();
  }
}
