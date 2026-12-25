/**
 * Maxmini Host CLI Entry Point (Windows 11 first-launch host daemon).
 * Always uses an isolated data directory (never touches active ~/.minimax protected state).
 */

import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { MaxminiHostStore } from "./db/host-store.js";
import { generatePairingSecretB64Url } from "./e2e-crypto.js";
import { MaxminiHostServer } from "./http-ws-router.js";
import { MaxminiRealtimeOutlet } from "./realtime-outlet.js";
import { buildPairingDeepLink, MaxminiRelayAgent, type RelayEndpointConfig } from "./relay-agent.js";
import { LocalBunnyRuntimeBridge } from "./runtime-bridge.js";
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

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  const dataDir = path.resolve(parseArg("--data-dir") ?? path.join(os.tmpdir(), "maxmini-host-isolated"));
  const host = parseArg("--host") ?? "127.0.0.1";
  const port = Number(parseArg("--port") ?? "18788");
  const primaryRelay = parseArg("--relay-primary");
  const backupRelay = parseArg("--relay-backup");

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dataDir, "bunny-data") });
  const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const server = new MaxminiHostServer({ host, port, bridge, hostStore, projector, outlet });

  const listening = await server.listen();
  const deviceId = parseArg("--device-id") ?? `host-${crypto.randomUUID().slice(0, 8)}`;
  const pairingSecret = generatePairingSecretB64Url();
  hostStore.upsertPairedDevice({
    deviceId,
    label: os.hostname(),
    pairingSecretB64Url: pairingSecret,
    createdAtMs: Date.now(),
    lastSeenAtMs: Date.now(),
  });

  const relays: RelayEndpointConfig[] = [];
  if (primaryRelay) relays.push({ name: "primary", wsOrigin: primaryRelay });
  if (backupRelay) relays.push({ name: "backup", wsOrigin: backupRelay });

  let relayAgent: MaxminiRelayAgent | null = null;
  if (relays.length > 0) {
    relayAgent = new MaxminiRelayAgent({
      hostDeviceId: deviceId,
      pairingSecretB64Url: pairingSecret,
      relays,
      localHttpOrigin: listening.origin,
    });
    await relayAgent.start();
  }

  const deepLink = buildPairingDeepLink({
    primaryRelayOrigin: primaryRelay ?? "wss://relay.example.com",
    backupRelayOrigin: backupRelay,
    hostDeviceId: deviceId,
    pairingSecretB64Url: pairingSecret,
    lanAddress: `${listening.host}:${listening.port}`,
  });

  console.log(`[maxmini-host] listening on ${listening.origin} (steward=Sunny, dataDir=${dataDir})`);
  console.log(`[maxmini-host] pairing URI: ${deepLink}`);

  const shutdown = async () => {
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
