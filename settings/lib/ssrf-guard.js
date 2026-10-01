"use strict";

const dns = require("dns").promises;
const net = require("net");

// --- SSRF guard ---
// Every check that opens an outbound connection has to prove its target is a public address
// first. Without this, any logged-in user can point lookup at the internal Docker network and
// use it as a scanner against the other services (which trust Caddy's forward_auth and have no
// auth of their own), or at a cloud metadata endpoint. DNS-only endpoints are deliberately not
// restricted — resolving a name reveals an address but can't reach anything.
//
// Extracted out of server.js so seed-demo.js can run the exact same guard before writing a
// watchlist entry instead of reimplementing (and potentially drifting from) this blocklist.
class BlockedTargetError extends Error {
  constructor() {
    super("Private, lokale und interne Adressen sind nicht erlaubt");
    this.code = "EBLOCKEDTARGET";
  }
}

// Liefert die in einer IPv6-Adresse eingebettete IPv4-Adresse (siehe isBlockedIp) oder null.
function embeddedIpv4(a) {
  const words = expandIpv6(a);
  if (!words) return null;
  const v4 = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
  const zero = (from, to) => words.slice(from, to).every((w) => w === 0);
  if (zero(0, 5) && words[5] === 0xffff) return v4(words[6], words[7]); // ::ffff:x:y
  if (zero(0, 6) && (words[6] !== 0 || words[7] > 1)) return v4(words[6], words[7]); // ::a.b.c.d
  if (words[0] === 0x64 && words[1] === 0xff9b && zero(2, 6)) return v4(words[6], words[7]); // NAT64
  if (words[0] === 0x2002) return v4(words[1], words[2]); // 6to4
  return null;
}

// "::ffff:a00:1" -> [0,0,0,0,0,0xffff,0xa00,1]; auch mit eingebetteter Punktschreibweise.
function expandIpv6(a) {
  let s = a.split("%")[0];
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    s = s.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const words = [...head, ...Array(fill).fill("0"), ...tail].map((w) => parseInt(w, 16));
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : null;
}

function isBlockedIp(ip) {
  if (net.isIPv4(ip)) {
    const o = ip.split(".").map(Number);
    if (o[0] === 0 || o[0] === 10 || o[0] === 127) return true; // this-network, private, loopback
    if (o[0] === 169 && o[1] === 254) return true; // link-local, incl. cloud metadata 169.254.169.254
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true; // private (Docker lives here)
    if (o[0] === 192 && o[1] === 168) return true; // private
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true; // CGNAT
    if (o[0] === 192 && o[1] === 0 && o[2] === 0) return true; // IETF protocol assignments
    if (o[0] === 198 && (o[1] === 18 || o[1] === 19)) return true; // benchmarking
    if (o[0] >= 224) return true; // multicast + reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    if (a === "::" || a === "::1") return true;
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped, e.g. ::ffff:10.0.0.1
    if (mapped) return isBlockedIp(mapped[1]);
    // Dieselben Adressen in anderer Schreibweise oder mit eingebetteter IPv4-Adresse: IPv4-mapped
    // in Hex (::ffff:a00:1), IPv4-kompatibel (::10.0.0.1), NAT64 (64:ff9b::/96) und 6to4
    // (2002:AABB:CCDD::/48). Die eingebettete IPv4 entscheidet.
    const embedded = embeddedIpv4(a);
    if (embedded) return isBlockedIp(embedded);
    if (/^fe[89ab]/.test(a)) return true; // fe80::/10 link-local
    if (/^f[cd]/.test(a)) return true; // fc00::/7 unique-local
    if (a.startsWith("ff")) return true; // multicast
    return false;
  }
  return true; // not a recognisable IP at all — refuse rather than guess
}

// Resolves a hostname and hands back the exact IP the caller must connect to. Connecting to the
// returned IP (rather than re-resolving the name inside net/tls/http) is what closes the
// DNS-rebinding hole: the address that was checked is the address that gets dialled.
// Nur für Tests: ersetzt die DNS-Auflösung (Namen → Adressliste).
let resolverOverride = null;
function setResolverForTests(fn) {
  resolverOverride = fn || null;
}

async function resolveTarget(host) {
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new BlockedTargetError();
    return host;
  }
  let addrs = [];
  if (resolverOverride) {
    addrs = (await resolverOverride(host)) || [];
  } else try {
    addrs = await dns.resolve4(host);
  } catch {
    try {
      addrs = await dns.resolve6(host);
    } catch {
      addrs = [];
    }
  }
  if (addrs.length === 0) {
    throw Object.assign(new Error("Host nicht auflösbar"), { code: "EUNRESOLVED" });
  }
  // Any private answer disqualifies the whole host — a split-horizon name that mixes public and
  // private records is exactly the shape an internal-pivot attempt would take.
  if (addrs.some(isBlockedIp)) throw new BlockedTargetError();
  return addrs[0];
}

module.exports = { BlockedTargetError, isBlockedIp, resolveTarget, setResolverForTests };
