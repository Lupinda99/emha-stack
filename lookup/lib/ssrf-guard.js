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

function isBlockedIp(ip) {
  if (net.isIPv4(ip)) {
    const o = ip.split(".").map(Number);
    if (o[0] === 0 || o[0] === 10 || o[0] === 127) return true; // this-network, private, loopback
    if (o[0] === 169 && o[1] === 254) return true; // link-local, incl. cloud metadata 169.254.169.254
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true; // private (Docker lives here)
    if (o[0] === 192 && o[1] === 168) return true; // private
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true; // CGNAT
    if (o[0] >= 224) return true; // multicast + reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    if (a === "::" || a === "::1") return true;
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped, e.g. ::ffff:10.0.0.1
    if (mapped) return isBlockedIp(mapped[1]);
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
async function resolveTarget(host) {
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new BlockedTargetError();
    return host;
  }
  let addrs = [];
  try {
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

module.exports = { BlockedTargetError, isBlockedIp, resolveTarget };
