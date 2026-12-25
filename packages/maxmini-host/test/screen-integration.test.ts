import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { ScreenSupervisor } from "../src/screen-supervisor.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";
import { runDoctor } from "../src/cli-commands.js";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function findRepoRoot(): string {
  let cur = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, "services/maxmini-screen/go.mod"))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return process.cwd();
}

test("ScreenSupervisor spawns Go maxmini-screen, proxies /ws/screen binary JPEG & epoch guard, reports doctor checks, and cleans up", async () => {
  const repoRoot = findRepoRoot();
  const screenModDir = path.join(repoRoot, "services/maxmini-screen");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-m3-test-"));
  const exeName = process.platform === "win32" ? "maxmini-screen-test.exe" : "maxmini-screen-test";
  const builtBin = path.join(tmpRoot, exeName);

  execFileSync("go", ["build", "-o", builtBin, "./cmd/maxmini-screen"], {
    cwd: screenModDir,
    stdio: "pipe",
  });
  assert.ok(fs.existsSync(builtBin), "Go maxmini-screen binary should compile cleanly");

  const screenPort = await getFreePort();
  const supervisor = new ScreenSupervisor({
    binaryPath: builtBin,
    listenAddr: `127.0.0.1:${screenPort}`,
  });

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpRoot, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(tmpRoot, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpRoot,
    bridge,
    hostStore,
    projector,
    outlet,
    screenSupervisor: supervisor,
    ownScreenSupervisor: true,
  });

  try {
    const health = await supervisor.startAndWaitReady();
    assert.equal(health.ok, true, `sidecar /healthz should be ok: ${JSON.stringify(health)}`);
    assert.equal(health.service, "maxmini-screen");

    const unauth = await fetch(`http://127.0.0.1:${screenPort}/healthz`);
    assert.equal(unauth.status, 401, "sidecar must require local Bearer token");

    const listening = await server.listen();

    const targetsRes = await fetch(`${listening.origin}/api/v1/screen/targets`);
    assert.equal(targetsRes.status, 200);
    const targetsJson = (await targetsRes.json()) as { displays: unknown[]; windows: unknown[] };
    assert.ok(Array.isArray(targetsJson.displays) && targetsJson.displays.length >= 1);

    const statusRes = await fetch(`${listening.origin}/api/v1/screen/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { type: string; epochId: number };
    assert.equal(statusJson.type, "status");
    assert.ok(statusJson.epochId >= 1);

    const ws = new WebSocket(`${listening.wsOrigin}/ws/screen`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    let gotStatusEpoch = 0;
    let gotMxsfJpeg = false;
    let gotEpochMismatch = false;
    let sentProbe = false;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for proxied /ws/screen frames")), 5000);
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          if (buf.length > 32 && buf.subarray(0, 4).toString("ascii") === "MXSF" && buf[28] === 0xff && buf[29] === 0xd8) {
            gotMxsfJpeg = true;
          }
        } else {
          const msg = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
          if (msg.type === "status") {
            gotStatusEpoch = Number(msg.epochId ?? 0);
            if (!sentProbe && gotStatusEpoch > 0) {
              sentProbe = true;
              // Intentionally mismatched epochId: guarantees ZERO real OS input is injected
              ws.send(
                JSON.stringify({
                  type: "pointer",
                  seq: 1,
                  epochId: gotStatusEpoch + 777,
                  action: "click",
                  x: 0.5,
                  y: 0.5,
                })
              );
            }
          } else if (msg.type === "input_ack" && msg.seq === 1 && msg.dropped === "epoch_mismatch") {
            gotEpochMismatch = true;
          }
        }
        if (gotStatusEpoch > 0 && gotMxsfJpeg && gotEpochMismatch) {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.close();
    assert.ok(gotMxsfJpeg, "proxied /ws/screen must deliver live MXSF JPEG frames");
    assert.ok(gotEpochMismatch, "proxied /ws/screen must enforce epoch_mismatch rejection");

    const doctor = await runDoctor({
      dataDir: tmpRoot,
      port: listening.port,
      hostStore,
      skipRelayProbe: true,
      skipPortProbe: true,
      screenBinaryPath: builtBin,
      screenListenAddr: `127.0.0.1:${screenPort}`,
      screenAuthToken: supervisor.localAuthToken,
    });
    const sidecarCheck = doctor.checks.find((c) => c.id === "screen_sidecar");
    const secdeskCheck = doctor.checks.find((c) => c.id === "secdesk_service");
    assert.ok(sidecarCheck, "doctor must include screen_sidecar check");
    assert.equal(sidecarCheck.status, "ok");
    assert.ok(secdeskCheck, "doctor must include secdesk_service check");
  } finally {
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    assert.equal(supervisor.isRunning(), false, "screen sidecar process must terminate cleanly on server.close()");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
