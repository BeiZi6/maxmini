import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import WebSocket from "ws";
import {
  MAXMINI_HOST_VERSION,
  MAXMINI_MIN_CLIENT_PROTOCOL_VERSION,
  MAXMINI_PROTOCOL_VERSION,
} from "../../../protocol/types.js";
import {
  buildMdnsAnnouncementPacket,
  detectLanIpv4Addresses,
  getAgentSetupPrompt,
  HostConfigSecretError,
  HostIsolationError,
  LocalBunnyRuntimeBridge,
  MaxminiHostServer,
  MaxminiHostStore,
  MaxminiRealtimeOutlet,
  resolveIsolatedDataDir,
  runConfigGet,
  runConfigSet,
  runDoctor,
  runPair,
  runSetup,
  WorkbenchProjector,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSyntheticSecretToken(): string {
  return ["sk", "synthetic", "0".repeat(24)].join("-");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows sqlite lock release jitter
    }
  }
});

describe("M2.5 Idempotent JSON CLI & Agent Setup Prompt", () => {
  it("runSetup is idempotent and preserves device identity and pairing secret across runs", async () => {
    const dir = makeTempDir("maxmini-setup-");
    const first = await runSetup({ dataDir: dir, port: 19881, hostName: "Win11-Lab", skipRelayProbe: true });
    assert.equal(first.ok, true);
    assert.equal(first.idempotentReused, false);
    assert.equal(first.port, 19881);
    assert.equal(first.hostVersion, MAXMINI_HOST_VERSION);
    assert.equal(first.protocolVersion, MAXMINI_PROTOCOL_VERSION);

    const second = await runSetup({ dataDir: dir, skipRelayProbe: true });
    assert.equal(second.ok, true);
    assert.equal(second.idempotentReused, true);
    assert.equal(second.deviceId, first.deviceId);
    assert.equal(second.port, 19881);
  });

  it("refuses protected ~/.minimax directory to enforce strict isolation", () => {
    const protectedPath = path.join(os.homedir(), ".minimax", "v2");
    assert.throws(() => resolveIsolatedDataDir(protectedPath), HostIsolationError);
  });

  it("runDoctor returns structured checks for Node, Git, isolation, port, relay, utility env, WeChat, and firewall", async () => {
    const dir = makeTempDir("maxmini-doctor-");
    const report = await runDoctor({ dataDir: dir, port: 19882, skipRelayProbe: true });
    assert.equal(report.ok, true);
    const ids = new Set(report.checks.map((c) => c.id));
    for (const expected of ["node", "git", "isolation", "port", "relay", "utility_model", "wechat_fallback", "firewall"]) {
      assert.equal(ids.has(expected), true, `Missing doctor check: ${expected}`);
    }
  });

  it("runConfigGet/Set reads & writes safely and rejects plaintext API keys", () => {
    const dir = makeTempDir("maxmini-cfg-");
    const setPort = runConfigSet({ dataDir: dir, key: "port", rawValue: "19900" });
    assert.equal(setPort.ok, true);
    assert.equal(setPort.value, 19900);

    const setEnvVar = runConfigSet({ dataDir: dir, key: "utility.apiKeyEnvVar", rawValue: "MY_HELPER_API_KEY" });
    assert.equal(setEnvVar.ok, true);
    assert.equal(setEnvVar.value, "MY_HELPER_API_KEY");

    const gotPort = runConfigGet({ dataDir: dir, key: "port" });
    assert.equal(gotPort.value, 19900);
    const gotEnv = runConfigGet({ dataDir: dir, key: "utility.apiKeyEnvVar" });
    assert.equal(gotEnv.value, "MY_HELPER_API_KEY");

    const fakeSecret = makeSyntheticSecretToken();
    assert.throws(
      () => runConfigSet({ dataDir: dir, key: "utility.apiKey", rawValue: fakeSecret }),
      HostConfigSecretError
    );
    assert.throws(
      () => runConfigSet({ dataDir: dir, key: "utility.apiKeyEnvVar", rawValue: fakeSecret }),
      HostConfigSecretError
    );
  });

  it("runPair generates deep link, ASCII QR, and 6-digit magnet short code", async () => {
    const dir = makeTempDir("maxmini-pair-");
    await runSetup({ dataDir: dir, port: 19883, skipRelayProbe: true });
    const pair = await runPair({ dataDir: dir, qr: true, ttlSeconds: 300 });
    assert.equal(pair.ok, true);
    assert.match(pair.shortCode, /^\d{6}$/);
    assert.match(pair.formattedShortCode, /^\d{3}-\d{3}$/);
    assert.ok(pair.pairingUri.startsWith("maxmini://connect?"));
    assert.ok(pair.pairingUri.includes(`code=${pair.shortCode}`));
    assert.ok(pair.asciiQr && pair.asciiQr.split("\n").length >= 12);
  });

  it("loads canonical AGENT_SETUP_PROMPT.md and executes CLI binary in --json mode", () => {
    const promptInfo = getAgentSetupPrompt();
    assert.equal(promptInfo.version, "2.5");
    assert.ok(promptInfo.promptText.includes("setup --non-interactive --json"));
    assert.ok(promptInfo.promptText.includes("doctor --json"));
    assert.ok(promptInfo.promptText.includes("pair --qr --json"));

    const dir = makeTempDir("maxmini-cli-bin-");
    const cliPath = path.resolve(import.meta.dirname, "../src/cli.js");
    const rawSetup = execFileSync(process.execPath, [cliPath, "setup", "--non-interactive", "--json", "--data-dir", dir, "--port", "19884"], {
      encoding: "utf8",
    });
    const parsedSetup = JSON.parse(rawSetup) as { ok: boolean; deviceId: string; idempotentReused: boolean };
    assert.equal(parsedSetup.ok, true);
    assert.equal(parsedSetup.idempotentReused, false);

    const rawPair = execFileSync(process.execPath, [cliPath, "pair", "--qr", "--json", "--data-dir", dir], {
      encoding: "utf8",
    });
    const parsedPair = JSON.parse(rawPair) as { ok: boolean; shortCode: string; asciiQr: string };
    assert.equal(parsedPair.ok, true);
    assert.match(parsedPair.shortCode, /^\d{6}$/);
    assert.ok(parsedPair.asciiQr.length > 50);
  });
});

describe("M2.5 Decoupled Updates, Dynamic Modules, Short-Code Redeem & mDNS", () => {
  it("exposes protocol negotiation, releaseTracks, dynamic modules, and single-use short-code redeem", async () => {
    const dir = makeTempDir("maxmini-http-m25-");
    const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dir, "bunny-data") });
    const hostStore = new MaxminiHostStore(path.join(dir, "host-data"));
    const projector = new WorkbenchProjector(bridge, hostStore);
    const outlet = new MaxminiRealtimeOutlet(hostStore);
    const server = new MaxminiHostServer({
      host: "127.0.0.1",
      port: 0,
      hostName: "Dev-Win11",
      dataDir: dir,
      bridge,
      hostStore,
      projector,
      outlet,
    });

    const listening = await server.listen();
    try {
      const healthz = (await (await fetch(`${listening.origin}/healthz`)).json()) as Record<string, unknown>;
      assert.equal(healthz.ok, true);
      assert.equal(healthz.protocolVersion, MAXMINI_PROTOCOL_VERSION);
      assert.equal(healthz.minClientProtocolVersion, MAXMINI_MIN_CLIENT_PROTOCOL_VERSION);
      assert.equal(healthz.hostVersion, MAXMINI_HOST_VERSION);
      assert.ok(Array.isArray(healthz.capabilities) && (healthz.capabilities as string[]).includes("dynamic.modules.v1"));

      const boot = (await (await fetch(`${listening.origin}/api/v1/bunny/bootstrap`)).json()) as Record<string, unknown>;
      assert.equal(boot.protocolVersion, MAXMINI_PROTOCOL_VERSION);
      assert.equal(boot.minClientProtocolVersion, MAXMINI_MIN_CLIENT_PROTOCOL_VERSION);
      const tracks = boot.releaseTracks as Record<string, unknown>;
      assert.equal(tracks.hostTrack, "host-v*");
      assert.equal(tracks.iosTrack, "ios-v*");
      assert.equal(tracks.decoupledUpdates, true);
      assert.ok(Array.isArray(boot.dynamicModules) && (boot.dynamicModules as unknown[]).length >= 3);

      const versionResp = (await (await fetch(`${listening.origin}/api/v1/host/version`)).json()) as Record<string, unknown>;
      assert.equal(versionResp.hostVersion, MAXMINI_HOST_VERSION);
      assert.equal(versionResp.updateStatus, "up-to-date");

      const promptResp = (await (await fetch(`${listening.origin}/api/v1/host/setup-prompt`)).json()) as Record<string, unknown>;
      assert.equal(promptResp.version, "2.5");
      assert.equal(typeof promptResp.promptText, "string");

      const beacon = (await (await fetch(`${listening.origin}/api/v1/discovery/beacon`)).json()) as Record<string, unknown>;
      assert.equal(beacon.service, "_maxmini._tcp");
      assert.equal(beacon.pairingReady, true);

      const minted = (await (
        await fetch(`${listening.origin}/api/v1/pairing/short-code`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ttlSeconds: 300 }),
        })
      ).json()) as { code: string; formattedCode: string };
      assert.match(minted.code, /^\d{6}$/);

      const redeemRes = await fetch(`${listening.origin}/api/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: minted.formattedCode }),
      });
      assert.equal(redeemRes.status, 200);
      const redeemed = (await redeemRes.json()) as { pairingSecretB64Url: string; hostDeviceId: string };
      assert.ok(redeemed.pairingSecretB64Url.length >= 20);
      assert.ok(redeemed.hostDeviceId.length > 0);

      const redeemAgain = await fetch(`${listening.origin}/api/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: minted.code }),
      });
      assert.equal(redeemAgain.status, 404);

      const ws = new WebSocket(`${listening.wsOrigin}/ws/bunny/events`);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      const receivedEvents: Array<{ type: string }> = [];
      ws.on("message", (raw) => {
        receivedEvents.push(JSON.parse(raw.toString("utf8")) as { type: string });
      });

      const putResp = await fetch(`${listening.origin}/api/v1/dynamic/config/host-ops-doctor`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          logLevel: "debug",
          lanDiscoveryBroadcast: false,
          futureUnknownFieldFromNextVersion: "should-be-ignored-safely",
        }),
      });
      assert.equal(putResp.status, 200);
      const updatedMod = (await putResp.json()) as { fields: Array<{ key: string; value: unknown }> };
      assert.equal(updatedMod.fields.find((f) => f.key === "logLevel")?.value, "debug");
      assert.equal(updatedMod.fields.find((f) => f.key === "lanDiscoveryBroadcast")?.value, false);

      const badSecretResp = await fetch(`${listening.origin}/api/v1/dynamic/config/sunny-quick-automation`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultWorkspaceSubdir: makeSyntheticSecretToken() }),
      });
      assert.equal(badSecretResp.status, 400);

      const doctorAct = (await (
        await fetch(`${listening.origin}/api/v1/dynamic/actions/run-host-doctor`, { method: "POST" })
      ).json()) as { ok: boolean; actionId: string };
      assert.equal(doctorAct.ok, true);
      assert.equal(doctorAct.actionId, "run-host-doctor");

      const mintAct = (await (
        await fetch(`${listening.origin}/api/v1/dynamic/actions/mint-pairing-code`, { method: "POST" })
      ).json()) as { ok: boolean; data: { code: string } };
      assert.equal(mintAct.ok, true);
      assert.match(mintAct.data.code, /^\d{6}$/);

      const utilAct = (await (
        await fetch(`${listening.origin}/api/v1/dynamic/actions/test-utility-model`, { method: "POST" })
      ).json()) as { ok: boolean; actionId: string };
      assert.equal(utilAct.ok, true);
      assert.equal(utilAct.actionId, "test-utility-model");

      await new Promise((r) => setTimeout(r, 80));
      assert.ok(receivedEvents.some((e) => e.type === "bunny.dynamic.modules_updated"));
      ws.close();

      const packet = buildMdnsAnnouncementPacket({
        instanceName: "Dev-Win11",
        hostFqdn: "dev-win11.local",
        port: listening.port,
        ipv4: "192.168.1.42",
        deviceId: "host-test",
        hostVersion: MAXMINI_HOST_VERSION,
        protocolVersion: MAXMINI_PROTOCOL_VERSION,
      });
      assert.ok(packet.includes(Buffer.from("_maxmini")));
      assert.ok(packet.includes(Buffer.from("ver=" + MAXMINI_HOST_VERSION)));
      assert.ok(packet.includes(Buffer.from("ip=192.168.1.42")));
      assert.ok(packet.includes(Buffer.from([192, 168, 1, 42])));

      const healthAliasRes = await fetch(`${listening.origin}/api/v1/health`);
      assert.equal(healthAliasRes.status, 200);
      const healthAlias = (await healthAliasRes.json()) as { ok: boolean; service: string };
      assert.equal(healthAlias.ok, true);
      assert.equal(healthAlias.service, "maxmini-host");
    } finally {
      await server.close();
      outlet.dispose();
      hostStore.close();
      bridge.close();
    }
  });

  it("detectLanIpv4Addresses prioritizes physical WLAN/Ethernet over virtual TUN/Tailscale/WSL adapters", () => {
    const mask = (...octets: number[]) => octets.join(".");
    const mockIfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      windows: [
        {
          address: "10.77.0.2",
          netmask: mask(255, 255, 255, 255),
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "10.77.0.2/32",
        },
      ],
      Tailscale: [
        {
          address: "169.254.83.107",
          netmask: mask(255, 255, 0, 0),
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "169.254.83.107/16",
        },
        {
          address: "100.88.1.2",
          netmask: mask(255, 192, 0, 0),
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "100.88.1.2/10",
        },
      ],
      "vEthernet (WSL)": [
        {
          address: "172.24.16.1",
          netmask: mask(255, 255, 240, 0),
          family: "IPv4",
          mac: "00:15:5d:aa:bb:cc",
          internal: false,
          cidr: "172.24.16.1/20",
        },
      ],
      WLAN: [
        {
          address: "192.168.0.115",
          netmask: mask(255, 255, 255, 0),
          family: "IPv4",
          mac: "d4:d8:53:ff:45:60",
          internal: false,
          cidr: "192.168.0.115/24",
        },
      ],
      "Loopback Pseudo-Interface 1": [
        {
          address: "127.0.0.1",
          netmask: mask(255, 0, 0, 0),
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
    };
    const ranked = detectLanIpv4Addresses(mockIfaces);
    assert.equal(ranked[0], "192.168.0.115");
    assert.equal(ranked.includes("169.254.83.107"), false);
    assert.equal(ranked.includes("127.0.0.1"), false);
  });
});
