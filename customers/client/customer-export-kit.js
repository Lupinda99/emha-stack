// customer-export-kit — gemeinsamer Vertrag der Kunden-Export-Routen (Paket P13 on-offboarding).
//
// KANONISCHE FASSUNG: customers/client/customer-export-kit.js. Jede exportierende App hält eine
// BYTE-IDENTISCHE Kopie unter <app>/lib/customer-export-kit.js (tickets, know, runbooks, emergency,
// share, status, doku). scripts/test/customer-export-kit-copies.test.js vergleicht die Kopien —
// wer hier etwas ändert, kopiert die Datei in jede App, sonst bricht die CI.
//
// Keine npm-Abhängigkeit, nur Node-Bordmittel: doku lädt die Datei auch im nackten Testcontainer.
//
// Vertrag — GET /api/internal/export?customer=<central_id> (nur der Kundenstamm ruft, für das
// Export-Paket „Abbau/Export" der Kundenakte):
//   200 application/json {
//     format: "stack.customer-export/1", app, version, customer, found, generatedAt,
//     files:   [{ path, type, encoding: "utf8" | "base64", data }],
//     skipped: [{ path, reason }],   // bewusst nicht mitgegeben (zu groß, Grenze erreicht, …)
//     notes:   ["…"]                 // Hinweise für manifest.json (z. B. „ohne Passwörter")
//   }
//   found:false heißt: die App kennt den Kunden nicht — leere Dateiliste, kein Fehler.
//   400 ungültige Kennung · 403 Aufrufer ist nicht der Kundenstamm · 429 Rate-Limit (Retry-After)
//   Das Geheimnis prüft die App selbst VOR exportHandler() mit ihrem vorhandenen Fan-out-Muster
//   (falsches Geheimnis → 404 wie bei summary/attention).
// Jede App filtert serverseitig auf genau diesen einen Kunden. Freitexte aus Tickets und Wissen
// laufen durch scrubText(): Zugangsdaten-Klartexte werden zu „[entfernt]" (Muster wie P8).
"use strict";
const serviceAuth = require("./service-auth");

const FORMAT = "stack.customer-export/1";
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const PER_CUSTOMER_PER_HOUR = 3;
const TOTAL_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
const REDACTED = "[entfernt]";

// --- Eingaben ---------------------------------------------------------------------------------------
// Zentrale Kundenkennung (crypto.randomUUID im Kundenstamm, ältere Daten auch kürzer).
function parseCentralId(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  return /^[0-9a-f-]{8,64}$/i.test(s) ? s : null;
}

// Nur der Kundenstamm darf exportieren. Per Dienst-Token bestätigt (Paket service-auth:
// req.serviceCaller), im Übergang der alte, unbestätigte Name (callerApp der Bibliothek). Die
// Prüfung selbst macht die App vorher.
function isCustomersCaller(req) {
  return serviceAuth.callerApp(req || {}) === "customers";
}

// --- Rate-Limit: 3 je Kunde und Stunde, 20 je Stunde insgesamt (gegen Abziehen aller Kunden) --------
function createExportLimiter({ perCustomer = PER_CUSTOMER_PER_HOUR, total = TOTAL_PER_HOUR, windowMs = HOUR_MS, now = () => Date.now() } = {}) {
  const hits = new Map();
  let all = [];
  return function take(key) {
    const t = now();
    const cut = t - windowMs;
    all = all.filter((x) => x > cut);
    const list = (hits.get(key) || []).filter((x) => x > cut);
    if (list.length >= perCustomer || all.length >= total) {
      const oldest = list.length >= perCustomer ? list[0] : all[0];
      return { ok: false, retryAfter: Math.max(1, Math.ceil((oldest + windowMs - t) / 1000)) };
    }
    list.push(t);
    all.push(t);
    hits.set(key, list);
    if (hits.size > 1000) for (const [k, v] of hits) if (!v.some((x) => x > cut)) hits.delete(k);
    return { ok: true };
  };
}

// --- CSV (Excel-tauglich: BOM + Semikolon; Formel-Schutz gegen =,+,-,@ am Zellanfang) ---------------
function csvCell(value) {
  if (value === null || value === undefined) return "";
  let s = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// columns: [[schlüssel, überschrift], …]; der Schlüssel darf auch eine Funktion (row) => wert sein.
function toCsv(rows, columns) {
  const lines = [columns.map(([, label]) => csvCell(label)).join(";")];
  for (const row of rows || []) lines.push(columns.map(([key]) => csvCell(typeof key === "function" ? key(row) : row[key])).join(";"));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

// --- Zugangsdaten entfernen ---------------------------------------------------------------------------
// Dieselben Muster wie der Scrubber aus P8 (tickets/lib/secret-scrub.js, dort mit Vorschau je Stelle;
// Review Welle C: vorher eine schwächere eigene Fassung). Jede Erkennung verlangt ein Merkmal, das ein
// normales Wort nicht hat (Ziffer, Sonderzeichen, Länge, Zufälligkeit); Hostnamen, IPs, Adressen,
// UUIDs, Dateinamen und Ticketnummern bleiben stehen.
const KEYWORD = "(?:passwort|password|passwd|pwd|pw|kennwort|passphrase|pin|secret|token|api[-_ ]?key|apikey)";
const KW_START = "(?<![A-Za-z0-9])";
const KW_END = "(?![A-Za-z0-9])";
const PEM_RE = /-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?(?:-----END \1-----|$)/g;
const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*):\/\/([^\s:@/?#]+):([^\s@/?#]+)@([^\s/?#]+)/gi;
// „Passwort: wert", „pw=wert", „Kennwort neu: wert" — der nächste Wert ist geheim (außer Stoppwort).
const SEPARATED_RE = new RegExp(`${KW_START}(${KEYWORD})${KW_END}((?:[ \\t]+(?:lautet|ist|war|jetzt|neu|alt|aktuell))?["']?[ \\t]*[:=][ \\t]*)("[^"\\r\\n]*"|'[^'\\r\\n]*'|\\S+)`, "gi");
// „PIN 4711", „Passwort ist Abc123!": nur, wenn der Wert wie ein Geheimnis aussieht.
const SPACED_RE = new RegExp(`${KW_START}(${KEYWORD})${KW_END}((?:[ \\t]+(?:lautet|ist|war|jetzt|neu))?[ \\t]+)(\\S+)`, "gi");
const LICENSE_RE = /(?<![A-Za-z0-9-])[A-Za-z0-9]{5}(?:-[A-Za-z0-9]{5}){4}(?![A-Za-z0-9-])/g;
const KNOWN_FORMATS = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
];
const TOKEN_SPLIT_RE = /[^\s"'<>()[\]{},;|]+/g;
const STOPWORDS = new Set([
  "wurde", "wird", "ist", "war", "sind", "neu", "geändert", "geaendert", "zurückgesetzt", "zurueckgesetzt", "gesetzt",
  "abgelaufen", "falsch", "richtig", "korrekt", "vergessen", "bekannt", "unbekannt", "nicht", "kein", "keine", "leer",
  "der", "die", "das", "den", "dem", "ein", "eine", "und", "oder", "für", "fuer", "siehe", "im", "in", "an", "auf", "von",
  "vom", "zu", "zum", "zur", "mit", "ohne", "bitte", "wie", "bei", "laut", "per", "via", "the", "is", "was", "not",
  "reset", "changed", "expired", "wrong", "correct", "none", "null", "n/a",
]);
const PLACEHOLDER_RE = /^(?:\*+|•+|x{3,}|\.{2,}|-+|—+|\?+|\[[^\]]*\]|<[^>]*>|\{[^}]*\})$/i;
const DATE_RE = /^(?:\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function splitTrailing(token) {
  const m = /^([\s\S]*?)([.,;:)]*)$/.exec(token);
  return { core: m[1], tail: m[2] };
}
function isPlaceholder(value) {
  const v = String(value).trim();
  return v === "" || PLACEHOLDER_RE.test(v);
}
function looksLikeSecretValue(core) {
  const t = core.replace(/^["'(]+|["')!?]+$/g, "");
  if (t.length < 4 || isPlaceholder(t) || DATE_RE.test(t)) return false;
  return /\d/.test(t) || /[!@#$%^&*+=§€~|]/.test(t);
}
const countOf = (s, re) => (s.match(re) || []).length;
function blobLooksRandom(blob) {
  const digits = countOf(blob, /\d/g);
  const upper = countOf(blob, /[A-Z]/g);
  const lower = countOf(blob, /[a-z]/g);
  const letters = upper + lower;
  if (letters < 4) return false;
  if (digits === 0) return lower >= 3 && upper >= 4 && upper / letters >= 0.3;
  if (upper && lower) return digits >= 2 && upper / letters >= 0.25;
  return digits >= 3 && countOf(blob, /\d+/g) >= 2;
}
// ≥ 24 Zeichen Base64/Hex ohne Leerzeichen; Dateinamen, Hostnamen, Adressen fallen am Zeichensatz heraus.
function isRandomToken(token) {
  if (token.length < 24 || !/^[A-Za-z0-9+/=_-]+$/.test(token)) return false;
  if (UUID_RE.test(token) || /^\d+$/.test(token) || token.startsWith("/")) return false;
  if (/^[0-9a-fA-F]+$/.test(token)) return /\d/.test(token) && /[a-fA-F]/.test(token);
  if (token.includes("+") || /={1,2}$/.test(token)) return /\d/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token));
  const longest = token.split(/[_/-]+/).reduce((a, b) => (b.length > a.length ? b : a), "");
  return longest.length >= 16 && blobLooksRandom(longest);
}

function scrubText(input) {
  if (typeof input !== "string" || !input) return { text: input, count: 0 };
  let count = 0;
  const hit = () => { count += 1; return REDACTED; };
  let text = input.replace(PEM_RE, hit);
  text = text.replace(URL_CREDENTIALS_RE, (m, scheme, user, pass, host) => { count += 1; return `${scheme}://${REDACTED}@${host}`; });
  for (const re of KNOWN_FORMATS) text = text.replace(re, hit);
  text = text.replace(SEPARATED_RE, (whole, keyword, sep, value) => {
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
    if (quote) {
      if (isPlaceholder(value.slice(1, -1))) return whole;
      count += 1;
      return `${keyword}${sep}${quote}${REDACTED}${quote}`;
    }
    const { core, tail } = splitTrailing(value);
    if (isPlaceholder(core) || STOPWORDS.has(core.toLowerCase())) return whole;
    count += 1;
    return `${keyword}${sep}${REDACTED}${tail}`;
  });
  text = text.replace(SPACED_RE, (whole, keyword, gap, value) => {
    const { core, tail } = splitTrailing(value);
    if (!looksLikeSecretValue(core)) return whole;
    count += 1;
    return `${keyword}${gap}${REDACTED}${tail}`;
  });
  text = text.replace(LICENSE_RE, (m) => (/\d/.test(m) ? hit() : m));
  text = text.replace(TOKEN_SPLIT_RE, (tok) => {
    const [, core, tail] = /^([\s\S]*?)([.:!?]*)$/.exec(tok);
    if (!isRandomToken(core)) return tok;
    count += 1;
    return `${REDACTED}${tail}`;
  });
  return { text, count };
}

// Zeichenketten in Objekten/Listen; `counter.count` zählt die Stellen über alle Aufrufe.
function scrubDeep(value, counter = { count: 0 }) {
  if (typeof value === "string") {
    const r = scrubText(value);
    counter.count += r.count;
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, counter));
  if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, counter);
    return out;
  }
  return value;
}

// --- Pfade im Paket -----------------------------------------------------------------------------------
const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
function safeSegment(name) {
  const s = String(name == null ? "" : name).normalize("NFC").replace(BAD_CHARS, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 100).trim();
  return s || "datei";
}
function safePath(p) {
  if (typeof p !== "string" || !p || p.length > 240 || p.startsWith("/") || p.includes("\\")) return false;
  return p.split("/").every((seg) => seg && seg !== "." && seg !== ".." && seg.length <= 100 && !/[:*?"<>|\u0000-\u001f]/.test(seg) && seg === seg.trim());
}

// --- Umschlag -----------------------------------------------------------------------------------------
function createEnvelope({ app, version = "", customer, found = true, maxFiles = MAX_FILES, maxFileBytes = MAX_FILE_BYTES, maxTotalBytes = MAX_TOTAL_BYTES } = {}) {
  const files = [];
  const skipped = [];
  const notes = [];
  const seen = new Set();
  let total = 0;
  let isFound = found;

  function add(path, type, encoding, data, bytes) {
    let reason = null;
    if (!safePath(path)) reason = "unsicherer Dateiname";
    else if (seen.has(path)) reason = "Dateiname doppelt";
    else if (files.length >= maxFiles) reason = "zu viele Dateien";
    else if (bytes > maxFileBytes) reason = `größer als ${Math.round(maxFileBytes / 1048576)} MB`;
    else if (total + bytes > maxTotalBytes) reason = "Paketgrenze der App erreicht";
    if (reason) {
      skipped.push({ path: String(path).slice(0, 240), reason });
      return false;
    }
    seen.add(path);
    total += bytes;
    files.push({ path, type, encoding, data });
    return true;
  }

  return {
    addJson(path, value) {
      const text = JSON.stringify(value, null, 2);
      return add(path, "application/json", "utf8", text, Buffer.byteLength(text, "utf8"));
    },
    addText(path, text, type = "text/plain; charset=utf-8") {
      const s = String(text == null ? "" : text);
      return add(path, type, "utf8", s, Buffer.byteLength(s, "utf8"));
    },
    addCsv(path, rows, columns) {
      return this.addText(path, toCsv(rows, columns), "text/csv; charset=utf-8");
    },
    addBinary(path, buffer, type = "application/octet-stream") {
      const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
      return add(path, type, "base64", buf.toString("base64"), buf.length);
    },
    skip(path, reason) {
      skipped.push({ path: String(path).slice(0, 240), reason: String(reason || "").slice(0, 200) });
    },
    note(text) {
      if (notes.length < 50) notes.push(String(text || "").slice(0, 300));
    },
    notFound() {
      isFound = false;
    },
    get totalBytes() {
      return total;
    },
    toJSON() {
      return { format: FORMAT, app, version: String(version || ""), customer, found: isFound, generatedAt: new Date().toISOString(), files, skipped, notes };
    },
  };
}

// Prüft eine Antwort im Kundenstamm, bevor ein Byte ins Paket geht (ablehnender Schritt).
function parseEnvelope(body, { app, customer, maxTotalBytes = MAX_TOTAL_BYTES, maxFiles = MAX_FILES } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Antwort ist kein Objekt" };
  if (body.format !== FORMAT) return { error: "Unbekanntes Format" };
  if (body.app !== app) return { error: `Falsche App in der Antwort (${String(body.app).slice(0, 30)})` };
  if (body.customer !== customer) return { error: "Antwort gehört zu einem anderen Kunden" };
  if (!Array.isArray(body.files)) return { error: "Dateiliste fehlt" };
  if (body.files.length > maxFiles) return { error: "Zu viele Dateien" };
  const files = [];
  const seen = new Set();
  let total = 0;
  for (const f of body.files) {
    if (!f || typeof f !== "object" || !safePath(f.path)) return { error: "Unsicherer Pfad in der Antwort" };
    if (seen.has(f.path)) return { error: `Datei doppelt: ${f.path}` };
    if (f.encoding !== "utf8" && f.encoding !== "base64") return { error: `Unbekannte Kodierung bei ${f.path}` };
    if (typeof f.data !== "string") return { error: `Inhalt fehlt bei ${f.path}` };
    const buffer = Buffer.from(f.data, f.encoding === "base64" ? "base64" : "utf8");
    total += buffer.length;
    if (total > maxTotalBytes) return { error: "Antwort größer als erlaubt" };
    seen.add(f.path);
    files.push({ path: f.path, type: typeof f.type === "string" ? f.type.slice(0, 100) : "application/octet-stream", buffer });
  }
  const skipped = (Array.isArray(body.skipped) ? body.skipped : []).slice(0, 500).map((s) => ({
    path: String((s && s.path) || "").slice(0, 240), reason: String((s && s.reason) || "").slice(0, 200),
  }));
  const notes = (Array.isArray(body.notes) ? body.notes : []).slice(0, 50).map((n) => String(n || "").slice(0, 300));
  return {
    value: {
      app, customer, found: body.found !== false, version: String(body.version || "").slice(0, 40),
      generatedAt: typeof body.generatedAt === "string" ? body.generatedAt.slice(0, 40) : null,
      files, skipped, notes, totalBytes: total,
    },
  };
}

// Gemeinsamer Ablauf der Route. `build(customer, envelope)` füllt den Umschlag (oder ruft
// envelope.notFound()); die Geheimnisprüfung der App liegt davor.
function exportHandler({ app, version = "", limiter = createExportLimiter(), build, log = console }) {
  return async function handle(req, res) {
    if (!isCustomersCaller(req)) return res.status(403).json({ error: "Nur der Kundenstamm darf Kundendaten exportieren." });
    const customer = parseCentralId(req.query && req.query.customer);
    if (!customer) return res.status(400).json({ error: "Ungültige Kundenkennung" });
    const r = limiter(customer);
    if (!r.ok) {
      res.set("Retry-After", String(r.retryAfter));
      return res.status(429).json({ error: "Zu viele Exporte für diesen Kunden. Bitte später erneut versuchen." });
    }
    try {
      const envelope = createEnvelope({ app, version, customer });
      await build(customer, envelope);
      return res.json(envelope.toJSON());
    } catch (err) {
      if (log && typeof log.error === "function") log.error(`${app}: Export für ${customer} fehlgeschlagen: ${err && err.message}`);
      return res.status(500).json({ error: "Export fehlgeschlagen" });
    }
  };
}

module.exports = {
  FORMAT, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, PER_CUSTOMER_PER_HOUR, TOTAL_PER_HOUR, REDACTED,
  parseCentralId, isCustomersCaller, createExportLimiter, csvCell, toCsv, scrubText, scrubDeep,
  safeSegment, safePath, createEnvelope, parseEnvelope, exportHandler,
};
