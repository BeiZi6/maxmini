/**
 * Maxmini Host Entry Point (Windows 11 / macOS / Linux host daemon).
 * Always uses an isolated data directory (never touches active ~/.minimax protected state).
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { mintPairingBundle, resolveIsolatedDataDir } from "./cli-commands.js";
import { detectLanIpv4Addresses, MaxminiLanDiscoveryBroadcaster } from "./lan-discovery.js";
import { MaxminiRelayAgent, type RelayEndpointConfig } from "./relay-agent.js";
import { discoverScreenBinary, ScreenSupervisor } from "./screen-supervisor.js";
import { createLocalRuntimeHostV2 } from "./runtime/local-runtime-host-v2.js";

export * from "./db/bunny-schema.js";
export * from "./db/host-store.js";
export * from "./runtime-bridge.js";
export * from "./workbench-projector.js";
export * from "./realtime-outlet.js";
export * from "./im-outlets/wechat.js";
export * from "./e2e-crypto.js";
export * from "./relay-agent.js";
export * from "./http-ws-router.js";
export * from "./screen-supervisor.js";
export * from "./utility-model-service.js";
export * from "./dynamic-modules.js";
export * from "./lan-discovery.js";
export * from "./qr-ascii.js";
export * from "./cli-commands.js";
export * from "./vendor-upstream/minimax-code/index.js";
export * from "./search/index.js";
export * from "./extensions/index.js";
export * from "./agent/index.js";
export * from "./magpie/magpie-bridge.js";

export interface StartHostDaemonOptions {
  dataDir?: string;
  workspaceRoot?: string;
  enableMagpieDiscovery?: boolean;
  host?: string;
  port?: number;
  primaryRelay?: string;
  backupRelay?: string;
  deviceId?: string;
  enableLanDiscovery?: boolean;
  screenBin?: string;
  screenListenAddr?: string;
  screenAuthToken?: string;
  screenExternal?: boolean;
  internalShutdownToken?: string;
  shutdownOnStdinEof?: boolean;
}

export async function startHostDaemon(options: StartHostDaemonOptions = {}): Promise<void> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  let shutdownHandler: (() => Promise<void>) | undefined;
  let screenSupervisor: ScreenSupervisor | undefined;
  // The desktop launches cli.js inside the installation directory. Do not make
  // the bundled runtime the default writable workspace for model tools.
  const workspaceRoot = options.workspaceRoot ?? (options.shutdownOnStdinEof ? path.join(dataDir, "workspace") : process.cwd());
  if (!options.workspaceRoot && options.shutdownOnStdinEof) fs.mkdirSync(workspaceRoot, { recursive: true });
  if (!fs.statSync(workspaceRoot).isDirectory()) throw new Error("Sunny 工作目录不可用");
  const listenAddr = options.screenListenAddr ?? process.env.MAXMINI_SCREEN_LISTEN?.trim();
  const localAuthToken = options.screenAuthToken ?? process.env.MAXMINI_SCREEN_TOKEN?.trim();
  const internalShutdownToken = options.internalShutdownToken ?? process.env.MAXMINI_INTERNAL_SHUTDOWN_TOKEN?.trim();
  // Never pass desktop IPC credentials through to hooks, tools or other subprocesses.
  delete process.env.MAXMINI_INTERNAL_SHUTDOWN_TOKEN;
  delete process.env.MAXMINI_SCREEN_TOKEN;
  const external = options.screenExternal ?? Boolean(listenAddr && localAuthToken);
  if (external && (!localAuthToken || !listenAddr || !/^(?:127\.0\.0\.1|\[::1\]):\d{1,5}$/.test(listenAddr)
    || Number(listenAddr.split(":").at(-1)) < 1 || Number(listenAddr.split(":").at(-1)) > 65535)) {
    throw new Error("Sunny 内置画面服务的本机地址或授权不可用");
  }
  const discoveredBin = external ? null : discoverScreenBinary(options.screenBin);
  if (discoveredBin || external) {
    screenSupervisor = new ScreenSupervisor({ binaryPath: discoveredBin ?? undefined, listenAddr, localAuthToken, external });
  }
  const runtimeHost = await createLocalRuntimeHostV2({
    dataDir, workspaceRoot,
    host: options.host,
    port: options.port,
    primaryRelay: options.primaryRelay,
    backupRelay: options.backupRelay,
    deviceId: options.deviceId,
    allowMagpieDefaultPortProbe: options.enableMagpieDiscovery !== false,
    extraServerOptions: {
      screenSupervisor,
      ownScreenSupervisor: Boolean(screenSupervisor && !external),
      internalShutdownToken,
      onShutdownRequested: () => { void shutdownHandler?.(); },
    },
  });
  const { hostStore, server, setup: setupRes } = runtimeHost;
  if (screenSupervisor && !external) {
    const health = await screenSupervisor.startAndWaitReady();
    if (!health.ok) console.warn("[Sunny] 画面服务暂不可用");
  }
  const listening = await runtimeHost.start();
  const device = hostStore.listPairedDevices()[0];
  const deviceId = options.deviceId ?? device?.deviceId ?? setupRes.deviceId;

  const primaryRelay =
    options.primaryRelay ?? (hostStore.getHostConfigValue<string>("primaryRelayOrigin") ?? undefined);
  const backupRelay =
    options.backupRelay ?? (hostStore.getHostConfigValue<string | null>("backupRelayOrigin") ?? undefined);

  const relays: RelayEndpointConfig[] = [];
  if (primaryRelay && !primaryRelay.includes("relay.example.com")) {
    relays.push({ name: "primary", wsOrigin: primaryRelay });
  }
  if (backupRelay && !backupRelay.includes("relay.example.com")) {
    relays.push({ name: "backup", wsOrigin: backupRelay });
  }

  let relayAgent: MaxminiRelayAgent | null = null;
  if (relays.length > 0 && device) {
    relayAgent = new MaxminiRelayAgent({
      hostDeviceId: deviceId,
      hostName: setupRes.hostName,
      pairingSecretB64Url: device.pairingSecretB64Url,
      relays,
      localHttpOrigin: `http://127.0.0.1:${listening.port}`,
      hostStore,
    });
    server.setRelayAgent(relayAgent);
    await relayAgent.start();
  }

  const isLoopbackOnly = listening.host === "127.0.0.1" || listening.host === "::1" || listening.host === "localhost";
  const lanEnabled = options.enableLanDiscovery ?? Boolean(hostStore.getHostConfigValue<boolean>("lanDiscovery") ?? true);
  let lanDiscovery: MaxminiLanDiscoveryBroadcaster | null = null;
  if (lanEnabled && !isLoopbackOnly) {
    lanDiscovery = new MaxminiLanDiscoveryBroadcaster({
      hostName: setupRes.hostName,
      deviceId,
      port: listening.port,
    });
    await lanDiscovery.start();
  }

  const resolvedLanIp =
    listening.host === "0.0.0.0" || listening.host === "::"
      ? (detectLanIpv4Addresses()[0] ?? "127.0.0.1")
      : listening.host;
  mintPairingBundle(hostStore, {
    hostName: setupRes.hostName,
    primaryRelayOrigin: primaryRelay,
    backupRelayOrigin: backupRelay,
    lanAddress: `${resolvedLanIp}:${listening.port}`,
  });

  console.log(`[maxmini-host] listening on ${listening.origin} (steward=Sunny, version=${setupRes.hostVersion}, dataDir=${dataDir})`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await lanDiscovery?.stop();
      await relayAgent?.stop();
      await runtimeHost.stop();
    } finally {
      process.exit(0);
    }
  };
  shutdownHandler = shutdown;
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  if (options.shutdownOnStdinEof) {
    process.stdin.resume();
    process.stdin.once("end", () => void shutdown());
    process.stdin.once("close", () => void shutdown());
  }
  // Discovery is optional: register shutdown and accept /healthz even if a gateway stalls.
  if (options.enableMagpieDiscovery !== false) {
    try {
      const bound = await server.probeAndBindMagpie({ autoBind: false });
      if (!shuttingDown && bound.status.online) {
        await runtimeHost.modelCatalog.syncMagpie({ reuseProbe: true, autoBindIfEmpty: true });
        if (shuttingDown) return;
        runtimeHost.magpieBridge.bindSearchIfUnset(runtimeHost.searchRegistry);
      }
    } catch {
      console.warn("[Sunny] 本机 Magpie 暂不可用，保留已保存的渠道设置");
    }
  }
}

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const portRaw = parseArg("--port");
  await startHostDaemon({
    dataDir: parseArg("--data-dir"),
    workspaceRoot: parseArg("--workspace"),
    enableMagpieDiscovery: !process.argv.includes("--no-magpie-probe"),
    host: parseArg("--host") ?? "0.0.0.0",
    port: portRaw ? Number(portRaw) : 18788,
    primaryRelay: parseArg("--relay-primary"),
    backupRelay: parseArg("--relay-backup"),
    deviceId: parseArg("--device-id"),
    shutdownOnStdinEof: process.argv.includes("--shutdown-on-stdin-eof"),
  });
}
export * from "./models/model-catalog-service.js";
export * from "./bunny/bunny-orchestrator.js";
export * from "./runtime/local-runtime-host-v2.js";
export * from "./runtime/worktree-service.js";
export * from "./runtime/cron-scheduler.js";
export * from "./runtime/background-subagent.js";
export * from "./runtime/history-compaction.js";
