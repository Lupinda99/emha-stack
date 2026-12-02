// Ereignisbasis `stack.event/1`, zentrale Seite: Annahme (`POST /api/internal/events`),
// Ablage in der Tabelle `events` und die Aufbewahrungsfrist.
//
// `events` ist die ANZEIGE-Ebene (Timeline, Attention Queue), NICHT die Beweis-Ebene. Das Audit
// bleibt, wo es ist: `customers.changes`, doku-Audit v2, die RMM-Audits. Wer diese Tabelle
// löscht, verliert eine Ansicht — kein Protokoll. (Das gehört so in die Modul-Doku, sonst räumt
// irgendwann jemand die falsche Tabelle ab.)
//
// Validierung ist eine ALLOWLIST und ein eigener, ablehnender Schritt vor dem Speichern: erlaubt
// sind die Felder des Schemas, `type` muss im festen Katalog stehen UND zur sendenden App gehören,
// Pflichtfelder laut Katalog, `data` bleibt unter 4 KB und drei Ebenen, freie Texte unter 500
// Zeichen, und Schlüssel, die auf password|secret|token|key|credential passen, werden abgewiesen.
// Die Prüfung liegt in `client/stack-events.js` — dieselbe Funktion, die schon der Erzeuger
// benutzt, damit es nicht zwei Wahrheiten gibt.
//
// Ausbau 2026-10-01 (Ereignis-Rückgrat):
//   - Abgewiesenes landet mit Grund in `event_rejects` (30 Tage) — sichtbar in settings.
//   - Ratenbegrenzung je Erzeuger: höchstens 600 Ereignisse je Minute. Darüber wird der GANZE
//     Batch mit 429 abgewiesen (die App wiederholt ihn mit Backoff, es geht nichts verloren) und
//     einmal je Minute ein Reject-Eintrag geschrieben.
//   - Neue Ereignisse bekommen ihre Zustellungen an Abonnenten (dispatch.js) in derselben
//     Transaktion.
//   - Der mitgeschickte Outbox-Zustand der App (`outbox`) landet in `event_producers`
//     (producers.js); eine dort angeforderte Wiederholung geht als `retryDead: true` zurück.
"use strict";

const { validateEvent, EVENT_TYPES, PRODUCERS, catalogEntry } = require("@emha/stack-core/stack-events");
const { createDeliveries, purgeDeliveries } = require("./dispatch");
const producers = require("./producers");

const MAX_BATCH = 100;
const RETENTION_DAYS = 180;
const REJECT_RETENTION_DAYS = 30;
const RATE_LIMIT_PER_MIN = 600;
const MAX_REJECT_ROWS_PER_BATCH = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

const insertSql = `INSERT OR IGNORE INTO events
  (event_id, type, ts, received_at, customer_id, actor_kind, actor_name,
   subject_type, subject_id, subject_label, subject_url, subject_ref, app, data_json)
  VALUES (@event_id, @type, @ts, @received_at, @customer_id, @actor_kind, @actor_name,
          @subject_type, @subject_id, @subject_label, @subject_url, @subject_ref, @app, @data_json)`;

function rowOf(event, app, receivedAt) {
  return {
    event_id: event.event_id,
    type: event.type,
    ts: event.ts,
    received_at: receivedAt,
    customer_id: event.customer_id,
    actor_kind: event.actor.kind,
    actor_name: event.actor.name,
    subject_type: event.subject.type,
    subject_id: event.subject.id,
    subject_label: event.subject.label,
    subject_url: event.subject.url,
    subject_ref: event.subject.ref || null,
    app,
    data_json: JSON.stringify(event.data || {}),
  };
}

// Feste Fenster je Minute und App. Im Prozess: ein Neustart setzt die Zähler zurück — eine
// Bremse, keine Abrechnung.
function createIngestLimiter({ limit = RATE_LIMIT_PER_MIN, windowMs = 60000 } = {}) {
  const windows = new Map();
  return {
    limit,
    // true = angenommen und gezählt; false = über der Grenze (nichts gezählt).
    take(app, n, now = Date.now()) {
      let w = windows.get(app);
      if (!w || now - w.start >= windowMs) {
        w = { start: now, count: 0, rejectLogged: false };
        windows.set(app, w);
      }
      if (w.count + n > limit) return false;
      w.count += n;
      return true;
    },
    // Ein Reject-Eintrag je Fenster und App reicht — sonst schriebe die Bremse selbst die Flut.
    shouldLogReject(app) {
      const w = windows.get(app);
      if (!w || w.rejectLogged) return false;
      w.rejectLogged = true;
      return true;
    },
  };
}

const defaultLimiter = createIngestLimiter();

function recordReject(db, { app, eventId = null, type = null, reason, count = 1, now = Date.now() }) {
  try {
    db.prepare("INSERT INTO event_rejects (app, event_id, type, reason, count, received_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(String(app || "?").slice(0, 32), eventId, type ? String(type).slice(0, 60) : null, String(reason).slice(0, 300), count, now);
  } catch { /* Tabelle noch nicht migriert — die Antwort an die App trägt den Grund trotzdem */ }
}

// Kennungen endgültig gelöschter Kunden unter den customer_id dieser Zeilen.
function purgedCustomerIds(db, rows) {
  const ids = [...new Set(rows.map((r) => r.customer_id).filter(Boolean))];
  if (!ids.length) return new Set();
  return new Set(
    db.prepare(`SELECT id FROM customers WHERE purged_at IS NOT NULL AND id IN (${ids.map(() => "?").join(",")})`).all(...ids).map((r) => r.id)
  );
}

function storeRows(db, rows, now) {
  const stmt = db.prepare(insertSql);
  const fresh = [];
  for (const row of rows) {
    if (stmt.run(row).changes) fresh.push({ event_id: row.event_id, type: row.type });
  }
  if (fresh.length) {
    try {
      createDeliveries(db, fresh, { now });
    } catch { /* ohne Migration 15 keine Abonnenten — die Ereignisse selbst bleiben */ }
  }
  return fresh.length;
}

// Einzelnes Ereignis aus dem Kundenstamm selbst. customers braucht keine Outbox: Erzeuger und
// Speicher sind dieselbe Datenbank, also schreibt es direkt — in der Transaktion des Aufrufers,
// wenn er eine offen hat. Ein ungültiges Ereignis darf die Fachänderung nie kippen, deshalb wird
// es protokolliert und verworfen statt geworfen.
function recordEvent(db, event, { app = "customers", log = console } = {}) {
  const v = validateEvent(event, { app });
  if (v.error) {
    if (log && typeof log.warn === "function") log.warn(`customers: Ereignis verworfen — ${v.error}`);
    return null;
  }
  try {
    const now = Date.now();
    storeRows(db, [rowOf(v.value, app, now)], now);
  } catch (err) {
    if (log && typeof log.error === "function") log.error("customers: Ereignis konnte nicht gespeichert werden:", err && err.message);
    return null;
  }
  return v.value.event_id;
}

// Annahme eines Batches von einer App. Liefert { error, status } nur bei einem formalen Fehler des
// RUMPFES (400: keine Liste, zu groß, unbekannte Herkunfts-App; 429: Ratenbegrenzung) — sonst
// { value: { accepted, ignored, rejected, errors, rejectedIds, retryDead } }.
//
// JE EREIGNIS, NICHT JE BATCH: ein einzelnes ungültiges Ereignis (etwa ein Typ, den der Katalog
// der App schon kennt und der des Kundenstamms noch nicht) darf die bis zu 99 gültigen daneben
// nicht mitreißen. Vorher antwortete die Route mit 400, der Client hielt das für „dieser Batch
// wird nie angenommen" und setzte ALLE Zeilen auf `dead_at` (Review 1, Befund 9).
//
// `ignored` sind Ereignisse, die es schon gab — `event_id` ist der Idempotenzschlüssel, doppelte
// Zustellung ist ein No-Op. `rejected` sind die abgewiesenen; `errors` nennt die ersten fünf
// Gründe, damit ein Versionsversatz im Protokoll der sendenden App sichtbar wird.
const MAX_REPORTED_ERRORS = 5;

function ingest(db, body, { app, now = Date.now(), limiter = defaultLimiter, log = console } = {}) {
  const slug = String(app || "").trim();
  // Nur Erzeuger des Katalogs. customers schreibt seine eigenen Ereignisse direkt (recordEvent).
  if (!slug || slug === "customers" || !PRODUCERS.includes(slug)) return { status: 400, error: "Unbekannte Herkunfts-App (X-Origin-App)" };
  const list = body && Array.isArray(body.events) ? body.events : null;
  if (!list) return { status: 400, error: "Feld events (Liste) erforderlich" };
  if (list.length > MAX_BATCH) return { status: 400, error: `Höchstens ${MAX_BATCH} Ereignisse je Anfrage` };
  if (list.length && !limiter.take(slug, list.length, now)) {
    if (limiter.shouldLogReject(slug)) {
      recordReject(db, { app: slug, reason: `Ratenbegrenzung: mehr als ${limiter.limit} Ereignisse je Minute`, count: list.length, now });
    }
    return { status: 429, error: `Zu viele Ereignisse (höchstens ${limiter.limit} je Minute)` };
  }

  const rows = [];
  const errors = [];
  const rejectedIds = [];
  let rejected = 0;
  let rejectRows = 0;
  for (let i = 0; i < list.length; i++) {
    const v = validateEvent(list[i], { app: slug });
    if (v.error) {
      rejected += 1;
      if (errors.length < MAX_REPORTED_ERRORS) errors.push(`Ereignis ${i + 1}: ${v.error}`);
      // Die event_id zurückmelden, damit die sendende App die Zeile als Dead-Letter behalten
      // kann statt sie zu löschen (Review 2, D6). Sie kommt aus fremder Eingabe, also nur
      // brauchbare Kennungen weiterreichen.
      const id = list[i] && typeof list[i].event_id === "string" ? list[i].event_id.trim() : "";
      const safeId = id && id.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(id) ? id : null;
      if (safeId) rejectedIds.push(safeId);
      if (rejectRows < MAX_REJECT_ROWS_PER_BATCH) {
        rejectRows++;
        const type = list[i] && typeof list[i].type === "string" && catalogEntry(list[i].type) ? list[i].type : null;
        recordReject(db, { app: slug, eventId: safeId, type, reason: v.error, now });
      }
      continue;
    }
    rows.push(rowOf(v.value, slug, now));
  }
  // Audit E2: Ereignisse eines endgültig gelöschten Kunden (Outbox-Reste, Sync-Verzug, „Erneut
  // zustellen") werden nicht wieder gespeichert. Als `ignored` gezählt, nicht als rejected — die
  // App soll sie löschen, nicht als Dead-Letter behalten.
  const purged = purgedCustomerIds(db, rows);
  const keep = purged.size ? rows.filter((r) => !purged.has(r.customer_id)) : rows;
  const written = keep.length ? db.transaction(() => storeRows(db, keep, now))() : 0;
  const value = { accepted: written, ignored: rows.length - written, rejected };
  if (errors.length) value.errors = errors;
  if (rejectedIds.length) value.rejectedIds = rejectedIds;

  const report = producers.validateReport(body && body.outbox);
  if (report) {
    try {
      const r = producers.recordReport(db, slug, report, { now });
      if (r.retryDead) value.retryDead = true;
      if (r.firstDead) {
        recordEvent(db, {
          type: "events.dead_letter",
          actor: { kind: "system", name: "customers" },
          subject: { type: "app", id: slug, label: slug },
          data: { app: slug, count: report.dead },
        }, { log });
      }
    } catch { /* ohne Migration 15 kein Zustand — die Ereignisse sind trotzdem gespeichert */ }
  }
  return { value };
}

// Aufbewahrung: Ereignisse 180 Tage, Abweisungen 30 Tage, zugestellte Zustellungen 30 Tage.
// Läuft im selben Timer wie die Papierkorb-Aufräumung.
function purgeOldEvents(db, { now = Date.now(), days = RETENTION_DAYS } = {}) {
  const cutoff = now - days * DAY_MS;
  const info = db.prepare("DELETE FROM events WHERE received_at < ?").run(cutoff);
  let rejects = 0;
  let deliveries = 0;
  try {
    rejects = db.prepare("DELETE FROM event_rejects WHERE received_at < ?").run(now - REJECT_RETENTION_DAYS * DAY_MS).changes;
    deliveries = purgeDeliveries(db, { now }).purged;
  } catch { /* Tabellen aus Migration 15 fehlen noch */ }
  return { purged: info.changes, rejects, deliveries };
}

function recentRejects(db, { limit = 20, now = Date.now() } = {}) {
  try {
    const rows = db.prepare("SELECT * FROM event_rejects ORDER BY id DESC LIMIT ?").all(Math.min(Math.max(Number(limit) || 20, 1), 100));
    const last24h = db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM event_rejects WHERE received_at >= ?").get(now - DAY_MS).n;
    return {
      last24h,
      items: rows.map((r) => ({ app: r.app, eventId: r.event_id, type: r.type, reason: r.reason, count: r.count, at: r.received_at })),
    };
  } catch {
    return { last24h: 0, items: [] };
  }
}

module.exports = {
  ingest, recordEvent, purgeOldEvents, recentRejects, recordReject, createIngestLimiter,
  MAX_BATCH, RETENTION_DAYS, REJECT_RETENTION_DAYS, RATE_LIMIT_PER_MIN, EVENT_TYPES,
};
