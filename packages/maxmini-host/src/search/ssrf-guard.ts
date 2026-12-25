/**
 * Defense-in-depth SSRF guard for web_fetch (inspired by nicobailon/pi-web-access ssrf-protection.ts, MIT).
 * Blocks non-HTTP(S) schemes, loopback, RFC1918 private networks, CGNAT, link-local & cloud metadata IPs,
 * IPv4-mapped / IPv4-translated (::ffff:0:0/96) / NAT64 (64:ff9b::/96, 64:ff9b:1::/48) /
 * IPv4-compatible (::/96) / 6to4 (2002::/16) / Teredo IPv6 transition prefixes, and DNS rebinding.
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

function stripIpBracketsAndZone(ip: string): string {
  const withoutBrackets = ip.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  const zoneIdx = withoutBrackets.indexOf("%");
  return zoneIdx >= 0 ? withoutBrackets.slice(0, zoneIdx) : withoutBrackets;
}

function wordsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Parse any valid IPv6 literal (compressed, full, or trailing dotted-quad IPv4) into 8 x 16-bit words.
 */
export function parseIpv6Words(rawIp: string): number[] | null {
  const cleaned = stripIpBracketsAndZone(rawIp);
  if (!net.isIPv6(cleaned)) return null;

  let working = cleaned;
  let embeddedWords: number[] = [];

  const lastColon = working.lastIndexOf(":");
  const tail = lastColon >= 0 ? working.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    if (!net.isIPv4(tail)) return null;
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    embeddedWords = [((octets[0]! << 8) | octets[1]!) & 0xffff, ((octets[2]! << 8) | octets[3]!) & 0xffff];
    working = working.slice(0, lastColon);
    working = working.length === 0 ? "0:0" : `${working}:0:0`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(":");
    const nums: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      nums.push(parseInt(p, 16));
    }
    return nums;
  };

  let words: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0]!);
    const right = parseSide(doubleColonParts[1]!);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    words = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const all = parseSide(doubleColonParts[0]!);
    if (!all || all.length !== 8) return null;
    words = all;
  }

  if (embeddedWords.length === 2) {
    words[6] = embeddedWords[0]!;
    words[7] = embeddedWords[1]!;
  }

  return words.length === 8 ? words : null;
}

/**
 * Extract embedded IPv4 addresses from IPv6 transition mechanisms:
 *   - IPv4-mapped (::ffff:0:0/96)
 *   - IPv4-translated (::ffff:0:0:0/96)
 *   - NAT64 well-known (64:ff9b::/96)
 *   - IPv4-compatible deprecated (::/96, excluding :: and ::1)
 *   - 6to4 (2002::/16)
 *   - Teredo (2001:0000::/32)
 */
function extractTransitionIpv4s(words: number[]): Array<{ ipv4: string; kind: string }> {
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const out: Array<{ ipv4: string; kind: string }> = [];

  // ::ffff:0:0/96 (IPv4-mapped)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    out.push({ ipv4: wordsToIpv4(w6, w7), kind: "ipv4-mapped" });
  }
  // ::ffff:0:0:0/96 (IPv4-translated, RFC 2765)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
    out.push({ ipv4: wordsToIpv4(w6, w7), kind: "ipv4-translated" });
  }
  // 64:ff9b::/96 (NAT64 well-known prefix, RFC 6052)
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    out.push({ ipv4: wordsToIpv4(w6, w7), kind: "nat64" });
  }
  // ::/96 (deprecated IPv4-compatible, excluding :: and ::1)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && !(w6 === 0 && (w7 === 0 || w7 === 1))) {
    out.push({ ipv4: wordsToIpv4(w6, w7), kind: "ipv4-compatible" });
  }
  // 2002::/16 (6to4 embeds IPv4 in w1..w2)
  if (w0 === 0x2002) {
    out.push({ ipv4: wordsToIpv4(w1, w2), kind: "6to4" });
  }
  // 2001:0000::/32 (Teredo embeds server IPv4 in w2..w3 and XOR-inverted client IPv4 in w6..w7)
  if (w0 === 0x2001 && w1 === 0x0000) {
    out.push({ ipv4: wordsToIpv4(w2, w3), kind: "teredo-server" });
    out.push({ ipv4: wordsToIpv4((~w6) & 0xffff, (~w7) & 0xffff), kind: "teredo-client" });
  }

  return out;
}

export function isLoopbackIp(ip: string): boolean {
  const cleaned = stripIpBracketsAndZone(ip);
  if (net.isIPv4(cleaned)) {
    const first = Number(cleaned.split(".")[0]);
    return first === 127;
  }
  const words = parseIpv6Words(cleaned);
  if (words) {
    if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return true;
    for (const embedded of extractTransitionIpv4s(words)) {
      if (isLoopbackIp(embedded.ipv4)) return true;
    }
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string, options?: { allowLoopback?: boolean }): boolean {
  const cleaned = stripIpBracketsAndZone(ip);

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

  const words = parseIpv6Words(cleaned);
  if (words) {
    const [w0, w1, w2, w3] = words as [number, number, number, number];
    // Unspecified ::
    if (words.every((w) => w === 0)) return true;
    // Loopback ::1
    if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return !options?.allowLoopback;
    // NAT64 local-use prefix 64:ff9b:1::/48 (RFC 8215)
    if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) return true;
    // Discard-only prefix 100::/64 (RFC 6666)
    if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
    // Documentation 2001:db8::/32
    if (w0 === 0x2001 && w1 === 0x0db8) return true;
    // fc00::/7 Unique local address
    if ((w0 & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-local
    if ((w0 & 0xffc0) === 0xfe80) return true;
    // fec0::/10 Deprecated site-local
    if ((w0 & 0xffc0) === 0xfec0) return true;
    // ff00::/8 Multicast
    if ((w0 & 0xff00) === 0xff00) return true;

    // Inspect embedded IPv4 across transition prefixes (never allow transition-smuggled loopback)
    const embeddedList = extractTransitionIpv4s(words);
    if (embeddedList.length > 0) {
      for (const embedded of embeddedList) {
        if (isPrivateOrReservedIp(embedded.ipv4, { allowLoopback: false })) {
          return true;
        }
      }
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

  const hostname = stripIpBracketsAndZone(parsed.hostname);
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
