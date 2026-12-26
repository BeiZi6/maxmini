#!/usr/bin/env node
/**
 * Maxmini Host CLI (`maxmini`).
 * Subcommands:
 *   maxmini doctor [--json] [--data-dir <dir>] [--port <n>]
 *   maxmini setup [--non-interactive] [--json] [--data-dir <dir>] [--port <n>] [--host <ip>]
 *   maxmini config get [key] [--json] [--data-dir <dir>]
 *   maxmini config set <key> <value> [--json] [--data-dir <dir>]
 *   maxmini pair [--qr] [--json] [--data-dir <dir>] [--ttl-seconds <n>]
 *   maxmini prompt [--json]
 *   maxmini start [--data-dir <dir>] [--host <ip>] [--port <n>]
 */

import { pathToFileURL } from "node:url";
import {
  getAgentSetupPrompt,
  runConfigAuto,
  runConfigGet,
  runConfigSet,
  runDeviceRevoke,
  runDevicesList,
  runDoctor,
  runMagpieBindAuto,
  runMagpieProbe,
  runPair,
  runPluginsList,
  runPluginsReload,
  runPluginToggle,
  runSetup,
  runSkillsList,
  runSkillToggle,
} from "./cli-commands.js";
import { startHostDaemon } from "./index.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

export async function runCli(argv: string[]): Promise<number> {
  const cmd = argv[0] ?? "help";
  const asJson = hasFlag(argv, "--json");
  const dataDir = parseFlag(argv, "--data-dir");

  const emit = (payload: unknown, humanText?: string) => {
    if (asJson) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else if (humanText) {
      process.stdout.write(`${humanText}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    }
  };

  try {
    if (cmd === "doctor") {
      const portRaw = parseFlag(argv, "--port");
      const report = await runDoctor({
        dataDir,
        port: portRaw ? Number(portRaw) : undefined,
        primaryRelayOrigin: parseFlag(argv, "--relay") ?? parseFlag(argv, "--relay-primary"),
        skipRelayProbe: hasFlag(argv, "--skip-relay-probe"),
      });
      const lines = [
        `Sunny 宿主机检查（v${report.hostVersion}，协议 v${report.protocolVersion}）`,
        ...report.checks.map((c) => `  [${c.status.toUpperCase()}] ${c.label}: ${c.detail}${c.hint ? ` (${c.hint})` : ""}`),
      ];
      emit(report, lines.join("\n"));
      return report.ok ? 0 : 1;
    }

    if (cmd === "setup") {
      const portRaw = parseFlag(argv, "--port");
      const result = await runSetup({
        dataDir,
        host: parseFlag(argv, "--host"),
        port: portRaw ? Number(portRaw) : undefined,
        hostName: parseFlag(argv, "--host-name"),
        primaryRelayOrigin: parseFlag(argv, "--relay") ?? parseFlag(argv, "--relay-primary"),
        backupRelayOrigin: parseFlag(argv, "--relay-backup"),
        rotateSecret: hasFlag(argv, "--rotate-secret"),
        skipRelayProbe: true,
      });
      emit(
        result,
        `Sunny ${result.idempotentReused ? "已复用现有配置" : "初始化完成"}，设备 ${result.deviceId}，数据目录 ${result.dataDir}，监听 ${result.host}:${result.port}`
      );
      return result.ok ? 0 : 1;
    }

    if (cmd === "config") {
      const action = argv[1];
      if (action === "get") {
        const key = argv[2] && !argv[2].startsWith("--") ? argv[2] : undefined;
        const res = runConfigGet({ dataDir, key });
        emit(res);
        return 0;
      }
      if (action === "auto") {
        const res = await runConfigAuto({
          dataDir,
          force: hasFlag(argv, "--force"),
          skipRelayProbe: true,
          skipPortProbe: hasFlag(argv, "--skip-port-probe"),
        });
        emit(
          res,
          `Sunny config auto complete: deviceId=${res.deviceId}, magpieOnline=${res.magpie.status.online}, primary=${res.magpie.boundPrimaryModel ?? "kept"}, utility=${res.magpie.boundUtilityModel ?? "kept"}, decision=${res.magpie.boundDecisionModel ?? "kept"}`
        );
        return res.ok ? 0 : 1;
      }
      if (action === "set") {
        const flagMappings: Array<[string, string]> = [
          ["--runtime-model", "runtime.model"],
          ["--utility-model", "utility.model"],
          ["--decision-model", "decision.model"],
          ["--effort", "runtime.effort"],
          ["--relay", "primaryRelayOrigin"],
          ["--relay-primary", "primaryRelayOrigin"],
          ["--relay-backup", "backupRelayOrigin"],
        ];
        const batchUpdates: Array<{ key: string; value: unknown }> = [];
        for (const [flag, cfgKey] of flagMappings) {
          const val = parseFlag(argv, flag);
          if (val !== undefined) {
            const r = runConfigSet({ dataDir, key: cfgKey, rawValue: val });
            batchUpdates.push({ key: r.key, value: r.value });
          }
        }
        if (batchUpdates.length > 0) {
          emit({ ok: true, dataDir, updated: batchUpdates });
          return 0;
        }
        const key = argv[2];
        const rawValue = argv[3];
        if (!key || rawValue === undefined || key.startsWith("--")) {
          throw new Error("Usage: maxmini config set <key> <value> [--json] OR --runtime-model <id> --utility-model <id> --decision-model <id> --relay <url>");
        }
        const res = runConfigSet({ dataDir, key, rawValue });
        emit(res, `Updated ${res.key} = ${JSON.stringify(res.value)}`);
        return 0;
      }
      throw new Error("Usage: maxmini config <get|set|auto> ...");
    }

    if (cmd === "magpie") {
      const action = argv[1] ?? "probe";
      if (action === "probe") {
        const res = await runMagpieProbe({
          configDir: parseFlag(argv, "--magpie-dir"),
          endpointOverride: parseFlag(argv, "--endpoint"),
        });
        emit(
          res,
          res.status.online
            ? `Magpie online at ${res.status.endpoint} (v${res.status.version ?? "local"}, ${res.status.modelCount} models, ${res.quotaPools.length} quota pools)`
            : `Magpie offline (${res.status.error ?? "not detected"})`
        );
        return res.ok ? 0 : 1;
      }
      if (action === "bind") {
        const res = await runMagpieBindAuto({
          dataDir,
          configDir: parseFlag(argv, "--magpie-dir"),
          endpointOverride: parseFlag(argv, "--endpoint"),
          force: hasFlag(argv, "--force") || hasFlag(argv, "--auto"),
        });
        emit(
          res,
          res.ok
            ? `Magpie bound: primary=${res.result.boundPrimaryModel ?? "unchanged"}, utility=${res.result.boundUtilityModel ?? "unchanged"}, decision=${res.result.boundDecisionModel ?? "unchanged"}, mcpSearch=${res.result.boundMcpSearch}`
            : `Magpie bind skipped: ${res.result.skippedReason ?? "offline"}`
        );
        return res.ok ? 0 : 1;
      }
      throw new Error("Usage: maxmini magpie <probe|bind> [--auto] [--json]");
    }

    if (cmd === "pair") {
      const ttlRaw = parseFlag(argv, "--ttl-seconds");
      const wantQr = hasFlag(argv, "--qr") || !asJson;
      const res = await runPair({
        dataDir,
        qr: wantQr,
        ttlSeconds: ttlRaw ? Number(ttlRaw) : undefined,
        primaryRelayOrigin: parseFlag(argv, "--relay") ?? parseFlag(argv, "--relay-primary"),
        backupRelayOrigin: parseFlag(argv, "--relay-backup"),
        lanAddress: parseFlag(argv, "--lan"),
      });
      const human = [
        `Sunny 配对已就绪（${res.hostName} / ${res.deviceId}）`,
        `6-Digit Magnet Short Code: ${res.formattedShortCode} (valid ${Math.round(res.ttlSeconds / 60)} min)`,
        `LAN Direct: http://${res.lanAddress ?? "127.0.0.1:18788"}`,
        `Deep Link: ${res.pairingUri}`,
        ...(res.asciiQr ? ["", res.asciiQr] : []),
      ].join("\n");
      emit(res, human);
      return 0;
    }

    if (cmd === "devices") {
      const action = argv[1] ?? "list";
      if (action === "list") {
        const res = runDevicesList({ dataDir });
        const lines = [
          `Paired Devices (${res.activeCount} active, ${res.revokedCount} revoked):`,
          ...res.devices.map(
            (d) =>
              `  [${d.status.toUpperCase()}] ${d.clientDeviceId} (${d.clientName}) lastSeen=${new Date(d.lastSeenAtMs).toISOString()}`
          ),
        ];
        emit(res, lines.join("\n"));
        return 0;
      }
      if (action === "revoke") {
        const targetId = argv[2];
        if (!targetId || targetId.startsWith("--")) {
          throw new Error("Usage: maxmini devices revoke <clientDeviceId> [--json] [--data-dir <dir>]");
        }
        const res = runDeviceRevoke({ dataDir, clientDeviceId: targetId });
        emit(
          res,
          res.ok
            ? `Revoked paired device '${targetId}'.`
            : `Device '${targetId}' not found.`
        );
        return res.ok ? 0 : 1;
      }
      throw new Error("Usage: maxmini devices <list|revoke> ...");
    }

    if (cmd === "plugins") {
      const action = argv[1] ?? "list";
      const workspaceRoot = parseFlag(argv, "--workspace");
      if (action === "list") {
        const res = runPluginsList({ dataDir, workspaceRoot });
        const lines = [
          `Plugins (${res.stats.pluginsEnabled}/${res.stats.pluginsTotal} enabled):`,
          ...res.plugins.map((p) => `  [${p.enabled ? "ON " : "OFF"}] ${p.name} v${p.version} (${p.source}) — ${p.skills.length} skills, ${p.mcpServers.length} MCP, ${p.subagents.length} subagents, ${p.hookCount} hooks`),
        ];
        emit(res, lines.join("\n"));
        return 0;
      }
      if (action === "enable" || action === "disable") {
        const pluginId = argv[2];
        if (!pluginId || pluginId.startsWith("--")) {
          throw new Error(`Usage: maxmini plugins ${action} <pluginId> [--json]`);
        }
        const res = runPluginToggle({ dataDir, workspaceRoot, pluginId, enabled: action === "enable" });
        emit(res, `Plugin '${pluginId}' ${action === "enable" ? "enabled" : "disabled"}.`);
        return 0;
      }
      if (action === "reload") {
        const res = await runPluginsReload({ dataDir, workspaceRoot, discoverMcp: hasFlag(argv, "--discover-mcp") });
        emit(res, `Reloaded ${res.stats.pluginsEnabled}/${res.stats.pluginsTotal} plugins, ${res.stats.skillsEnabled}/${res.stats.skillsTotal} skills.`);
        return 0;
      }
      throw new Error("Usage: maxmini plugins <list|enable|disable|reload> ...");
    }

    if (cmd === "skills") {
      const action = argv[1] ?? "list";
      const workspaceRoot = parseFlag(argv, "--workspace");
      if (action === "list") {
        const res = runSkillsList({ dataDir, workspaceRoot });
        const lines = [
          `Skills (${res.stats.skillsEnabled}/${res.stats.skillsTotal} enabled):`,
          ...res.skills.map((s) => `  [${s.effectiveEnabled ? "ON " : "OFF"}] ${s.id} (${s.source}) — ${s.description.slice(0, 80)}`),
        ];
        emit(res, lines.join("\n"));
        return 0;
      }
      if (action === "enable" || action === "disable") {
        const skillId = argv[2];
        if (!skillId || skillId.startsWith("--")) {
          throw new Error(`Usage: maxmini skills ${action} <skillId> [--json]`);
        }
        const res = runSkillToggle({ dataDir, workspaceRoot, skillId, enabled: action === "enable" });
        emit(res, `Skill '${skillId}' ${action === "enable" ? "enabled" : "disabled"}.`);
        return 0;
      }
      throw new Error("Usage: maxmini skills <list|enable|disable> ...");
    }

    if (cmd === "prompt") {
      const p = getAgentSetupPrompt();
      emit(p, p.promptText);
      return 0;
    }

    if (cmd === "start") {
      const portRaw = parseFlag(argv, "--port");
      await startHostDaemon({
        dataDir,
        workspaceRoot: parseFlag(argv, "--workspace"),
        enableMagpieDiscovery: !hasFlag(argv, "--no-magpie-probe"),
        host: parseFlag(argv, "--host"),
        port: portRaw ? Number(portRaw) : undefined,
        primaryRelay: parseFlag(argv, "--relay") ?? parseFlag(argv, "--relay-primary"),
        backupRelay: parseFlag(argv, "--relay-backup"),
        deviceId: parseFlag(argv, "--device-id"),
        shutdownOnStdinEof: hasFlag(argv, "--shutdown-on-stdin-eof"),
      });
      return 0;
    }

    emit(
      {
        ok: true,
        usage: [
          "maxmini doctor [--json] [--data-dir <dir>] [--port <n>]",
          "maxmini setup [--non-interactive] [--json] [--data-dir <dir>] [--port <n>]",
          "maxmini config get [key] [--json] [--data-dir <dir>]",
          "maxmini config set <key> <value> [--json] [--data-dir <dir>]",
          "maxmini plugins <list|enable|disable|reload> [--json] [--data-dir <dir>] [--workspace <dir>]",
          "maxmini skills <list|enable|disable> [--json] [--data-dir <dir>] [--workspace <dir>]",
          "maxmini pair [--qr] [--json] [--data-dir <dir>] [--relay <ws://ip:18787>] [--ttl-seconds <n>]",
          "maxmini devices <list|revoke> [clientDeviceId] [--json] [--data-dir <dir>]",
          "maxmini prompt [--json]",
          "maxmini start [--data-dir <dir>] [--host <ip>] [--port <n>]",
        ],
      },
      "Sunny CLI 可用命令 doctor, setup, config get|set, plugins, skills, pair, prompt, start"
    );
    return 0;
  } catch (err) {
    const code = (err as { code?: string })?.code ?? "CLI_ERROR";
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message } }, null, 2)}\n`);
    } else {
      process.stderr.write(`[Sunny] 错误 (${code}) ${message}\n`);
    }
    return 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const code = await runCli(process.argv.slice(2));
  if (process.argv[2] !== "start" || code !== 0) process.exit(code);
}
