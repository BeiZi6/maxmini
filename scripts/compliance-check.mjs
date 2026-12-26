#!/usr/bin/env node
/**
 * Maxmini M1 Compliance, License, De-branding, and Zero-Secret / Zero-Public-IP Gate.
 * Fails fast if required directories are missing or if any forbidden token/secret/public IP is found.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const REQUIRED_FILES = [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "protocol/bunny-api.schema.json",
  "protocol/screen-ws.schema.json",
  "protocol/e2e-relay.schema.json",
  "protocol/types.ts",
  "sidestore/sidestore-source.json",
  ".github/workflows/build-sidestore-ipa.yml",
  "scripts/import-persona-assets.py",
  "packages/maxmini-host/package.json",
  "services/maxmini-relay/server.mjs",
  "services/maxmini-screen/go.mod",
  "apps/maxmini-desktop/go.mod",
  "apps/maxmini-desktop/mygo.json",
  "apps/maxmini-desktop/main.go",
  "apps/maxmini-desktop/third_party/mygo/LICENSE",
];

const REQUIRED_DIRS = ["protocol", "packages", "services", "apps", "scripts", "sidestore", "ios", ".github"];

const FORBIDDEN_CODE_PATTERNS = [
  { name: "Alma bundle/identifier", regex: /me\.yetone/i },
  { name: "Alma deep link", regex: /alma:\/\//i },
  { name: "Alma E2E marker", regex: /__alma_e2e__/i },
  { name: "Sharkode reference", regex: /Sharkode|SharkPeer|SharkodeFrameV01/i },
  { name: "AGPL Strudel dependency", regex: /gwlive_strudel|@strudel\//i },
  { name: "EPL elkjs dependency", regex: /\belkjs\b/i },
  { name: "EPL m2_bm JS bundle", regex: /m2_bm\.js/i },
  { name: "Embedded goja VM", regex: /dop251\/goja/i },
  { name: "CC-BY twemoji bundle", regex: /pol_twemoji|twemoji\.bin/i },
  { name: "Alma mascot assets", regex: /mascot_assets/i },
];

const SECRET_PATTERNS = [
  { name: "Private key block", regex: /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 )?PRIVATE KEY-----/ },
  { name: "OpenAI/Anthropic/Sk token", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "GitHub PAT", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
];

// Matches IPv4 literals; rejects public IPs outside RFC1918 / loopback / RFC5737 TEST-NET / link-local / 0.0.0.0
const IPV4_REGEX = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;

function isAllowedIpv4(a, b, c, d) {
  if (a > 255 || b > 255 || c > 255 || d > 255) return true; // not an IP (e.g. version)
  if (a === 0 && b === 0 && c === 0 && d === 0) return true;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 169 && b === 254) return true; // link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT RFC6598
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 224 && b === 0 && c === 0 && d === 251) return true; // RFC 6762 mDNS link-local multicast
  return false;
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".worktrees", "dist", "dist-release", "build", ".venv", ".venv-assets"]);
const BINARY_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".sqlite", ".ipa", ".zip", ".exe", ".dll", ".tgz", ".gz", ".woff", ".woff2", ".ttf", ".otf"]);

// Files that legitimately contain attribution / compliance patterns themselves
const CODE_BRAND_EXEMPT = new Set([
  "THIRD_PARTY_NOTICES.md",
  "LICENSE",
  "README.md",
  "scripts/compliance-check.mjs",
  ".github/workflows/sunny-sidestore-artifact.yml",
]);

const violations = [];

for (const dir of REQUIRED_DIRS) {
  const full = path.join(repoRoot, dir);
  if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
    violations.push(`Missing required directory: ${dir}`);
  }
}

for (const rel of REQUIRED_FILES) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    violations.push(`Missing required file: ${rel}`);
  }
}

// Validate SideStore source.json structure without rejecting appPermissions
const sideStorePath = path.join(repoRoot, "sidestore/sidestore-source.json");
if (fs.existsSync(sideStorePath)) {
  try {
    const src = JSON.parse(fs.readFileSync(sideStorePath, "utf8"));
    const app = src.apps?.[0];
    if (!src.name || !src.identifier || !app?.bundleIdentifier || !Array.isArray(app?.versions)) {
      violations.push("sidestore/sidestore-source.json missing required root/app fields");
    }
    if (!app?.appPermissions || !Array.isArray(app.appPermissions.entitlements) || !app.appPermissions.privacy) {
      violations.push("sidestore/sidestore-source.json must preserve appPermissions: { entitlements, privacy }");
    }
    if (app?.appPermissions?.entitlements?.includes("aps-environment")) {
      violations.push("sidestore/sidestore-source.json must not include aps-environment for free SideStore accounts");
    }
  } catch (err) {
    violations.push(`sidestore/sidestore-source.json parse error: ${err.message}`);
  }
}

// Validate Caddyfile transport http block has no semicolons
const caddyPath = path.join(repoRoot, "services/maxmini-relay/docker/Caddyfile.snippet");
if (fs.existsSync(caddyPath)) {
  const caddyText = fs.readFileSync(caddyPath, "utf8");
  if (/transport\s+http\s*\{[^}]*;[^}]*\}/s.test(caddyText)) {
    violations.push("Caddyfile.snippet transport http block must separate directives by newlines without semicolons");
  }
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    // Local source checkouts and native audit build caches are not shipped.
    const relativeDir = path.relative(repoRoot, path.join(dir, entry.name)).split(path.sep).join("/");
    if (entry.isDirectory() && [".tmp/mcode", ".tmp/compare-magpie-7612/magpie-0.1.7612", ".ui-audit-v3/windows/run/go-build"].includes(relativeDir)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (BINARY_EXTS.has(ext)) continue;
    const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
    const content = fs.readFileSync(full, "utf8");

    if (!CODE_BRAND_EXEMPT.has(rel)) {
      for (const rule of FORBIDDEN_CODE_PATTERNS) {
        if (rule.regex.test(content)) {
          violations.push(`[${rule.name}] Forbidden pattern in ${rel}`);
        }
      }
    }

    for (const rule of SECRET_PATTERNS) {
      if (rule.regex.test(content)) {
        violations.push(`[${rule.name}] Potential secret leak in ${rel}`);
      }
    }

    // Enforce zero WebView2 usage in Maxmini's own desktop Go source (pure mygo/ui GPU only)
    if (rel.startsWith("apps/maxmini-desktop/") && !rel.startsWith("apps/maxmini-desktop/third_party/") && rel.endsWith(".go")) {
      if (/\bWindowOptions\s*\{[^}]*\bURL\s*:/s.test(content) || /ui\.WebView\b|webview2/i.test(content)) {
        violations.push(`[Zero-WebView2 Policy] Forbidden WebView/URL reference in ${rel}`);
      }
    }

    // Skip vendored upstream third_party/mygo for Win32 SxS assembly version & SVG path coordinate false positives
    if (!rel.startsWith("apps/maxmini-desktop/third_party/mygo/")) {
      let match;
      IPV4_REGEX.lastIndex = 0;
      while ((match = IPV4_REGEX.exec(content)) !== null) {
        const [ip, a, b, c, d] = match;
        if (!isAllowedIpv4(Number(a), Number(b), Number(c), Number(d))) {
          violations.push(`[Unredacted public IPv4] ${ip} in ${rel}`);
        }
      }
    }
  }
}

walk(repoRoot);

if (violations.length > 0) {
  console.error("COMPLIANCE GATE FAILED:");
  for (const v of violations) console.error("  - " + v);
  process.exit(1);
}

console.log("COMPLIANCE GATE PASSED: 0 license, de-branding, secret, or unredacted IP violations.");
