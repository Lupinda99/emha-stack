// Ereignisbasis `stack.event/1`, zentrale Seite: Annahme (`POST /api/internal/events`),
// Ablage in der Tabelle `events` und die Aufbewahrungsfrist.
//
// `events` ist die ANZEIGE-Ebene (Timeline, Attention Queue), NICHT die Beweis-Ebene. Das Audit
// bleibt, wo es ist: `customers.changes`, doku-Audit v2, die RMM-Audits. Wer diese Tabelle
// löscht, verliert eine Ansicht — kein Protokoll. (Das gehört so in die Modul-Doku, sonst räumt
// irgendwann jemand die falsche Tabelle ab.)
//
// Validierung ist eine ALLOWLIST und ein eigener, ablehnender Schritt vor dem Speichern: erlaubt
// sind die Felder des Schemas, `type` muss im festen Katalog stehen, `data` bleibt unter 4 KB und
// drei Ebenen, und Schlüssel, die auf password|secret|token|key|credential passen, führen zu 400.
// Die Prüfung liegt in `client/stack-events.js` — dieselbe Funktion, die schon der Erzeuger
// benutzt, damit es nicht zwei Wahrheiten gibt.
"use strict";

const { validateEvent, EVENT_TYPES } = require("../../client/stack-events");
const { bySlug } = require("./modules");

const MAX_BATCH = 100;
const RETENTION_DAYS = 180;

const insertSql = `INSERT OR IGNORE INTO events
  (event_id, type, ts, received_at, customer_id, actor_kind, actor_name,
   subject_type, subject_id, subject_label, subject_url, app, data_json)
  VALUES (@event_id, @type, @ts, @received_at, @customer_id, @actor_kind, @actor_name,
          @subject_type, @subject_id, @subject_label, @subject_url, @app, @data_json)`;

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
    app,
    data_json: JSON.stringify(event.data || {}),
  };
}

// Einzelnes Ereignis aus dem Kundenstamm selbst. customers braucht keine Outbox: Erzeuger und
// Speicher sind dieselbe Datenbank, also schreibt es direkt — in der Transaktion des Aufrufers,
// wenn er eine offen hat. Ein ungültiges Ereignis darf die Fachänderung nie kippen, deshalb wird
// es protokolliert und verworfen statt geworfen.
function recordEvent(db, event, { app = "customers", log = console } = {}) {
  const v = validateEvent(event);
  if (v.error) {
    if (log && typeof log.warn === "function") log.warn(`customers: Ereignis verworfen — ${v.error}`);
    return null;
  }
  try {
    db.prepare(insertSql).run(rowOf(v.value, app, Date.now()));
  } catch (err) {
    if (log && typeof log.error === "function") log.error("customers: Ereignis konnte nicht gespeichert werden:", err && err.message);
    return null;
  }
  return v.value.event_id;
}

// Annahme eines Batches von einer App. Liefert { error } nur bei einem formalen Fehler des
// RUMPFES (400: keine Liste, zu groß, unbekannte Herkunfts-App) — sonst
// { value: { accepted, ignored, rejected, errors } }.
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

function ingest(db, body, { app } = {}) {
  const slug = String(app || "").trim();
  if (!slug || !bySlug(slug)) return { error: "Unbekannte Herkunfts-App (X-Origin-App)" };
  const list = body && Array.isArray(body.events) ? body.events : null;
  if (!list) return { error: "Feld events (Liste) erforderlich" };
  if (list.length === 0) return { value: { accepted: 0, ignored: 0, rejected: 0 } };
  if (list.length > MAX_BATCH) return { error: `Höchstens ${MAX_BATCH} Ereignisse je Anfrage` };

  const rows = [];
  const errors = [];
  const rejectedIds = [];
  let rejected = 0;
  for (let i = 0; i < list.length; i++) {
    const v = validateEvent(list[i]);
    if (v.error) {
      rejected += 1;
      if (errors.length < MAX_REPORTED_ERRORS) errors.push(`Ereignis ${i + 1}: ${v.error}`);
      // Die event_id zurückmelden, damit die sendende App die Zeile als Dead-Letter behalten
      // kann statt sie zu löschen (Review 2, D6). Sie kommt aus fremder Eingabe, also nur
      // brauchbare Kennungen weiterreichen.
      const id = list[i] && typeof list[i].event_id === "string" ? list[i].event_id.trim() : "";
      if (id && id.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(id)) rejectedIds.push(id);
      continue;
    }
    rows.push(rowOf(v.value, slug, Date.now()));
  }
  const stmt = db.prepare(insertSql);
  const written = rows.length
    ? db.transaction(() => {
        let n = 0;
        for (const row of rows) n += stmt.run(row).changes;
        return n;
      })()
    : 0;
  const value = { accepted: written, ignored: rows.length - written, rejected };
  if (errors.length) value.errors = errors;
  if (rejectedIds.length) value.rejectedIds = rejectedIds;
  return { value };
}

// Aufbewahrung: 180 Tage. Läuft im selben Timer wie die Papierkorb-Aufräumung.
function purgeOldEvents(db, { now = Date.now(), days = RETENTION_DAYS } = {}) {
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  const info = db.prepare("DELETE FROM events WHERE received_at < ?").run(cutoff);
  return { purged: info.changes };
}

module.exports = { ingest, recordEvent, purgeOldEvents, MAX_BATCH, RETENTION_DAYS, EVENT_TYPES };
