// RMM-Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket; Audit A2 R1). doku meldet an den zentralen
// Alarm-Eingang von tickets (POST /api/internal/alerts, tickets/lib/alerts.js, eigenes Geheimnis
// TICKETS_ALERTS_SECRET). tickets entscheidet über Dedupe, Sturmschutz und Priorität; hier wird
// gemeldet und die Antwort (Ticketnummer + Link) am Alarm vermerkt (rmm_alerts.ticket_label/-url).
//
// Drei Wege:
//   1. Knopf „Ticket anlegen" am Alarm (POST /api/rmm/alerts/:id/ticket, Recht rmm.alerts.ack).
//   2. Auto-Regel: der Check-Lauf (rmm-monitor.js), die Backup- und Virenschutz-Überwachung
//      sammeln geöffnete und aufgelöste Alarme und melden sie NACH der Freigabe der Check-Sperre,
//      höchstens 4 parallel. Ein Alarm öffnet sich im Wartungsmodus gar nicht erst — damit
//      entsteht dort auch kein Ticket. Seit Paket P7 auto-vorgaenge entscheidet eine Dreistufe
//      (modeFor): je Check rmm_checks.ticket_mode (Migration 061) — „inherit" (Kundenvorgabe,
//      Vorgabe), „always", „never"; Backup/Virenschutz bringen ihre Stufe aus der Richtlinie mit
//      (backupTicket/avTicket an → Kundenvorgabe, aus → nie), der Standort-Sammelalarm die
//      stärkste seiner angehaltenen Checks. „Kundenvorgabe" heißt: der Kundenschalter „Automatische
//      Vorgänge aus Störungen und Alarmen" in der Kundenakte (customers, lib/customer-automation.js,
//      Cache 60 s, Ausfall → letzter bekannter Wert, sonst an; Kunde ohne zentrale Kennung → an).
//   3. Hilfe-Anfrage aus dem Tray (agent-extras.js), wenn das Feature Flag
//      „Hilfe-Anfrage als Ticket" (help_request_ticket) für Kunde/Standort/Gerät an ist; ebenso der
//      Vorfall mit „Ticket anlegen" (incident-routes.js) — beides ausdrückliche Entscheidungen,
//      der Kundenschalter gilt dort nicht.
// Eine Erholung wird nur gemeldet, wenn am Alarm schon ein Ticket hängt (egal auf welchem Weg).
//
// Zustellung mit Wiederholung: vorübergehende Fehler (Netz, Zeitüberschreitung, 5xx, 429) landen
// in rmm_ticket_outbox (Migration 039) und werden im Check-Takt mit wachsendem Abstand erneut
// versucht (30 s … 1 h, nach 20 Versuchen verworfen, im Audit). Je externer ID höchstens EINE
// Meldung; eine neuere ersetzt die wartende und überholt sie nie.
//
// Dedupe-Schlüssel: je Check×Gerät (`check:<id>:device:<id>`) — ein wieder aufgehender Alarm
// desselben Checks landet im offenen Ticket; Hilfe-Anfragen je Gerät, sonst je Alarm.
"use strict";

const crypto = require("crypto");
const alertKinds = require("./alert-kinds");
const { createCustomerAutomation, decide, normalizeTicketMode, ticketModeFromLegacy } = require("./customer-automation");

const TIMEOUT_MS = 5000;
const PARALLEL = 4;
const MAX_ATTEMPTS = 20;
const BATCH = 50;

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

function backoffMs(attempts) {
  return Math.min(30000 * 2 ** Math.max(0, attempts - 1), 60 * 60 * 1000);
}

// --- Ticket-Regel (Paket P7) ----------------------------------------------------------------------
// Kundenschalter „Automatische Vorgänge"; erst beim ersten Bedarf angelegt, Tests ersetzen ihn.
let automation = null;
function getAutomation() {
  if (!automation) automation = createCustomerAutomation({ app: "doku" });
  return automation;
}
function setAutomation(a) {
  automation = a || null;
}

// Dreistufe einer firing-Meldung: ausdrücklich mitgegeben (Backup, Virenschutz, Standort) → diese;
// force (Sammelalarm alter Art) → immer; sonst die des Checks; Alarm ohne Check oder Check gelöscht → nie.
function modeFor(ev, alert) {
  const explicit = normalizeTicketMode(ev && ev.mode);
  if (explicit) return explicit;
  if (ev && ev.force) return "always";
  if (alert && alert.check_id) return normalizeTicketMode(alert.check_ticket_mode) || "never";
  return "never";
}

// Standort-Sammelalarm: die stärkste Stufe seiner angehaltenen Checks (immer > Kundenvorgabe), null = kein Ticket.
function siteTicketMode(modes) {
  const list = (modes || []).map((m) => normalizeTicketMode(m) || "inherit");
  if (list.includes("always")) return "always";
  if (list.includes("inherit")) return "inherit";
  return null;
}

// Kundenschalter des Alarm-Kunden; ohne zentrale Kennung (noch nicht im Kundenstamm) gilt die Vorgabe an.
async function customerAutoTickets(centralId) {
  if (!centralId) return true;
  const sw = await getAutomation().get(centralId);
  return sw.autoTickets !== false;
}

async function wantsFiring(ev, alert) {
  const mode = modeFor(ev, alert);
  if (mode !== "inherit") return decide(mode, null);
  return decide(mode, await customerAutoTickets(alert.customer_central_id));
}

// Schalter je Check (PUT …/ticket-rule): { mode } oder der alte Wahrheitswert { enabled }
// (an → immer, aus → Kundenvorgabe). Ablehnender Schritt vor dem Speichern.
function validateTicketRule(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return { error: "Rumpf muss ein Objekt sein." };
  if (b.mode !== undefined) {
    const mode = typeof b.mode === "string" ? normalizeTicketMode(b.mode) : null;
    return mode ? { value: mode } : { error: "mode muss inherit, always oder never sein." };
  }
  if (typeof b.enabled === "boolean") return { value: ticketModeFromLegacy(b.enabled) };
  return { error: "mode fehlt (inherit, always oder never)." };
}

const SEVERITIES = new Set(["critical", "error", "warning", "info"]);

// Stabil je Standort (Re-Audit R1, N10): ein neu geöffneter Standort-Alarm (etwa nach
// Wiederkehr und erneutem Ausfall) landet im offenen Ticket statt in einem zweiten.
// Nach einer Gerätezusammenführung (Nahtstellen R3, B4) behält ein gewanderter Alarm die ID seines
// Tickets (rmm_alerts.ticket_external_id, gesetzt von device-merge.js) — sonst eröffnete die
// nächste Meldung ein zweites Ticket unter der neuen Geräte-ID.
function derivedExternalIdOf(alert) {
  if (alert.kind === "site") return `site:${alert.customer_id}:${alert.location_id || 0}`;
  if (alert.check_id && alert.general_device_id) return `check:${alert.check_id}:device:${alert.general_device_id}`;
  if (!alert.check_id && alert.general_device_id && /^Hilfe angefordert/.test(alert.title || "")) return `help:device:${alert.general_device_id}`;
  return `alert:${alert.id}`;
}
function externalIdOf(alert) {
  return alert.ticket_external_id || derivedExternalIdOf(alert);
}

function alertUrl(alert, publicBase) {
  return alert.general_device_id
    ? `${publicBase}/#/kunden/${alert.customer_id}/geraete/${alert.general_device_id}`
    : `${publicBase}/#/rmm/alarme?alarm=${alert.id}`;
}

// Nutzlast für tickets aus einer rmm_alerts-Zeile (mit customer_central_id aus dem JOIN). Rein.
// state: firing | resolved (Erholung, von Hand, Vorfall abgeschlossen) | stale (Re-Audit R1, N8:
// „Zustand seit 24 h unbekannt" — keine Erholung, tickets vermerkt es nur). note: kurzer Zusatz
// für die interne Notiz (wer hat von Hand aufgelöst, Ausgang des Vorfalls).
function payloadFor(alert, state, { publicBase, now = Date.now(), note = "" } = {}) {
  const device = alert.device_name || "";
  const body = {
    source: "doku-rmm",
    externalId: externalIdOf(alert),
    state,
    ...(note ? { note: String(note).slice(0, 500) } : {}),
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
    `SELECT al.*, c.central_id AS customer_central_id, c.deleted_at AS customer_deleted_at, ck.ticket_mode AS check_ticket_mode
       FROM rmm_alerts al JOIN customers c ON c.id = al.customer_id
       LEFT JOIN rmm_checks ck ON ck.id = al.check_id
      WHERE al.id = $1`, [alertId]);
  return rows[0] || null;
}

// Ein Zustellversuch. Wirft nie; { ok, action, ticket } oder { ok: false, retry, error }.
async function report(db, alert, state, { now = Date.now(), note = "" } = {}) {
  const { baseUrl, secret, publicBase } = config();
  if (!secret) return { ok: false, retry: false, error: "Die Ticket-Anbindung ist nicht eingerichtet (TICKETS_ALERTS_SECRET fehlt)." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${baseUrl}/api/internal/alerts`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Internal-Auth": secret, "X-Origin-App": "doku" },
      body: JSON.stringify(payloadFor(alert, state, { publicBase, now, note })),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      return { ok: false, retry: res.status >= 500 || res.status === 429 || res.status === 404, error: (data && data.error) || `tickets antwortet mit HTTP ${res.status}` };
    }
    const ticket = data.ticket || null;
    if (ticket && ticket.label) {
      await db.query(`UPDATE rmm_alerts SET ticket_label = $2, ticket_url = $3 WHERE id = $1`, [alert.id, ticket.label, ticket.url || ""]);
    }
    return { ok: true, action: data.action, ticket };
  } catch (err) {
    return { ok: false, retry: true, error: err && err.name === "AbortError" ? "tickets antwortet nicht (Zeitüberschreitung)" : (err && err.message) || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function enqueue(db, externalId, alertId, state, attempts, error) {
  await db.query(
    `INSERT INTO rmm_ticket_outbox (external_id, alert_id, state, attempts, next_at, last_error)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' milliseconds')::interval, $6)
     ON CONFLICT (external_id) DO UPDATE SET alert_id = EXCLUDED.alert_id, state = EXCLUDED.state, attempts = EXCLUDED.attempts,
       next_at = EXCLUDED.next_at, last_error = EXCLUDED.last_error, version = rmm_ticket_outbox.version + 1`,
    [externalId, alertId, state, attempts, String(attempts ? backoffMs(attempts) : 0), error || ""]);
}

async function audit(db, logAudit, alert, out) {
  if (!logAudit || !(out.action === "created" || out.action === "grouped" || !out.ok)) return;
  await logAudit(db, {
    customerId: alert.customer_id, entityType: "rmm_alerts", entityName: alert.device_name, action: out.ok ? "alert-ticket" : "alert-ticket-failed",
    deviceId: alert.general_device_id || undefined, actor: "system",
    detail: out.ok
      ? `${alert.title}: ${out.ticket ? out.ticket.label : "Ticket"} (${out.action === "grouped" ? "Sammelticket" : "automatisch"})`
      : `${alert.title}: ${out.error}${out.queued ? " — wird wiederholt" : ""}`,
  }).catch(() => {});
}

// Meldet einen Alarm mit Outbox-Rückfall (Auto-Regel, Hilfe-Anfrage). Wartet zu diesem Alarm schon
// eine Meldung, reiht sich die neue dahinter ein (ersetzt sie) statt sie zu überholen.
// note geht bei einer Wiederholung aus der Outbox verloren (die Outbox kennt nur den Zustand) —
// die Meldung selbst nicht.
async function send(db, alert, state, { logAudit, note = "" } = {}) {
  const externalId = externalIdOf(alert);
  const waiting = (await db.query(`SELECT 1 FROM rmm_ticket_outbox WHERE external_id = $1`, [externalId])).rows.length > 0;
  if (waiting) {
    await enqueue(db, externalId, alert.id, state, 0, "wartet hinter einer älteren Meldung");
    return { ok: false, queued: true };
  }
  const out = await report(db, alert, state, { note });
  if (!out.ok && out.retry) {
    await enqueue(db, externalId, alert.id, state, 1, out.error);
    out.queued = true;
  }
  await audit(db, logAudit, alert, out);
  return out;
}

// Mehrere Aufgaben, höchstens `limit` gleichzeitig.
async function runLimited(items, limit, fn) {
  let i = 0;
  const worker = async () => { while (i < items.length) { const idx = i++; await fn(items[idx]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Nach dem Check-Lauf (Sperre frei) und nach Handarbeit (von Hand aufgelöst, Vorfall
// abgeschlossen): events = [{ alertId, state: "firing" | "resolved" | "stale", mode?, force?, note? }].
// firing nur, wenn die Ticket-Regel es will (wantsFiring: Dreistufe × Kundenschalter);
// resolved/stale nur, wenn am Alarm ein Ticket hängt. mode: Stufe für Alarme ohne Check
// (Backup, Virenschutz, Standort-Sammelalarm). Meldungen desselben Alarms bleiben in Reihenfolge
// (eine Kette je externer ID).
async function flush(db, events, { logAudit } = {}) {
  // Ereignis-Rückgrat (2026-10-01): JEDER Alarmwechsel läuft hier durch — auch ohne Ticket-Regel
  // und ohne TICKETS_ALERTS_SECRET. Wirft nie (lib/doku-events.js).
  await require("./doku-events").fromAlerts(db, events);
  if (!events.length || !enabled()) return 0;
  const chains = new Map();
  for (const ev of events) {
    const alert = await loadAlert(db, ev.alertId).catch(() => null);
    if (!alert || alert.customer_deleted_at) continue;
    if (ev.state === "firing" && !(await wantsFiring(ev, alert).catch(() => false))) continue;
    if (ev.state !== "firing" && !alert.ticket_url) continue;
    const key = externalIdOf(alert);
    if (!chains.has(key)) chains.set(key, []);
    chains.get(key).push({ alert, state: ev.state, note: ev.note || "" });
  }
  let sent = 0;
  await runLimited([...chains.values()], PARALLEL, async (chain) => {
    for (const { alert, state, note } of chain) {
      try {
        const out = await send(db, alert, state, { logAudit, note });
        if (out.ok) sent++;
      } catch (err) {
        console.error(`Alarm-Ticket für Alarm ${alert.id} fehlgeschlagen:`, err.message);
      }
    }
  });
  return sent;
}

// Fällige Meldungen der Outbox erneut zustellen (im Check-Takt, nach der Sperre).
async function retryOutbox(db, { logAudit } = {}) {
  if (!enabled()) return 0;
  const { rows } = await db.query(`SELECT * FROM rmm_ticket_outbox WHERE next_at <= now() ORDER BY created_at LIMIT ${BATCH}`);
  let sent = 0;
  await runLimited(rows, PARALLEL, async (row) => {
    try {
      const alert = await loadAlert(db, row.alert_id);
      // Nur die Zeile anfassen, die gesendet wurde — eine inzwischen ersetzte (neue version) bleibt.
      const same = [row.external_id, row.version];
      if (!alert || alert.customer_deleted_at) {
        await db.query(`DELETE FROM rmm_ticket_outbox WHERE external_id = $1 AND version = $2`, same);
        return;
      }
      const out = await report(db, alert, row.state);
      if (out.ok) {
        await db.query(`DELETE FROM rmm_ticket_outbox WHERE external_id = $1 AND version = $2`, same);
        sent++;
        await audit(db, logAudit, alert, out);
      } else if (!out.retry || row.attempts + 1 >= MAX_ATTEMPTS) {
        await db.query(`DELETE FROM rmm_ticket_outbox WHERE external_id = $1 AND version = $2`, same);
        await audit(db, logAudit, alert, { ...out, error: `${out.error} (verworfen nach ${row.attempts + 1} Versuch(en))` });
      } else {
        await db.query(
          `UPDATE rmm_ticket_outbox SET attempts = $3, next_at = now() + ($4 || ' milliseconds')::interval, last_error = $5
            WHERE external_id = $1 AND version = $2`,
          [...same, row.attempts + 1, String(backoffMs(row.attempts + 1)), out.error]);
      }
    } catch (err) {
      console.error(`Ticket-Outbox ${row.external_id}:`, err.message);
    }
  });
  return sent;
}

// --- Rückkanal tickets → doku (Re-Audit R1, N9) ------------------------------------------------
//
// Ein Alarm-Ticket wurde gelöst oder geschlossen, und in tickets ist die Einstellung „Alarm beim
// Lösen des Tickets auflösen" an (Vorgabe aus). tickets meldet die externen IDs der noch nicht
// erholten Alarme; doku löst die passenden offenen Alarme auf. Sonderalarme (lib/alert-kinds.js:
// Vorfall, Gesundheits-Tor, Standort) bleiben offen und kommen als „übersprungen" zurück — tickets
// schreibt beides als interne Notiz. Keine Meldung zurück an tickets (das Ticket ist schon zu).
// Geprüft wird TICKETS_ALERTS_SECRET (dasselbe Geheimnis wie der Alarm-Eingang in tickets).
// backup:job (Datensicherung) und av:agent/av:threats (Virenschutz) tragen stabile IDs je Job bzw.
// Gerät (backup-engine.js, av-engine.js) — ohne sie lehnte die Prüfung die ganze Meldung ab.
const EXTERNAL_ID_RE = /^(check:\d+:device:\d+|help:device:\d+|site:\d+:\d+|alert:\d+|backup:job:\d+|av:(?:agent|threats):\d+)$/;

// Rein: { value } oder { error }.
function validateTicketClosed(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return { error: "Rumpf muss ein Objekt sein" };
  const ids = Array.isArray(b.externalIds) ? [...new Set(b.externalIds.map((x) => String(x || "").trim()))] : [];
  if (!ids.length) return { error: "externalIds fehlt" };
  if (ids.length > 50) return { error: "höchstens 50 externalIds" };
  if (ids.some((x) => !EXTERNAL_ID_RE.test(x))) return { error: "externalIds enthält eine ungültige Kennung" };
  const status = String(b.status || "");
  if (!["geloest", "geschlossen"].includes(status)) return { error: "status muss geloest oder geschlossen sein" };
  return { value: { externalIds: ids, status, ticketLabel: String(b.ticketLabel || "").slice(0, 40), actor: String(b.actor || "").slice(0, 200) } };
}

// externe ID → SQL-Bedingung auf rmm_alerts (lebende Alarme). Rein.
function alertWhereFor(externalId) {
  let m;
  if ((m = /^check:(\d+):device:(\d+)$/.exec(externalId))) return { sql: "check_id = $1 AND general_device_id = $2", params: [Number(m[1]), Number(m[2])] };
  // Hilfe-Alarme tragen seit Migration 046 kind 'help' (ältere Zeilen noch ''), Nahtstellen R3, B1.
  if ((m = /^help:device:(\d+)$/.exec(externalId))) return { sql: "check_id IS NULL AND general_device_id = $1 AND kind IN ('', 'help') AND title LIKE 'Hilfe angefordert%'", params: [Number(m[1])] };
  if ((m = /^site:(\d+):(\d+)$/.exec(externalId))) return { sql: "kind = 'site' AND customer_id = $1 AND COALESCE(location_id, 0) = $2", params: [Number(m[1]), Number(m[2])] };
  // Backup-Überwachung (backup-engine.js): stabile ID je Sicherungsjob, am Alarm gesetzt.
  if (/^backup:job:\d+$/.test(externalId)) return { sql: "kind = 'backup' AND ticket_external_id = $1", params: [externalId] };
  // Virenschutz-Überwachung (av-engine.js): Zustandsalarm je Gerät, Bedrohungsalarm je Gerät.
  if (/^av:(?:agent|threats):\d+$/.test(externalId)) return { sql: "kind = 'av' AND ticket_external_id = $1", params: [externalId] };
  if ((m = /^alert:(\d+)$/.exec(externalId))) return { sql: "id = $1", params: [Number(m[1])] };
  return null;
}

async function resolveForTicket(db, { externalIds, status, ticketLabel, actor }, { logAudit = null } = {}) {
  const who = `Ticket ${ticketLabel || "?"}${actor ? ` (${actor})` : ""}`;
  const out = { resolved: 0, skipped: [] };
  for (const externalId of externalIds) {
    const w = alertWhereFor(externalId);
    if (!w) continue;
    // Ein Alarm, der mit einer Gerätezusammenführung gewandert ist, hört weiter auf die alte ID
    // seines Tickets (B4); einer, der eine andere ID mitgebracht hat, nicht mehr auf die abgeleitete.
    const idParam = `$${w.params.length + 1}`;
    const { rows } = await db.query(
      `SELECT id, kind, title, device_name, customer_id, general_device_id FROM rmm_alerts
        WHERE ((${w.sql}) AND ticket_external_id IN ('', ${idParam}) OR ticket_external_id = ${idParam})
          AND status IN ('open', 'acknowledged', 'suppressed')`, [...w.params, externalId]);
    for (const a of rows) {
      const why = alertKinds.resolveRefusal(a);
      if (why) { out.skipped.push({ externalId, title: a.title, reason: why }); continue; }
      const upd = await db.query(
        `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = $2,
                detail = detail || $3
          WHERE id = $1 AND status IN ('open', 'acknowledged', 'suppressed')`,
        [a.id, who.slice(0, 200), ` — aufgelöst: ${who} ${status === "geschlossen" ? "geschlossen" : "gelöst"}`]);
      if (!upd.rowCount) continue;
      out.resolved++;
      if (logAudit) {
        await logAudit(db, { customerId: a.customer_id, entityType: "rmm_alerts", entityName: a.device_name, action: "alert-resolved",
          deviceId: a.general_device_id || undefined, detail: `${a.title} (Alarm #${a.id}): mit ${who} aufgelöst`, actor: actor || "tickets" }).catch(() => {});
      }
    }
  }
  return out;
}

function ticketClosedRouter({ express, getPool, logAudit = null }) {
  const router = express.Router();
  // Erst das Geheimnis, dann der Rumpf — ein Fremder bekommt 404 und keinen Parser.
  router.use((req, res, next) => {
    const secret = config().secret;
    if (!secret) return res.status(404).end();
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(secret);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(404).end();
    next();
  });
  router.post("/", express.json({ limit: "16kb" }), async (req, res) => {
    const v = validateTicketClosed(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      res.json(await resolveForTicket(getPool(), v.value, { logAudit }));
    } catch (err) {
      console.error("Ticket geschlossen → Alarm:", err.message);
      res.status(500).json({ error: "Alarme nicht aufgelöst." });
    }
  });
  return router;
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  // Knopf „Ticket anlegen" am Alarm. Hängt schon ein Ticket dran, führt tickets den Alarm dort fort
  // (Dedupe) — ein Doppelklick erzeugt kein zweites Ticket. Kein Outbox-Rückfall: der Mensch sieht
  // den Fehler sofort und kann es erneut versuchen.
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
      deviceId: alert.general_device_id || undefined, detail: `${alert.title}: ${out.ticket ? out.ticket.label : "Ticket"} (Alarm #${alert.id})`, actor: currentUser(req) });
    res.json({ action: out.action, ticket: out.ticket });
  });

  // Ticket-Regel je Check (Dreistufe, Paket P7; Vorgabe Kundenvorgabe). Eigene Route statt eines
  // Felds im Check-PATCH: das Umschalten braucht nur das Recht, Checks zu bearbeiten, und berührt
  // Parameter/Behebung nicht.
  app.put("/api/rmm/checks/:id/ticket-rule", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const id = intId(req.params.id);
    const v = validateTicketRule(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const { rows } = id
      ? await pool.query(`UPDATE rmm_checks SET ticket_mode = $2 WHERE id = $1 RETURNING id, name, customer_id, ticket_mode`, [id, v.value])
      : { rows: [] };
    if (!rows.length) return res.status(404).json({ error: "Check nicht gefunden." });
    await logAudit(pool, { customerId: rows[0].customer_id || undefined, entityType: "rmm_checks", entityName: rows[0].name, action: "ticket-rule",
      detail: `Ticket bei Alarm: ${TICKET_MODE_TEXT[v.value]}`, actor: currentUser(req) });
    res.json({ id: rows[0].id, ticket_mode: rows[0].ticket_mode, intake: enabled() });
  });

  // Kundenschalter „Automatische Vorgänge" für die Auswahl im Check-Editor („Kundenvorgabe
  // (derzeit an/aus)"). customer = doku-Kundennummer; ohne Kunden (Check für alle Kunden) gilt je
  // Alarm der Schalter seines Kunden.
  app.get("/api/rmm/customer-automation", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    if (req.query.customer == null || req.query.customer === "") return res.json({ customerId: null, autoTickets: null, source: "none" });
    const id = intId(req.query.customer);
    if (!id) return res.status(400).json({ error: "Ungültiger Kunde." });
    const { rows } = await pool.query(`SELECT id, central_id FROM customers WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!rows.length) return res.status(404).json({ error: "Kunde nicht gefunden." });
    if (!rows[0].central_id) return res.json({ customerId: id, autoTickets: true, source: "none" });
    const sw = await getAutomation().get(rows[0].central_id);
    res.json({ customerId: id, autoTickets: sw.autoTickets !== false, source: sw.source });
  });
}

const TICKET_MODE_TEXT = { inherit: "Kundenvorgabe", always: "immer", never: "nie" };

module.exports = {
  register, report, send, flush, retryOutbox, payloadFor, externalIdOf, derivedExternalIdOf, enabled, setFetch, loadAlert, backoffMs, PARALLEL,
  ticketClosedRouter, validateTicketClosed, alertWhereFor, resolveForTicket,
  setAutomation, getAutomation, modeFor, siteTicketMode, wantsFiring, customerAutoTickets, validateTicketRule, TICKET_MODE_TEXT,
};
