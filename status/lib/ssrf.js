// Guards outbound connections that user-supplied monitor targets trigger. Without this, anyone
// who can create a monitor could point status at the internal Docker network (every other service
// trusts Caddy's forward_auth and has no auth of its own) or a cloud metadata endpoint. Same shape
// as lookup's guard (lookup/server.js) — kept as a separate copy here since apps in this stack
// don't share code, but the address-classification logic is deliberately identical.
const net = require("net");
const dns = require("dns").promises;

class BlockedTargetError extends Error {
  constructor(msg) {
    super(msg || "Private, lokale und interne Adressen sind nicht erlaubt");
    this.code = "EBLOCKEDTARGET";
    // Self-written German message without internal detail — routes may pass it to the client
    // (see lib/errors.js).
    this.expose = true;
  }
}

function isBlockedIp(ip) {
  if (net.isIPv4(ip)) {
    const o = ip.split(".").map(Number);
    if (o[0] === 0 || o[0] === 10 || o[0] === 127) return true;
    if (o[0] === 169 && o[1] === 254) return true;
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
    if (o[0] === 192 && o[1] === 168) return true;
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;
    if (o[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    if (a === "::" || a === "::1") return true;
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIp(mapped[1]);
    if (/^fe[89ab]/.test(a)) return true;
    if (/^f[cd]/.test(a)) return true;
    if (a.startsWith("ff")) return true;
    return false;
  }
  return true;
}

// Hostname-level denylist as defense in depth, checked before any DNS lookup happens — catches
// *.internal (not a real TLD, never resolves anywhere public) and this stack's own container
// names even if something odd about the resolver made the IP check miss them.
const BLOCKED_HOST_SUFFIXES = [".internal", ".local"];
const BLOCKED_HOST_NAMES = new Set([
  "dashboard", "authbrand", "shared", "know", "doku", "convert", "lookup", "speak",
  "pass", "share", "go", "profile", "postgresql", "authentik-server", "authentik-worker",
  "caddy", "status", "labels", "localhost",
]);

function isBlockedHostname(host) {
  const h = host.toLowerCase();
  if (BLOCKED_HOST_NAMES.has(h)) return true;
  return BLOCKED_HOST_SUFFIXES.some((suf) => h.endsWith(suf));
}

// Resolves and validates in one step, returning the IP that must actually be dialled. Checking a
// name and then letting http/tls/net re-resolve it themselves would reopen a DNS-rebinding hole —
// the address that was validated has to be the address that gets connected to.
async function resolveGuardedTarget(host) {
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new BlockedTargetError();
    return host;
  }
  if (isBlockedHostname(host)) throw new BlockedTargetError();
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
  if (addrs.length === 0) throw Object.assign(new Error("Ziel nicht auflösbar"), { code: "EUNRESOLVED" });
  if (addrs.some(isBlockedIp)) throw new BlockedTargetError();
  return addrs[0];
}

module.exports = { isBlockedIp, isBlockedHostname, resolveGuardedTarget, BlockedTargetError };
