// RMM-Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket; Audit A2 R1). doku meldet an den zentralen
// Alarm-Eingang von tickets (POST /api/internal/alerts, tickets/lib/alerts.js, eigenes Geheimnis
// TICKETS_ALERTS_SECRET). tickets entscheidet über Dedupe, Sturmschutz und Priorität; hier wird
// gemeldet und die Antwort (Ticketnummer + Link) am Alarm vermerkt (rmm_alerts.ticket_label/-url).
//
// Drei Wege:
//   1. Knopf „Ticket anlegen" am Alarm (POST /api/rmm/alerts/:id/ticket, Recht rmm.alerts.ack).
//   2. Auto-Regel je Check (rmm_checks.create_ticket, Vorgabe aus): der Check-Lauf
//      (rmm-monitor.js) sammelt geöffnete und aufgelöste Alarme und meldet sie NACH dem COMMIT.
//      Ein Alarm öffnet sich im Wartungsmodus gar nicht erst — damit entsteht dort auch kein Ticket.
//   3. Hilfe-Anfrage aus dem Tray (agent-extras.js), wenn das Feature Flag
//      „Hilfe-Anfrage als Ticket" (help_request_ticket) für Kunde/Standort/Gerät an ist.
// Eine Erholung wird nur gemeldet, wenn am Alarm schon ein Ticket hängt (egal auf welchem Weg).
//
// Dedupe-Schlüssel: je Check×Gerät (`check:<id>:device:<id>`) — ein wieder aufgehender Alarm
// desselben Checks landet im offenen Ticket; Hilfe-Anfragen je Gerät, sonst je Alarm.
"use strict";

const TIMEOUT_MS = 5000;

let fetchImpl = (...args) => globalThis.fetch(...args);
function setFetch(fn) {
  fetchImpl = fn || ((...args) => globalThis.fetch(...args));
}

function config() {
  const domain = process.env.DOMAIN || "localhost";
  return {
    baseUrl: String(process.env.TICKETS_URL || "http://tickets:3000").replace(/\/+$/, ""),
    secret: process.env.TICKETS_ALERTS_SECRET || "",
    publicBase: String(process.env.PUBLIC_BASE_URL || `https://doku.${domain}`).replace(/\/+$/, ""),
  };
}

function enabled() {
  return !!config().secret;
}

const SEVERITIES = new Set(["critical", "error", "warning", "info"]);

function externalIdOf(alert) {
  if (alert.check_id && alert.general_device_id) return `check:${alert.check_id}:device:${alert.general_device_id}`;
  if (!alert.check_id && alert.general_device_id && /^Hilfe angefordert/.test(alert.title || "")) return `help:device:${alert.general_device_id}`;
  return `alert:${alert.id}`;
}

function alertUrl(alert, publicBase) {
  return alert.general_device_id
    ? `${publicBase}/#/kunden/${alert.customer_id}/geraete/${alert.general_device_id}`
    : `${publicBase}/#/rmm`;
}

// Nutzlast für tickets aus einer rmm_alerts-Zeile (mit customer_central_id aus dem JOIN). Rein.
function payloadFor(alert, state, { publicBase, now = Date.now() } = {}) {
  const device = alert.device_name || "";
  const body = {
    source: "doku-rmm",
    externalId: externalIdOf(alert),
    state,
    severity: SEVERITIES.has(alert.severity) ? alert.severity : "warning",
    title: `${alert.title}${device ? ` — ${device}` : ""}`.slice(0, 200),
    text: String(alert.detail || "").slice(0, 4000),
    ref: device ? device.slice(0, 200) : null,
    customerCentralId: alert.customer_central_id || null,
    url: alertUrl(alert, publicBase),
    at: now,
  };
  if (alert.general_device_id && alert.customer_central_id && device) {
    body.deviceRef = { deviceId: String(alert.general_device_id), key: `g${alert.general_device_id}`, name: device.slice(0, 200), source: "general" };
  }
  return body;
}

async function loadAlert(db, alertId) {
  const { rows } = await db.query(
    `SELECT al.*, c.central_id AS customer_central_id, c.deleted_at AS customer_deleted_at, ck.create_ticket AS check_create_ticket
       FROM rmm_alerts al JOIN customers c ON c.id = al.customer_id
       LEFT JOIN rmm_checks ck ON ck.id = al.check_id
      WHERE al.id = $1`, [alertId]);
  return rows[0] || null;
}

// Meldet einen Alarm. Wirft nie; Ergebnis { ok, action, ticket } oder { ok: false, error }.
async function report(db, alert, state, { now = Date.now() } = {}) {
  const { baseUrl, secret, publicBase } = config();
  if (!secret) return { ok: false, error: "Die Ticket-Anbindung ist nicht eingerichtet (TICKETS_ALERTS_SECRET fehlt)." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${baseUrl}/api/internal/alerts`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Internal-Auth": secret, "X-Origin-App": "doku" },
      body: JSON.stringify(payloadFor(alert, state, { publicBase, now })),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) return { ok: false, error: (data && data.error) || `tickets antwortet mit HTTP ${res.status}` };
    const ticket = data.ticket || null;
    if (ticket && ticket.label) {
      await db.query(`UPDATE rmm_alerts SET ticket_label = $2, ticket_url = $3 WHERE id = $1`, [alert.id, ticket.label, ticket.url || ""]);
    }
    return { ok: true, action: data.action, ticket };
  } catch (err) {
    return { ok: false, error: err && err.name === "AbortError" ? "tickets antwortet nicht (Zeitüberschreitung)" : (err && err.message) || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

// Nach dem COMMIT des Check-Laufs: events = [{ alertId, state: "firing" | "resolved" }].
// firing nur, wenn der Check die Auto-Regel trägt; resolved nur, wenn am Alarm ein Ticket hängt.
async function flush(db, events, { logAudit, now = Date.now() } = {}) {
  if (!events.length || !enabled()) return 0;
  let sent = 0;
  for (const ev of events) {
    try {
      const alert = await loadAlert(db, ev.alertId);
      if (!alert || alert.customer_deleted_at) continue;
      if (ev.state === "firing" && !alert.check_create_ticket) continue;
      if (ev.state === "resolved" && !alert.ticket_url) continue;
      const out = await report(db, alert, ev.state, { now });
      if (out.ok) sent++;
      if (logAudit && (out.action === "created" || out.action === "grouped" || !out.ok)) {
        await logAudit(db, {
          customerId: alert.customer_id, entityType: "rmm_alerts", entityName: alert.device_name, action: out.ok ? "alert-ticket" : "alert-ticket-failed",
          deviceId: alert.general_device_id || undefined, actor: "system",
          detail: out.ok ? `${alert.title}: ${out.ticket ? out.ticket.label : "Ticket"} (${out.action === "grouped" ? "Sammelticket" : "automatisch"})` : `${alert.title}: ${out.error}`,
        });
      }
    } catch (err) {
      console.error(`Alarm-Ticket für Alarm ${ev.alertId} fehlgeschlagen:`, err.message);
    }
  }
  return sent;
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  // Knopf „Ticket anlegen" am Alarm. Hängt schon ein Ticket dran, führt tickets den Alarm dort fort
  // (Dedupe) — ein Doppelklick erzeugt kein zweites Ticket.
  app.post("/api/rmm/alerts/:id/ticket", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const id = intId(req.params.id);
    const alert = id ? await loadAlert(pool, id) : null;
    if (!alert || alert.customer_deleted_at) return res.status(404).json({ error: "Alarm nicht gefunden." });
    if (alert.status === "resolved") return res.status(409).json({ error: "Der Alarm ist schon aufgelöst." });
    if (!enabled()) return res.status(409).json({ error: "Die Ticket-Anbindung ist nicht eingerichtet (TICKETS_ALERTS_SECRET fehlt)." });
    const out = await report(pool, alert, "firing");
    if (!out.ok) return res.status(502).json({ error: out.error });
    await logAudit(pool, { customerId: alert.customer_id, entityType: "rmm_alerts", entityName: alert.device_name, action: "alert-ticket",
      deviceId: alert.general_device_id || undefined, detail: `${alert.title}: ${out.ticket ? out.ticket.label : "Ticket"}`, actor: currentUser(req) });
    res.json({ action: out.action, ticket: out.ticket });
  });

  // Auto-Regel je Check (Vorgabe aus). Eigene Route statt eines Felds im Check-PATCH: das Umschalten
  // braucht nur das Recht, Checks zu bearbeiten, und berührt Parameter/Behebung nicht.
  app.put("/api/rmm/checks/:id/ticket-rule", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const id = intId(req.params.id);
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled muss ein Wahrheitswert sein." });
    const { rows } = id
      ? await pool.query(`UPDATE rmm_checks SET create_ticket = $2 WHERE id = $1 RETURNING id, name, customer_id, create_ticket`, [id, req.body.enabled])
      : { rows: [] };
    if (!rows.length) return res.status(404).json({ error: "Check nicht gefunden." });
    await logAudit(pool, { customerId: rows[0].customer_id || undefined, entityType: "rmm_checks", entityName: rows[0].name, action: "ticket-rule",
      detail: req.body.enabled ? "Bei Alarm Ticket anlegen: an" : "Bei Alarm Ticket anlegen: aus", actor: currentUser(req) });
    res.json({ id: rows[0].id, create_ticket: rows[0].create_ticket, intake: enabled() });
  });
}

module.exports = { register, report, flush, payloadFor, externalIdOf, enabled, setFetch, loadAlert };
