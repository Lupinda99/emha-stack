// Rotationsstand der Geheimnisse (Paket secret-hygiene, 2026-10-01) für Einstellungen → System und die
// Aufmerksamkeit der Console. Quelle ist allein das Rotationsprotokoll (scripts/secrets/rotation-log.sh:
// Zeilen „<JJJJ-MM-TT> <NAME>[ erfasst]", nur Namen und Daten), in compose read-only gemountet, Pfad in
// SECRETS_ROTATION_LOG (leer = Abschnitt aus). Die .env sieht settings nie. Zweck und Intervall je
// Schlüssel aus ./secrets-manifest.json (byte-identische Kopie von scripts/secrets/manifest.json).
"use strict";

const fs = require("fs");

const DAY_MS = 86400000;
const MAX_BYTES = 512 * 1024;
const LINE_RE = /^(\d{4})-(\d{2})-(\d{2})\s+([A-Z][A-Z0-9_]*)(?:\s+(erfasst))?\s*$/;
const STATE_ORDER = { faellig: 0, ok: 1, "ohne-intervall": 2, offen: 3 };

let cached = null;
function manifest() {
  if (!cached) cached = require("./secrets-manifest.json");
  return cached;
}

function logPath(env = process.env) {
  return String(env.SECRETS_ROTATION_LOG || "").trim();
}

function validDate(y, m, d) {
  const t = Date.UTC(Number(y), Number(m) - 1, Number(d));
  const dt = new Date(t);
  return dt.getUTCFullYear() === Number(y) && dt.getUTCMonth() === Number(m) - 1 && dt.getUTCDate() === Number(d) ? t : null;
}

// Map NAME → { date, kind }: je Name das neueste Datum (gleiches Datum: die spätere Zeile).
function parseLog(text, m = manifest()) {
  const known = m.geheimnisse || {};
  const out = new Map();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const hit = LINE_RE.exec(raw.trim());
    if (!hit) continue;
    const [, y, mo, d, name, erfasst] = hit;
    if (!Object.prototype.hasOwnProperty.call(known, name) || validDate(y, mo, d) === null) continue;
    const date = `${y}-${mo}-${d}`;
    const prev = out.get(name);
    if (!prev || date >= prev.date) out.set(name, { date, kind: erfasst ? "erfasst" : "rotiert" });
  }
  return out;
}

// Liest höchstens das Ende der Datei (maxBytes); eine angeschnittene erste Zeile fällt weg.
function readLog(file, { maxBytes = MAX_BYTES } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, error: "Rotationsprotokoll ist keine Datei (SECRETS_ROTATION_LOG prüfen)." };
    const size = st.size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let text = buf.toString("utf8");
    if (size > len) text = text.slice(text.indexOf("\n") + 1);
    return { ok: true, missing: false, text };
  } catch (err) {
    if (err && err.code === "ENOENT") return { ok: true, missing: true, text: "" };
    return { ok: false, error: `Rotationsprotokoll nicht lesbar (${(err && err.code) || "unbekannt"}).` };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // schon zu
      }
    }
  }
}

const isoDay = (t) => new Date(t).toISOString().slice(0, 10);

function rotationStatus({ manifest: m = manifest(), entries = new Map(), now = Date.now() } = {}) {
  const rows = Object.entries(m.geheimnisse || {}).map(([name, e]) => {
    const entry = entries.get(name) || null;
    const interval = Number.isInteger(e.intervallTage) && e.intervallTage > 0 ? e.intervallTage : null;
    const row = { name, zweck: e.zweck || "", intervallTage: interval, last: null, kind: null, ageDays: null, dueAt: null, state: "offen" };
    if (!entry) return row;
    const t = Date.parse(`${entry.date}T00:00:00Z`);
    row.last = entry.date;
    row.kind = entry.kind;
    row.ageDays = Math.max(0, Math.floor((now - t) / DAY_MS));
    if (interval === null) {
      row.state = "ohne-intervall";
    } else {
      row.dueAt = isoDay(t + interval * DAY_MS);
      row.state = row.ageDays > interval ? "faellig" : "ok";
    }
    return row;
  });
  rows.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]
    || (a.state === "faellig" ? a.dueAt.localeCompare(b.dueAt) : 0)
    || (b.ageDays || 0) - (a.ageDays || 0)
    || a.name.localeCompare(b.name));
  const count = (s) => rows.filter((r) => r.state === s).length;
  return { rows, summary: { total: rows.length, faellig: count("faellig"), ok: count("ok"), ohneIntervall: count("ohne-intervall"), offen: count("offen") } };
}

// Ein Eintrag für die Aufmerksamkeit (Vertrag der Console, customers/lib/console/fanout.js), solange
// etwas fällig ist. Die Kennung trägt Zahl und frühestes Datum: ändert sich die Lage, erscheint er
// nach dem Quittieren wieder.
function attentionItems(status, { base = "" } = {}) {
  const due = status.rows.filter((r) => r.state === "faellig");
  if (!due.length) return [];
  const url = `${String(base || "").replace(/\/+$/, "")}/#/system`;
  const first = due[0];
  const names = due.slice(0, 6).map((r) => r.name).join(", ") + (due.length > 6 ? ` +${due.length - 6}` : "");
  return [{
    id: `settings:secret-rotation:${due.length}:${first.dueAt}`,
    severity: "warning",
    customer: null,
    object: { type: "betrieb", label: "Geheimnisse des Stacks", url },
    problem: `${due.length} Schlüssel zur Rotation fällig`,
    since: `${first.dueAt}T00:00:00.000Z`,
    impact: names,
    owner: null,
    ownerName: null,
    action: { label: "Rotationsstand öffnen", url },
    dueAt: `${first.dueAt}T00:00:00.000Z`,
    kind: "frist",
    actions: [],
  }];
}

// Alles zusammen für Oberfläche und Aufmerksamkeit. null = nicht eingerichtet.
function load({ file, now = Date.now(), m = manifest() } = {}) {
  if (!file) return null;
  const r = readLog(file);
  const status = rotationStatus({ manifest: m, entries: r.ok ? parseLog(r.text, m) : new Map(), now });
  return { ...status, missing: !!r.missing, error: r.ok ? null : r.error };
}

module.exports = { manifest, logPath, parseLog, readLog, rotationStatus, attentionItems, load };
