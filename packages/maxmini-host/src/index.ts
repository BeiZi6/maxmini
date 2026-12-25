/**
 * Maxmini Host Entry Point (Windows 11 / macOS / Linux host daemon).
 * Always uses an isolated data directory (never touches active ~/.minimax protected state).
 */

import os from "node:os";
import path from "node:path";
import { mintPairingBundle, resolveIsolatedDataDir, runSetup } from "./cli-commands.js";
import { MaxminiHostStore } from "./db/host-store.js";
import { MaxminiHostServer } from "./http-ws-router.js";
import { MaxminiLanDiscoveryBroadcaster } from "./lan-discovery.js";
import { MaxminiRealtimeOutlet } from "./realtime-outlet.js";
import { MaxminiRelayAgent, type RelayEndpointConfig } from "./relay-agent.js";
import { LocalBunnyRuntimeBridge } from "./runtime-bridge.js";
import { discoverScreenBinary, ScreenSupervisor } from "./screen-supervisor.js";
import { WorkbenchProjector } from "./workbench-projector.js";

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

export interface StartHostDaemonOptions {
  dataDir?: string;
  host?: string;
  port?: number;
  primaryRelay?: string;
  backupRelay?: string;
  deviceId?: string;
  enableLanDiscovery?: boolean;
  screenBin?: string;
  screenListenAddr?: string;
}

export async function startHostDaemon(options: StartHostDaemonOptions = {}): Promise<void> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  const setupRes = await runSetup({
    dataDir,
    host: options.host,
    port: options.port,
    primaryRelayOrigin: options.primaryRelay,
    backupRelayOrigin: options.backupRelay,
    skipRelayProbe: true,
    skipPortProbe: true,
  });

  const host = options.host ?? setupRes.host;
  const port = options.port ?? setupRes.port;
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dataDir, "bunny-data") });
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const discoveredScreenBin = discoverScreenBinary(options.screenBin);
  const screenSupervisor = discoveredScreenBin
    ? new ScreenSupervisor({
        binaryPath: discoveredScreenBin,
        listenAddr: options.screenListenAddr ?? "127.0.0.1:18789",
      })
    : undefined;
  if (screenSupervisor) {
    const h = await screenSupervisor.startAndWaitReady();
    if (!h.ok) {
      console.warn(`[maxmini-host] maxmini-screen sidecar standby: ${h.error ?? "unavailable"}`);
    }
  }

  const server = new MaxminiHostServer({
    host,
    port,
    hostName: setupRes.hostName,
    dataDir,
    bridge,
    hostStore,
    projector,
    outlet,
    screenSupervisor,
    ownScreenSupervisor: Boolean(screenSupervisor),
  });

  const listening = await server.listen();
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
    });
    await relayAgent.start();
  }

  const lanEnabled = options.enableLanDiscovery ?? Boolean(hostStore.getHostConfigValue<boolean>("lanDiscovery") ?? true);
  let lanDiscovery: MaxminiLanDiscoveryBroadcaster | null = null;
  if (lanEnabled) {
    lanDiscovery = new MaxminiLanDiscoveryBroadcaster({
      hostName: setupRes.hostName,
      deviceId,
      port: listening.port,
    });
    await lanDiscovery.start();
  }

  const bundle = mintPairingBundle(hostStore, {
    hostName: setupRes.hostName,
    primaryRelayOrigin: primaryRelay,
    backupRelayOrigin: backupRelay,
    lanAddress: `${listening.host === "0.0.0.0" ? "127.0.0.1" : listening.host}:${listening.port}`,
  });

  console.log(`[maxmini-host] listening on ${listening.origin} (steward=Sunny, version=${setupRes.hostVersion}, dataDir=${dataDir})`);
  console.log(`[maxmini-host] 6-digit magnet code: ${bundle.formattedCode}`);
  console.log(`[maxmini-host] pairing URI: ${bundle.pairingUri}`);

  const shutdown = async () => {
    await lanDiscovery?.stop();
    await relayAgent?.stop();
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const isMain = process.argv[1] && import.meta.url.endsWith(path.resolve(process.argv[1]).replace(/\\/g, "/"));
if (isMain) {
  const portRaw = parseArg("--port");
  await startHostDaemon({
    dataDir: parseArg("--data-dir") ?? path.join(os.tmpdir(), "maxmini-host-isolated"),
    host: parseArg("--host") ?? "127.0.0.1",
    port: portRaw ? Number(portRaw) : 18788,
    primaryRelay: parseArg("--relay-primary"),
    backupRelay: parseArg("--relay-backup"),
    deviceId: parseArg("--device-id"),
  });
}
