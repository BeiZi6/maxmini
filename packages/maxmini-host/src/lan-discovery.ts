/**
 * Zero-dependency LAN Discovery broadcaster (mDNS / Bonjour `_maxmini._tcp.local.`).
 * Allows iOS 26 NWBrowser(.bonjour(type: "_maxmini._tcp", domain: nil)) to discover
 * running Sunny hosts on the local network as floating orbs during Orbital Pairing.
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

const PHYSICAL_IFACE_PATTERN =
  /(?:^|\b)(?:wlan|wi-?fi|wireless|ethernet|eth\d*|en\d+|enp\d+|wlp\d+|以太网|无线局域网)/i;

const VIRTUAL_IFACE_PATTERN =
  /(?:tailscale|wireguard|\bwg\d*|wintun|utun\d*|tun\d*|tap\d*|vpn|clash|mihomo|sing-?box|meta|zerotier|hamachi|vethernet|hyper-?v|wsl|docker|vbox|virtualbox|vmware|virtual|bridge|br-\w+|npcap|loopback|teredo|isatap)/i;

function isLinkLocalIpv4(ip: string): boolean {
  return ip.startsWith("169.254.");
}

function isCgnatIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127;
}

function isRfc1918Priority(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4) return 0;
  if (parts[0] === 192 && parts[1] === 168) return 35;
  if (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) return 22;
  if (parts[0] === 10) return 12;
  return 0;
}

function hasRealMac(mac: string | undefined): boolean {
  if (!mac) return false;
  const clean = mac.trim().toLowerCase();
  return clean.length > 0 && clean !== "00:00:00:00:00:00";
}

function isPointToPointMask(netmask: string | undefined, cidr: string | null | undefined): boolean {
  if (cidr && cidr.endsWith("/32")) return true;
  if (netmask) {
    const parts = netmask.split(".");
    if (parts.length === 4 && parts.every((p) => Number(p) === 255)) return true;
  }
  return false;
}

function scoreLanIpv4Candidate(ifaceName: string, info: os.NetworkInterfaceInfo): number {
  let score = 0;
  if (PHYSICAL_IFACE_PATTERN.test(ifaceName)) score += 60;
  if (VIRTUAL_IFACE_PATTERN.test(ifaceName)) score -= 85;

  if (hasRealMac(info.mac)) {
    score += 40;
  } else {
    score -= 35;
  }

  if (isPointToPointMask(info.netmask, info.cidr)) {
    score -= 60;
  } else {
    score += 25;
  }

  score += isRfc1918Priority(info.address);
  if (isCgnatIpv4(info.address)) score -= 50;
  if (isLinkLocalIpv4(info.address)) score -= 120;
  return score;
}

/**
 * Returns non-loopback IPv4 addresses ranked so real physical LAN interfaces
 * (Wi-Fi / Ethernet, e.g. 192.168.x.x/24 with real MAC) always precede virtual
 * TUN/VPN/Tailscale/Hyper-V adapters (e.g. /32 zero-MAC or 169.254.x.x APIPA).
 */
export function detectLanIpv4Addresses(
  ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string[] {
  const routable: Array<{ address: string; score: number; order: number }> = [];
  const linkLocal: Array<{ address: string; score: number; order: number }> = [];
  const seen = new Set<string>();
  let order = 0;

  for (const [ifaceName, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      const isV4 = info.family === "IPv4" || (info.family as unknown) === 4;
      if (!isV4 || info.internal || !info.address) continue;
      if (info.address === "0.0.0.0" || info.address.startsWith("127.")) continue;
      if (seen.has(info.address)) continue;
      seen.add(info.address);
      const candidate = {
        address: info.address,
        score: scoreLanIpv4Candidate(ifaceName, info),
        order: order++,
      };
      if (isLinkLocalIpv4(info.address)) {
        linkLocal.push(candidate);
      } else {
        routable.push(candidate);
      }
    }
  }

  const sortByRank = (
    a: { score: number; order: number },
    b: { score: number; order: number }
  ) => b.score - a.score || a.order - b.order;

  if (routable.length > 0) {
    routable.sort(sortByRank);
    return routable.map((c) => c.address);
  }
  linkLocal.sort(sortByRank);
  return linkLocal.map((c) => c.address);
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

  const txtEntries = [
    `id=${opts.deviceId}`,
    `name=${opts.instanceName}`,
    `ver=${opts.hostVersion}`,
    `proto=${opts.protocolVersion}`,
    `port=${opts.port}`,
    `pairing=1`,
  ];
  if (opts.ipv4 && opts.ipv4 !== "127.0.0.1" && opts.ipv4 !== "0.0.0.0") {
    txtEntries.push(`ip=${opts.ipv4}`);
  }
  const txtRdata = encodeTxtRdata(txtEntries);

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
      hostName: options.hostName.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "Sunny-Host",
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
        const lowerHost = this.opts.hostName.toLowerCase();
        sock.on("error", () => {
          this.active = false;
          resolve(false);
        });
        sock.on("message", (msg) => {
          // Respond to any mDNS query referencing _maxmini._tcp, dns-sd browse, or our .local hostname
          const text = msg.toString("latin1").toLowerCase();
          if (text.includes("_maxmini") || text.includes("_services") || text.includes(lowerHost)) {
            this.announce();
          }
        });
        sock.bind(MDNS_PORT, () => {
          try {
            sock.setMulticastTTL(255);
          } catch {
            // Ignore on restricted platforms
          }
          const lanIps = detectLanIpv4Addresses();
          let joinedAny = false;
          for (const ip of lanIps) {
            try {
              sock.addMembership(MDNS_ADDR, ip);
              joinedAny = true;
            } catch {
              // Interface may not support multicast
            }
          }
          if (!joinedAny) {
            try {
              sock.addMembership(MDNS_ADDR);
            } catch {
              // Multicast membership may fail on restricted interfaces; sending still works.
            }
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
      if (ipv4 !== "127.0.0.1") {
        try {
          this.socket.setMulticastInterface(ipv4);
        } catch {
          // Fall back to default multicast route
        }
      }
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
