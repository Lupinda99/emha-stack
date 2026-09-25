// One check function per monitor kind. Every function returns
// { up, latencyMs, detail, meta } and never throws — a failed check is a normal result (up:
// false), not an exception, so the scheduler never needs a try/catch around calling these.
const net = require("net");
const tls = require("tls");
const dns = require("dns").promises;
const { Agent, request: undiciRequest } = require("undici");
const { execFile } = require("child_process");
const { resolveGuardedTarget, BlockedTargetError } = require("./ssrf");
const { fmtDate } = require("./time");
// Die fünf Domain-/Mail-Checker liegen je in einem eigenen Modul unter checkers/ — sie sind
// deutlich umfangreicher als die fünf Basisprüfungen hier und laden bewusst keine npm-Pakete,
// damit ihre Tests ohne node_modules laufen.
const { checkBlacklist, DEFAULT_BLACKLISTS } = require("./checkers/blacklist");
const { checkDomain } = require("./checkers/domain");
const { checkEmailsec } = require("./checkers/emailsec");
const { checkDnsDrift, snapshotDns, diffSnapshots, DRIFT_TYPES, DEFAULT_DRIFT_TYPES } = require("./checkers/dnsdrift");
const { checkSmtp, DEFAULT_HELO } = require("./checkers/smtp");
const { checkDmarc } = require("./checkers/dmarc");

function blockedResult(err) {
  return { up: false, latencyMs: null, detail: err.message, meta: null };
}

function timeoutResult(startedAt) {
  return { up: false, latencyMs: Date.now() - startedAt, detail: "Zeitüberschreitung", meta: null };
}

function parseUrl(target) {
  try {
    return new URL(target);
  } catch {
    return null;
  }
}

// --- HTTP(S) ---------------------------------------------------------------------------------
// Pins the actual socket to the address our SSRF guard already validated (via a custom `lookup`
// passed to undici's Agent, which forwards it to the underlying net/tls connect) while keeping
// the original hostname for the Host header and TLS SNI — closes the DNS-rebinding gap a
// resolve-then-fetch-by-name approach would leave open.
function pinnedAgent(pinnedIp, timeoutMs) {
  const pinnedFamily = net.isIPv6(pinnedIp) ? 6 : 4;
  return new Agent({
    // Node 18+'s net.connect does Happy Eyeballs by default and calls `lookup` with
    // `{ all: true }`, expecting back an array of { address, family } instead of the classic
    // (err, address, family) triple — miss that and every connection fails with
    // ERR_INVALID_IP_ADDRESS regardless of how `pinnedIp` was resolved.
    connect: {
      lookup: (_hostname, opts, cb) =>
        opts && opts.all ? cb(null, [{ address: pinnedIp, family: pinnedFamily }]) : cb(null, pinnedIp, pinnedFamily),
    },
    bodyTimeout: timeoutMs,
    headersTimeout: timeoutMs,
  });
}

const MAX_HTTP_REDIRECTS = 3;

async function checkHttp(target, config = {}, deps = {}) {
  const startedAt = Date.now();
  const doRequest = deps.request || undiciRequest;
  const guard = deps.resolveTarget || resolveGuardedTarget;
  let url = parseUrl(target);
  if (!url || !/^https?:$/.test(url.protocol)) return { up: false, latencyMs: null, detail: "Ungültige URL", meta: null };

  const timeoutMs = Math.min(Math.max(config.timeoutMs || 8000, 1000), 20000);
  const signal = AbortSignal.timeout(timeoutMs);
  const headers = {};
  if (config.basicAuthUser) {
    headers.authorization = "Basic " + Buffer.from(`${config.basicAuthUser}:${config.basicAuthPass || ""}`).toString("base64");
  }
  const agents = [];
  try {
    // Weiterleitungen folgen wir selbst, Sprung für Sprung durch den SSRF-Guard. Vorher folgte
    // undici (`maxRedirections: 3`) allein: der gepinnte `lookup` greift nur bei Hostnamen, ein
    // `Location: http://127.0.0.1:…/` (IP-Literal) wurde also ungeprüft angewählt (Audit 2026-09-23).
    let res;
    for (let hop = 0; ; hop++) {
      let pinnedIp;
      try {
        pinnedIp = await guard(url.hostname);
      } catch (err) {
        if (err instanceof BlockedTargetError) return blockedResult(err);
        return { up: false, latencyMs: null, detail: hop ? "Weiterleitungsziel nicht auflösbar" : "Ziel nicht auflösbar", meta: null };
      }
      const agent = pinnedAgent(pinnedIp, timeoutMs);
      agents.push(agent);
      res = await doRequest(url, {
        method: config.method || "GET",
        // Zugangsdaten nie an einen fremden Host weiterreichen.
        headers: hop && url.origin !== new URL(target).origin ? {} : headers,
        dispatcher: agent,
        signal,
      });
      const location = res.statusCode >= 300 && res.statusCode < 400 ? res.headers.location : null;
      if (!location || hop >= MAX_HTTP_REDIRECTS) break;
      const next = parseUrl(new URL(String(location), url).href);
      if (!next || !/^https?:$/.test(next.protocol)) break;
      await res.body.dump().catch(() => {});
      url = next;
    }
    // Destroying (or early-breaking out of) a response body that hasn't finished can emit an
    // async 'error' event with no listener, which crashes the whole process — swallow it here,
    // once, for whichever path below ends up discarding the body.
    res.body.on("error", () => {});
    const expected = config.expectedStatus || [200, 399];
    let body = "";
    if (config.keyword) {
      const reader = res.body;
      let size = 0;
      for await (const chunk of reader) {
        body += chunk.toString("utf8");
        size += chunk.length;
        if (size > 512 * 1024) break; // cap — never buffer an unbounded body just to search it
      }
    } else {
      await res.body.dump().catch(() => {});
    }
    const latencyMs = Date.now() - startedAt;
    const statusOk = res.statusCode >= expected[0] && res.statusCode <= expected[1];
    const keywordOk = config.keyword ? body.includes(config.keyword) : true;
    const latencyOk = config.maxLatencyMs ? latencyMs <= config.maxLatencyMs : true;
    const up = statusOk && keywordOk && latencyOk;
    let detail = `HTTP ${res.statusCode} · ${latencyMs} ms`;
    if (!statusOk) detail = `HTTP ${res.statusCode} (erwartet ${expected[0]}–${expected[1]})`;
    else if (!keywordOk) detail = `Schlüsselwort „${config.keyword}“ nicht gefunden`;
    else if (!latencyOk) detail = `Antwortzeit ${latencyMs} ms über Schwelle (${config.maxLatencyMs} ms)`;
    return { up, latencyMs, detail, meta: { statusCode: res.statusCode } };
  } catch (err) {
    if (err.name === "AbortError" || err.name === "TimeoutError" || err.code === "UND_ERR_HEADERS_TIMEOUT" || err.code === "UND_ERR_BODY_TIMEOUT") {
      return timeoutResult(startedAt);
    }
    return { up: false, latencyMs: Date.now() - startedAt, detail: "nicht erreichbar", meta: null };
  } finally {
    for (const agent of agents) agent.close().catch(() => {});
  }
}

// --- TCP-Port ----------------------------------------------------------------------------------
async function checkTcp(target, config = {}) {
  const startedAt = Date.now();
  const [hostPart, portPart] = String(target).split(":");
  const port = Number(config.port || portPart);
  if (!hostPart || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { up: false, latencyMs: null, detail: "Ungültiges Ziel (host:port)", meta: null };
  }
  let ip;
  try {
    ip = await resolveGuardedTarget(hostPart);
  } catch (err) {
    if (err instanceof BlockedTargetError) return blockedResult(err);
    return { up: false, latencyMs: null, detail: "Ziel nicht auflösbar", meta: null };
  }
  const timeoutMs = Math.min(Math.max(config.timeoutMs || 5000, 500), 15000);
  return new Promise((resolve) => {
    const socket = net.connect({ host: ip, port, timeout: timeoutMs });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => done({ up: true, latencyMs: Date.now() - startedAt, detail: `Port ${port} offen · ${Date.now() - startedAt} ms`, meta: null }));
    socket.once("timeout", () => done(timeoutResult(startedAt)));
    socket.once("error", () => done({ up: false, latencyMs: Date.now() - startedAt, detail: `Port ${port} nicht erreichbar`, meta: null }));
  });
}

// --- Ping (ICMP) -------------------------------------------------------------------------------
// Shells out to the system `ping` binary rather than opening a raw socket from Node directly —
// raw ICMP sockets need CAP_NET_RAW, which the Dockerfile grants to /usr/bin/ping specifically via
// `setcap` at build time (see status/Dockerfile) rather than to the whole Node process.
async function checkPing(target, config = {}) {
  const startedAt = Date.now();
  let ip;
  try {
    ip = await resolveGuardedTarget(String(target).trim());
  } catch (err) {
    if (err instanceof BlockedTargetError) return blockedResult(err);
    return { up: false, latencyMs: null, detail: "Ziel nicht auflösbar", meta: null };
  }
  const timeoutSec = Math.min(Math.max(Math.round((config.timeoutMs || 4000) / 1000), 1), 10);
  return new Promise((resolve) => {
    execFile("ping", ["-c", "1", "-W", String(timeoutSec), ip], { timeout: (timeoutSec + 1) * 1000 }, (err, stdout) => {
      const latencyMs = Date.now() - startedAt;
      if (err) return resolve({ up: false, latencyMs, detail: "keine Antwort", meta: null });
      const m = stdout.match(/time[=<]([\d.]+)/);
      resolve({ up: true, latencyMs: m ? Math.round(parseFloat(m[1])) : latencyMs, detail: `Antwort in ${m ? m[1] : latencyMs} ms`, meta: null });
    });
  });
}

// --- DNS ----------------------------------------------------------------------------------------
// Queries the container's normal resolver, same as lookup's DNS tool — this never opens a
// connection to anything the caller chose, so it needs no SSRF guard (see lib/ssrf.js header).
async function checkDns(target, config = {}) {
  const startedAt = Date.now();
  const type = (config.dnsType || "A").toUpperCase();
  try {
    const fn = { A: dns.resolve4, AAAA: dns.resolve6, MX: dns.resolveMx, TXT: dns.resolveTxt, NS: dns.resolveNs, CNAME: dns.resolveCname }[type] || dns.resolve4;
    const records = await Promise.race([
      fn.call(dns, target),
      new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { isTimeout: true })), config.timeoutMs || 5000)),
    ]);
    const latencyMs = Date.now() - startedAt;
    const flat = records.map((r) => (Array.isArray(r) ? r.join("") : typeof r === "object" ? JSON.stringify(r) : r));
    const expectedOk = config.dnsExpected ? flat.some((v) => String(v).includes(config.dnsExpected)) : true;
    return {
      up: expectedOk,
      latencyMs,
      detail: expectedOk ? `${flat.length} Eintrag/Einträge · ${latencyMs} ms` : `Erwarteter Wert „${config.dnsExpected}“ nicht gefunden (${flat.slice(0, 5).join(", ")})`,
      meta: { records: flat.slice(0, 10) },
    };
  } catch (err) {
    if (err.isTimeout) return timeoutResult(startedAt);
    return { up: false, latencyMs: Date.now() - startedAt, detail: "Keine Antwort / kein Eintrag", meta: null };
  }
}

// --- TLS-Zertifikat -----------------------------------------------------------------------------
async function checkTls(target, config = {}) {
  const startedAt = Date.now();
  const [hostPart, portPart] = String(target).split(":");
  const port = Number(portPart) || 443;
  let ip;
  try {
    ip = await resolveGuardedTarget(hostPart);
  } catch (err) {
    if (err instanceof BlockedTargetError) return blockedResult(err);
    return { up: false, latencyMs: null, detail: "Ziel nicht auflösbar", meta: null };
  }
  const timeoutMs = Math.min(Math.max(config.timeoutMs || 6000, 1000), 15000);
  return new Promise((resolve) => {
    const socket = tls.connect({ host: ip, port, servername: hostPart, timeout: timeoutMs, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      if (!cert || !cert.valid_to) {
        return resolve({ up: false, latencyMs: Date.now() - startedAt, detail: "Kein Zertifikat erhalten", meta: null });
      }
      const daysRemaining = Math.round((new Date(cert.valid_to).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
      const warnDays = config.tlsWarnDays ?? 21;
      const up = daysRemaining > 0;
      const detail = up
        ? `gültig bis ${fmtDate(cert.valid_to)} (noch ${daysRemaining} Tage)`
        : `abgelaufen seit ${Math.abs(daysRemaining)} Tagen`;
      resolve({ up, latencyMs: Date.now() - startedAt, detail, meta: { daysRemaining, warn: up && daysRemaining <= warnDays, validTo: cert.valid_to } });
    });
    socket.once("timeout", () => { socket.destroy(); resolve(timeoutResult(startedAt)); });
    socket.once("error", () => resolve({ up: false, latencyMs: Date.now() - startedAt, detail: "TLS-Verbindung fehlgeschlagen", meta: null }));
  });
}

const CHECKERS = {
  http: checkHttp,
  tcp: checkTcp,
  ping: checkPing,
  dns: checkDns,
  tls: checkTls,
  blacklist: checkBlacklist,
  domain: checkDomain,
  emailsec: checkEmailsec,
  dnsdrift: checkDnsDrift,
  smtp: checkSmtp,
  dmarc: checkDmarc,
};

// Bewusst zweistellig aufgerufen: jeder Checker nimmt als dritten Parameter ein deps-Objekt mit
// Standardwerten, das ausschließlich Tests füllen — die Produktion nimmt immer die Vorgaben.
async function runCheck(kind, target, config) {
  const fn = CHECKERS[kind];
  if (!fn) return { up: false, latencyMs: null, detail: "Unbekannter Monitor-Typ", meta: null };
  return fn(target, config || {});
}

module.exports = {
  runCheck,
  checkHttp,
  checkTcp,
  checkPing,
  checkDns,
  checkTls,
  checkBlacklist,
  checkDomain,
  checkEmailsec,
  checkDnsDrift,
  checkSmtp,
  checkDmarc,
  snapshotDns,
  diffSnapshots,
  DEFAULT_BLACKLISTS,
  DRIFT_TYPES,
  DEFAULT_DRIFT_TYPES,
  DEFAULT_HELO,
};
