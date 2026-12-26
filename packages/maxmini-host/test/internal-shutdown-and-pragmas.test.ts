import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { detectLanIpv4Addresses } from "../src/lan-discovery.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpPost(
  origin: string,
  pathname: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, origin);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: res.statusCode ?? 0,
            body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
          });
        });
      }
    );
    req.on("error", reject);
    req.end("{}");
  });
}

test("host-store sets SQLite PRAGMA synchronous=NORMAL, cache_size=-4000 and checkpoints WAL on close", () => {
  const dir = makeTempDir("maxmini-d1-store-");
  try {
    const store = new MaxminiHostStore(dir);
    const journalMode = store.db.prepare("PRAGMA journal_mode;").get() as { journal_mode: string };
    const synchronous = store.db.prepare("PRAGMA synchronous;").get() as { synchronous: number };
    const cacheSize = store.db.prepare("PRAGMA cache_size;").get() as { cache_size: number };

    assert.equal(journalMode.journal_mode.toLowerCase(), "wal");
    assert.equal(Number(synchronous.synchronous), 1); // NORMAL = 1
    assert.equal(Number(cacheSize.cache_size), -4000); // 4000 KiB cap

    store.setHostConfigValue("d1Check", { ok: true });
    store.close();

    // Reopen and confirm data persisted after WAL checkpoint
    const reopened = new MaxminiHostStore(dir);
    assert.deepEqual(reopened.getHostConfigValue("d1Check"), { ok: true });
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /internal/shutdown enforces loopback + constant-time X-Maxmini-Internal-Token and triggers callback", async () => {
  const dir = makeTempDir("maxmini-d1-shutdown-");
  const token = "d1-secret-shutdown-token-0123456789abcdef";
  let shutdownCalled = 0;

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(dir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);

  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
    internalShutdownToken: token,
    onShutdownRequested: () => {
      shutdownCalled += 1;
    },
  });

  try {
    const { origin } = await server.listen();

    // Missing token -> 403
    const rMissing = await httpPost(origin, "/internal/shutdown");
    assert.equal(rMissing.status, 403);
    assert.equal(shutdownCalled, 0);

    // Wrong token -> 403
    const rWrong = await httpPost(origin, "/internal/shutdown", {
      "X-Maxmini-Internal-Token": "wrong-token",
    });
    assert.equal(rWrong.status, 403);
    assert.equal(shutdownCalled, 0);

    // Proxied request (x-forwarded-for present) -> 403
    const rProxied = await httpPost(origin, "/internal/shutdown", {
      "X-Maxmini-Internal-Token": token,
      "X-Forwarded-For": "203.0.113.5",
    });
    assert.equal(rProxied.status, 403);
    assert.equal(shutdownCalled, 0);

    // Valid loopback + exact token -> 200
    const rOk = await httpPost(origin, "/internal/shutdown", {
      "X-Maxmini-Internal-Token": token,
    });
    assert.equal(rOk.status, 200);
    assert.equal(rOk.body.ok, true);
    assert.equal(rOk.body.shuttingDown, true);

    // Give setImmediate a tick to invoke callback
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(shutdownCalled, 1);
  } finally {
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /internal/shutdown returns 403 when internalShutdownToken is not configured", async () => {
  const dir = makeTempDir("maxmini-d1-disabled-");
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(dir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
  });

  try {
    const { origin } = await server.listen();
    const res = await httpPost(origin, "/internal/shutdown", {
      "X-Maxmini-Internal-Token": "anything",
    });
    assert.equal(res.status, 403);
  } finally {
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI daemon gracefully exits on stdin EOF when --shutdown-on-stdin-eof is set", async () => {
  const dir = makeTempDir("maxmini-d1-eof-");
  const cliDist = path.resolve(
    process.cwd(),
    "dist/packages/maxmini-host/src/cli.js"
  );
  if (!fs.existsSync(cliDist)) {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  }
  const child = spawn(
    process.execPath,
    [cliDist, "start", "--data-dir", dir, "--host", "127.0.0.1", "--port", "0", "--shutdown-on-stdin-eof"],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, MAXMINI_INTERNAL_SHUTDOWN_TOKEN: "eof-test-token" },
    }
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("daemon did not start in time")), 5000);
      child.stdout.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("[maxmini-host] listening on")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`daemon exited prematurely with code ${code}`));
      });
    });

    const exitPromise = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => resolve(code));
    });

    const startedCloseAt = Date.now();
    child.stdin.end();
    const code = await Promise.race([
      exitPromise,
      new Promise<number | null>((_, reject) =>
        setTimeout(() => reject(new Error("daemon did not exit within 2500ms on stdin EOF")), 2500)
      ),
    ]);
    assert.equal(code, 0);
    assert.ok(Date.now() - startedCloseAt < 2500);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.0.0.0 LAN bind serves /healthz & /api/v1/health on LAN IPv4 while rejecting non-loopback POST /internal/shutdown", async () => {
  const lanIp = detectLanIpv4Addresses()[0];
  if (!lanIp) {
    return;
  }
  const dir = makeTempDir("maxmini-lan-shutdown-guard-");
  const token = "lan-shutdown-guard-test-token-32bytes";
  let shutdownCalled = 0;
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(dir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const server = new MaxminiHostServer({
    host: "0.0.0.0",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
    internalShutdownToken: token,
    onShutdownRequested: () => {
      shutdownCalled += 1;
    },
  });
  try {
    const { port } = await server.listen();
    const lanOrigin = `http://${lanIp}:${port}`;
    const loopbackOrigin = `http://127.0.0.1:${port}`;

    const lanHealth = await fetch(`${lanOrigin}/healthz`);
    assert.equal(lanHealth.status, 200);
    const healthBody = (await lanHealth.json()) as { ok: boolean; lanAddress: string };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.lanAddress, `${lanIp}:${port}`);

    const lanHealthAlias = await fetch(`${lanOrigin}/api/v1/health`);
    assert.equal(lanHealthAlias.status, 200);

    // Even with the exact valid internal token, calling /internal/shutdown via non-loopback LAN IP MUST be 403
    const lanShutdown = await httpPost(lanOrigin, "/internal/shutdown", {
      "X-Maxmini-Internal-Token": token,
    });
    assert.equal(lanShutdown.status, 403);
    assert.equal(shutdownCalled, 0);

    // Calling from loopback with valid token succeeds with 200
    const loopbackShutdown = await httpPost(loopbackOrigin, "/internal/shutdown", {
      "X-Maxmini-Internal-Token": token,
    });
    assert.equal(loopbackShutdown.status, 200);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(shutdownCalled, 1);
  } finally {
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
