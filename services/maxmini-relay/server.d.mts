import type http from "node:http";
import type { WebSocketServer } from "ws";

export interface MaxminiRelayOptions {
  host?: string;
  port?: number;
  role?: "primary" | "backup" | string;
  requireToken?: boolean;
  rateLimitWindowMs?: number;
  maxConnectionsPerWindow?: number;
  maxAuthFailuresPerWindow?: number;
}

export interface MaxminiRelayListenInfo {
  host: string;
  port: number;
  origin: string;
  wsOrigin: string;
}

export interface MaxminiRelayServer {
  server: http.Server;
  wss: WebSocketServer;
  listen(): Promise<MaxminiRelayListenInfo>;
  close(): Promise<void>;
}

export function hashRelayToken(rawToken: string): string;
export function createMaxminiRelayServer(options?: MaxminiRelayOptions): MaxminiRelayServer;
