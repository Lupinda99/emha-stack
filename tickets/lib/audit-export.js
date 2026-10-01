// Zentrales Audit-Protokoll (P12 „protokoll", 2026-10-01): gemeinsame Bausteine der Export-Route
// GET /api/internal/audit-export?since=<cursor>&limit=500, über die settings die Protokolle aller
// Apps einsammelt (settings/lib/audit-collector.js). KANONISCH liegt diese Datei in
// settings/client/audit-export.js; die Apps halten BYTE-IDENTISCHE Kopien unter
// <app>/lib/audit-export.js (Wächter: settings/test/client-copies.test.js). Nichts
// App-Spezifisches hier hinein — das steht je App in lib/audit-source.js.
//
// Vertrag einer Zeile (Normalform):
//   { sourceId, ts (ms), app, actorRaw, customerCentralId|null, entityType, entityId, action, detail }
// detail ist ein Objekt aus einer Feld-Allowlist der App, höchstens 1 KB als JSON, ohne Felder mit
// password/secret/token/key im Namen, mit entfernten Geheimnismustern (dieselben Muster wie der
// Scrubber aus P8, hier als lokale Kopie) und ohne IP-Adressen genauer als /24 (IPv6: /48).
//
// Aufrufer: nur settings. Mit Dienst-Token (P1) entscheidet req.serviceCaller, im Kundenstamm die
// geprüfte Absenderkennung req.stackCaller, sonst (Übergang) die Kopfzeile X-Stack-Caller. Das
// Geheimnis prüft vorher die App selbst — die Route hängt neben ihren übrigen internen Routen.
"use strict";

const net = require("net");
const serviceAuth = require("./service-auth");

const MAX_LIMIT = 500;
const DETAIL_MAX_BYTES = 1024;
const ALLOWED_CALLER = "settings";
const REDACTED = "[entfernt]";
const STRING_MAX = 300;

// --- Geheimnisse --------------------------------------------------------------------------------
const SECRET_NAME_RE = /pass|kennwort|secret|geheim|token|key|schl(?:ue|ü)ssel|credential|cipher|chiffr/i;
function isSecretField(name) {
  return SECRET_NAME_RE.test(String(name || ""));
}

const KEYWORD = "(?:passwort|password|kennwort|passwd|pwd|pw|pin|secret|token|api[-_ ]?key|apikey)";
const PEM_RE = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:@/]+):([^\s@/]+)@/gi;
// Stichwort auch nach "_"/"-" (SMTP_PASSWORD=…, WLAN-Passwort: …) und mit Füllwort davor
// („Kennwort neu: …", „Das Passwort lautet: …") — wie P8 (Review Welle C).
const KW = `(?<![A-Za-z0-9])${KEYWORD}(?![A-Za-z0-9])`;
const KV_RE = new RegExp(`(${KW}(?:[ \\t]+(?:lautet|ist|war|jetzt|neu|alt|aktuell))?\\s*[:=]\\s*)("[^"]*"|'[^']*'|\\S+)`, "gi");
const KW_SPACE_RE = new RegExp(`(${KW}(?:\\s+(?:lautet|ist|war|jetzt|neu))?\\s+)(?=\\S*[0-9!$%&*#@?+~^])(\\S{4,})`, "gi");
const LICENSE_RE = /\b[A-Z0-9]{5}(?:-[A-Z0-9]{5}){4}\b/g;
const LONG_RE = /[A-Za-z0-9+=_-]{24,}/g;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Lange zufällige Zeichenkette (Schlüssel, Token, Hash): mindestens ein Abschnitt ≥ 16 Zeichen mit
// Buchstaben UND Ziffern, insgesamt ≥ 10 verschiedene Zeichen. Nie: UUIDs, Dateinamen (folgt
// „.ext"), Teile einer Mailadresse, zusammengesetzte Wörter/Nummern mit Bindestrich.
function looksRandom(token, text, offset) {
  if (UUID_RE.test(token)) return false;
  const before = text[offset - 1] || "";
  const after = text.slice(offset + token.length);
  if (before === "@" || after.startsWith("@") || /^\.[A-Za-z0-9]{1,5}\b/.test(after)) return false;
  if (new Set(token).size < 10) return false;
  return token.split(/[-_]/).some((seg) => seg.length >= 16 && /[A-Za-z]/.test(seg) && /[0-9]/.test(seg));
}

function scrubText(value) {
  let s = String(value == null ? "" : value);
  s = s.replace(PEM_RE, REDACTED);
  s = s.replace(URL_CRED_RE, (m, scheme, user) => `${scheme}${user}:${REDACTED}@`);
  s = s.replace(KV_RE, (m, head) => head + REDACTED);
  s = s.replace(KW_SPACE_RE, (m, head) => head + REDACTED);
  s = s.replace(LICENSE_RE, REDACTED);
  s = s.replace(LONG_RE, (m, offset, text) => (looksRandom(m, text, offset) ? REDACTED : m));
  return s;
}

// --- IP-Adressen --------------------------------------------------------------------------------
function v4Prefix(ip) {
  const p = ip.split(".");
  return `${p[0]}.${p[1]}.${p[2]}.0/24`;
}
function v6Prefix(ip) {
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/48`;
}
function maskIp(value) {
  const raw = String(value || "").trim().split("/")[0];
  if (!raw) return "";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(raw);
  if (mapped && net.isIPv4(mapped[1])) return v4Prefix(mapped[1]);
  if (net.isIPv4(raw)) return v4Prefix(raw);
  if (net.isIPv6(raw)) return v6Prefix(raw);
  return "";
}
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_TEXT_RE = new RegExp(`(?<![\\d.])(${OCTET}\\.${OCTET}\\.${OCTET})\\.${OCTET}(?![\\d.]|\\/\\d)`, "g");
function maskIpsInText(value) {
  return String(value == null ? "" : value).replace(IPV4_TEXT_RE, (m, first3) => `${first3}.0/24`);
}

// --- Detail: Allowlist, Bereinigung, 1-KB-Grenze ------------------------------------------------
const DROP = Symbol("drop");
function cleanString(s, max = STRING_MAX) {
  const out = scrubText(maskIpsInText(s));
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}
function cleanValue(v, depth = 0) {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return cleanString(v);
  if (depth >= 4) return DROP;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => cleanValue(x, depth + 1)).filter((x) => x !== DROP);
  if (typeof v === "object") {
    // Diff-Einträge der Form {field|key: "password", from, to}: der ganze Eintrag fällt weg.
    if ((typeof v.field === "string" && isSecretField(v.field)) || (typeof v.key === "string" && isSecretField(v.key))) return DROP;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (isSecretField(k)) continue;
      const c = cleanValue(val, depth + 1);
      if (c !== DROP) out[k] = c;
    }
    return out;
  }
  return cleanString(String(v));
}
const bytes = (o) => Buffer.byteLength(JSON.stringify(o), "utf8");
function shrinkStrings(v, max) {
  if (typeof v === "string") return v.length > max ? `${v.slice(0, max - 1)}…` : v;
  if (Array.isArray(v)) return v.map((x) => shrinkStrings(x, max));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shrinkStrings(x, max)]));
  return v;
}
function fitDetail(detail) {
  if (bytes(detail) <= DETAIL_MAX_BYTES) return detail;
  const short = shrinkStrings(detail, 120);
  const out = { _gekuerzt: true };
  for (const [k, v] of Object.entries(short)) {
    out[k] = v;
    if (bytes(out) > DETAIL_MAX_BYTES) delete out[k];
  }
  return out;
}
function cleanDetail(obj, allow = null) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const picked = {};
  for (const [k, v] of Object.entries(obj)) {
    if (allow && !allow.includes(k)) continue;
    if (v === undefined) continue;
    picked[k] = v;
  }
  const cleaned = cleanValue(picked);
  return fitDetail(cleaned === DROP || !cleaned ? {} : cleaned);
}

// --- Normalform ---------------------------------------------------------------------------------
function toMillis(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === "string" && v.trim()) {
    if (/^\d+$/.test(v.trim())) return toMillis(Number(v.trim()));
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}
const cut = (v, n) => (v === null || v === undefined ? "" : String(v)).slice(0, n);
function normalizeEntry(e, { app }) {
  const src = e || {};
  return {
    sourceId: cut(src.sourceId, 120),
    ts: toMillis(src.ts),
    app,
    actorRaw: src.actorRaw ? cleanString(cut(src.actorRaw, 200), 200) : null,
    customerCentralId: src.customerCentralId ? cut(src.customerCentralId, 64) : null,
    entityType: src.entityType ? cut(src.entityType, 60) : null,
    entityId: src.entityId === null || src.entityId === undefined || src.entityId === "" ? null : cleanString(cut(src.entityId, 120), 120),
    action: cut(src.action, 80) || "unbekannt",
    detail: cleanDetail(src.detail || {}, src.allow || null),
  };
}

// Ablehnender Prüfschritt für eingehende Zeilen (settings, vor dem Speichern). null = in Ordnung.
function validateEntry(e, expectedApp) {
  if (!e || typeof e !== "object") return "keine Zeile";
  if (e.app !== expectedApp) return "falsche App";
  if (typeof e.sourceId !== "string" || !e.sourceId || e.sourceId.length > 120) return "sourceId fehlt";
  if (typeof e.ts !== "number" || !Number.isFinite(e.ts) || e.ts <= 0) return "Zeitpunkt ungültig";
  if (typeof e.action !== "string" || !e.action || e.action.length > 80) return "Aktion fehlt";
  for (const [k, n] of [["actorRaw", 200], ["customerCentralId", 64], ["entityType", 60], ["entityId", 120]]) {
    if (e[k] !== null && e[k] !== undefined && (typeof e[k] !== "string" || e[k].length > n)) return `${k} ungültig`;
  }
  if (!e.detail || typeof e.detail !== "object" || Array.isArray(e.detail)) return "detail ungültig";
  if (bytes(e.detail) > DETAIL_MAX_BYTES + 64) return "detail zu groß";
  return null;
}

// --- Cursor: base64url(JSON {tabelle: letzte ID | "ts|id"}) — für settings undurchsichtig ------
function encodeCursor(obj) {
  return Buffer.from(JSON.stringify(obj || {}), "utf8").toString("base64url");
}
function decodeCursor(s) {
  if (s === undefined || s === null || s === "") return {};
  if (typeof s !== "string" || s.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  let o;
  try {
    o = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const entries = Object.entries(o);
  if (entries.length > 10) return null;
  for (const [k, v] of entries) {
    if (!/^[a-z_]{1,40}$/.test(k)) return null;
    const okNum = typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
    const okStr = typeof v === "string" && v.length <= 200;
    if (!okNum && !okStr) return null;
  }
  return o;
}
function parseQuery(query, { tables }) {
  const q = query || {};
  if (Array.isArray(q.since) || Array.isArray(q.limit)) return { error: "Parameter doppelt" };
  const cursor = decodeCursor(q.since);
  if (!cursor) return { error: "since ungültig" };
  for (const k of Object.keys(cursor)) if (!tables.includes(k)) return { error: "since ungültig" };
  let limit = MAX_LIMIT;
  if (q.limit !== undefined && q.limit !== "") {
    if (!/^\d{1,6}$/.test(String(q.limit))) return { error: "limit ungültig" };
    limit = Math.min(Math.max(Number(q.limit), 1), MAX_LIMIT);
  }
  return { cursor, limit };
}

// --- Aufrufer -----------------------------------------------------------------------------------
// Per Dienst-Token bestätigt (req.serviceCaller), im Kundenstamm die geprüfte Absenderkennung, sonst
// (Übergang) der alte, unbestätigte Name aus der Bibliothek (lib/service-auth.js callerApp).
function callerOf(req) {
  if (req.serviceCaller) return String(req.serviceCaller).toLowerCase();
  if (req.stackCaller && req.stackCaller.app) return String(req.stackCaller.app).toLowerCase();
  return String(serviceAuth.callerApp(req) || "").toLowerCase();
}
function callerAllowed(req) {
  return callerOf(req) === ALLOWED_CALLER;
}

// --- Seiten über mehrere Tabellen ---------------------------------------------------------------
// source = { table, start, fetch(after, room) → Zeilen (≤ room, aufsteigend), cursorOf(row), map(row) → Zeile|null }
// Eine Quelle, die eine volle Seite liefert, beendet die Seite (hasMore); die nächste Tabelle
// kommt beim nächsten Abruf dran. Zeilen, die map() verwirft, schieben den Cursor trotzdem weiter.
async function pageSources(cursor, limit, sources) {
  const next = { ...cursor };
  const entries = [];
  let used = 0;
  let hasMore = false;
  for (const src of sources) {
    const room = limit - used;
    if (room <= 0) {
      hasMore = true;
      break;
    }
    const after = next[src.table] !== undefined ? next[src.table] : src.start;
    const rows = (await src.fetch(after, room)) || [];
    for (const row of rows.slice(0, room)) {
      next[src.table] = src.cursorOf(row);
      const e = src.map(row);
      if (e) entries.push(e);
    }
    used += Math.min(rows.length, room);
    if (rows.length >= room) {
      hasMore = true;
      break;
    }
  }
  return { entries, cursor: next, hasMore };
}

// Express-Handler. `auth(req, allow)` = die vorhandene Prüfung der App (Dienst-Token mit erlaubten
// Absendern `allow` = ["settings"], im Übergang ihr Geheimnis; false → 404 wie bei ihren übrigen
// internen Routen); `sources` = Liste oder Funktion, die sie liefert.
function createExportHandler({ app, auth = null, sources }) {
  return async function auditExport(req, res, next) {
    try {
      if (auth && !auth(req, [ALLOWED_CALLER])) return res.status(404).end();
      if (!callerAllowed(req)) return res.status(403).json({ error: "Nur settings darf das Protokoll abholen." });
      const list = typeof sources === "function" ? sources() : sources;
      const q = parseQuery(req.query, { tables: list.map((s) => s.table) });
      if (q.error) return res.status(400).json({ error: q.error });
      const page = await pageSources(q.cursor, q.limit, list);
      res.set("Cache-Control", "no-store");
      return res.json({
        app,
        entries: page.entries.map((e) => normalizeEntry(e, { app })),
        cursor: encodeCursor(page.cursor),
        hasMore: page.hasMore,
      });
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  MAX_LIMIT, DETAIL_MAX_BYTES, ALLOWED_CALLER, REDACTED,
  isSecretField, scrubText, maskIp, maskIpsInText, cleanDetail, toMillis, normalizeEntry, validateEntry,
  encodeCursor, decodeCursor, parseQuery, callerOf, callerAllowed, pageSources, createExportHandler,
};
