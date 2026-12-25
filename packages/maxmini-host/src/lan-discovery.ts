/**
 * Zero-dependency LAN Discovery broadcaster (mDNS / Bonjour `_maxmini._tcp.local.`).
 * Allows iOS 26 NWBrowser(.bonjour(type: "_maxmini._tcp", domain: nil)) to discover
 * running Maxmini hosts on the local network as floating orbs during Orbital Pairing.
 * Fails gracefully if multicast bind is unavailable (e.g. restricted sandbox/CI).
 */

import dgram from "node:dgram";
import os from "node:os";
import {
  MAXMINI_BONJOUR_SERVICE_TYPE,
  MAXMINI_HOST_VERSION,
  MAXMINI_PROTOCOL_VERSION,
} from "../../../protocol/types.js";

const MDNS_ADDR = "224.0.0.251";
const MDNS_PORT = 5353;

export interface LanDiscoveryOptions {
  hostName: string;
  deviceId: string;
  port: number;
  hostVersion?: string;
  protocolVersion?: number;
}

export function detectLanIpv4Addresses(): string[] {
  const ifaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === "IPv4" && !info.internal && info.address) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

function encodeDnsName(name: string): Buffer {
  const parts = name.replace(/\.$/, "").split(".").filter(Boolean);
  const bufs: Buffer[] = [];
  for (const p of parts) {
    const b = Buffer.from(p, "utf8");
    bufs.push(Buffer.from([b.length]), b);
  }
  bufs.push(Buffer.from([0]));
  return Buffer.concat(bufs);
}

function encodeTxtRdata(entries: string[]): Buffer {
  const bufs: Buffer[] = [];
  for (const entry of entries) {
    const b = Buffer.from(entry, "utf8");
    bufs.push(Buffer.from([b.length]), b);
  }
  return Buffer.concat(bufs);
}

function encodeRecord(name: string, type: number, ttl: number, rdata: Buffer): Buffer {
  const nameBuf = encodeDnsName(name);
  const header = Buffer.alloc(10);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(0x0001, 2); // IN
  header.writeUInt32BE(ttl, 4);
  header.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([nameBuf, header, rdata]);
}

export function buildMdnsAnnouncementPacket(opts: {
  instanceName: string;
  hostFqdn: string;
  port: number;
  ipv4: string;
  deviceId: string;
  hostVersion: string;
  protocolVersion: number;
}): Buffer {
  const serviceFqdn = `${MAXMINI_BONJOUR_SERVICE_TYPE}.local`;
  const instanceFqdn = `${opts.instanceName}.${serviceFqdn}`;
  const ttl = 120;

  const ptrRdata = encodeDnsName(instanceFqdn);
  const srvHeader = Buffer.alloc(6);
  srvHeader.writeUInt16BE(0, 0); // priority
  srvHeader.writeUInt16BE(0, 2); // weight
  srvHeader.writeUInt16BE(opts.port, 4);
  const srvRdata = Buffer.concat([srvHeader, encodeDnsName(opts.hostFqdn)]);

  const txtRdata = encodeTxtRdata([
    `id=${opts.deviceId}`,
    `name=${opts.instanceName}`,
    `ver=${opts.hostVersion}`,
    `proto=${opts.protocolVersion}`,
    `port=${opts.port}`,
    `pairing=1`,
  ]);

  const octets = opts.ipv4.split(".").map((n) => Number(n) & 0xff);
  const aRdata = Buffer.from(octets.length === 4 ? octets : [127, 0, 0, 1]);

  const dnsHeader = Buffer.alloc(12);
  dnsHeader.writeUInt16BE(0x0000, 0); // ID
  dnsHeader.writeUInt16BE(0x8400, 2); // Response, Authoritative
  dnsHeader.writeUInt16BE(0, 4); // QDCOUNT
  dnsHeader.writeUInt16BE(4, 6); // ANCOUNT (PTR, SRV, TXT, A)
  dnsHeader.writeUInt16BE(0, 8);
  dnsHeader.writeUInt16BE(0, 10);

  return Buffer.concat([
    dnsHeader,
    encodeRecord(serviceFqdn, 12, ttl, ptrRdata),
    encodeRecord(instanceFqdn, 33, ttl, srvRdata),
    encodeRecord(instanceFqdn, 16, ttl, txtRdata),
    encodeRecord(opts.hostFqdn, 1, ttl, aRdata),
  ]);
}

export class MaxminiLanDiscoveryBroadcaster {
  private readonly opts: Required<LanDiscoveryOptions>;
  private socket: dgram.Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private active = false;

  constructor(options: LanDiscoveryOptions) {
    this.opts = {
      hostName: options.hostName.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "Maxmini-Host",
      deviceId: options.deviceId,
      port: options.port,
      hostVersion: options.hostVersion ?? MAXMINI_HOST_VERSION,
      protocolVersion: options.protocolVersion ?? MAXMINI_PROTOCOL_VERSION,
    };
  }

  get isRunning(): boolean {
    return this.active;
  }

  async start(): Promise<boolean> {
    if (this.active) return true;
    return new Promise((resolve) => {
      try {
        const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
        this.socket = sock;
        sock.on("error", () => {
          this.active = false;
          resolve(false);
        });
        sock.on("message", (msg) => {
          // Respond to any query referencing _maxmini._tcp
          if (msg.includes(Buffer.from("_maxmini"))) {
            this.announce();
          }
        });
        sock.bind(MDNS_PORT, () => {
          try {
            sock.addMembership(MDNS_ADDR);
          } catch {
            // Multicast membership may fail on restricted interfaces; sending still works.
          }
          this.active = true;
          this.announce();
          this.timer = setInterval(() => this.announce(), 15_000);
          this.timer.unref?.();
          resolve(true);
        });
      } catch {
        this.active = false;
        resolve(false);
      }
    });
  }

  announce(): void {
    if (!this.socket || !this.active) return;
    const ipv4 = detectLanIpv4Addresses()[0] ?? "127.0.0.1";
    const packet = buildMdnsAnnouncementPacket({
      instanceName: this.opts.hostName,
      hostFqdn: `${this.opts.hostName.toLowerCase()}.local`,
      port: this.opts.port,
      ipv4,
      deviceId: this.opts.deviceId,
      hostVersion: this.opts.hostVersion,
      protocolVersion: this.opts.protocolVersion,
    });
    try {
      this.socket.send(packet, 0, packet.length, MDNS_PORT, MDNS_ADDR);
    } catch {
      // Ignore transient network send errors
    }
  }

  async stop(): Promise<void> {
    this.active = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      await new Promise<void>((resolve) => {
        try {
          s.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  }
}
