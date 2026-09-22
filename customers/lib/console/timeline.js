// Timeline: die Ereignisse eines Kunden, gefiltert auf die Module, die der Nutzer sehen darf.
//
// Die Filterung passiert SERVERSEITIG als `WHERE app IN (…)`, nie im Browser
// (Sicherheitsbericht 3.7): sonst sähe ein Nutzer ohne `tool-tickets` über die Timeline
// Ticketbetreffe. Die Modulliste ist dieselbe, aus der auch `/api/console/nav` gebaut wird.
"use strict";

const { allowedSlugs } = require("./modules");

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function normalizeLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.floor(n));
}

function eventOut(row) {
  let data = {};
  try {
    data = JSON.parse(row.data_json || "{}");
  } catch {
    data = {};
  }
  return {
    id: row.id,
    eventId: row.event_id,
    type: row.type,
    ts: row.ts,
    app: row.app,
    customerId: row.customer_id,
    actor: { kind: row.actor_kind || "system", name: row.actor_name || null },
    subject: { type: row.subject_type, id: row.subject_id, label: row.subject_label, url: row.subject_url },
    data,
  };
}

function timeline(db, { customer = null, limit: rawLimit, groups = [] } = {}) {
  const allowed = allowedSlugs(groups);
  if (!allowed.length) return { events: [] };
  const limit = normalizeLimit(rawLimit);
  const placeholders = allowed.map(() => "?").join(", ");
  const where = [`app IN (${placeholders})`];
  const params = [...allowed];
  if (customer) {
    where.push("customer_id = ?");
    params.push(String(customer));
  }
  let rows;
  try {
    rows = db.prepare(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...params, limit);
  } catch {
    return { events: [] }; // Tabelle noch nicht migriert
  }
  return { events: rows.map(eventOut) };
}

module.exports = { timeline, eventOut, normalizeLimit, MAX_LIMIT, DEFAULT_LIMIT };
