// Outbox-Zustand der Erzeuger (Ereignis-Rückgrat, 2026-10-01).
//
// Jede App meldet bei jedem Versand an POST /api/internal/events (auch als Herzschlag ohne
// Ereignisse) den Zustand ihrer Outbox: offen, tot, letzter Fehler. Hier liegt der letzte Stand je
// App in `event_producers` — die Grundlage für
//   - die Karte „Ereignisse" in settings (GET /api/internal/events/overview),
//   - den Attention-Eintrag „Ereignisse nicht zugestellt: n" (attention.js, nur für admins),
//   - das Ereignis `events.dead_letter` beim ERSTEN toten Eintrag (danach erst wieder, wenn die
//     App zwischendurch bei null war),
//   - „Erneut zustellen" für Apps, die customers nicht direkt anrufen kann (pass, portal): die
//     Anforderung wartet in `retry_requested_at` und reist mit der nächsten Antwort an die App.
//
// Die Meldung ist Selbstauskunft der App und damit Anzeige — nie Grundlage einer Entscheidung.
"use strict";

const MAX_COUNT = 10_000_000;
// Ein Bericht, der älter ist als das, zeigt die Karte als „veraltet" (App meldet sich nicht).
const STALE_MS = 15 * 60 * 1000;

function count(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(MAX_COUNT, Math.floor(n));
}

// Ablehnend: ein kaputter Bericht wird ignoriert, er darf die Ereignisse daneben nie kippen.
function validateReport(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const pending = count(raw.pending);
  const dead = count(raw.dead);
  if (pending === null || dead === null) return null;
  const lastDeadAt = raw.lastDeadAt == null ? null : count(raw.lastDeadAt);
  const lastError = raw.lastError == null ? null : String(raw.lastError).replace(/\s+/g, " ").trim().slice(0, 300) || null;
  return { pending, dead, lastError, lastDeadAt };
}

// Liefert { retryDead, firstDead } — retryDead: eine angeforderte Wiederholung geht mit dieser
// Antwort an die App (und ist damit erledigt); firstDead: der Bestand an Toten ist gerade von 0
// auf > 0 gesprungen.
function recordReport(db, app, report, { now = Date.now() } = {}) {
  const prev = db.prepare("SELECT * FROM event_producers WHERE app = ?").get(app) || null;
  const firstDead = report.dead > 0 && (!prev || prev.dead === 0);
  const deadSince = report.dead > 0 ? (prev && prev.dead > 0 && prev.dead_since ? prev.dead_since : now) : null;
  const retryDead = !!(prev && prev.retry_requested_at);
  db.prepare(
    `INSERT INTO event_producers (app, pending, dead, last_error, last_dead_at, reported_at, retry_requested_at, dead_since)
     VALUES (@app, @pending, @dead, @last_error, @last_dead_at, @now, NULL, @dead_since)
     ON CONFLICT(app) DO UPDATE SET pending = excluded.pending, dead = excluded.dead, last_error = excluded.last_error,
       last_dead_at = excluded.last_dead_at, reported_at = excluded.reported_at, retry_requested_at = NULL,
       dead_since = excluded.dead_since`
  ).run({ app, pending: report.pending, dead: report.dead, last_error: report.lastError, last_dead_at: report.lastDeadAt, now, dead_since: deadSince });
  return { retryDead, firstDead };
}

function requestRetry(db, app, { now = Date.now() } = {}) {
  const info = db.prepare("UPDATE event_producers SET retry_requested_at = ? WHERE app = ?").run(now, app);
  return info.changes > 0;
}

function rowOut(row, now) {
  return {
    app: row.app,
    pending: row.pending,
    dead: row.dead,
    lastError: row.last_error || null,
    lastDeadAt: row.last_dead_at || null,
    reportedAt: row.reported_at,
    stale: now - row.reported_at > STALE_MS,
    retryRequestedAt: row.retry_requested_at || null,
    deadSince: row.dead_since || null,
  };
}

function listProducers(db, { now = Date.now() } = {}) {
  try {
    return db.prepare("SELECT * FROM event_producers ORDER BY app").all().map((r) => rowOut(r, now));
  } catch {
    return []; // Tabelle noch nicht migriert
  }
}

module.exports = { validateReport, recordReport, requestRetry, listProducers, STALE_MS };
