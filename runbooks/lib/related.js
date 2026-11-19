// „Verknüpft" (Paket objektref, 2026-10-01): Durchläufe zu einer Objektreferenz für
// GET /api/internal/related (Fan-out des Kundenstamms).
//
//   Kunde (emha:customers:customer:<central_id>) → laufende Durchläufe (Zahl), dahinter die zuletzt erledigten
//   Gerät (emha:doku:device:g<id>|r<id>)         → Durchläufe mit diesem Gerät (runs.device_key) — nur mit
//                                                  Kunde: ein Geräteschlüssel ist je Kunde gezählt
//
// runbooks kennt kein Leserecht innerhalb der App (Policy „return True"); der Aufrufer muss aber
// genannt sein, sonst antwortet server.js leer.
"use strict";

const { plural } = require("@emha/stack-core/object-ref");

const OPEN = new Set(["offen", "in_arbeit"]);
const STATE_WORDS = { offen: "offen", in_arbeit: "in Arbeit", erledigt: "erledigt", abgebrochen: "abgebrochen" };
const MAX_ITEMS = 5;
const RECENT_DONE = 3;

function iso(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function runItem(r, { baseUrl, centralId, now }) {
  const open = OPEN.has(r.status);
  const overdue = open && r.due_at && r.due_at < now;
  return {
    ref: `emha:runbooks:run:${r.id}`,
    title: r.title,
    url: `${baseUrl}/#/runs/${r.id}${centralId ? `?customer=${encodeURIComponent(centralId)}` : ""}`,
    state: overdue ? "überfällig" : STATE_WORDS[r.status] || r.status,
    tone: overdue ? "warn" : r.status === "erledigt" ? "ok" : r.status === "abgebrochen" ? null : "info",
    when: iso(open ? r.due_at || r.created_at : r.completed_at || r.created_at),
  };
}

function runsGroup(rows, o) {
  const open = rows.filter((r) => OPEN.has(r.status)).sort((a, b) => (a.due_at || Infinity) - (b.due_at || Infinity));
  const done = rows.filter((r) => !OPEN.has(r.status)).sort((a, b) => (b.completed_at || b.created_at) - (a.completed_at || a.created_at)).slice(0, RECENT_DONE);
  if (!open.length && !done.length) return null;
  const items = [...open, ...done].slice(0, MAX_ITEMS).map((r) => runItem(r, o));
  const summary = open.length
    ? plural(open.length, "laufender Durchlauf", "laufende Durchläufe")
    : plural(done.length, "erledigter Durchlauf", "erledigte Durchläufe");
  return {
    key: "runs", title: "Durchläufe", count: open.length, summary, items,
    moreUrl: o.centralId ? `${o.baseUrl}/#/runs?customer=${encodeURIComponent(o.centralId)}` : null,
  };
}

function relatedGroups(db, query, { baseUrl, now = Date.now() } = {}) {
  const ref = query.ref;
  let centralId = null;
  let rows = [];
  if (ref.app === "customers" && ref.type === "customer") {
    centralId = ref.id;
    rows = db
      .prepare("SELECT r.id, r.title, r.status, r.due_at, r.created_at, r.completed_at FROM runs r JOIN customers c ON c.id = r.customer_id WHERE c.central_id = ? AND c.active = 1")
      .all(centralId);
  } else if (ref.app === "doku" && ref.type === "device") {
    if (!query.customer) return [];
    centralId = query.customer;
    rows = db
      .prepare("SELECT r.id, r.title, r.status, r.due_at, r.created_at, r.completed_at FROM runs r JOIN customers c ON c.id = r.customer_id WHERE c.central_id = ? AND c.active = 1 AND r.device_key = ?")
      .all(centralId, ref.id);
  } else {
    return [];
  }
  const g = runsGroup(rows, { baseUrl, centralId, now });
  return g ? [g] : [];
}

module.exports = { relatedGroups, runsGroup, STATE_WORDS };
