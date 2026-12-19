// „Verknüpft" (Paket objektref, 2026-10-01): was tickets zu einer Objektreferenz weiß, für
// GET /api/internal/related (Fan-out des Kundenstamms, customers/lib/console/related.js).
//
//   Kunde (emha:customers:customer:<central_id>) → offene und zuletzt gelöste Tickets, aktive Verträge
//   Gerät (emha:doku:device:g<id>|r<id>)         → Tickets mit genau diesem Gerät (device_ref_json.key)
//   Ticket (emha:tickets:ticket:<id>)            → Kunde, Gerät, Projekt als Bezüge; Angebote
//   Wissenseintrag (emha:know:entry:<id>)        → Tickets mit diesem Eintrag (tickets.know_entry_id —
//                                                  dieselbe Abfrage wie /api/internal/tickets/by-know-entry,
//                                                  hier direkt beantwortet statt über know zurück nach tickets)
//
// Reine Funktion über die Datenbank. Die Rechte entscheidet der Aufrufer (server.js): `visible(id)`
// filtert Tickets wie die Ticketliste, `canQuotes`/`canProjects` stehen für „Angebote/Projekte
// ansehen". Ein unsichtbares Ticket liefert gar nichts — auch nicht seinen Kunden.
"use strict";

const { deepLinkFor, plural } = require("@emha/stack-core/object-ref");
const { STATUS_WORDS, absUrl } = require("./console");
const QUOTES = require("./quotes");
const PROJECTS = require("./projects");

const CLOSED = new Set(["geloest", "geschlossen"]);
const RECENT_CLOSED_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ITEMS = 5;

function iso(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function closedAt(r) {
  return r.resolved_at || r.closed_at || r.updated_at || 0;
}

function ticketItem(r, { baseUrl, centralId }) {
  return {
    ref: `emha:tickets:ticket:${r.id}`,
    title: `T-${r.number} ${r.title}`,
    url: absUrl(baseUrl, `/#/tickets/${r.id}`, centralId),
    state: STATUS_WORDS[r.status] || r.status,
    tone: CLOSED.has(r.status) ? "ok" : "info",
    when: iso(r.updated_at),
  };
}

// Offene zuerst (zuletzt geändert oben), dahinter die in den letzten 30 Tagen gelösten. Die Zahl
// zählt nur die offenen — „2 offene Tickets" ist die Aussage des Chips.
function ticketsGroup(rows, { baseUrl, centralId, now, moreUrl = null, countAll = false }) {
  const open = rows.filter((r) => !CLOSED.has(r.status)).sort((a, b) => b.updated_at - a.updated_at);
  const closed = rows
    .filter((r) => CLOSED.has(r.status) && (countAll || now - closedAt(r) <= RECENT_CLOSED_MS))
    .sort((a, b) => closedAt(b) - closedAt(a));
  if (!open.length && !closed.length) return null;
  const items = [...open, ...closed].slice(0, MAX_ITEMS).map((r) => ticketItem(r, { baseUrl, centralId }));
  if (countAll) {
    const n = open.length + closed.length;
    return { key: "tickets", title: "Tickets", count: n, summary: plural(n, "Ticket", "Tickets"), items, moreUrl };
  }
  const summary = open.length
    ? plural(open.length, "offenes Ticket", "offene Tickets")
    : plural(closed.length, "kürzlich gelöstes Ticket", "kürzlich gelöste Tickets");
  return { key: "tickets", title: "Tickets", count: open.length, summary, items, moreUrl };
}

function parseDeviceRef(json) {
  if (!json) return null;
  try {
    const d = JSON.parse(json);
    if (!d || typeof d !== "object") return null;
    const key = d.key ? String(d.key) : d.deviceId ? `g${d.deviceId}` : "";
    return /^[gr][1-9][0-9]*$/.test(key) ? { key, name: String(d.name || key) } : null;
  } catch {
    return null;
  }
}

const TICKET_COLS = "t.id, t.number, t.title, t.status, t.updated_at, t.resolved_at, t.closed_at";

function forCustomer(db, ref, o) {
  const c = db.prepare("SELECT id, central_id FROM customers WHERE central_id = ? AND active = 1").get(ref.id);
  if (!c) return [];
  const rows = db.prepare(`SELECT ${TICKET_COLS} FROM tickets t WHERE t.deleted_at IS NULL AND t.customer_id = ?`).all(c.id).filter((r) => !o.visible || o.visible(r.id));
  const groups = [];
  const t = ticketsGroup(rows, { ...o, centralId: c.central_id, moreUrl: absUrl(o.baseUrl, "/#/tickets", c.central_id) });
  if (t) groups.push(t);
  const contracts = db.prepare("SELECT id, name FROM contracts WHERE customer_id = ? AND active = 1 ORDER BY name").all(c.id);
  if (contracts.length) {
    const url = absUrl(o.baseUrl, "/#/contracts", c.central_id);
    groups.push({
      key: "contracts", title: "Verträge", count: contracts.length,
      summary: plural(contracts.length, "Vertrag", "Verträge"),
      items: contracts.slice(0, MAX_ITEMS).map((k) => ({ ref: `emha:tickets:contract:${k.id}`, title: k.name, url, state: "aktiv", tone: "ok" })),
      moreUrl: url,
    });
  }
  return groups;
}

function forDevice(db, ref, o) {
  let customerFilter = "";
  const args = [ref.id];
  if (o.customer) {
    const c = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(o.customer);
    if (!c) return [];
    customerFilter = " AND t.customer_id = ?";
    args.push(c.id);
  }
  // Dieselbe Rückwärtsregel wie /api/internal/devices/tickets: ohne key gilt g<deviceId>.
  const rows = db
    .prepare(
      `SELECT ${TICKET_COLS}, c.central_id FROM tickets t JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL AND COALESCE(NULLIF(json_extract(t.device_ref_json, '$.key'), ''), 'g' || json_extract(t.device_ref_json, '$.deviceId')) = ?
          AND c.active = 1${customerFilter}`
    )
    .all(...args)
    .filter((r) => !o.visible || o.visible(r.id));
  const centralId = o.customer || (rows[0] && rows[0].central_id) || null;
  const t = ticketsGroup(rows, { ...o, centralId });
  return t ? [t] : [];
}

function forTicket(db, ref, o) {
  const row = db
    .prepare(
      `SELECT t.id, t.number, t.device_ref_json, t.project_id, c.central_id, c.name AS customer_name, c.active
         FROM tickets t JOIN customers c ON c.id = t.customer_id WHERE t.deleted_at IS NULL AND t.id = ?`
    )
    .get(Number(ref.id));
  if (!row || !row.active || (o.visible && !o.visible(row.id))) return [];
  const centralId = row.central_id || null;
  const link = (r) => deepLinkFor(r, { domain: o.domain, customer: centralId });
  const ctx = [];
  const words = [];
  if (centralId) {
    const cref = `emha:customers:customer:${centralId}`;
    ctx.push({ ref: cref, title: row.customer_name, url: link(cref) });
    words.push("Kunde");
  }
  const device = parseDeviceRef(row.device_ref_json);
  if (device) {
    const dref = `emha:doku:device:${device.key}`;
    ctx.push({ ref: dref, title: device.name, url: link(dref) });
    words.push("Gerät");
  }
  if (row.project_id && o.canProjects) {
    const p = db.prepare("SELECT id, name, status FROM projects WHERE id = ?").get(row.project_id);
    if (p) {
      const pref = `emha:tickets:project:${p.id}`;
      ctx.push({ ref: pref, title: p.name, url: link(pref), state: PROJECTS.STATUS_WORDS[p.status] || p.status });
      words.push("Projekt");
    }
  }
  const groups = [];
  if (ctx.length) groups.push({ key: "context", title: "Bezüge", count: ctx.length, summary: words.join(" · "), items: ctx });
  if (o.canQuotes) {
    const quotes = db.prepare("SELECT id, number, status, updated_at FROM quotes WHERE ticket_id = ? OR order_ticket_id = ? ORDER BY updated_at DESC").all(row.id, row.id);
    if (quotes.length) {
      groups.push({
        key: "quotes", title: "Angebote", count: quotes.length,
        summary: plural(quotes.length, "Angebot", "Angebote"),
        items: quotes.slice(0, MAX_ITEMS).map((q) => {
          const qref = `emha:tickets:quote:${q.id}`;
          return { ref: qref, title: `Angebot ${q.number}`, url: link(qref), state: QUOTES.STATUS_WORDS[q.status] || q.status, when: iso(q.updated_at) };
        }),
      });
    }
  }
  return groups;
}

function forKnowEntry(db, ref, o) {
  const rows = db
    .prepare(`SELECT ${TICKET_COLS}, c.central_id FROM tickets t JOIN customers c ON c.id = t.customer_id WHERE t.deleted_at IS NULL AND t.know_entry_id = ? AND c.active = 1`)
    .all(Number(ref.id))
    .filter((r) => !o.visible || o.visible(r.id));
  const t = ticketsGroup(rows, { ...o, centralId: o.customer, countAll: true });
  return t ? [t] : [];
}

// `query` aus object-ref.parseRelatedQuery. Optionen: baseUrl, domain, customer (aus query),
// visible(id) | null, canQuotes, canProjects, now.
function relatedGroups(db, query, opts = {}) {
  const o = { now: Date.now(), ...opts, customer: query.customer || null };
  const ref = query.ref;
  switch (`${ref.app}:${ref.type}`) {
    case "customers:customer": return forCustomer(db, ref, o);
    case "doku:device": return forDevice(db, ref, o);
    case "tickets:ticket": return forTicket(db, ref, o);
    case "know:entry": return forKnowEntry(db, ref, o);
    default: return [];
  }
}

module.exports = { relatedGroups, ticketsGroup, parseDeviceRef, RECENT_CLOSED_MS };
