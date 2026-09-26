// Störung → Ticket (Tiefe-Runde, Paket alarm-ticket). Je Monitor schaltbar („Ticket anlegen bei
// Störung", monitors.create_ticket, Vorgabe aus). Der Scheduler ruft das bei einem echten
// Zustandswechsel auf — nie je Prüflauf, nie im Wartungsfenster (dort gibt es keinen Wechsel, siehe
// lib/scheduler.js) und nie für eine Folgestörung (die hängt am Ticket des Eltern-Monitors).
//
// Ziel ist der zentrale Alarm-Eingang von tickets (POST /api/internal/alerts, tickets/lib/alerts.js)
// mit eigenem Geheimnis TICKETS_ALERTS_SECRET. Ohne Geheimnis ist die Funktion aus (kein Fehler).
// tickets entscheidet über Dedupe, Sturmschutz und Priorität; hier wird nur gemeldet und die
// Antwort (Ticketnummer + Link) am Monitor vermerkt, damit Monitor und Alarmkarte sie zeigen.
//
// Zustellung mit Wiederholung: scheitert eine Meldung vorübergehend (Netz, Zeitüberschreitung,
// 5xx, 429), landet sie in `ticket_outbox` (Migration 12) und wird im Prüftakt mit wachsendem
// Abstand erneut versucht (30 s, 1, 2, 4 … min, höchstens 1 h; nach 20 Versuchen verworfen, im
// Änderungslog). Je externer ID steht höchstens EINE Meldung in der Outbox — eine neuere ersetzt
// die ältere (Dedupe), und solange eine wartet, reihen sich neue dahinter statt sie zu überholen.
"use strict";

const TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 20;
const BATCH = 20;

let fetchImpl = (...args) => globalThis.fetch(...args);
// Nur für Tests: Netzaufruf ersetzen.
function setFetch(fn) {
  fetchImpl = fn || ((...args) => globalThis.fetch(...args));
}

function config() {
  return {
    baseUrl: String(process.env.TICKETS_URL || "http://tickets:3000").replace(/\/+$/, ""),
    secret: process.env.TICKETS_ALERTS_SECRET || "",
  };
}

function enabled() {
  return !!config().secret;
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
    title: `Störung: ${monitor.name}`.slice(0, 200),
    text: shortText(detail),
    ref: `${monitor.name}${monitor.target ? ` (${monitor.target})` : ""}`.slice(0, 200),
    customerCentralId: customer ? customer.central_id || null : null,
    url: url || null,
    at,
  };
}

// Ein Zustellversuch. { ok, action, ticket } | { ok: false, retry, error }
async function deliver(body) {
  const { baseUrl, secret } = config();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${baseUrl}/api/internal/alerts`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Internal-Auth": secret, "X-Origin-App": "status" },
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

function enqueue(db, monitorId, externalId, msg, now, attempts, error) {
  db.prepare(
    `INSERT INTO ticket_outbox (external_id, monitor_id, state, detail, url, event_at, attempts, next_at, last_error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(external_id) DO UPDATE SET monitor_id = excluded.monitor_id, state = excluded.state, detail = excluded.detail,
       url = excluded.url, event_at = excluded.event_at, attempts = excluded.attempts, next_at = excluded.next_at, last_error = excluded.last_error`
  ).run(externalId, monitorId, msg.state, msg.detail == null ? null : String(msg.detail), msg.url || null, msg.at, attempts, now + (attempts ? backoffMs(attempts) : 0), error || null, now);
}

// monitor: Zeile aus `monitors`; state: "firing" | "resolved". Wirft nie — ein nicht erreichbares
// tickets darf den Prüflauf nicht aufhalten.
async function reportMonitor(db, monitor, state, { detail = null, now = Date.now(), url = null } = {}) {
  if (!enabled()) return { skipped: true };
  const externalId = externalIdOf(monitor);
  const msg = { state, detail, url, at: now };
  // Wartet schon eine Meldung zu diesem Monitor: dahinter einreihen (ersetzt sie), nicht überholen.
  if (db.prepare("SELECT 1 FROM ticket_outbox WHERE external_id = ?").get(externalId)) {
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

// Im Prüftakt: fällige Meldungen der Outbox erneut zustellen.
async function retryPending(db, now = Date.now()) {
  if (!enabled()) return 0;
  const due = db.prepare("SELECT * FROM ticket_outbox WHERE next_at <= ? ORDER BY created_at ASC LIMIT ?").all(now, BATCH);
  let sent = 0;
  for (const row of due) {
    const monitor = db.prepare("SELECT * FROM monitors WHERE id = ?").get(row.monitor_id);
    if (!monitor) {
      db.prepare("DELETE FROM ticket_outbox WHERE external_id = ?").run(row.external_id);
      continue;
    }
    const out = await deliver(payloadFor(db, monitor, { state: row.state, detail: row.detail, url: row.url, at: row.event_at }));
    // Nur die Zeile löschen/fortschreiben, die gesendet wurde — kam inzwischen eine neuere
    // Meldung (anderer next_at), bleibt sie stehen.
    if (out.ok) {
      db.prepare("DELETE FROM ticket_outbox WHERE external_id = ? AND next_at = ?").run(row.external_id, row.next_at);
      applySuccess(db, monitor.id, out, now);
      sent++;
    } else if (!out.retry || row.attempts + 1 >= MAX_ATTEMPTS) {
      db.prepare("DELETE FROM ticket_outbox WHERE external_id = ? AND next_at = ?").run(row.external_id, row.next_at);
      logEntry(db, monitor.id, now, false, `Ticket-Meldung verworfen nach ${row.attempts + 1} Versuch(en): ${out.error}`);
    } else {
      db.prepare("UPDATE ticket_outbox SET attempts = ?, next_at = ?, last_error = ? WHERE external_id = ? AND next_at = ?")
        .run(row.attempts + 1, now + backoffMs(row.attempts + 1), out.error, row.external_id, row.next_at);
    }
  }
  return sent;
}

module.exports = { reportMonitor, retryPending, enabled, setFetch, backoffMs, MAX_ATTEMPTS };
