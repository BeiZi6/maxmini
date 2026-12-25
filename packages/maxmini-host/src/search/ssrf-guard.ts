/**
 * Defense-in-depth SSRF guard for web_fetch (inspired by nicobailon/pi-web-access ssrf-protection.ts, MIT).
 * Blocks non-HTTP(S) schemes, loopback, RFC1918 private networks, CGNAT, link-local & cloud metadata IPs,
 * IPv4-mapped IPv6 addresses, and DNS rebinding before opening any socket.
 */

import dns from "node:dns/promises";
import net from "node:net";

export interface SsrfValidationOptions {
  /** Strictly for isolated local automated tests; NEVER enable by default in production. */
  allowLoopbackForTests?: boolean;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export class SsrfBlockedError extends Error {
  readonly code = "SSRF_BLOCKED";
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
]);

function normalizeIpv6MappedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  if (!lower.startsWith("::ffff:")) return null;
  const tail = lower.slice(7);
  if (net.isIPv4(tail)) return tail;
  const hexParts = tail.split(":");
  if (hexParts.length === 2) {
    const hi = parseInt(hexParts[0]!, 16);
    const lo = parseInt(hexParts[1]!, 16);
    if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return null;
}

export function isLoopbackIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (cleaned === "::1" || cleaned === "0:0:0:0:0:0:0:1") return true;
  const mapped = normalizeIpv6MappedIpv4(cleaned);
  if (mapped) return isLoopbackIp(mapped);
  if (net.isIPv4(cleaned)) {
    const first = Number(cleaned.split(".")[0]);
    return first === 127;
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string, options?: { allowLoopback?: boolean }): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  const mapped = normalizeIpv6MappedIpv4(cleaned);
  if (mapped) {
    return isPrivateOrReservedIp(mapped, options);
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts as [number, number, number, number];
    if (a === 127) return !options?.allowLoopback; // Loopback
    if (a === 0) return true; // Current network (0.0.0.0/8)
    if (a === 10) return true; // RFC1918
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 169 && b === 254) return true; // Link-local & AWS/GCP/Azure metadata 169.254.169.254
    if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT RFC6598
    if (a === 192 && b === 0) return true; // IETF protocol assignments / TEST-NET-1
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === "::" || cleaned === "0:0:0:0:0:0:0:0") return true;
    if (cleaned === "::1" || cleaned === "0:0:0:0:0:0:0:1") return !options?.allowLoopback;
    const firstSegment = cleaned.split(":")[0] || "";
    const firstWord = parseInt(firstSegment, 16);
    if (!Number.isNaN(firstWord)) {
      // fc00::/7 Unique local address
      if ((firstWord & 0xfe00) === 0xfc00) return true;
      // fe80::/10 Link-local
      if ((firstWord & 0xffc0) === 0xfe80) return true;
      // ff00::/8 Multicast
      if ((firstWord & 0xff00) === 0xff00) return true;
    }
    return false;
  }

  return true;
}

export async function assertSafeFetchUrl(
  rawUrl: string,
  options: SsrfValidationOptions = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(`Blocked non-HTTP(S) protocol '${parsed.protocol}'.`);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("Blocked URL containing embedded credentials.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!hostname) {
    throw new SsrfBlockedError("URL hostname is empty.");
  }

  const isLocalName =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname.endsWith(".localhost");

  if (isLocalName) {
    if (!options.allowLoopbackForTests) {
      throw new SsrfBlockedError(`Blocked loopback/local host '${hostname}'.`);
    }
    return parsed;
  }

  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new SsrfBlockedError(`Blocked internal/metadata host '${hostname}'.`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname, { allowLoopback: options.allowLoopbackForTests })) {
      throw new SsrfBlockedError(`Blocked private or reserved IP address '${hostname}'.`);
    }
    return parsed;
  }

  const lookupFn = options.dnsLookup ?? ((h: string) => dns.lookup(h, { all: true }));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(hostname);
  } catch (err) {
    throw new SsrfBlockedError(
      `DNS resolution failed for '${hostname}': ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!records || records.length === 0) {
    throw new SsrfBlockedError(`DNS resolution returned no addresses for '${hostname}'.`);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address, { allowLoopback: options.allowLoopbackForTests })) {
      throw new SsrfBlockedError(
        `Blocked host '${hostname}' resolving to private/reserved IP '${rec.address}'.`
      );
    }
  }

  return parsed;
}
