// Störung → Ticket (Tiefe-Runde, Paket alarm-ticket). Je Monitor schaltbar („Ticket anlegen bei
// Störung", monitors.create_ticket, Vorgabe aus). Der Scheduler ruft das bei einem echten
// Zustandswechsel auf — nie je Prüflauf, nie im Wartungsfenster (dort gibt es keinen Wechsel, siehe
// lib/scheduler.js) und nie für eine Folgestörung (die hängt am Ticket des Eltern-Monitors).
//
// Ziel ist der zentrale Alarm-Eingang von tickets (POST /api/internal/alerts, tickets/lib/alerts.js)
// mit eigenem Geheimnis TICKETS_ALERTS_SECRET. Ohne Geheimnis ist die Funktion aus (kein Fehler).
// tickets entscheidet über Dedupe, Sturmschutz und Priorität; hier wird nur gemeldet und die
// Antwort (Ticketnummer + Link) am Monitor vermerkt, damit Monitor und Alarmkarte sie zeigen.
"use strict";

const TIMEOUT_MS = 5000;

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

function shortText(detail) {
  const text = detail == null ? "" : String(detail).trim();
  return text.length > 1000 ? `${text.slice(0, 997)}…` : text;
}

// monitor: Zeile aus `monitors`; state: "firing" | "resolved". Wirft nie — ein nicht erreichbares
// tickets darf den Prüflauf nicht aufhalten; der Fehler steht im Änderungslog (alert_log, Art
// "ticket_auto") und damit im Reiter „Alarme".
async function reportMonitor(db, monitor, state, { detail = null, now = Date.now(), url = null } = {}) {
  const { baseUrl, secret } = config();
  if (!secret) return { skipped: true };
  const customer = monitor.customer_id == null ? null : db.prepare("SELECT central_id FROM customers WHERE id = ?").get(monitor.customer_id);
  const body = {
    source: "status",
    externalId: `monitor:${monitor.id}`,
    state,
    severity: "critical",
    title: `Störung: ${monitor.name}`.slice(0, 200),
    text: shortText(detail),
    ref: `${monitor.name}${monitor.target ? ` (${monitor.target})` : ""}`.slice(0, 200),
    customerCentralId: customer ? customer.central_id || null : null,
    url,
    at: now,
  };
  const log = db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, 'ticket_auto', ?, ?, ?)");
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
      log.run(monitor.id, now, 0, `Ticket-Meldung fehlgeschlagen (HTTP ${res.status})`);
      return { ok: false, status: res.status };
    }
    const ticket = data.ticket || null;
    if (ticket && ticket.label) {
      db.prepare("UPDATE monitors SET ticket_ref = ?, ticket_url = ? WHERE id = ?").run(ticket.label, ticket.url || null, monitor.id);
    }
    const what = { created: "Ticket angelegt", refired: "erneut ausgelöst", duplicate: "schon gemeldet", grouped: "ins Sammelticket", resolved: "Erholung vermerkt", "resolved-ticket": "Erholung vermerkt, Ticket gelöst", ignored: "kein offenes Ticket" }[data.action] || data.action;
    log.run(monitor.id, now, 1, `${what}${ticket && ticket.label ? `: ${ticket.label}` : ""}`);
    return { ok: true, action: data.action, ticket };
  } catch (err) {
    log.run(monitor.id, now, 0, `Ticket-Meldung fehlgeschlagen: ${err && err.name === "AbortError" ? "Zeitüberschreitung" : (err && err.message) || err}`);
    return { ok: false, error: err };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { reportMonitor, enabled, setFetch };
