import type http from "node:http";
import type { WebSocketServer } from "ws";

export interface MaxminiRelayOptions {
  host?: string;
  port?: number;
  role?: "primary" | "backup" | string;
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

export function createMaxminiRelayServer(options?: MaxminiRelayOptions): MaxminiRelayServer;
