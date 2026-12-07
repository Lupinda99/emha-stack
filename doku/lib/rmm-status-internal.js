// Gerätezustand aus dem RMM für die Automationsregeln in tickets (Auftrag 2026-09-29: „Wenn ein
// Server länger als 20 min nicht erreichbar ist und nicht manuell heruntergefahren wurde → Ticket
// kritisch"). tickets fragt einmal je Minute GET /api/internal/rmm/devices ab und entscheidet
// selbst (Regeln, Dedupe, Auto-Schließen) — doku liefert nur den Ist-Zustand je Gerät mit Agent.
//
// Auth: wie der Rückkanal tickets → doku (lib/alert-tickets.js) nur ein Dienst-Token von tickets.
// Wie dort hängt der Router VOR der App-eigenen Sperre (server.js) und antwortet ohne oder mit
// fremdem Token 404.
//
// Nutzlast je Gerät (nur, was die Regeln brauchen; keine Zugangsdaten, keine Messreihen):
//   deviceId, key ("g<id>"), name, kind (Gerätetyp aus der Doku), role (RMM-Rolle), server (bool),
//   customerCentralId, customerName, lastSeenAt, offlineMinutes (null = nie gemeldet),
//   inMaintenance, shutdownAt (letztes Herunterfahren über das RMM, ohne Zeitfenster: tickets vergleicht
//   es mit lastSeenAt, ein übers Wochenende bewusst ausgeschalteter Server bleibt so ruhig — ein Neustart
//   zählt bewusst nicht: kommt ein Gerät danach nicht wieder, ist das ein echter Ausfall),
//   enrolledAt, memPercent, disks [{ drive, freeGb, totalGb, freePercent }],
//   failedChecks [{ checkId, name, type, severity }], openAlerts [{ id, severity, title, kind }].
"use strict";

const serviceAuth = require("@emha/stack-core/service-auth");
const policyStore = require("../rmm/policy-store");
const { alive } = require("./alive-customer");
// Dienstpfad ohne Benutzer (status holt den Gerätezustand aller Kunden): ausdrücklich SYSTEM — die
// aufrufende App entscheidet, wem sie es zeigt (Spec 4.5; Dienstpfade folgen in Welle 2).
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const { DEVICE_IN_MAINTENANCE_SQL } = require("./maintenance");
const alertTickets = require("./alert-tickets");

const SERVER_ROLES = new Set(["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]);

const DEVICES_SQL = `
  SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
         c.central_id AS customer_central_id, c.name AS customer_name,
         a.role, a.detected_role, a.os, a.device_type, a.enrolled_at, a.approved_at,
         COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at) AS seen,
         m.mem_percent, m.disks,
         ${DEVICE_IN_MAINTENANCE_SQL("gd")} AS in_maintenance,
         sd.at AS shutdown_at
    FROM rmm_agents a
    JOIN general_devices gd ON gd.id = a.general_device_id
    JOIN customers c ON c.id = gd.customer_id
    LEFT JOIN LATERAL (SELECT mem_percent, disks FROM rmm_device_metrics WHERE general_device_id = gd.id
                        ORDER BY collected_at DESC LIMIT 1) m ON true
    LEFT JOIN LATERAL (SELECT max(COALESCE(finished_at, delivered_at, created_at)) AS at FROM rmm_commands
                        WHERE agent_id = a.id AND type = 'SHUTDOWN' AND status NOT IN ('cancelled', 'expired', 'failed')) sd ON true
   WHERE a.status NOT IN ('revoked', 'disabled') AND a.retired_at IS NULL AND a.approval_pending_at IS NULL
     AND ${alive("gd.customer_id", SYSTEM)}
   ORDER BY gd.id`;

// Fehlgeschlagen = so oft hintereinander wie die Schwelle des Checks (wie rmm-monitor.js).
const FAILED_CHECKS_SQL = `
  SELECT s.general_device_id, k.id AS check_id, k.name, k.type, k.severity, k.ticket_mode
    FROM rmm_check_state s JOIN rmm_checks k ON k.id = s.check_id
   WHERE k.enabled AND k.ticket_mode <> 'always'
     AND s.consecutive_failures >= GREATEST(k.failure_threshold, 1)`;

// Alarme und Checks, die schon über den eigenen Weg doku → tickets ein Ticket bekommen (Check mit
// Ticket-Regel „immer" oder „Kundenvorgabe" bei eingeschaltetem Kundenschalter bzw. Alarm mit
// ticket_label, lib/alert-tickets.js), fehlen hier bewusst — sonst entstünden mit einer
// zusätzlichen Regel in tickets zwei Tickets je Alarm. „Kundenvorgabe" filtert loadDevices() je
// Kunde nach (ticketedByAlertPath).
const OPEN_ALERTS_SQL = `
  SELECT al.id, al.general_device_id, al.severity, al.title, COALESCE(al.kind, '') AS kind, ck.ticket_mode AS check_ticket_mode
    FROM rmm_alerts al LEFT JOIN rmm_checks ck ON ck.id = al.check_id
   WHERE al.status IN ('open', 'acknowledged') AND al.general_device_id IS NOT NULL
     AND al.ticket_label = '' AND COALESCE(ck.ticket_mode, '') <> 'always'`;

// Meldet der Alarm-Weg (lib/alert-tickets.js) diesen Check schon selbst als Ticket? Rein.
// mode null: Alarm ohne Check (bleibt sichtbar, wie bisher).
function ticketedByAlertPath(mode, customerAuto) {
  if (mode === "always") return true;
  return mode === "inherit" && customerAuto === true;
}

function diskList(disks) {
  const out = [];
  for (const d of Array.isArray(disks) ? disks : []) {
    const total = Number(d && d.totalGb);
    const free = Number(d && d.freeGb);
    if (!(total > 0) || !Number.isFinite(free)) continue;
    out.push({ drive: String(d.drive || "").slice(0, 16), freeGb: Math.round(free * 10) / 10, totalGb: Math.round(total * 10) / 10, freePercent: Math.round((free / total) * 1000) / 10 });
  }
  return out;
}

// Eine Zeile → Nutzlast. Reine Logik (ohne Datenbank testbar); `now` als Parameter.
function shapeDevice(row, { failed = [], alerts = [] } = {}, now = Date.now()) {
  const seen = row.seen ? new Date(row.seen).getTime() : null;
  const role = policyStore.roleOf({ role: row.role, detected_role: row.detected_role, os: row.os, device_type: row.device_type });
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  return {
    deviceId: row.id,
    key: `g${row.id}`,
    name: String(row.name || "").slice(0, 200),
    kind: row.kind || "",
    role,
    server: SERVER_ROLES.has(role) || /server/i.test(row.kind || ""),
    customerCentralId: row.customer_central_id || null,
    customerName: row.customer_name || "",
    lastSeenAt: iso(row.seen),
    offlineMinutes: seen === null ? null : Math.max(0, Math.floor((now - seen) / 60000)),
    inMaintenance: row.in_maintenance === true,
    shutdownAt: iso(row.shutdown_at),
    enrolledAt: iso(row.approved_at || row.enrolled_at),
    memPercent: row.mem_percent == null ? null : Math.round(Number(row.mem_percent)),
    disks: diskList(row.disks),
    failedChecks: failed.map((f) => ({ checkId: f.check_id, name: String(f.name || "").slice(0, 200), type: f.type, severity: f.severity })),
    openAlerts: alerts.map((a) => ({ id: a.id, severity: a.severity, title: String(a.title || "").slice(0, 200), kind: a.kind || "" })),
  };
}

function groupBy(rows, key) {
  const map = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return map;
}

async function loadDevices(pool, now = Date.now(), { customerAuto = alertTickets.customerAutoTickets } = {}) {
  const [devices, failed, alerts] = await Promise.all([
    pool.query(DEVICES_SQL),
    pool.query(FAILED_CHECKS_SQL),
    pool.query(OPEN_ALERTS_SQL),
  ]);
  const failedBy = groupBy(failed.rows, "general_device_id");
  const alertsBy = groupBy(alerts.rows, "general_device_id");
  // Kundenschalter je Kunde nur einmal (und nur, wenn eine „Kundenvorgabe" überhaupt vorkommt).
  const autoBy = new Map();
  const needs = new Set(devices.rows.filter((r) => (failedBy.get(r.id) || []).some((f) => f.ticket_mode === "inherit")
    || (alertsBy.get(r.id) || []).some((a) => a.check_ticket_mode === "inherit")).map((r) => r.customer_central_id || ""));
  for (const central of needs) autoBy.set(central, await customerAuto(central || null).catch(() => true));
  return devices.rows.map((r) => {
    const auto = autoBy.get(r.customer_central_id || "");
    return shapeDevice(r, {
      failed: (failedBy.get(r.id) || []).filter((f) => !ticketedByAlertPath(f.ticket_mode, auto)),
      alerts: (alertsBy.get(r.id) || []).filter((a) => !ticketedByAlertPath(a.check_ticket_mode, auto)),
    }, now);
  });
}

// Nur Dienst-Token von tickets (Paket service-auth).
function secretOk(req) {
  return serviceAuth.authenticateService(req, { app: "doku", allow: ["tickets"] }).ok;
}

function rmmStatusRouter({ express, getPool }) {
  const router = express.Router();
  router.use((req, res, next) => (secretOk(req) ? next() : res.status(404).end()));
  router.get("/", async (req, res) => {
    try {
      const devices = await loadDevices(getPool());
      res.json({ generatedAt: new Date().toISOString(), devices });
    } catch (err) {
      console.error("RMM-Zustand für tickets:", err.message);
      res.status(500).json({ error: "RMM-Zustand nicht lesbar." });
    }
  });
  return router;
}

module.exports = { rmmStatusRouter, shapeDevice, diskList, loadDevices, ticketedByAlertPath, SERVER_ROLES };
