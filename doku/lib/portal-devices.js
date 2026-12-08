// Gerätesicht im Kundenportal (RMM-Abgleich Nr. 50): GET /api/internal/portal/devices und
// GET /api/internal/portal/devices/:ref — die Geräte EINES Kunden, wie sie ein Ansprechpartner im Portal sehen darf.
//
// Doppelt gebunden (dasselbe Muster wie status/lib/portal-routes.js):
//   1. Dienst-Token von portal (Allowlist je Route) — öffnet nur diese Wege;
//   2. der von customers signierte Kontext (X-Portal-Context, PORTAL_CONTEXT_SECRET), der den Kunden UND den
//      freigeschalteten Abschnitt „devices“ trägt.
// Fehlt eins davon: 404, nie 403. Die Kundenkennung kommt ausschließlich aus dem Kontext, nie aus der Anfrage;
// jede Abfrage filtert in SQL auf diesen Kunden (auch die Detailroute — eine fremde Kennung ist schlicht 404).
//
// Felder-Whitelist (shapeDevice): Kennung (g<id>), Name, Typ, Hersteller/Modell, Betriebssystem, Standort,
// Zustand als Schlüssel + Wort, letzter Kontakt, Zahl offener Alarme, Patchstand als Schlüssel + Wort,
// Anschaffungsdatum/Hardwarealter, Garantieende. NIE: Zugangsdaten, Bemerkungen, angemeldeter Benutzer, IP, MAC,
// Seriennummer, Agent-Angaben (Version, Schlüssel, Rechnername), IDs anderer Kunden. Die Abfragen lesen diese
// Spalten gar nicht erst.
//
// Kein Alarmtext: nur die Zahl (Alarmtitel nennen oft Dienste oder Laufwerke im Klartext).
"use strict";

const serviceAuth = require("@emha/stack-core/service-auth");
const portalContext = require("@emha/stack-core/portal-context");
const hw = require("./hardware-inventory");
const hardwareStore = require("./hardware-store");
const { PENDING_PATCH_SQL } = require("./patch-states");
const { classify } = require("./rmm-fleet");

const SECTION = "devices";
const REF_RE = /^g[1-9]\d{0,9}$/;
const MAX_DEVICES = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Zustand für Kunden in einem Wort. Schwellen wie das Geräte-Lagebild (rmm-fleet.classify): bis 10 Minuten
// online, bis 30 verzögert, danach offline. Quarantäne und „wartet auf Freigabe“ sind interne Begriffe: für den
// Kunden „wird eingerichtet“.
const STATE_LABELS = {
  online: "Online",
  delayed: "Verzögert",
  offline: "Offline",
  setup: "Wird eingerichtet",
  never: "Noch nicht gemeldet",
  none: "Nicht überwacht",
};
const PATCH_LABELS = { current: "Aktuell", pending: "Updates offen", unknown: "Nicht ermittelt" };

// Nur feste Textbausteine; aus der Anfrage kommt allein die Zahl bzw. die zentrale Kennung als Platzhalter.
const DEVICES_SQL = `
  SELECT gd.id, gd.customer_id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind, NULLIF(btrim(gd.os), '') AS os,
         COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
         gd.anschaffungsdatum, gd.warranty_until
    FROM general_devices gd
    JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL AND c.active IS NOT FALSE
    LEFT JOIN locations l ON l.id = gd.location_id AND l.customer_id = gd.customer_id
   WHERE c.central_id = $1 AND ($2::int IS NULL OR gd.id = $2::int)
   ORDER BY lower(gd.name), gd.id
   LIMIT ${MAX_DEVICES}`;

// Der aktuellste Agent je Gerät, letzter Kontakt wie in lib/rmm-fleet.js (Dienstmodus: Heartbeat, sonst Upload).
const AGENTS_SQL = `
  SELECT DISTINCT ON (a.general_device_id) a.general_device_id AS device_id, a.id AS agent_id, a.status,
         NULLIF(btrim(a.os), '') AS os, a.approval_pending_at, a.last_patch_scan_at,
         COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at) AS seen
    FROM rmm_agents a
   WHERE a.general_device_id = ANY($1::int[]) AND a.customer_id = $2
     AND a.status NOT IN ('revoked', 'disabled') AND a.retired_at IS NULL
   ORDER BY a.general_device_id, seen DESC NULLS LAST, a.id DESC`;

const ALERTS_SQL = `
  SELECT general_device_id AS device_id, count(*)::int AS n
    FROM rmm_alerts
   WHERE general_device_id = ANY($1::int[]) AND customer_id = $2 AND status IN ('open', 'acknowledged')
   GROUP BY general_device_id`;

const PATCHES_SQL = `
  SELECT agent_id, count(*)::int AS n
    FROM rmm_device_patches
   WHERE agent_id = ANY($1::int[]) AND status IN (${PENDING_PATCH_SQL})
   GROUP BY agent_id`;

// Hersteller/Modell stehen nur im Vollinventar (server-Block des jüngsten Uploads), nicht am Gerät.
const MODEL_SQL = `
  SELECT a.id AS agent_id, NULLIF(btrim(u.server->>'manufacturer'), '') AS manufacturer,
         NULLIF(btrim(u.server->>'model'), '') AS model, NULLIF(btrim(u.server->>'os'), '') AS os
    FROM rmm_agents a
   CROSS JOIN LATERAL (SELECT payload->'server' AS server FROM rmm_inventory_uploads
                        WHERE agent_id = a.id ORDER BY received_at DESC LIMIT 1) u
   WHERE a.id = ANY($1::int[]) AND a.customer_id = $2`;

const berlinToday = (now = Date.now()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));

const iso = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const clip = (v, max = 120) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, max) : null;
};

const deNum = (n) => String(n).replace(".", ",");

// Echter Kalendertag (JJJJ-MM-TT) oder null — Freitext in den TEXT-Spalten zeigt der Kunde nie.
function validDay(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!DAY_RE.test(s)) return null;
  const t = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== s ? null : s;
}

function yearsBetween(fromDay, toDay) {
  const a = Date.parse(`${fromDay}T00:00:00Z`);
  const b = Date.parse(`${toDay}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) return null;
  return Math.round(((b - a) / DAY_MS / 365.25) * 10) / 10;
}

// Anschaffungsdatum gewinnt; ohne Datum eine Schätzung aus dem Inventar (lib/hardware-inventory.js estimateAge,
// als „mindestens“ gekennzeichnet). Ein Datum in der Zukunft zählt nicht.
function ageOf(purchaseRaw, hardware, today) {
  const purchase = validDay(purchaseRaw);
  if (purchase) {
    const years = yearsBetween(purchase, today);
    if (years === null) return { purchaseDate: null, ageYears: null, ageText: null, ageEstimated: false };
    return { purchaseDate: purchase, ageYears: years, ageText: `${deNum(years)} Jahre`, ageEstimated: false };
  }
  const est = hardware ? hw.estimateAge(hardware, { purchaseDate: "", today }) : null;
  if (est && Number.isFinite(est.years)) return { purchaseDate: null, ageYears: est.years, ageText: `mindestens ${deNum(est.years)} Jahre (geschätzt)`, ageEstimated: true };
  return { purchaseDate: null, ageYears: null, ageText: null, ageEstimated: false };
}

function stateOf(agent, now) {
  if (!agent) return "none";
  if (agent.status === "quarantined" || agent.approval_pending_at) return "setup";
  if (!agent.seen) return "never";
  const c = classify({ seen: agent.seen }, now);
  if (c.online) return "online";
  return c.state === "offline" ? "offline" : "delayed";
}

function patchStateOf(agent, pending) {
  if (!agent || !agent.last_patch_scan_at) return "unknown";
  return pending > 0 ? "pending" : "current";
}

// Eine Zeile → die Felder, die das Portal sieht. Alles andere bleibt hier hängen.
function shapeDevice(row, extra = {}, { now = Date.now() } = {}) {
  const agent = extra.agent || null;
  const state = stateOf(agent, now);
  const patchState = patchStateOf(agent, extra.pending || 0);
  const today = berlinToday(now);
  const age = ageOf(row.anschaffungsdatum, extra.hardware, today);
  const warranty = validDay(row.warranty_until);
  const inv = extra.inventory || {};
  return {
    ref: `g${row.id}`,
    name: clip(row.name, 120) || "Gerät",
    type: clip(row.kind, 60),
    manufacturer: clip(inv.manufacturer, 80),
    model: clip(inv.model, 80),
    os: clip(row.os, 120) || clip(inv.os, 120) || clip(agent && agent.os, 120),
    location: clip(row.location, 120),
    state,
    stateLabel: STATE_LABELS[state],
    lastContact: agent ? iso(agent.seen) : null,
    openAlerts: Math.max(0, Number(extra.alerts) || 0),
    patchState,
    patchLabel: PATCH_LABELS[patchState],
    ...age,
    warrantyUntil: warranty,
    warrantyState: warranty ? (warranty < today ? "expired" : "valid") : null,
    warrantyLabel: warranty ? (warranty < today ? "Abgelaufen" : "Gültig") : null,
  };
}

// Reine Abfrage ohne Express: `ref` null → alle Geräte des Kunden (höchstens MAX_DEVICES), sonst genau eines
// (leere Liste, wenn es nicht diesem Kunden gehört).
async function devicesFor(pool, customerCentralId, { ref = null, now = Date.now() } = {}) {
  const central = String(customerCentralId || "");
  if (!central) return [];
  const only = ref === null ? null : Number(String(ref).slice(1));
  if (ref !== null && !REF_RE.test(String(ref))) return [];
  const { rows } = await pool.query(DEVICES_SQL, [central, only]);
  if (!rows.length) return [];
  const customerId = rows[0].customer_id;
  const deviceIds = rows.map((r) => r.id);

  const [agentRes, alertRes] = await Promise.all([
    pool.query(AGENTS_SQL, [deviceIds, customerId]),
    pool.query(ALERTS_SQL, [deviceIds, customerId]),
  ]);
  const agentByDevice = new Map(agentRes.rows.map((a) => [a.device_id, a]));
  const alertsByDevice = new Map(alertRes.rows.map((a) => [a.device_id, a.n]));
  const agentIds = agentRes.rows.map((a) => a.agent_id);

  let patchByAgent = new Map();
  let inventoryByAgent = new Map();
  let hardwareByAgent = new Map();
  if (agentIds.length) {
    const [patchRes, modelRes, hardware] = await Promise.all([
      pool.query(PATCHES_SQL, [agentIds]),
      pool.query(MODEL_SQL, [agentIds, customerId]),
      hardwareStore.byAgents(pool, agentIds),
    ]);
    patchByAgent = new Map(patchRes.rows.map((p) => [p.agent_id, p.n]));
    inventoryByAgent = new Map(modelRes.rows.map((m) => [m.agent_id, m]));
    hardwareByAgent = hardware;
  }

  return rows.map((row) => {
    const agent = agentByDevice.get(row.id) || null;
    return shapeDevice(row, {
      agent,
      alerts: alertsByDevice.get(row.id) || 0,
      pending: agent ? patchByAgent.get(agent.agent_id) || 0 : 0,
      inventory: agent ? inventoryByAgent.get(agent.agent_id) : null,
      hardware: agent ? hardwareByAgent.get(agent.agent_id) : null,
    }, { now });
  });
}

// Nur Dienst-Token von portal.
function callerOk(req) {
  return serviceAuth.authenticateService(req, { app: "doku", allow: ["portal"] }).ok;
}

function portalDevicesRouter({ express, getPool, contextSecret = () => process.env.PORTAL_CONTEXT_SECRET || "" }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "GET" || !callerOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const ctx = portalContext.verify(req.header("X-Portal-Context"), contextSecret());
    if (!ctx || !portalContext.hasSection(ctx, SECTION)) return res.status(404).json({ error: "Nicht gefunden" });
    req.portalCtx = ctx;
    next();
  });
  router.get("/devices", async (req, res) => {
    try {
      const devices = await devicesFor(getPool(), req.portalCtx.customerCentralId);
      res.json({ devices, generatedAt: new Date().toISOString() });
    } catch (err) {
      console.error("Portal-Geräte:", err.message);
      res.status(500).json({ error: "Geräte nicht lesbar." });
    }
  });
  router.get("/devices/:ref", async (req, res) => {
    if (!REF_RE.test(req.params.ref)) return res.status(404).json({ error: "Nicht gefunden" });
    try {
      const [device] = await devicesFor(getPool(), req.portalCtx.customerCentralId, { ref: req.params.ref });
      if (!device) return res.status(404).json({ error: "Nicht gefunden" });
      res.json({ device, generatedAt: new Date().toISOString() });
    } catch (err) {
      console.error("Portal-Gerät:", err.message);
      res.status(500).json({ error: "Gerät nicht lesbar." });
    }
  });
  router.use((req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  return router;
}

module.exports = { portalDevicesRouter, devicesFor, shapeDevice, stateOf, patchStateOf, ageOf, STATE_LABELS, PATCH_LABELS, REF_RE, SECTION };
