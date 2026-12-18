// Timeline: die Ereignisse eines Kunden, gefiltert auf die Module, die der Nutzer sehen darf.
//
// Die Filterung passiert SERVERSEITIG als `WHERE app IN (…)`, nie im Browser
// (Sicherheitsbericht 3.7): sonst sähe ein Nutzer ohne `tool-tickets` über die Timeline
// Ticketbetreffe. Die Modulliste ist dieselbe, aus der auch `/api/console/nav` gebaut wird.
"use strict";

const { allowedSlugs } = require("./modules");
const { catalogEntry, PRODUCER_LABELS, EVENT_CATALOG } = require("@emha/stack-core/stack-events");

// Erzeuger ohne eigenes Console-Modul: ihre Ereignisse sieht, wer das genannte Modul sehen darf.
// Das Portal ist Teil der Kundenpflege (Kundenakte › Portal) — wer Kunden sieht, sieht Portal-Anmeldungen.
const VISIBLE_VIA = { portal: "customers" };
// Betriebs-Ereignisse (Rollen, nicht zugestellte Ereignisse) nur für admins.
const ADMIN_ONLY_TYPES = ["user.role_changed", "events.dead_letter"];
// Typen mit eigenem Recht im Katalog (credential.viewed → doku.secrets, secret.viewed →
// pass.alle-sehen, Geräte/Alarme → rmm.view …) zeigt die Timeline nur mit diesem Recht — dieselbe
// Regel wie bei den Webhooks (tickets/lib/webhooks.js). Ausnahme: Erzeuger aus VISIBLE_VIA, deren
// Sichtbarkeit oben ausdrücklich geregelt ist. Admins sehen alles.
const PERM_TYPES = EVENT_CATALOG.filter((e) => e.perm && !VISIBLE_VIA[e.producer]).map((e) => ({ type: e.type, perm: e.perm }));

// `perms`: Rechte des Nutzers (Set). Fehlt die Auskunft, gilt die leere Menge (fail-closed).
function hiddenTypes(groups, perms) {
  if (groups.includes("admins")) return [];
  const have = perms instanceof Set ? perms : new Set();
  return [...new Set([...ADMIN_ONLY_TYPES, ...PERM_TYPES.filter((t) => !have.has(t.perm)).map((t) => t.type)])];
}

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function normalizeLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.floor(n));
}

// Ältere Ereignisse „Zugangsdaten eingesehen“ tragen den Spaltennamen als Betreff („domaenen_admin_passwort“); doku schreibt
// seit der Design-Welle 4 Worte. Übersetzt wird bei der Anzeige, die gespeicherten Zeilen bleiben unverändert.
const FIELD_WORDS = {
  passwort: "Passwort",
  bemerkung: "Bemerkung",
  bemerkung_user_passwort: "Bemerkung (Benutzer/Passwort)",
  domaenen_admin_passwort: "Domänen-Admin-Passwort",
};
function subjectLabel(row) {
  const label = row.subject_label;
  if (row.type === "credential.viewed" && Object.prototype.hasOwnProperty.call(FIELD_WORDS, label)) return FIELD_WORDS[label];
  return label;
}

function eventOut(row) {
  let data = {};
  try {
    data = JSON.parse(row.data_json || "{}");
  } catch {
    data = {};
  }
  const entry = catalogEntry(row.type);
  const subject = { type: row.subject_type, id: row.subject_id, label: subjectLabel(row), url: row.subject_url };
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

// Bedingung für die Ereignisse, die der Nutzer sehen darf (Module, Typen mit eigenem Recht, Kunde).
function visibleWhere(slugs, { customer, hidden, scope = null }) {
  const where = [`app IN (${slugs.map(() => "?").join(", ")})`];
  // Kundenkreis (Rechte je Kunde): Ereignisse ohne Kunde und fremder Kunden bleiben Beschränkten verborgen.
  if (scope) where.push(scope.sql("customer_id"));
  const params = [...slugs];
  if (hidden.length) {
    where.push(`type NOT IN (${hidden.map(() => "?").join(", ")})`);
    params.push(...hidden);
  }
  if (customer) {
    where.push("customer_id = ?");
    params.push(String(customer));
  }
  return { sql: where.join(" AND "), params };
}

// `apps` (nur mit Kunde): ALLE Apps mit sichtbaren Ereignissen dieses Kunden — für den App-Filter der
// Kundenakte, unabhängig vom gewählten Filter und davon, was gerade unter den neuesten Einträgen steht.
// `scope`: req.scope; ohne Angabe ungefiltert (Tests).
function timeline(db, { customer = null, limit: rawLimit, groups = [], app = null, perms = null, scope = null } = {}) {
  const visible = allowedSlugs(groups);
  for (const [producer, via] of Object.entries(VISIBLE_VIA)) if (visible.includes(via)) visible.push(producer);
  // Filter nach App: nur innerhalb dessen, was der Nutzer ohnehin sehen darf.
  const allowed = app ? visible.filter((s) => s === String(app)) : visible;
  if (!visible.length) return customer ? { events: [], apps: [] } : { events: [] };
  const limit = normalizeLimit(rawLimit);
  const hidden = hiddenTypes(groups, perms);
  let rows = [];
  let apps;
  try {
    if (allowed.length) {
      const w = visibleWhere(allowed, { customer, hidden, scope });
      rows = db.prepare(`SELECT * FROM events WHERE ${w.sql} ORDER BY id DESC LIMIT ?`).all(...w.params, limit);
    }
    if (customer) {
      const w = visibleWhere(visible, { customer, hidden, scope });
      apps = db.prepare(`SELECT DISTINCT app FROM events WHERE ${w.sql}`).all(...w.params)
        .map((r) => ({ app: r.app, label: PRODUCER_LABELS[r.app] || r.app }));
    }
  } catch {
    return customer ? { events: [], apps: [] } : { events: [] }; // Tabelle noch nicht migriert
  }
  return customer ? { events: rows.map(eventOut), apps } : { events: rows.map(eventOut) };
}

module.exports = { timeline, eventOut, normalizeLimit, hiddenTypes, MAX_LIMIT, DEFAULT_LIMIT };
