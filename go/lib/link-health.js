"use strict";

// Link-Gesundheit (Tiefe-Paket lookup-go-tiefe, G-6). Einmal am Tag wird das Ziel jedes aktiven
// Links angefragt (HEAD, bei 405/501 ein GET ohne Körper zu lesen). Ergebnis als Statuswort am Link:
//   ok          Ziel antwortet (2xx/3xx am Ende der Weiterleitungskette)
//   eingeschränkt  401/403/429 — Ziel lebt, lässt den Prüfer aber nicht rein (Bot-Schutz, Login);
//                  kein Alarm, sonst meldete jede Cloudflare-Seite einen kaputten Link
//   kaputt      404/410/5xx, TLS-Fehler, Name nicht auflösbar, Zeitüberschreitung
//   übersprungen  Ziel zeigt ins interne Netz (wird nie angefragt)
//
// Hinweis in „Heute“ (routes/internal.js buildAttention): erst ab der ZWEITEN kaputten Prüfung in
// Folge — ein einzelner Aussetzer des Ziels ist kein Befund.
//
// SSRF: Ziel-URLs sind frei eingegeben. Jede Station der Weiterleitungskette wird vor dem Abruf
// aufgelöst; private, Loopback-, Link-local- und ULA-Adressen werden nicht angefragt. Weiterleitungen
// folgen wir selbst (redirect: "manual", höchstens 5), damit auch sie geprüft werden.

const dns = require("dns").promises;
const net = require("net");

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;
const BROKEN_ALERT_AFTER = 2;
const USER_AGENT = "Mozilla/5.0 (compatible; LinkHealthCheck/1.0)";

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === "::" || low === "::1") return true;
    if (low.startsWith("::ffff:")) return isPrivateIp(low.slice(7));
    return /^f[cd]/.test(low) || /^fe[89ab]/.test(low);
  }
  return true;
}

async function defaultResolve(host) {
  if (net.isIP(host)) return [host];
  const res = await dns.lookup(host, { all: true });
  return res.map((r) => r.address);
}

// Ein HTTP-Status als Statuswort.
function classifyStatus(code) {
  if (code >= 200 && code < 400) return { status: "ok", detail: `HTTP ${code}` };
  if (code === 401 || code === 403 || code === 429) return { status: "eingeschränkt", detail: `HTTP ${code} — Ziel lässt die Prüfung nicht zu` };
  if (code === 404 || code === 410) return { status: "kaputt", detail: `Seite nicht gefunden (HTTP ${code})` };
  if (code >= 500) return { status: "kaputt", detail: `Serverfehler (HTTP ${code})` };
  return { status: "kaputt", detail: `HTTP ${code}` };
}

function classifyError(err) {
  const code = (err && (err.cause && err.cause.code)) || (err && err.code) || "";
  const msg = String((err && err.message) || "");
  if (err && err.name === "TimeoutError") return { status: "kaputt", detail: "Zeitüberschreitung" };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { status: "kaputt", detail: "Domain nicht auflösbar" };
  if (/CERT|SSL|TLS/i.test(code) || /certificate|SSL|TLS/i.test(msg)) return { status: "kaputt", detail: "TLS-Fehler (Zertifikat)" };
  if (code === "ECONNREFUSED") return { status: "kaputt", detail: "Verbindung abgelehnt" };
  return { status: "kaputt", detail: "Nicht erreichbar" };
}

async function checkUrl(url, { fetchImpl = globalThis.fetch, resolve = defaultResolve, timeoutMs = TIMEOUT_MS } = {}) {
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
    let addrs;
    try {
      addrs = await resolve(host);
    } catch (err) {
      return { code: null, ...classifyError(err) };
    }
    if (!addrs.length || addrs.some(isPrivateIp)) return { status: "übersprungen", code: null, detail: "Ziel im internen Netz — nicht geprüft" };
    let res;
    try {
      const opts = { redirect: "manual", headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) };
      res = await fetchImpl(current, { ...opts, method: "HEAD" });
      if (res.status === 405 || res.status === 501) {
        res = await fetchImpl(current, { ...opts, method: "GET", signal: AbortSignal.timeout(timeoutMs) });
        if (res.body && typeof res.body.cancel === "function") res.body.cancel().catch(() => {});
      }
    } catch (err) {
      return { code: null, ...classifyError(err) };
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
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

module.exports = { checkUrl, classifyStatus, classifyError, isPrivateIp, recordResult, resetHealth, runPass, createHealthJob, BROKEN_ALERT_AFTER };
