// Gerätekarte der Ticketakte (Paket rmm-im-ticket, D4): tickets holt die Kurzfassung eines Geräts
// bei doku (GET /api/internal/devices/:key/brief) und reicht sie BEREINIGT an die Oberfläche weiter.
//
// Was doku antwortet, ist eine Eingabe wie jede andere: sanitizeBrief() lässt nur bekannte Felder mit
// strengen Typen und Längen durch (ein Feld, das doku nicht kennt oder das ein Geheimnis wäre, fällt
// weg), die Knöpfe-Rechte gelten nur bei echtem `true`. Die Rechte des Nutzers prüft doku selbst —
// tickets schickt ihn als ?user= und seine Gruppen als X-Console-Groups mit (UTF-8 als Latin-1
// verpackt, Gegenstück headerUtf8) und merkt sich die Antwort deshalb je Gerät UND Nutzer.
//
// Zwischenspeicher: 30 s je Gerät+Nutzer, ein Ausfall nur 10 s (kein Hämmern gegen ein
// ausgefallenes doku, aber schnelle Erholung). Alles, was schiefgehen kann (doku weg, Zeitüber-
// schreitung, Fehlerstatus, kaputte Antwort), endet in `{ available: false, degraded: true, word }`
// — nie in einem Fehler, der die Ticketakte sprengt.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");

const DEFAULT_BASE_URL = "http://doku:3000";
const DEFAULT_TIMEOUT_MS = 4000;
const TTL_MS = 30_000;
const FAIL_TTL_MS = 10_000;
const CACHE_MAX = 500;
const DEGRADED_WORD = "Gerätedaten gerade nicht verfügbar";

const KEY_RE = /^[gr][1-9]\d{0,9}$/;
const CENTRAL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const AGENT_STATES = new Set(["online", "delayed", "offline", "never", "quarantined", "pending"]);
const SEVERITIES = { critical: "kritisch", error: "Fehler", warning: "Warnung", info: "Info" };
// Stufen des Gesundheitsscores (doku lib/health-score.js LEVELS, Paket D1).
const HEALTH_LEVELS = new Set(["gut", "beobachten", "kritisch"]);
const MAX_ITEMS = 5;

const str = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n) : "");
const bool = (v) => v === true;
function isoOrNull(v) {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
const nat = (v) => (Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : null);

// Antwort von doku → was die Oberfläche bekommt; null = nichts anzeigen (`{}`: kein Recht, anderes
// Gerät als gefragt, kaputte Form).
function sanitizeBrief(raw, key) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.key !== key || !str(raw.name, 200)) return null;
  const customer = raw.customer && typeof raw.customer === "object" ? raw.customer : {};
  const out = {
    key,
    name: str(raw.name, 200),
    kind: str(raw.kind, 60),
    os: str(raw.os, 120),
    ip: str(raw.ip, 64),
    customer: { centralId: CENTRAL_RE.test(str(customer.centralId, 64)) ? str(customer.centralId, 64) : null, name: str(customer.name, 200) },
    location: str(raw.location, 200),
    agent: null,
    can: { remote: false, reboot: false, script: false },
  };
  const a = raw.agent && typeof raw.agent === "object" ? raw.agent : null;
  if (a) {
    out.agent = {
      word: str(a.word, 40), state: AGENT_STATES.has(a.state) ? a.state : "unknown", online: bool(a.online) && a.state === "online",
      hostname: str(a.hostname, 200), version: str(a.version, 40), lastContactAt: isoOrNull(a.lastContactAt),
    };
  }
  const h = raw.health && typeof raw.health === "object" ? raw.health : null;
  if (h && Number.isInteger(h.score) && h.score >= 0 && h.score <= 100) {
    const level = HEALTH_LEVELS.has(h.level) ? h.level : null;
    out.health = { score: h.score, label: str(h.label, 20) || level || "", level };
  }
  if (raw.pendingReboot === true || raw.pendingReboot === false) out.pendingReboot = raw.pendingReboot;
  else if (raw.pendingReboot !== undefined) out.pendingReboot = null;
  if (raw.alerts && typeof raw.alerts === "object" && Array.isArray(raw.alerts.items)) {
    const items = raw.alerts.items.slice(0, MAX_ITEMS).filter((x) => x && typeof x === "object").map((x) => {
      const severity = Object.prototype.hasOwnProperty.call(SEVERITIES, x.severity) ? x.severity : "info";
      return { id: nat(x.id), severity, severityWord: SEVERITIES[severity], title: str(x.title, 200), since: isoOrNull(x.since), state: str(x.state, 20) };
    });
    const total = nat(raw.alerts.total);
    out.alerts = { total: total === null ? items.length : Math.max(total, items.length), items };
  }
  if (Array.isArray(raw.activity)) {
    out.activity = raw.activity.slice(0, MAX_ITEMS)
      .map((x) => (x && typeof x === "object" ? { at: isoOrNull(x.at), title: str(x.title, 200) } : null))
      .filter((x) => x && x.at && x.title);
  }
  const count = raw.credentials && typeof raw.credentials === "object" ? nat(raw.credentials.count) : null;
  if (count) out.credentials = { count };
  if (raw.can && typeof raw.can === "object") {
    out.can = { remote: bool(raw.can.remote), reboot: bool(raw.can.reboot), script: bool(raw.can.script) };
  }
  return out;
}

// --- Zwischenspeicher -------------------------------------------------------------------------------
const cache = new Map(); // `${user}\n${customer}\n${key}` → { until, result }
function cacheGet(id, now) {
  const hit = cache.get(id);
  if (!hit) return null;
  if (hit.until <= now) { cache.delete(id); return null; }
  return hit.result;
}
function cachePut(id, result, ttl, now) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(id, { until: now + ttl, result });
}

// UTF-8-Bytes als Latin-1 verpackt (Gegenstück headerUtf8, wie doku/device-file-routes callerHeaders).
const latin1 = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");

// Authentik-Uid, wie doku sie auf dem Dienstpfad annimmt (routes/search.js callerScope).
const UID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

// args: { key, customerCentralId, user, groups[], uid }. Die Uid des Nutzers reist als ?uid= mit:
// ohne sie rechnet settings ein Konto mit gespeicherter Uid als „beschränkt, leer“ (Kundenkreis).
// opts: baseUrl, fetchImpl,
// timeoutMs, now() — für Tests.
async function fetchBrief({ key, customerCentralId, user, groups, uid } = {}, { baseUrl = DEFAULT_BASE_URL, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = {}) {
  const name = str(user, 150);
  if (!KEY_RE.test(String(key || "")) || !CENTRAL_RE.test(String(customerCentralId || "")) || !name) return { available: false, reason: "ungueltig" };
  // Mit Kunde im Schlüssel: dasselbe Gerät an einem Ticket eines anderen Kunden fragt doku neu
  // (dort gilt die Kundenbindung), statt eine gemerkte Antwort zu bekommen.
  const id = `${name}\n${customerCentralId}\n${key}`;
  const t = now();
  const hit = cacheGet(id, t);
  if (hit) return hit;
  const degraded = { available: false, degraded: true, word: DEGRADED_WORD };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("doku", `${root}/api/internal/devices/${key}/brief?user=${encodeURIComponent(name)}&customer=${encodeURIComponent(customerCentralId)}${UID_RE.test(String(uid || "")) ? `&uid=${encodeURIComponent(uid)}` : ""}`, {
      fetch: doFetch,
      iss: "tickets",
      headers: { accept: "application/json", "X-Console-Groups": latin1((groups || []).join("|")) },
      signal: controller.signal,
    });
    if (!res.ok) { cachePut(id, degraded, FAIL_TTL_MS, t); return degraded; }
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data)) { cachePut(id, degraded, FAIL_TTL_MS, t); return degraded; }
    const brief = sanitizeBrief(data, key);
    const result = brief ? { available: true, empty: false, brief } : { available: true, empty: true, brief: null };
    cachePut(id, result, TTL_MS, t);
    return result;
  } catch {
    cachePut(id, degraded, FAIL_TTL_MS, t);
    return degraded;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  fetchBrief, sanitizeBrief, KEY_RE, CENTRAL_RE, DEGRADED_WORD, CACHE_MAX, DEFAULT_BASE_URL,
  _resetCache: () => cache.clear(),
  _cacheSize: () => cache.size,
};
