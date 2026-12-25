/**
 * Process supervisor and local IPC bridge for the Go `maxmini-screen` remote desktop sidecar.
 * Generates a per-launch local Bearer auth token, manages clean child lifecycle with exit cleanup,
 * probes /healthz and Windows secdesk readiness (read-only), and supplies proxy URLs/headers.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile, type ChildProcess } from "node:child_process";

export interface ScreenSupervisorOptions {
  /** Path to compiled maxmini-screen executable. Optional when attaching to an external/embedded instance. */
  binaryPath?: string;
  /** Loopback listen address (default 127.0.0.1:18789). */
  listenAddr?: string;
  /** Optional pre-shared local auth token (generated automatically if omitted). */
  localAuthToken?: string;
  /** If true, attach to an already-running external/embedded server without spawning a child process. */
  external?: boolean;
  /** Optional startup readiness timeout in milliseconds (default 5000). */
  readyTimeoutMs?: number;
}

export interface ScreenSecdeskStatus {
  supported: boolean;
  installed: boolean;
  running: boolean;
  pipeReachable: boolean;
  serviceName: string;
  pipeName: string;
  pipeSDDL: string;
  detail: string;
}

export interface ScreenSidecarHealth {
  ok: boolean;
  service?: string;
  backend?: string;
  epochId?: number;
  curtainActive?: boolean;
  secdesk?: ScreenSecdeskStatus;
  error?: string;
}

export function discoverScreenBinary(explicitPath?: string): string | null {
  const candidates: string[] = [];
  if (explicitPath?.trim()) candidates.push(explicitPath.trim());
  if (process.env.MAXMINI_SCREEN_BIN?.trim()) candidates.push(process.env.MAXMINI_SCREEN_BIN.trim());

  const exeName = process.platform === "win32" ? "maxmini-screen.exe" : "maxmini-screen";
  candidates.push(
    path.resolve(process.cwd(), "services/maxmini-screen", exeName),
    path.resolve(process.cwd(), "bin", exeName)
  );

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return c;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Read-only Windows SCM query for MaxminiSecdesk readiness (never modifies services or triggers UAC).
 */
export async function probeWindowsSecdeskReadiness(): Promise<ScreenSecdeskStatus> {
  const base: ScreenSecdeskStatus = {
    supported: process.platform === "win32",
    installed: false,
    running: false,
    pipeReachable: false,
    serviceName: "MaxminiSecdesk",
    pipeName: "\\\\.\\pipe\\maxmini-secdesk-v1",
    pipeSDDL: "D:P(A;;GA;;;SY)(A;;GA;;;BA)",
    detail: "Windows secdesk bridge is not applicable on non-Windows platforms.",
  };
  if (process.platform !== "win32") {
    return base;
  }

  return new Promise((resolve) => {
    execFile("sc.exe", ["query", "MaxminiSecdesk"], { timeout: 2500 }, (err, stdout) => {
      const text = String(stdout ?? "");
      if (err) {
        resolve({
          ...base,
          installed: false,
          running: false,
          detail: "MaxminiSecdesk service not installed (optional; install elevated for Lock/UAC capture).",
        });
        return;
      }
      const running = /STATE\s*:\s*4\s+RUNNING/i.test(text);
      resolve({
        ...base,
        installed: true,
        running,
        pipeReachable: running,
        detail: running
          ? "MaxminiSecdesk LocalSystem service is RUNNING (Lock/UAC remote control ready)."
          : "MaxminiSecdesk service is installed but stopped.",
      });
    });
  });
}

export class ScreenSupervisor {
  readonly localAuthToken: string;
  readonly listenAddr: string;
  private readonly binaryPath: string | null;
  private readonly external: boolean;
  private readonly readyTimeoutMs: number;
  private child: ChildProcess | null = null;
  private exitPromise: Promise<void> | null = null;
  private lastHealth: ScreenSidecarHealth | null = null;

  constructor(options?: ScreenSupervisorOptions) {
    this.localAuthToken = options?.localAuthToken ?? crypto.randomBytes(24).toString("base64url");
    this.binaryPath = options?.external ? null : discoverScreenBinary(options?.binaryPath);
    this.listenAddr = options?.listenAddr ?? "127.0.0.1:18789";
    this.external = Boolean(options?.external);
    this.readyTimeoutMs = options?.readyTimeoutMs ?? 5000;
  }

  get httpOrigin(): string {
    return `http://${this.listenAddr}`;
  }

  get wsScreenUrl(): string {
    return `ws://${this.listenAddr}/ws/screen`;
  }

  getAuthHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.localAuthToken}`,
      "X-Maxmini-Screen-Token": this.localAuthToken,
    };
  }

  hasBinary(): boolean {
    return Boolean(this.binaryPath);
  }

  getBinaryPath(): string | null {
    return this.binaryPath;
  }

  isExternal(): boolean {
    return this.external;
  }

  isRunning(): boolean {
    if (this.external) return true;
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  getLastHealth(): ScreenSidecarHealth | null {
    return this.lastHealth;
  }

  start(): boolean {
    if (this.external) return true;
    if (!this.binaryPath || this.isRunning()) return false;
    const child = spawn(this.binaryPath, ["serve", "--listen", this.listenAddr], {
      env: {
        ...process.env,
        MAXMINI_SCREEN_TOKEN: this.localAuthToken,
      },
      stdio: "ignore",
      windowsHide: true,
    });
    this.child = child;
    this.exitPromise = new Promise<void>((resolve) => {
      child.once("exit", () => {
        if (this.child === child) {
          this.child = null;
        }
        resolve();
      });
      child.once("error", () => {
        if (this.child === child) {
          this.child = null;
        }
        resolve();
      });
    });
    return true;
  }

  async startAndWaitReady(): Promise<ScreenSidecarHealth> {
    if (!this.external && !this.isRunning()) {
      const started = this.start();
      if (!started) {
        return { ok: false, error: "maxmini-screen binary not found" };
      }
    }
    const deadline = Date.now() + this.readyTimeoutMs;
    while (Date.now() < deadline) {
      const health = await this.probeHealth(800);
      if (health.ok) {
        return health;
      }
      if (!this.external && !this.isRunning()) {
        return { ok: false, error: "maxmini-screen exited before becoming ready" };
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    return { ok: false, error: "timed out waiting for maxmini-screen /healthz" };
  }

  async probeHealth(timeoutMs = 1500): Promise<ScreenSidecarHealth> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.httpOrigin}/healthz`, {
        headers: this.getAuthHeaders(),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errRes: ScreenSidecarHealth = { ok: false, error: `HTTP ${res.status}` };
        this.lastHealth = errRes;
        return errRes;
      }
      const json = (await res.json()) as ScreenSidecarHealth;
      this.lastHealth = json;
      return json;
    } catch (err) {
      const errRes: ScreenSidecarHealth = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      this.lastHealth = errRes;
      return errRes;
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchJson<T>(apiPath: string, init?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 3000);
    try {
      const res = await fetch(`${this.httpOrigin}${apiPath}`, {
        method: init?.method ?? "GET",
        headers: {
          ...this.getAuthHeaders(),
          ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`maxmini-screen ${apiPath} failed with HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async stop(): Promise<void> {
    if (this.external) return;
    const child = this.child;
    const exitP = this.exitPromise;
    if (!child) return;

    if (child.exitCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
    }

    if (exitP) {
      await Promise.race([
        exitP,
        new Promise<void>((resolve) => {
          setTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill("SIGKILL");
              } catch {
                // ignore
              }
            }
            resolve();
          }, 1500);
        }),
      ]);
    }
    this.child = null;
    this.exitPromise = null;
  }
}
