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

function isBlockedIPv4(o) {
  if (o[0] === 0 || o[0] === 10 || o[0] === 127) return true;
  if (o[0] === 169 && o[1] === 254) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  if (o[0] === 192 && o[1] === 0 && o[2] === 0) return true; // IETF-Protokollzuweisungen
  if (o[0] === 198 && (o[1] === 18 || o[1] === 19)) return true; // Benchmark-Netz
  if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;
  if (o[0] >= 224) return true;
  return false;
}

// IPv6 in 16 Bytes zerlegen. Vorher wurde nur die Punktschreibweise „::ffff:10.0.0.1" als
// IPv4-gemappt erkannt — „::ffff:a00:1" (dieselbe Adresse hexadezimal) oder NAT64/6to4 mit einer
// eingebetteten privaten IPv4 gingen als „öffentlich" durch (Audit 2026-09-23).
function ipv6Bytes(ip) {
  let a = ip.toLowerCase().replace(/%.*$/, "");
  const dotted = a.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    a = a.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const [head, tail] = a.includes("::") ? a.split("::") : [a, null];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const g of groups) {
    const v = parseInt(g || "0", 16);
    bytes.push((v >> 8) & 0xff, v & 0xff);
  }
  return bytes;
}

function isBlockedIp(ip) {
  if (net.isIPv4(ip)) return isBlockedIPv4(ip.split(".").map(Number));
  if (net.isIPv6(ip)) {
    const b = ipv6Bytes(ip);
    if (!b) return true;
    const first10Zero = b.slice(0, 10).every((x) => x === 0);
    // :: und ::1
    if (b.slice(0, 15).every((x) => x === 0) && (b[15] === 0 || b[15] === 1)) return true;
    // IPv4-gemappt (::ffff:0:0/96) und IPv4-kompatibel (::/96): die eingebettete IPv4 entscheidet.
    if (first10Zero && ((b[10] === 0xff && b[11] === 0xff) || (b[10] === 0 && b[11] === 0))) return isBlockedIPv4(b.slice(12));
    // NAT64 (64:ff9b::/96 und 64:ff9b:1::/48): eingebettete IPv4 in den letzten 4 Bytes.
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return isBlockedIPv4(b.slice(12));
    // 6to4 (2002::/16): IPv4 in Bytes 2–5.
    if (b[0] === 0x20 && b[1] === 0x02) return isBlockedIPv4(b.slice(2, 6));
    if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // link-local fe80::/10
    if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // site-local fec0::/10 (veraltet)
    if ((b[0] & 0xfe) === 0xfc) return true; // unique-local fc00::/7
    if (b[0] === 0xff) return true; // multicast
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
  // Später hinzugekommene Dienste (Audit 2026-09-23) — die IP-Prüfung fängt sie ohnehin, das hier
  // ist nur die zweite Linie.
  "tickets", "runbooks", "emergency", "customers", "settings", "sites", "sites-admin",
  "sites-gateway", "agent", "assistant", "authentik-outpost",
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
  // URL.hostname behält bei IPv6-Literalen die eckigen Klammern.
  host = String(host || "").replace(/^\[|\]$/g, "");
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
