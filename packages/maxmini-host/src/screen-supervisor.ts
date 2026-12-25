/**
 * Process supervisor scaffold for the M3 Go `maxmini-screen` remote desktop sidecar.
 * Generates a per-launch local IPC auth token and manages clean child lifecycle.
 */

import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";

export interface ScreenSupervisorOptions {
  binaryPath?: string;
  listenAddr?: string;
}

export class ScreenSupervisor {
  readonly localAuthToken: string;
  private readonly binaryPath: string | null;
  private readonly listenAddr: string;
  private child: ChildProcess | null = null;

  constructor(options?: ScreenSupervisorOptions) {
    this.localAuthToken = crypto.randomBytes(24).toString("base64url");
    this.binaryPath = options?.binaryPath ?? null;
    this.listenAddr = options?.listenAddr ?? "127.0.0.1:18789";
  }

  isRunning(): boolean {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  start(): boolean {
    if (!this.binaryPath || this.isRunning()) return false;
    this.child = spawn(this.binaryPath, ["--listen", this.listenAddr], {
      env: { ...process.env, MAXMINI_SCREEN_TOKEN: this.localAuthToken },
      stdio: "ignore",
    });
    this.child.once("exit", () => {
      this.child = null;
    });
    return true;
  }

  stop(): void {
    if (this.child && this.child.exitCode === null) {
      this.child.kill();
    }
    this.child = null;
  }
}
