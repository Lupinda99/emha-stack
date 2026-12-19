// Störung → Ticket (Tiefe-Runde, Paket alarm-ticket). Der Scheduler ruft das bei einem echten
// Zustandswechsel auf — nie je Prüflauf, nie im Wartungsfenster (dort gibt es keinen Wechsel, siehe
// lib/scheduler.js) und nie für eine Folgestörung (die hängt am Ticket des Eltern-Monitors).
//
// Ob gemeldet wird, entscheidet seit Paket P7 auto-vorgaenge die Dreistufe je Monitor
// (monitors.ticket_mode, Migration 15) — wantsTicket() unten:
//   always → immer, never → nie, inherit (Kundenvorgabe) → Kundenschalter „Automatische Vorgänge"
//   des Monitor-Kunden (customers, lib/customer-automation.js: Cache 60 s, Ausfall → letzter Wert,
//   sonst an). Monitor ohne Kunde: nur „always". Eine Erholung geht auch dann raus, wenn am Monitor
//   schon ein Ticket vermerkt ist (ticket_ref) — sonst bliebe es nach einem Umschalten ohne Notiz.
//
// Ziel ist der zentrale Alarm-Eingang von tickets (POST /api/internal/alerts, tickets/lib/alerts.js)
// per Dienst-Token. Ohne Dienst-Schlüssel ist die Funktion aus (kein Fehler).
// tickets entscheidet über Dedupe, Sturmschutz und Priorität; hier wird nur gemeldet und die
// Antwort (Ticketnummer + Link) am Monitor vermerkt, damit Monitor und Alarmkarte sie zeigen.
//
// Zustellung mit Wiederholung: scheitert eine Meldung vorübergehend (Netz, Zeitüberschreitung,
// 5xx, 429), landet sie in der Warteschlange `ticket_outbox_queue` (Migration 13, löst die
// Ein-Zeilen-Outbox `ticket_outbox` aus Migration 12 ab) und wird im Prüftakt mit wachsendem
// Abstand erneut versucht (30 s, 1, 2, 4 … min, höchstens 1 h; nach 20 Versuchen verworfen, im
// Änderungslog). Re-Audit R3 S-R1: je externer ID bleibt die REIHENFOLGE erhalten — ein späteres
// `resolved` ersetzt ein wartendes `firing` nicht mehr (sonst hinterließ ein kurzer Ausfall, während
// tickets nicht erreichbar war, gar kein Ticket), sondern reiht sich dahinter. Nur eine Meldung mit
// GLEICHEM Zustand wie die letzte wartende ersetzt diese (Dedupe). Zugestellt wird je externer ID
// immer nur die älteste Meldung; neue Meldungen überholen wartende nie.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
const { monitorDisplayName } = require("./display-name");
const { serviceFetch } = serviceAuth;

const TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 20;
const BATCH = 20;
// Obergrenze wartender Meldungen je externer ID (ein flatternder Monitor bei langem tickets-Ausfall).
// Darüber fällt das älteste Paar NACH der ersten Meldung weg — die erste Störung und die jüngste
// Meldung bleiben, die Abfolge firing/resolved bleibt gültig.
const MAX_QUEUED_PER_ID = 20;

const { createCustomerAutomation, decide, normalizeTicketMode } = require("@emha/stack-core/customer-automation");

let fetchImpl = (...args) => globalThis.fetch(...args);
// Nur für Tests: Netzaufruf ersetzen.
function setFetch(fn) {
  fetchImpl = fn || ((...args) => globalThis.fetch(...args));
}

// Kundenschalter (P7). Erst beim ersten Bedarf angelegt; Tests ersetzen ihn über setAutomation().
let automation = null;
function getAutomation() {
  if (!automation) automation = createCustomerAutomation({ app: "status" });
  return automation;
}
function setAutomation(a) {
  automation = a || null;
}

function centralIdOf(db, monitor) {
  if (monitor.customer_id == null) return null;
  const row = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(monitor.customer_id);
  return row && row.central_id ? row.central_id : null;
}

// Kundenschalter „Automatische Vorgänge" eines Monitor-Kunden: true/false, null ohne zentralen Kunden.
async function customerAutoTickets(db, monitor) {
  const central = centralIdOf(db, monitor);
  if (!central) return null;
  const sw = await getAutomation().get(central);
  return sw.autoTickets !== false;
}

// Entsteht für diese Meldung ein Ticket bzw. geht sie an tickets? Wirft nie.
async function wantsTicket(db, monitor, state) {
  try {
    const mode = normalizeTicketMode(monitor.ticket_mode) || "inherit";
    if (state !== "firing" && monitor.ticket_ref) return true;
    if (mode !== "inherit") return decide(mode, null);
    return decide(mode, await customerAutoTickets(db, monitor));
  } catch (err) {
    console.error("Ticket-Regel des Monitors nicht auswertbar:", err.message);
    return false;
  }
}

function config() {
  return {
    baseUrl: String(process.env.TICKETS_URL || "http://tickets:3000").replace(/\/+$/, ""),
  };
}

function enabled() {
  return serviceAuth.canCall("tickets");
}

function backoffMs(attempts) {
  return Math.min(30000 * 2 ** Math.max(0, attempts - 1), 60 * 60 * 1000);
}

function shortText(detail) {
  const text = detail == null ? "" : String(detail).trim();
  return text.length > 1000 ? `${text.slice(0, 997)}…` : text;
}

function externalIdOf(monitor) {
  return `monitor:${monitor.id}`;
}

function payloadFor(db, monitor, { state, detail, url, at }) {
  const customer = monitor.customer_id == null ? null : db.prepare("SELECT central_id FROM customers WHERE id = ?").get(monitor.customer_id);
  return {
    source: "status",
    externalId: externalIdOf(monitor),
    state,
    severity: "critical",
    title: `Störung: ${monitorDisplayName(monitor.kind, monitor.name)}`.slice(0, 200),
    text: shortText(detail),
    ref: `${monitorDisplayName(monitor.kind, monitor.name)}${monitor.target ? ` (${monitor.target})` : ""}`.slice(0, 200),
    customerCentralId: customer ? customer.central_id || null : null,
    url: url || null,
    at,
  };
}

// Ein Zustellversuch. { ok, action, ticket } | { ok: false, retry, error }
async function deliver(body) {
  const { baseUrl } = config();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await serviceFetch("tickets", `${baseUrl}/api/internal/alerts`, {
      fetch: fetchImpl,
      iss: "status",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      return { ok: false, retry: res.status >= 500 || res.status === 429 || res.status === 404, error: `HTTP ${res.status}${data && data.error ? `: ${data.error}` : ""}` };
    }
    return { ok: true, action: data.action, ticket: data.ticket || null };
  } catch (err) {
    return { ok: false, retry: true, error: err && err.name === "AbortError" ? "Zeitüberschreitung" : (err && err.message) || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

const ACTION_WORDS = { created: "Ticket angelegt", refired: "erneut ausgelöst", duplicate: "schon gemeldet", escalated: "Schwere erhöht", grouped: "ins Sammelticket", resolved: "Erholung vermerkt", "resolved-ticket": "Erholung vermerkt, Ticket gelöst", ignored: "kein offenes Ticket" };

function logEntry(db, monitorId, now, success, detail) {
  db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, 'ticket_auto', ?, ?, ?)").run(monitorId, now, success ? 1 : 0, detail);
}

function applySuccess(db, monitorId, out, now) {
  const ticket = out.ticket;
  if (ticket && ticket.label) {
    db.prepare("UPDATE monitors SET ticket_ref = ?, ticket_url = ? WHERE id = ?").run(ticket.label, ticket.url || null, monitorId);
  }
  logEntry(db, monitorId, now, true, `${ACTION_WORDS[out.action] || out.action}${ticket && ticket.label ? `: ${ticket.label}` : ""}`);
}

function queued(db, externalId) {
  return db.prepare("SELECT * FROM ticket_outbox_queue WHERE external_id = ? ORDER BY id ASC").all(externalId);
}

// Hinten anhängen; gleicher Zustand wie die letzte wartende Meldung ersetzt deren Inhalt (Versuchs-
// zahl und Takt bleiben).
function enqueue(db, monitorId, externalId, msg, now, attempts, error) {
  const rows = queued(db, externalId);
  const last = rows[rows.length - 1];
  const detail = msg.detail == null ? null : String(msg.detail);
  if (last && last.state === msg.state) {
    db.prepare("UPDATE ticket_outbox_queue SET detail = ?, url = ?, event_at = ? WHERE id = ?").run(detail, msg.url || null, msg.at, last.id);
    return;
  }
  db.prepare(
    `INSERT INTO ticket_outbox_queue (external_id, monitor_id, state, detail, url, event_at, attempts, next_at, last_error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(externalId, monitorId, msg.state, detail, msg.url || null, msg.at, attempts, now + (attempts ? backoffMs(attempts) : 0), error || null, now);
  const all = queued(db, externalId);
  if (all.length > MAX_QUEUED_PER_ID) {
    db.prepare("DELETE FROM ticket_outbox_queue WHERE id IN (?, ?)").run(all[1].id, all[2].id);
  }
}

// monitor: Zeile aus `monitors`; state: "firing" | "resolved". Wirft nie — ein nicht erreichbares
// tickets darf den Prüflauf nicht aufhalten. Die Ticket-Regel des Monitors (wantsTicket) gilt für
// jeden Aufrufer: Zustandswechsel, nachgeholte Folgestörung, Umschalten auf einem gestörten Monitor.
async function reportMonitor(db, monitor, state, { detail = null, now = Date.now(), url = null } = {}) {
  if (!enabled()) return { skipped: true };
  const externalId = externalIdOf(monitor);
  const msg = { state, detail, url, at: now };
  const waiting = !!db.prepare("SELECT 1 FROM ticket_outbox_queue WHERE external_id = ?").get(externalId);
  // Wartet schon eine Meldung (etwa die Störung, während tickets weg war), gehört die Folgemeldung
  // dahinter — unabhängig davon, ob die Regel inzwischen anders entscheiden würde.
  if (!waiting && !(await wantsTicket(db, monitor, state))) return { skipped: true, reason: "regel" };
  // Wartet schon eine Meldung zu diesem Monitor: dahinter einreihen, nicht überholen.
  if (waiting) {
    enqueue(db, monitor.id, externalId, msg, now, 0, "wartet hinter einer älteren Meldung");
    return { ok: false, queued: true };
  }
  const out = await deliver(payloadFor(db, monitor, msg));
  if (out.ok) {
    applySuccess(db, monitor.id, out, now);
    return out;
  }
  if (out.retry) {
    enqueue(db, monitor.id, externalId, msg, now, 1, out.error);
    logEntry(db, monitor.id, now, false, `Ticket-Meldung fehlgeschlagen, wird wiederholt: ${out.error}`);
    return { ...out, queued: true };
  }
  logEntry(db, monitor.id, now, false, `Ticket-Meldung abgelehnt: ${out.error}`);
  return out;
}

// Im Prüftakt: fällige Meldungen der Warteschlange erneut zustellen — je externer ID nur die
// älteste, in Reihenfolge. Ist sie zugestellt, folgt die nächste derselben ID noch im selben Lauf.
async function retryPending(db, now = Date.now()) {
  if (!enabled()) return 0;
  const heads = db
    .prepare(
      `SELECT q.* FROM ticket_outbox_queue q
        WHERE q.id = (SELECT MIN(id) FROM ticket_outbox_queue WHERE external_id = q.external_id) AND q.next_at <= ?
        ORDER BY q.id ASC LIMIT ?`
    )
    .all(now, BATCH);
  let sent = 0;
  for (let row of heads) {
    // Eine ID abarbeiten, bis ihre Warteschlange leer ist oder eine Zustellung scheitert.
    while (row) {
      const monitor = db.prepare("SELECT * FROM monitors WHERE id = ?").get(row.monitor_id);
      if (!monitor) {
        db.prepare("DELETE FROM ticket_outbox_queue WHERE external_id = ?").run(row.external_id);
        break;
      }
      const out = await deliver(payloadFor(db, monitor, { state: row.state, detail: row.detail, url: row.url, at: row.event_at }));
      if (out.ok) {
        db.prepare("DELETE FROM ticket_outbox_queue WHERE id = ?").run(row.id);
        applySuccess(db, monitor.id, out, now);
        sent++;
      } else if (!out.retry || row.attempts + 1 >= MAX_ATTEMPTS) {
        db.prepare("DELETE FROM ticket_outbox_queue WHERE id = ?").run(row.id);
        logEntry(db, monitor.id, now, false, `Ticket-Meldung verworfen nach ${row.attempts + 1} Versuch(en): ${out.error}`);
      } else {
        db.prepare("UPDATE ticket_outbox_queue SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?")
          .run(row.attempts + 1, now + backoffMs(row.attempts + 1), out.error, row.id);
        break;
      }
      row = db.prepare("SELECT * FROM ticket_outbox_queue WHERE external_id = ? ORDER BY id ASC LIMIT 1").get(row.external_id);
    }
  }
  return sent;
}

module.exports = {
  reportMonitor, payloadFor, retryPending, enabled, setFetch, setAutomation, getAutomation, wantsTicket, customerAutoTickets,
  backoffMs, MAX_ATTEMPTS, MAX_QUEUED_PER_ID,
};
