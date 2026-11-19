// Ereignisse aus know (Ereignis-Rückgrat, 2026-10-01): knowledge.created, knowledge.updated und
// knowledge.review_due an den Kundenstamm (Timeline, Webhooks in tickets).
//
// Outbox in Postgres (lib/stack-events.js pgOutbox, Tabelle `event_outbox`, angelegt in
// schema.sql wie alles in know — idempotent bei jedem Start). Geschrieben wird NACH dem Speichern
// über den Pool: ein Ereignis darf eine Speicherung nie kippen, und ein Ereignis ist Anzeige, kein
// Beleg. In `data` nur Titel (gekürzt), Kategorie und Sichtbarkeit — nie Inhalt oder Lösungsschritte.
//
// „Prüfung fällig" ist kein Klick, sondern ein Zeitpunkt: runReviewDue() (Wartungslauf) meldet je
// Eintrag und Fälligkeit EINMAL (Merkzettel `entry_review_notices`, Schlüssel = Fälligkeitstag).
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

const crypto = require("crypto");

let lib = null;
try {
  lib = require("@emha/stack-core/stack-events");
} catch {
  lib = null;
}

const state = { emitter: null, pool: null, base: "" };

function start(pool, { baseUrl = process.env.CUSTOMERS_URL || "http://customers:3000", publicBase = "", log = console } = {}) {
  state.pool = pool;
  state.base = String(publicBase || "").replace(/\/+$/, "");
  if (!lib || !serviceAuth.canCall("customers")) {
    if (log && typeof log.warn === "function") log.warn("know: Ereignisse aus (Dienst-Schlüssel oder lib/stack-events.js fehlt).");
    return null;
  }
  state.emitter = lib.createEventEmitter({ app: "know", baseUrl, adapter: lib.pgOutbox(pool), log });
  Promise.resolve(state.emitter.start()).catch((err) => log.warn("know: Ereignis-Outbox konnte nicht starten:", err.message));
  return state.emitter;
}

function useForTests({ emitter = null, pool = null, base = "" } = {}) {
  state.emitter = emitter;
  state.pool = pool;
  state.base = base;
}

function entryUrl(id) {
  return `${state.base}/?entry=${encodeURIComponent(id)}`;
}

function actorOf(name) {
  const n = String(name || "").trim();
  if (!n || n === "unbekannt") return { kind: "system", name: "know" };
  return { kind: "user", name: n.slice(0, 150) };
}

// type: knowledge.created | knowledge.updated. entry: Zeile aus `entries` (id, title, category,
// visibility, customer_central_id). Wirft nie, liefert die event_id oder null.
function entryChanged(type, entry, actor) {
  try {
    if (!state.emitter || !entry || entry.id == null) return null;
    const title = String(entry.title || "").trim() || `Eintrag ${entry.id}`;
    return state.emitter.emit({
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type,
      ts: new Date().toISOString(),
      // Nur Einträge eines Kunden gehören in dessen Zeitleiste; „intern"/„alle" haben keinen Kunden.
      customer_id: entry.visibility === "kunde" && entry.customer_central_id ? String(entry.customer_central_id) : null,
      actor: actorOf(actor),
      subject: { type: "entry", id: String(entry.id), label: title.slice(0, 300), url: entryUrl(entry.id), ref: `emha:know:entry:${entry.id}` },
      data: {
        entry: title.slice(0, 200),
        ...(entry.category ? { category: String(entry.category).slice(0, 80) } : {}),
        ...(entry.visibility ? { visibility: String(entry.visibility).slice(0, 20) } : {}),
      },
    });
  } catch (err) {
    console.warn(`know: Ereignis ${type} nicht abgelegt:`, err.message);
    return null;
  }
}

// Wartungslauf: neu fällig gewordene Prüfungen melden. `dueSql` ist dieselbe Fälligkeitsregel wie
// /api/entries-review-due (Prüfintervall je Kategorie) und wird vom Aufrufer gereicht.
async function runReviewDue(pool, { defaultMonths = 12, limit = 200 } = {}) {
  if (!state.emitter) return { emitted: 0 };
  const db = pool || state.pool;
  try {
    const { rows } = await db.query(
      `SELECT e.id, e.title, e.category, e.visibility, e.customer_central_id,
              COALESCE(e.last_verified_at, e.created_at) + (COALESCE(ri.months, ${Number(defaultMonths) || 12}) || ' months')::interval AS due_since
         FROM entries e LEFT JOIN review_intervals ri ON ri.category = e.category
        WHERE COALESCE(e.last_verified_at, e.created_at) + (COALESCE(ri.months, ${Number(defaultMonths) || 12}) || ' months')::interval <= now()
          AND NOT EXISTS (
            SELECT 1 FROM entry_review_notices n
             WHERE n.entry_id = e.id
               AND n.due_key = to_char(COALESCE(e.last_verified_at, e.created_at) + (COALESCE(ri.months, ${Number(defaultMonths) || 12}) || ' months')::interval, 'YYYY-MM-DD'))
        ORDER BY due_since ASC LIMIT $1`, [limit]);
    let emitted = 0;
    for (const r of rows) {
      const dueKey = new Date(r.due_since).toISOString().slice(0, 10);
      const ins = await db.query(
        "INSERT INTO entry_review_notices (entry_id, due_key) VALUES ($1, $2) ON CONFLICT DO NOTHING", [r.id, dueKey]);
      if (!ins.rowCount) continue;
      const title = String(r.title || "").trim() || `Eintrag ${r.id}`;
      const id = state.emitter.emit({
        schema: "stack.event/1",
        event_id: crypto.randomUUID(),
        type: "knowledge.review_due",
        ts: new Date().toISOString(),
        customer_id: r.visibility === "kunde" && r.customer_central_id ? String(r.customer_central_id) : null,
        actor: { kind: "system", name: "know" },
        subject: { type: "entry", id: String(r.id), label: title.slice(0, 300), url: entryUrl(r.id), ref: `emha:know:entry:${r.id}` },
        data: { entry: title.slice(0, 200), dueSince: dueKey, ...(r.category ? { category: String(r.category).slice(0, 80) } : {}) },
      });
      if (id) emitted++;
    }
    return { emitted };
  } catch (err) {
    console.warn("know: Prüfung-fällig-Ereignisse nicht abgelegt:", err.message);
    return { emitted: 0 };
  }
}

function outboxHandlers() {
  return lib ? lib.outboxHandlers({ app: "know", getEmitter: () => state.emitter }) : null;
}

module.exports = { start, useForTests, entryChanged, runReviewDue, outboxHandlers };
