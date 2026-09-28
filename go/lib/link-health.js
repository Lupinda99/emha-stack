"use strict";

// Link-Gesundheit (Tiefe-Paket lookup-go-tiefe, G-6). Einmal am Tag wird das Ziel jedes aktiven
// Links angefragt (HEAD, bei 405/501 ein GET ohne Körper zu lesen). Ergebnis als Statuswort am Link:
//   ok          Ziel antwortet (2xx/3xx am Ende der Weiterleitungskette)
//   eingeschränkt  401/403/429 — Ziel lebt, lässt den Prüfer aber nicht rein (Bot-Schutz, Login);
//                  kein Alarm, sonst meldete jede Cloudflare-Seite einen kaputten Link
//   kaputt      404/410/5xx, TLS-Fehler, Name nicht auflösbar, Zeitüberschreitung
//   übersprungen  Ziel zeigt ins interne Netz (wird nie angefragt)
//   nicht_pruefbar  Ziel liegt in einer reservierten Testdomain (RFC 2606: .example/.test/.invalid,
//                  example.com) — wird nie angefragt (löst ohnehin nicht auf) und zählt nicht als
//                  Alarm; Design-Runde 2, Paket d2-klein — vorher liefen Demo-/Beispiel-Links als
//                  "! Ziel kaputt", was in Vorführungen/Schulungen wie ein echter Fehler aussah.
//
// Hinweis in „Heute“ (routes/internal.js buildAttention): erst ab der ZWEITEN kaputten Prüfung in
// Folge — ein einzelner Aussetzer des Ziels ist kein Befund.
//
// SSRF: Ziel-URLs sind frei eingegeben. Zwei Sperren, beide für JEDE Station der
// Weiterleitungskette (Weiterleitungen folgen wir selbst, höchstens 5):
//   1. Vorprüfung: der Name wird aufgelöst; zeigt eine Adresse ins interne Netz → „übersprungen“.
//   2. Beim Verbindungsaufbau: http(s).request bekommt ein eigenes `lookup`, das erneut auflöst und
//      jede interne Adresse ablehnt. Ein Name, der zwischen Vorprüfung und Verbindung auf eine
//      interne Adresse umschwenkt (DNS-Rebinding), kommt so nie zu einer Verbindung.
// Gesperrt: privat, Loopback, Link-local, CGNAT, Benchmark (198.18/15), IETF (192.0.0/24),
// Multicast/reserviert, ULA, NAT64 (64:ff9b::/96), 6to4 (2002::/16), Teredo (2001::/32) sowie
// IPv4-gemappte (::ffff:a.b.c.d) und IPv4-kompatible (::a.b.c.d) IPv6-Adressen.

const dns = require("dns").promises;
const net = require("net");
const http = require("http");
const https = require("https");

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;
const BROKEN_ALERT_AFTER = 2;
const USER_AGENT = "Mozilla/5.0 (compatible; LinkHealthCheck/1.0)";

function isPrivateIpv4(ip) {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

// IPv6 in acht Zahlen (je 16 Bit); eingebettete IPv4 (::ffff:1.2.3.4) wird umgerechnet.
function ipv6Words(ip) {
  let s = ip.toLowerCase().split("%")[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4[1].split(".").map(Number);
    s = s.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = s.includes("::") ? new Array(Math.max(0, 8 - h.length - t.length)).fill("0") : [];
  return [...h, ...fill, ...t].map((x) => parseInt(x || "0", 16));
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  if (!net.isIPv6(ip)) return true;
  const w = ipv6Words(ip);
  if (w.length !== 8 || w.some((x) => Number.isNaN(x))) return true;
  const zeros = (from, to) => w.slice(from, to).every((x) => x === 0);
  if (zeros(0, 5) && (w[5] === 0xffff || w[5] === 0)) return true; // ::ffff:a.b.c.d, ::a.b.c.d, ::, ::1
  if (w[0] === 0x64 && w[1] === 0xff9b && zeros(2, 6)) return true; // NAT64
  if (w[0] === 0x2002) return true; // 6to4
  if (w[0] === 0x2001 && w[1] === 0) return true; // Teredo
  if ((w[0] & 0xfe00) === 0xfc00) return true; // ULA
  if ((w[0] & 0xffc0) === 0xfe80) return true; // Link-local
  if ((w[0] & 0xff00) === 0xff00) return true; // Multicast
  return false;
}

async function defaultResolve(host) {
  if (net.isIP(host)) return [host];
  const res = await dns.lookup(host, { all: true });
  return res.map((r) => r.address);
}

// `lookup` für http(s).request: löst neu auf und lehnt jede interne Adresse ab (Sperre 2).
function createGuardedLookup(resolve = defaultResolve) {
  return (hostname, options, callback) => {
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    resolve(hostname).then(
      (addrs) => {
        if (!addrs.length || addrs.some(isPrivateIp)) {
          return callback(Object.assign(new Error("Ziel im internen Netz"), { code: "EPRIVATETARGET" }));
        }
        const list = addrs.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
        if (options && options.all) return callback(null, list);
        callback(null, list[0].address, list[0].family);
      },
      (err) => callback(err)
    );
  };
}

// Eine Anfrage, ohne den Körper zu lesen: liefert { status, location }.
function requestOnce(url, method, { lookup, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolvePromise, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { method, lookup, headers: { "user-agent": USER_AGENT }, timeout: timeoutMs }, (res) => {
      const out = { status: res.statusCode, location: res.headers.location || null };
      res.destroy();
      resolvePromise(out);
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("Zeitüberschreitung"), { name: "TimeoutError" })));
    req.on("error", reject);
    req.end();
  });
}

// Ein HTTP-Status als Statuswort.
function classifyStatus(code) {
  if (code >= 200 && code < 400) return { status: "ok", detail: `HTTP ${code}` };
  if (code === 401 || code === 403 || code === 429) return { status: "eingeschränkt", detail: `HTTP ${code} — Ziel lässt die Prüfung nicht zu` };
  if (code === 404 || code === 410) return { status: "kaputt", detail: `Seite nicht gefunden (HTTP ${code})` };
  if (code >= 500) return { status: "kaputt", detail: `Serverfehler (HTTP ${code})` };
  return { status: "kaputt", detail: `HTTP ${code}` };
}

const SKIPPED = { status: "übersprungen", detail: "Ziel im internen Netz — nicht geprüft" };
const NOT_CHECKABLE = { status: "nicht_pruefbar", code: null, detail: "Testdomain (RFC 2606) — nicht öffentlich erreichbar, wird nicht geprüft" };

// Reservierte Testdomains (RFC 2606) und die eine Adresse, die Beispiele in diesem Stack tatsächlich
// benutzen (example.com selbst, nicht nur *.example.com): Vorschauen, Demo-Daten und Musterlinks
// zeigen häufig dorthin. Diese lösen entweder gar nicht auf oder absichtlich nirgendwohin — beides
// sähe wie "kaputt" aus, ist aber gewollt und kein Befund.
const TEST_DOMAIN_SUFFIXES = [".example", ".test", ".invalid"];
function isTestDomain(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (h === "example.com" || h.endsWith(".example.com")) return true;
  return TEST_DOMAIN_SUFFIXES.some((suf) => h === suf.slice(1) || h.endsWith(suf));
}

function classifyError(err) {
  const code = (err && (err.cause && err.cause.code)) || (err && err.code) || "";
  const msg = String((err && err.message) || "");
  if (code === "EPRIVATETARGET") return { ...SKIPPED };
  if (err && err.name === "TimeoutError") return { status: "kaputt", detail: "Zeitüberschreitung" };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { status: "kaputt", detail: "Domain nicht auflösbar" };
  if (/CERT|SSL|TLS/i.test(code) || /certificate|SSL|TLS/i.test(msg)) return { status: "kaputt", detail: "TLS-Fehler (Zertifikat)" };
  if (code === "ECONNREFUSED") return { status: "kaputt", detail: "Verbindung abgelehnt" };
  return { status: "kaputt", detail: "Nicht erreichbar" };
}

// `request(url, method)` → { status, location }. Standard ist requestOnce mit der Sperre beim
// Verbindungsaufbau; Tests setzen eine Attrappe ein.
async function checkUrl(url, { request = null, resolve = defaultResolve, timeoutMs = TIMEOUT_MS } = {}) {
  const lookup = createGuardedLookup(resolve);
  const send = request || ((u, method) => requestOnce(u, method, { lookup, timeoutMs }));
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch {
      return { status: "kaputt", code: null, detail: "Ungültige Weiterleitung" };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { status: "kaputt", code: null, detail: "Kein http(s)-Ziel" };
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (isTestDomain(host)) return { ...NOT_CHECKABLE };
    let addrs;
    try {
      addrs = await resolve(host);
    } catch (err) {
      return { code: null, ...classifyError(err) };
    }
    if (!addrs.length || addrs.some(isPrivateIp)) return { code: null, ...SKIPPED };
    let res;
    try {
      res = await send(current, "HEAD");
      if (res.status === 405 || res.status === 501) res = await send(current, "GET");
    } catch (err) {
      return { code: null, ...classifyError(err) };
    }
    if (res.status >= 300 && res.status < 400 && res.location) {
      current = new URL(res.location, current).toString();
      continue;
    }
    return { code: res.status, ...classifyStatus(res.status) };
  }
  return { status: "kaputt", code: null, detail: "Zu viele Weiterleitungen" };
}

// Ergebnis einer Prüfung am Link speichern. `broken_since` bleibt über aufeinanderfolgende kaputte
// Prüfungen stehen und wird bei jedem anderen Ergebnis gelöscht.
async function recordResult(pool, linkId, result, now = new Date()) {
  const broken = result.status === "kaputt";
  await pool.query(
    `UPDATE links SET health_status = $2, health_code = $3::int, health_detail = $4, health_checked_at = $5::timestamptz,
       health_fail_count = CASE WHEN $6::boolean THEN COALESCE(health_fail_count, 0) + 1 ELSE 0 END,
       health_broken_since = CASE WHEN $6::boolean THEN COALESCE(health_broken_since, $5::timestamptz) ELSE NULL END
     WHERE id = $1`,
    [linkId, result.status, result.code, String(result.detail || "").slice(0, 200), now.toISOString(), broken]
  );
}

// Nach einer Änderung der Ziel-URL gilt der alte Befund nicht mehr.
async function resetHealth(pool, linkId) {
  await pool.query(
    "UPDATE links SET health_status = NULL, health_code = NULL, health_detail = NULL, health_checked_at = NULL, health_fail_count = 0, health_broken_since = NULL WHERE id = $1",
    [linkId]
  );
}

// Ein Lauf über alle aktiven Links, nacheinander (fremde Server nicht fluten), die am längsten nicht
// geprüften zuerst. Abgelaufene und archivierte Links bleiben außen vor.
async function runPass(pool, { check = checkUrl, limit = 500, pauseMs = 200, log = console } = {}) {
  const { rows } = await pool.query(
    `SELECT id, target_url FROM links
      WHERE archived_at IS NULL AND (expires_at IS NULL OR expires_at > now())
      ORDER BY health_checked_at ASC NULLS FIRST, id LIMIT $1`,
    [limit]
  );
  let broken = 0;
  for (const row of rows) {
    let result;
    try {
      result = await check(row.target_url);
    } catch (err) {
      result = { code: null, ...classifyError(err) };
    }
    try {
      await recordResult(pool, row.id, result);
    } catch (err) {
      log.error("link-health: Speichern fehlgeschlagen", row.id, err);
    }
    if (result.status === "kaputt") broken += 1;
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return { checked: rows.length, broken };
}

// Täglicher Lauf, erster 15 min nach dem Start; höchstens ein Lauf gleichzeitig.
function createHealthJob({ pool, intervalMs = 24 * 3600 * 1000, firstDelayMs = 15 * 60 * 1000, log = console } = {}) {
  let running = false;
  async function tick() {
    if (running) return null;
    running = true;
    try {
      return await runPass(pool, { log });
    } catch (err) {
      log.error("link-health: Lauf fehlgeschlagen", err);
      return null;
    } finally {
      running = false;
    }
  }
  return {
    tick,
    start() {
      setTimeout(tick, firstDelayMs).unref();
      setInterval(tick, intervalMs).unref();
    },
  };
}

module.exports = { checkUrl, createGuardedLookup, requestOnce, classifyStatus, classifyError, isPrivateIp, isTestDomain, recordResult, resetHealth, runPass, createHealthJob, BROKEN_ALERT_AFTER };
