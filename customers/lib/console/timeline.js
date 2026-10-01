// Timeline: die Ereignisse eines Kunden, gefiltert auf die Module, die der Nutzer sehen darf.
//
// Die Filterung passiert SERVERSEITIG als `WHERE app IN (…)`, nie im Browser
// (Sicherheitsbericht 3.7): sonst sähe ein Nutzer ohne `tool-tickets` über die Timeline
// Ticketbetreffe. Die Modulliste ist dieselbe, aus der auch `/api/console/nav` gebaut wird.
"use strict";

const { allowedSlugs } = require("./modules");
const { catalogEntry, PRODUCER_LABELS } = require("../../client/stack-events");

// Erzeuger ohne eigenes Console-Modul: ihre Ereignisse sieht, wer das genannte Modul sehen darf.
// Das Portal ist Teil der Kundenpflege (Kundenakte › Portal) — wer Kunden sieht, sieht Portal-Anmeldungen.
const VISIBLE_VIA = { portal: "customers" };
// Betriebs-Ereignisse (Rollen, nicht zugestellte Ereignisse) nur für admins.
const ADMIN_ONLY_TYPES = ["user.role_changed", "events.dead_letter"];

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
  const entry = catalogEntry(row.type);
  const subject = { type: row.subject_type, id: row.subject_id, label: row.subject_label, url: row.subject_url };
  if (row.subject_ref) subject.ref = row.subject_ref;
  return {
    id: row.id,
    eventId: row.event_id,
    type: row.type,
    // Anzeige aus dem Katalog (client/stack-events.js) — der Browser kennt keine zweite Liste.
    title: entry ? entry.title : row.type,
    severity: entry ? entry.severity : "info",
    appLabel: PRODUCER_LABELS[row.app] || row.app,
    ts: row.ts,
    app: row.app,
    customerId: row.customer_id,
    actor: { kind: row.actor_kind || "system", name: row.actor_name || null },
    subject,
    data,
  };
}

function timeline(db, { customer = null, limit: rawLimit, groups = [], app = null } = {}) {
  const visible = allowedSlugs(groups);
  for (const [producer, via] of Object.entries(VISIBLE_VIA)) if (visible.includes(via)) visible.push(producer);
  // Filter nach App: nur innerhalb dessen, was der Nutzer ohnehin sehen darf.
  const allowed = app ? visible.filter((s) => s === String(app)) : visible;
  if (!allowed.length) return { events: [] };
  const limit = normalizeLimit(rawLimit);
  const placeholders = allowed.map(() => "?").join(", ");
  const where = [`app IN (${placeholders})`];
  const params = [...allowed];
  if (!groups.includes("admins")) {
    where.push(`type NOT IN (${ADMIN_ONLY_TYPES.map(() => "?").join(", ")})`);
    params.push(...ADMIN_ONLY_TYPES);
  }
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
