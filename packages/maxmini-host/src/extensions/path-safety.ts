/**
 * Plugin V1 package safety, path containment, Windows reserved-name validation,
 * template variable expansion, and strict ~/.minimax read-only isolation guards.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PLUGIN_V1_NAME_REGEX = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
export const PLUGIN_V1_SKILL_REL_REGEX = /^skills\/([a-z0-9][a-z0-9._-]*)\/SKILL\.md$/i;
export const PLUGIN_V1_AGENT_REL_REGEX = /^agents\/([a-z][a-z0-9_-]*)\.md$/;
export const PLUGIN_V1_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;

export const MAX_PLUGIN_ENTRIES = 2048;
export const MAX_PLUGIN_REGULAR_FILES = 1024;
export const MAX_PLUGIN_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_TEXT_DOC_BYTES = 1 * 1024 * 1024;
export const MAX_RELATIVE_PATH_BYTES = 512;
export const MAX_SEGMENT_BYTES = 128;
export const MAX_PATH_SEGMENTS = 16;

const WINDOWS_RESERVED_BASENAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

export function isWindowsReservedBasename(segment: string): boolean {
  const stem = segment.split(".")[0]!.toUpperCase();
  return WINDOWS_RESERVED_BASENAMES.has(stem);
}

export function assertPathOutsideProtectedMinimax(targetPath: string, minimaxHomeDir?: string): string {
  const resolved = path.resolve(targetPath);
  const normalized = resolved.replace(/\\/g, "/").toLowerCase();
  const protectedDirs = [
    path.resolve(os.homedir(), ".minimax").replace(/\\/g, "/").toLowerCase(),
  ];
  if (minimaxHomeDir) {
    protectedDirs.push(path.resolve(minimaxHomeDir).replace(/\\/g, "/").toLowerCase());
  }
  for (const prot of protectedDirs) {
    if (normalized === prot || normalized.startsWith(`${prot}/`)) {
      throw new Error(
        `Write isolation violation: refusing to write inside protected read-only directory '${resolved}'.`
      );
    }
  }
  return resolved;
}

export function validateRelativePackagePath(relPath: string): { ok: true; normalized: string } | { ok: false; reason: string } {
  if (typeof relPath !== "string" || !relPath.trim()) {
    return { ok: false, reason: "Relative path must be a non-empty string." };
  }
  if (relPath.includes("\\") || relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) {
    return { ok: false, reason: `Path '${relPath}' must be package-relative using '/' separators.` };
  }
  if (Buffer.byteLength(relPath, "utf8") > MAX_RELATIVE_PATH_BYTES) {
    return { ok: false, reason: `Path '${relPath}' exceeds ${MAX_RELATIVE_PATH_BYTES} bytes.` };
  }
  const segments = relPath.split("/");
  if (segments.length > MAX_PATH_SEGMENTS) {
    return { ok: false, reason: `Path '${relPath}' exceeds ${MAX_PATH_SEGMENTS} segments.` };
  }
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.endsWith(".")) {
      return { ok: false, reason: `Invalid path segment '${seg}' in '${relPath}'.` };
    }
    if (Buffer.byteLength(seg, "utf8") > MAX_SEGMENT_BYTES) {
      return { ok: false, reason: `Path segment '${seg}' exceeds ${MAX_SEGMENT_BYTES} bytes.` };
    }
    if (!PLUGIN_V1_SEGMENT_REGEX.test(seg)) {
      return { ok: false, reason: `Path segment '${seg}' contains unsupported characters.` };
    }
    if (isWindowsReservedBasename(seg)) {
      return { ok: false, reason: `Path segment '${seg}' uses a Windows reserved name.` };
    }
  }
  return { ok: true, normalized: segments.join("/") };
}

export function resolveContainedFile(rootDir: string, relPath: string): string {
  const check = validateRelativePackagePath(relPath);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  const rootResolved = path.resolve(rootDir);
  const candidate = path.resolve(rootResolved, check.normalized);
  const rel = path.relative(rootResolved, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path '${relPath}' escapes root directory '${rootResolved}'.`);
  }
  // Verify no path component between rootDir and candidate is a symlink
  let current = rootResolved;
  for (const seg of check.normalized.split("/")) {
    current = path.join(current, seg);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new Error(`Symbolic link rejected at '${relPath}'.`);
    }
  }
  return candidate;
}

export function validatePackageTreeBounds(rootDir: string): { ok: true } | { ok: false; reason: string } {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(rootDir);
  } catch (err) {
    return { ok: false, reason: `Cannot stat package root: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { ok: false, reason: "Package root must be a regular directory (symlinks rejected)." };
  }

  let totalEntries = 0;
  let totalFiles = 0;
  let totalBytes = 0;
  const seenLowerPaths = new Set<string>();

  const walk = (dir: string, relPrefix: string, depth: number): string | null => {
    if (depth > MAX_PATH_SEGMENTS) {
      return `Package directory depth exceeds ${MAX_PATH_SEGMENTS} segments.`;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      return `Failed to read package directory '${relPrefix || "."}': ${err instanceof Error ? err.message : String(err)}`;
    }
    for (const entry of entries) {
      totalEntries += 1;
      if (totalEntries > MAX_PLUGIN_ENTRIES) {
        return `Package exceeds maximum ${MAX_PLUGIN_ENTRIES} filesystem entries.`;
      }
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const lower = rel.toLowerCase();
      if (seenLowerPaths.has(lower)) {
        return `Case-insensitive path collision detected at '${rel}'.`;
      }
      seenLowerPaths.add(lower);
      if (isWindowsReservedBasename(entry.name)) {
        return `Windows reserved filename rejected at '${rel}'.`;
      }

      const full = path.join(dir, entry.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
      } catch (err) {
        return `Cannot lstat '${rel}': ${err instanceof Error ? err.message : String(err)}`;
      }
      if (st.isSymbolicLink()) {
        return `Symbolic link rejected inside package at '${rel}'.`;
      }
      if (st.isDirectory()) {
        const nestedErr = walk(full, rel, depth + 1);
        if (nestedErr) return nestedErr;
      } else if (st.isFile()) {
        totalFiles += 1;
        if (totalFiles > MAX_PLUGIN_REGULAR_FILES) {
          return `Package exceeds maximum ${MAX_PLUGIN_REGULAR_FILES} regular files.`;
        }
        if (st.size > MAX_PLUGIN_FILE_BYTES) {
          return `File '${rel}' exceeds maximum ${MAX_PLUGIN_FILE_BYTES} bytes.`;
        }
        totalBytes += st.size;
        if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
          return `Package total size exceeds maximum ${MAX_PLUGIN_TOTAL_BYTES} bytes.`;
        }
      } else {
        return `Unsupported special filesystem entry rejected at '${rel}'.`;
      }
    }
    return null;
  };

  const err = walk(rootDir, "", 0);
  return err ? { ok: false, reason: err } : { ok: true };
}

export interface PluginPlaceholderVars {
  pluginRoot?: string;
  pluginData?: string;
  projectDir?: string;
  env?: Record<string, string | undefined>;
}

export function expandPluginPlaceholders(input: string, vars: PluginPlaceholderVars): string {
  return input.replace(/\$\{([A-Za-z0-9_:-]+)\}/g, (match, expr: string) => {
    if (expr === "PLUGIN_ROOT" || expr === "MINIMAX_PLUGIN_ROOT") {
      return vars.pluginRoot ?? match;
    }
    if (expr === "PLUGIN_DATA") {
      return vars.pluginData ?? match;
    }
    if (expr === "MINIMAX_PROJECT_DIR") {
      return vars.projectDir ?? match;
    }
    if (expr.startsWith("env:")) {
      const envKey = expr.slice(4);
      const resolved = vars.env ? vars.env[envKey] : process.env[envKey];
      return resolved ?? "";
    }
    const directEnv = vars.env ? vars.env[expr] : process.env[expr];
    if (typeof directEnv === "string") {
      return directEnv;
    }
    return match;
  });
}

export function safeReadTextFile(filePath: string, maxBytes = MAX_TEXT_DOC_BYTES): string {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing to read non-regular file or symlink: ${filePath}`);
  }
  if (st.size > maxBytes) {
    throw new Error(`File '${filePath}' (${st.size} bytes) exceeds maximum allowed size (${maxBytes} bytes).`);
  }
  return fs.readFileSync(filePath, "utf8");
}
