// Zentrales Protokoll aller Apps (P12 „protokoll", 2026-10-01): Speicher, Hash-Kette, Prüfung,
// Tagesanker, Aufbewahrung, Filter und CSV-Export. Eingesammelt wird in lib/audit-collector.js.
//
// Kette: hash = sha256(prevHash + "\n" + kanonisches JSON der Zeile ohne hash), prevHash der
// ersten Zeile = 64 × "0". Abweichung von der Spec (bewusst): die Zeile geht mit detail_sha256
// statt mit detail selbst in den Hash ein. So lässt sich ein Detail aus Datenschutzgründen
// schwärzen (redact), ohne dass die Kette bricht; ein verändertes Detail fällt trotzdem auf, weil
// sein sha256 nicht mehr passt. Die App-Protokolle bleiben führend, das hier ist Kopie + Nachweis.
"use strict";
const crypto = require("crypto");
const { kvGet } = require("./db");

const ZERO_HASH = "0".repeat(64);
const EXPORT_MAX = 50000;
const LIST_MAX = 200;
const DAY_MS = 86400000;
const CORE_FIELDS = [
  "id", "app", "source_id", "ts", "actor_username", "actor_raw", "customer_central_id",
  "entity_type", "entity_id", "action", "detail_sha256", "prev_hash", "imported_at",
];

const sha256 = (s) => crypto.createHash("sha256").update(String(s), "utf8").digest("hex");

function canonicalJson(v) {
  if (v === null || v === undefined || typeof v !== "object") return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
}
function coreOf(row) {
  const o = {};
  for (const k of CORE_FIELDS) o[k] = row[k] === undefined ? null : row[k];
  return o;
}
function rowHash(prevHash, core) {
  return sha256(`${prevHash}\n${canonicalJson(core)}`);
}

function hasFts(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'audit_central_fts'").get();
}
function flatten(v, out) {
  if (v === null || v === undefined) return out;
  if (typeof v === "object") {
    for (const x of Object.values(v)) flatten(x, out);
  } else out.push(String(v));
  return out;
}
function ftsBody(row, detail) {
  return [row.app, row.action, row.entity_type, row.entity_id, row.actor_username, row.actor_raw, ...flatten(detail, [])].filter(Boolean).join(" ");
}

// Letzte Zeile der Kette (nach einer Aufbewahrungs-Löschung ggf. nur noch im Archivprotokoll).
function chainHead(db) {
  const last = db.prepare("SELECT id, hash FROM audit_central ORDER BY id DESC LIMIT 1").get();
  const arch = db.prepare("SELECT through_id, through_hash FROM audit_central_archive_log WHERE mode = 'geloescht' ORDER BY through_id DESC LIMIT 1").get();
  if (last) return { lastId: last.id, hash: last.hash };
  if (arch) return { lastId: arch.through_id, hash: arch.through_hash };
  return { lastId: 0, hash: ZERO_HASH };
}

// Normalisierte, geprüfte Zeilen (client/audit-export.js validateEntry) anhängen. Dedupe über
// (app, sourceId) — dieselbe Zeile zweimal abgeholt, landet einmal in der Kette.
// Ist der Kunde einer Zeile schon geschwärzt (audit_central_redactions, alle Apps oder genau diese),
// kommt sie gleich geschwärzt an: detail NULL, redacted_at gesetzt, detail_sha256 vom Original — wie
// bei redact() danach, die Kette bleibt prüfbar (Paket H1).
function append(db, app, entries, { resolveActor = () => null, now = Date.now() } = {}) {
  const exists = db.prepare("SELECT 1 FROM audit_central WHERE app = ? AND source_id = ?");
  const redactedFor = db.prepare("SELECT 1 FROM audit_central_redactions WHERE customer_central_id = ? AND (app = '' OR app = ?)");
  const ins = db.prepare(
    `INSERT INTO audit_central (id, app, source_id, ts, actor_username, actor_raw, customer_central_id, entity_type, entity_id,
       action, detail, detail_sha256, redacted_at, prev_hash, hash, imported_at)
     VALUES (@id, @app, @source_id, @ts, @actor_username, @actor_raw, @customer_central_id, @entity_type, @entity_id,
       @action, @detail, @detail_sha256, @redacted_at, @prev_hash, @hash, @imported_at)`
  );
  const fts = hasFts(db) ? db.prepare("INSERT INTO audit_central_fts (rowid, body) VALUES (?, ?)") : null;
  return db.transaction(() => {
    let { lastId, hash: prev } = chainHead(db);
    let inserted = 0;
    let skipped = 0;
    for (const e of entries) {
      if (exists.get(app, e.sourceId)) {
        skipped++;
        continue;
      }
      const detail = JSON.stringify(e.detail || {});
      const blacked = !!(e.customerCentralId && redactedFor.get(e.customerCentralId, app));
      const row = {
        id: lastId + 1, app, source_id: e.sourceId, ts: e.ts,
        actor_username: (e.actorRaw && resolveActor(e.actorRaw)) || null, actor_raw: e.actorRaw || null,
        customer_central_id: e.customerCentralId || null, entity_type: e.entityType || null, entity_id: e.entityId || null,
        action: e.action, detail: blacked ? null : detail, detail_sha256: sha256(detail), redacted_at: blacked ? now : null,
        prev_hash: prev, imported_at: now,
      };
      row.hash = rowHash(prev, coreOf(row));
      ins.run(row);
      if (fts) fts.run(row.id, ftsBody(row, blacked ? null : e.detail));
      lastId = row.id;
      prev = row.hash;
      inserted++;
    }
    return { inserted, skipped };
  })();
}

const archivedThrough = (db) => (db.prepare("SELECT MAX(through_id) AS t FROM audit_central_archive_log WHERE mode = 'geloescht'").get() || {}).t || 0;

// Kette durchrechnen, blockweise (zwischen den Blöcken bekommt die Ereignisschleife Luft). Rein lesend.
async function verify(db, { blockSize = 2000 } = {}) {
  const first = db.prepare("SELECT id FROM audit_central ORDER BY id LIMIT 1").get();
  let prev = ZERO_HASH;
  if (first) {
    const arch = db.prepare("SELECT through_hash FROM audit_central_archive_log WHERE mode = 'geloescht' AND through_id < ? ORDER BY through_id DESC LIMIT 1").get(first.id);
    if (arch) prev = arch.through_hash;
  }
  const page = db.prepare("SELECT * FROM audit_central WHERE id > ? ORDER BY id LIMIT ?");
  let after = 0;
  let rows = 0;
  let redacted = 0;
  let firstBrokenId = null;
  for (;;) {
    const block = page.all(after, blockSize);
    if (!block.length) break;
    for (const r of block) {
      rows++;
      if (r.detail === null) redacted++;
      if (firstBrokenId === null) {
        const detailOk = r.detail === null ? r.redacted_at !== null : sha256(r.detail) === r.detail_sha256;
        if (r.prev_hash !== prev || rowHash(r.prev_hash, coreOf(r)) !== r.hash || !detailOk) firstBrokenId = r.id;
      }
      prev = r.hash;
      after = r.id;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  const through = archivedThrough(db);
  const byId = db.prepare("SELECT hash FROM audit_central WHERE id = ?");
  let checked = 0;
  let broken = 0;
  let firstBrokenDay = null;
  for (const a of db.prepare("SELECT * FROM audit_anchors ORDER BY day").all()) {
    if (a.last_id <= through) continue; // Zeile ist regulär gelöscht (Aufbewahrung)
    checked++;
    const r = byId.get(a.last_id);
    if (!r || r.hash !== a.hash) {
      broken++;
      if (!firstBrokenDay) firstBrokenDay = a.day;
    }
  }
  return { ok: firstBrokenId === null && broken === 0, rows, firstBrokenId, redacted, anchors: { checked, broken, firstBrokenDay } };
}

function berlinDay(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
function berlinOffset(ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value])
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
// "YYYY-MM-DD" → Beginn dieses Tages in Berlin (ms) oder NaN.
function berlinStartOfDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (new Date(guess).getUTCDate() !== +m[3]) return NaN;
  return guess - berlinOffset(guess);
}

// Einmal je Tag (Berlin): letzte Zeile und ihr Hash. Liefert den neuen Anker oder null.
function writeDailyAnchor(db, { now = Date.now() } = {}) {
  const day = berlinDay(now);
  if (db.prepare("SELECT 1 FROM audit_anchors WHERE day = ?").get(day)) return null;
  const last = db.prepare("SELECT id, hash FROM audit_central ORDER BY id DESC LIMIT 1").get();
  if (!last) return null;
  const a = { day, last_id: last.id, hash: last.hash, created_at: now };
  db.prepare("INSERT INTO audit_anchors (day, last_id, hash, created_at) VALUES (@day, @last_id, @hash, @created_at)").run(a);
  return a;
}
function latestAnchor(db) {
  return db.prepare("SELECT * FROM audit_anchors ORDER BY day DESC LIMIT 1").get() || null;
}

// Aufbewahrung (docs/betrieb/aufbewahrung.md): 730 Tage, Löschen älterer Zeilen per Vorgabe AN
// (Paket H1, 2026-10-02; vorher aus). Nicht gesetzte Werte sind die Vorgabe — eine Installation, die
// den Schalter nie angefasst hat, übernimmt sie; ausdrücklich `false` bleibt aus. Gelöscht wird
// weiterhin nur mit einem Tagesanker, der die Strecke abdeckt (runRetention).
const RETENTION_DEFAULT_DAYS = 730;
const RETENTION_DELETE_DEFAULT = true;
function retentionSettings(db) {
  const days = Number(kvGet(db, "audit_central_retention_days", RETENTION_DEFAULT_DAYS));
  const raw = kvGet(db, "audit_central_delete_enabled", null);
  return {
    days: Number.isInteger(days) && days >= 30 ? days : RETENTION_DEFAULT_DAYS,
    deleteEnabled: raw === null ? RETENTION_DELETE_DEFAULT : raw === true,
  };
}

// Zählt Zeilen älter als `days` und löscht — nur mit Schalter UND einem Tagesanker, der die
// gelöschte Strecke abdeckt — eine zusammenhängende Strecke vom Anfang der Kette. Jeder Lauf
// steht in audit_central_archive_log; die Prüfung beginnt danach mit dem through_hash.
function runRetention(db, { now = Date.now(), days, deleteEnabled }) {
  const cutoff = now - days * DAY_MS;
  return db.transaction(() => {
    const eligible = db.prepare("SELECT COUNT(*) AS n FROM audit_central WHERE ts < ?").get(cutoff).n;
    const log = (mode, deleted = 0, throughId = null, throughHash = null, anchorDay = null) => {
      db.prepare(
        "INSERT INTO audit_central_archive_log (ts, cutoff_ts, eligible, deleted, through_id, through_hash, anchor_day, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(now, cutoff, eligible, deleted, throughId, throughHash, anchorDay, mode);
      return { eligible, deleted, throughId, reason: mode };
    };
    if (!deleteEnabled || eligible === 0) return log("gezaehlt");
    const firstYoung = db.prepare("SELECT MIN(id) AS id FROM audit_central WHERE ts >= ?").get(cutoff).id;
    const through = firstYoung
      ? db.prepare("SELECT id, hash FROM audit_central WHERE id < ? ORDER BY id DESC LIMIT 1").get(firstYoung)
      : db.prepare("SELECT id, hash FROM audit_central ORDER BY id DESC LIMIT 1").get();
    if (!through) return log("nicht-am-anfang");
    const anchor = db.prepare("SELECT day FROM audit_anchors WHERE last_id >= ? ORDER BY day LIMIT 1").get(through.id);
    if (!anchor) return log("kein-anker");
    if (hasFts(db)) db.prepare("DELETE FROM audit_central_fts WHERE rowid <= ?").run(through.id);
    const deleted = db.prepare("DELETE FROM audit_central WHERE id <= ?").run(through.id).changes;
    return log("geloescht", deleted, through.id, through.hash, anchor.day);
  })();
}

// Datenschutz: Details eines Kunden schwärzen (Kette bleibt prüfbar, siehe Kopf). `app` begrenzt auf
// die Kopie einer App (doku räumt nur seine eigene Kundenakte ab); ohne `app` alle Apps (der
// Kundenstamm hat den Kunden systemweit endgültig gelöscht). Die Schwärzung wird gemerkt
// (audit_central_redactions) und gilt damit auch für Zeilen, die erst danach eingesammelt werden.
// Idempotent: ein zweiter Aufruf schwärzt nichts mehr und zählt 0.
function redact(db, { customerCentralId, app = null, now = Date.now(), requestedBy = null }) {
  const scope = app ? String(app) : "";
  const rows = scope
    ? db.prepare("SELECT * FROM audit_central WHERE customer_central_id = ? AND app = ? AND detail IS NOT NULL").all(customerCentralId, scope)
    : db.prepare("SELECT * FROM audit_central WHERE customer_central_id = ? AND detail IS NOT NULL").all(customerCentralId);
  const fts = hasFts(db);
  db.transaction(() => {
    for (const r of rows) {
      db.prepare("UPDATE audit_central SET detail = NULL, redacted_at = ? WHERE id = ?").run(now, r.id);
      if (fts) {
        db.prepare("DELETE FROM audit_central_fts WHERE rowid = ?").run(r.id);
        db.prepare("INSERT INTO audit_central_fts (rowid, body) VALUES (?, ?)").run(r.id, ftsBody(r, null));
      }
    }
    db.prepare(
      `INSERT INTO audit_central_redactions (customer_central_id, app, redacted_at, requested_by, rows) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(customer_central_id, app) DO UPDATE SET redacted_at = excluded.redacted_at, requested_by = excluded.requested_by,
         rows = audit_central_redactions.rows + excluded.rows`
    ).run(customerCentralId, scope, now, requestedBy, rows.length);
  })();
  return rows.length;
}

// Ablehnender Prüfschritt für POST /api/internal/audit/redact: nur die zentrale Kennung eines Kunden
// (UUID im Kundenstamm; Demo-/Altbestände auch andere kurze Kennungen), nichts sonst.
const CENTRAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
function validateRedact(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return { error: "JSON-Objekt erwartet." };
  const extra = Object.keys(b).filter((k) => k !== "customerCentralId");
  if (extra.length) return { error: `Unbekannte Felder: ${extra.slice(0, 5).join(", ")}` };
  if (typeof b.customerCentralId !== "string" || !CENTRAL_ID_RE.test(b.customerCentralId)) return { error: "customerCentralId fehlt oder ist ungültig." };
  return { value: { customerCentralId: b.customerCentralId } };
}

// Wer was schwärzen darf (Absender aus dem Dienst-Token): der Kundenstamm alles zu einem Kunden, jede
// andere freigegebene App nur ihre eigene Kopie.
function redactScopeFor(caller) {
  return caller === "customers" ? null : String(caller);
}

// --- Filter (eigener, ablehnender Prüfschritt) ---------------------------------------------------
function parseFilters(q = {}) {
  const f = { limit: 100 };
  const one = (k) => {
    const v = q[k];
    if (Array.isArray(v)) return null;
    return v === undefined || v === null ? "" : String(v).trim();
  };
  const bad = (field, error) => ({ error, field });
  for (const k of ["app", "customer", "actor", "action", "from", "to", "q", "before", "limit"]) if (one(k) === null) return bad(k, "Parameter doppelt");
  const app = one("app");
  if (app && !/^[a-z][a-z0-9-]{0,31}$/.test(app)) return bad("app", "Unbekannte App.");
  if (app) f.app = app;
  const customer = one("customer");
  if (customer && !/^[A-Za-z0-9_-]{1,64}$/.test(customer)) return bad("customer", "Kundenkennung ungültig.");
  if (customer) f.customer = customer;
  const actor = one("actor");
  if (actor.length > 200) return bad("actor", "Akteur zu lang.");
  if (actor) f.actor = actor;
  const action = one("action");
  if (action && !/^[\p{L}\p{N}_.:-]{1,80}$/u.test(action)) return bad("action", "Aktion ungültig.");
  if (action) f.action = action;
  for (const k of ["from", "to"]) {
    const v = one(k);
    if (!v) continue;
    const start = berlinStartOfDay(v);
    if (!Number.isFinite(start)) return bad(k, "Datum bitte als JJJJ-MM-TT.");
    f[k] = k === "from" ? start : berlinStartOfDay(berlinDay(start + DAY_MS + 3 * 3600000));
  }
  if (f.from && f.to && f.from >= f.to) return bad("to", "Ende liegt vor dem Anfang.");
  const text = one("q");
  if (text.length > 200) return bad("q", "Suchbegriff zu lang.");
  if (text) f.q = text;
  const before = one("before");
  if (before) {
    const m = /^(\d{1,15}):(\d{1,15})$/.exec(before);
    if (!m) return bad("before", "Seitenmarke ungültig.");
    f.before = { ts: Number(m[1]), id: Number(m[2]) };
  }
  const limit = one("limit");
  if (limit) {
    if (!/^\d{1,4}$/.test(limit)) return bad("limit", "limit ungültig.");
    f.limit = Math.min(Math.max(Number(limit), 1), LIST_MAX);
  }
  return { filters: f };
}

const escLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
function ftsQuery(text) {
  return text
    .split(/\s+/)
    .map((t) => t.replace(/["*]/g, ""))
    .filter(Boolean)
    .slice(0, 8)
    .map((t) => `"${t}"*`)
    .join(" ");
}
function whereOf(db, f, { fts = true } = {}) {
  const where = [];
  const args = [];
  const add = (clause, ...vals) => {
    where.push(clause);
    args.push(...vals);
  };
  if (f.app) add("app = ?", f.app);
  if (f.customer) add("customer_central_id = ?", f.customer);
  if (f.actor) add("(actor_username = ? OR actor_raw = ?)", f.actor, f.actor);
  if (f.action) add("(action = ? OR action LIKE ? ESCAPE '\\')", f.action, `${escLike(f.action)}%`);
  if (f.from) add("ts >= ?", f.from);
  if (f.to) add("ts < ?", f.to);
  if (f.q) {
    const terms = ftsQuery(f.q);
    if (fts && terms && hasFts(db)) {
      add("id IN (SELECT rowid FROM audit_central_fts WHERE audit_central_fts MATCH ?)", terms);
    } else {
      const like = `%${escLike(f.q)}%`;
      const cols = ["detail", "entity_type", "entity_id", "action", "actor_raw"];
      add(`(${cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(" OR ")})`, ...cols.map(() => like));
    }
  }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", args };
}
function parseDetail(s) {
  if (s === null || s === undefined) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
function out(r) {
  return {
    id: r.id, ts: r.ts, app: r.app, actorUsername: r.actor_username, actorRaw: r.actor_raw, customerCentralId: r.customer_central_id,
    entityType: r.entity_type, entityId: r.entity_id, action: r.action, detail: parseDetail(r.detail), redacted: r.redacted_at !== null,
    sourceId: r.source_id, importedAt: r.imported_at, prevHash: r.prev_hash, hash: r.hash,
  };
}
function list(db, f, opts = {}) {
  const { sql, args } = whereOf(db, f, opts);
  let where = sql;
  const pageArgs = [...args];
  if (f.before) {
    where = `${sql ? `${sql} AND` : "WHERE"} (ts < ? OR (ts = ? AND id < ?))`;
    pageArgs.push(f.before.ts, f.before.ts, f.before.id);
  }
  const rows = db.prepare(`SELECT * FROM audit_central ${where} ORDER BY ts DESC, id DESC LIMIT ?`).all(...pageArgs, f.limit + 1);
  const page = rows.slice(0, f.limit);
  const last = page[page.length - 1];
  const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_central ${sql}`).get(...args).n;
  return { entries: page.map(out), next: rows.length > f.limit && last ? `${last.ts}:${last.id}` : null, total };
}

// --- CSV (gefiltert, höchstens 50 000 Zeilen, Kettenreihenfolge) --------------------------------
function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function exportCsv(db, f, { max = EXPORT_MAX } = {}) {
  const { sql, args } = whereOf(db, f);
  const rows = db.prepare(`SELECT * FROM audit_central ${sql} ORDER BY id ASC LIMIT ?`).all(...args, max + 1);
  const truncated = rows.length > max;
  const page = rows.slice(0, max);
  // Hinter den lesbaren Spalten stehen alle Felder, die in den Hash eingehen (roh) — damit lässt
  // sich die Kette auch außerhalb von settings nachrechnen (docs/betrieb/protokoll.md).
  const lines = [["id", "Zeitpunkt", "App", "Akteur", "Akteur (roh)", "Kunde", "Objektart", "Objekt", "Aktion", "Detail",
    "source_id", "ts", "imported_at", "detail_sha256", "prev_hash", "hash"].join(";")];
  for (const r of page) {
    lines.push([r.id, new Date(r.ts).toISOString(), r.app, r.actor_username, r.actor_raw, r.customer_central_id, r.entity_type, r.entity_id, r.action,
      r.detail === null ? "(geschwärzt)" : r.detail, r.source_id, r.ts, r.imported_at, r.detail_sha256, r.prev_hash, r.hash].map(csvCell).join(";"));
  }
  const head = chainHead(db);
  lines.push(["# Kettenende", head.lastId, head.hash].map(csvCell).join(";"));
  const anchor = latestAnchor(db);
  if (anchor) lines.push(["# Tagesanker", anchor.day, anchor.last_id, anchor.hash].map(csvCell).join(";"));
  if (truncated) lines.push(csvCell(`# Gekürzt auf ${max} Zeilen — Filter enger setzen.`));
  return { csv: `﻿${lines.join("\r\n")}\r\n`, rows: page.length, truncated };
}

module.exports = {
  ZERO_HASH, EXPORT_MAX, LIST_MAX,
  canonicalJson, coreOf, rowHash, hasFts, chainHead, append, verify, berlinDay, berlinStartOfDay,
  writeDailyAnchor, latestAnchor, retentionSettings, runRetention, redact, parseFilters, list, exportCsv,
  validateRedact, redactScopeFor, RETENTION_DEFAULT_DAYS, RETENTION_DELETE_DEFAULT,
};
