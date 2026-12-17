"use strict";

// Scan-Seite (Paket P11): GET /api/scan/:token löst den Token vom Etikett (QR → go /d/<token> →
// #/scan/<token>) zu einem Gerät auf und liefert, was die schlanke Handy-Ansicht braucht: Gerät,
// Kunde, Standort, RMM-Zustand, Zahl der Zugangsdaten und die letzten fünf Aktivitäten.
//
// Rechte wie die Geräteakte (GET /api/general-devices/:id/detail): jeder angemeldete doku-Nutzer,
// auch doku-readonly, sieht das Gerät eines Kunden, der nicht im Papierkorb liegt. Dazu strenger:
//   - RMM-Angaben (Agent, Alarme, Schlüssel-Zahl) nur mit rmm.view — ohne das Recht fehlt der
//     Block ganz („rmm": null), es läuft keine einzige RMM-Abfrage.
//   - Der Verlauf ist derselbe wie auf der Geräteseite (lib/device-audit.js): ohne rmm.view nur die
//     Änderungen an den Feldern des Geräts, ohne die Befehle, Agenten- und Wartungseinträge.
//   - Zugangsdaten nie als Inhalt: das Gerätepasswort nur als „vorhanden“, BitLocker/LAPS nur
//     gezählt, kein Benutzername. Der Wert kommt weiter nur über den Aufdecken-Weg mit Verlauf.
//   - Wer das Gerät nicht sehen darf oder wo es keines gibt (ungültiger Token, unbekannt, Kunde im
//     Papierkorb), bekommt immer dieselbe Antwort: 404 „Nicht gefunden“ — nie „kein Zugriff“.
//
// Auflösung: erst Doku-Gerät (general_devices), dann Schrankgerät (devices), zuletzt die
// Weiterleitung nach einer Gerätezusammenführung (device_scan_aliases, Migration 062).

const { isScanToken } = require("./scan-token");
const { auditActionHeading, auditDetailText } = require("./rmm-overview-text");
const deviceAudit = require("./device-audit");

const NOT_FOUND = { error: "Nicht gefunden" };
const ACTIVITY_LIMIT = 5;
const ALERT_LIMIT = 5;
const SCANS_PER_MINUTE = 60;

// Nur feste Textbausteine; aus der Anfrage kommt allein der Token als Platzhalter $1.
const generalSql = (where) => `
  SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind, NULLIF(btrim(gd.os), '') AS os,
         NULLIF(btrim(gd.ip_adresse), '') AS ip,
         COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
         (gd.passwort <> '') AS has_password,
         c.id AS customer_id, c.name AS customer_name, c.central_id AS customer_central_id
    FROM general_devices gd
    JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
    LEFT JOIN locations l ON l.id = gd.location_id
   WHERE ${where}`;
const GENERAL_BY_TOKEN = generalSql("gd.scan_token = $1");
const GENERAL_BY_ALIAS = generalSql("gd.id = (SELECT new_id FROM device_scan_aliases WHERE scan_token = $1)");

const RACK_BY_TOKEN = `
  SELECT d.id, d.name, COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind, r.name AS rack_name,
         COALESCE(l.name, '') AS location,
         c.id AS customer_id, c.name AS customer_name, c.central_id AS customer_central_id
    FROM devices d JOIN racks r ON r.id = d.rack_id
    JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
    LEFT JOIN locations l ON l.id = r.location_id
   WHERE d.scan_token = $1`;

const AGENT_SQL = `
  SELECT id, hostname, status, service_mode, last_heartbeat_at, last_seen_at, approval_pending_at, agent_version
    FROM rmm_agents WHERE general_device_id = $1 AND status <> 'revoked'
   ORDER BY last_seen_at DESC NULLS LAST, id DESC LIMIT 1`;

const ALERTS_SQL = `
  SELECT id, title, severity, status, opened_at, count(*) OVER ()::int AS total
    FROM rmm_alerts WHERE general_device_id = $1 AND status IN ('open', 'acknowledged')
   ORDER BY opened_at DESC LIMIT ${ALERT_LIMIT}`;

// BitLocker-/LAPS-Schlüssel des Geräts: nur die Zahl der aktuellen.
const SECRET_COUNT_SQL = `
  SELECT count(*)::int AS n FROM rmm_device_secrets s
    JOIN rmm_agents a ON a.id = s.agent_id
   WHERE a.general_device_id = $1 AND s.state = 'current'`;

// Verlauf der Doku-Geräte: lib/device-audit.js (dieselbe Abfrage wie die Geräteseite), nur die letzten fünf.
const RACK_ACTIVITY_SQL = `
  SELECT action, entity_type, detail, actor, created_at FROM audit_log
   WHERE customer_id = $1 AND entity_type = 'device' AND entity_name = $2
   ORDER BY created_at DESC LIMIT ${ACTIVITY_LIMIT}`;

async function resolveRow(pool, token) {
  const general = (await pool.query(GENERAL_BY_TOKEN, [token])).rows[0];
  if (general) return { source: "general", row: general };
  const rack = (await pool.query(RACK_BY_TOKEN, [token])).rows[0];
  if (rack) return { source: "rack", row: rack };
  const aliased = (await pool.query(GENERAL_BY_ALIAS, [token])).rows[0];
  if (aliased) return { source: "general", row: aliased };
  return null;
}

// Gerät zum Token samt allem, was die Scan-Ansicht zeigt; null = nicht gefunden (aus welchem Grund
// auch immer). `rmm`: darf der Aufrufer RMM-Angaben sehen (rmm.view).
async function loadScan(pool, token, { rmm = false } = {}) {
  if (!isScanToken(token)) return null;
  const hit = await resolveRow(pool, token);
  if (!hit) return null;
  const { source, row } = hit;
  const isGeneral = source === "general";

  const out = {
    device: {
      key: `${isGeneral ? "g" : "r"}${row.id}`,
      source,
      id: row.id,
      name: row.name,
      kind: row.kind || "",
      os: isGeneral ? row.os || "" : "",
      ip: isGeneral ? row.ip || "" : "",
    },
    customer: { id: row.customer_id, name: row.customer_name, centralId: row.customer_central_id || null },
    location: row.location || "",
    rack: isGeneral ? "" : row.rack_name || "",
    rmm: null,
    credentials: { count: isGeneral && row.has_password ? 1 : 0 },
    activity: [],
  };

  if (isGeneral) {
    const tasks = [deviceAudit.rows(pool, { customerId: row.customer_id, name: row.name, deviceId: row.id, rmm, limit: ACTIVITY_LIMIT, columns: "action, detail, actor, created_at, entity_type" })];
    if (rmm) tasks.push(pool.query(AGENT_SQL, [row.id]), pool.query(ALERTS_SQL, [row.id]), pool.query(SECRET_COUNT_SQL, [row.id]));
    const [activity, agent, alerts, secrets] = await Promise.all(tasks);
    out.activity = activity.map(activityOf);
    if (rmm) {
      out.rmm = {
        agent: agent.rows[0] || null,
        alerts: { total: alerts.rows.length ? alerts.rows[0].total : 0, items: alerts.rows.map(alertOf) },
      };
      out.credentials.count += secrets.rows.length ? secrets.rows[0].n : 0;
    }
  } else {
    const activity = await pool.query(RACK_ACTIVITY_SQL, [row.customer_id, row.name]);
    out.activity = activity.rows.map(activityOf);
    // Schrankgeräte haben keinen Agenten; mit dem Recht steht der Block trotzdem da (leer), damit die
    // Ansicht „kein RMM-Agent“ sagen kann statt „keine Berechtigung“.
    if (rmm) out.rmm = { agent: null, alerts: { total: 0, items: [] } };
  }
  return out;
}

// `label`: deutsche Überschrift aus derselben Quelle wie der Feed der Aktivitäten (lib/rmm-overview-text.js).
const activityOf = (r) => ({ action: r.action, label: auditActionHeading(r.action, r.entity_type), detail: auditDetailText(r), actor: r.actor, created_at: r.created_at });
const alertOf = (r) => ({ id: r.id, title: r.title, severity: r.severity, status: r.status, opened_at: r.opened_at });

function register(app, { pool, hasPermission, rateLimit, currentUser }) {
  app.get("/api/scan/:token", rateLimit.perUser(SCANS_PER_MINUTE, "scan", currentUser), async (req, res) => {
    const token = req.params.token;
    if (!isScanToken(token)) return res.status(404).json(NOT_FOUND);
    const data = await loadScan(pool, token, { rmm: hasPermission(req, "rmm.view") });
    if (!data) return res.status(404).json(NOT_FOUND);
    res.set("Cache-Control", "no-store");
    res.json(data);
  });
}

module.exports = { loadScan, register, ACTIVITY_LIMIT };
