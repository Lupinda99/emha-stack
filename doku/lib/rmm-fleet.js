// rmm-fleet.js — Geräte-Lagebild fürs RMM (#/rmm/geraete, Kachel „Geräte mit Problemen").
//
// Auftrag 2026-09-28: „auf einen Blick sehen, wie, wo und was geht — pro Gerät". Eine Zeile je
// Gerät mit Agent: Zustand (Wort + Zeichen), Kunde/Standort, Auslastung, Sicherheit, Updates,
// Alarme und die konkreten Befunde als kurze Sätze. Die Bewertung ist reine Logik (classify) und
// deshalb ohne Datenbank testbar; die Abfrage holt je Gerät genau den neuesten Messwert.
"use strict";

const { alive } = require("./alive-customer");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const { DEVICE_IN_MAINTENANCE_SQL } = require("./maintenance");

// Dieselben Schwellen wie die Ressourcen-Kacheln der Geräteansicht (app.js resourcesHtml).
const LIMITS = { cpu: [80, 92], mem: [85, 95], disk: [85, 92] };
const ONLINE_MINUTES = 10;
const OFFLINE_MINUTES = 30;
const SEVERITY_RANK = { critical: 0, error: 1, warning: 2, info: 3 };
const STATE_RANK = { offline: 0, critical: 1, warning: 2, ok: 3 };
// Reihenfolge der Listen („Zustand" = Dringlichkeit, Abnahme Welle 2, H7): kritisch, Warnung/Hinweis, offline, in Ordnung. Ein
// Gerät, das online ist und etwas zu melden hat, rutscht so nicht hinter alle Offline-Geräte (im Bestand sind das die meisten).
const URGENCY_RANK = { critical: 0, warning: 1, offline: 2, ok: 3 };

function ageText(minutes) {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} Tagen`;
}

function worstDisk(disks) {
  let worst = null;
  for (const d of Array.isArray(disks) ? disks : []) {
    const total = Number(d && d.totalGb);
    const free = Number(d && d.freeGb);
    if (!(total > 0) || !Number.isFinite(free)) continue;
    const used = Math.round(((total - free) / total) * 100);
    if (!worst || used > worst.percent) worst = { drive: String(d.drive || ""), percent: used, freeGb: free };
  }
  return worst;
}

// Eine Zeile → Zustand + Befunde. `now` als Parameter, damit Tests nicht an der Uhr hängen.
function classify(row, now = Date.now()) {
  const issues = []; // { level: "critical"|"warning", text }
  const add = (level, text) => issues.push({ level, text });
  const seen = row.seen ? new Date(row.seen).getTime() : null;
  const minutes = seen === null ? Infinity : (now - seen) / 60000;
  const offline = minutes > OFFLINE_MINUTES;

  if (seen === null) add("critical", "hat sich noch nie gemeldet");
  else if (offline) add("critical", `offline seit ${ageText(minutes)}`);
  else if (minutes > ONLINE_MINUTES) add("warning", `letzter Kontakt vor ${ageText(minutes)}`);

  if (row.approval_pending_at) add("warning", "wartet auf Freigabe");
  else if (row.agent_status === "quarantined") add("warning", "in Quarantäne");

  if (row.open_alerts > 0) {
    const level = SEVERITY_RANK[row.worst_severity] <= 1 ? "critical" : "warning";
    add(level, `${row.open_alerts} ${row.open_alerts === 1 ? "offener Alarm" : "offene Alarme"}${row.worst_severity ? ` (${{ critical: "kritisch", error: "Fehler", warning: "Warnung", info: "Info" }[row.worst_severity] || row.worst_severity})` : ""}`);
  }

  const disk = worstDisk(row.disks);
  // Messwerte eines Geräts, das offline ist, sind alt — nur Befunde, die bis zur Rückkehr gelten.
  if (!offline) {
    if (disk && disk.percent >= LIMITS.disk[0]) add(disk.percent >= LIMITS.disk[1] ? "critical" : "warning", `Laufwerk ${disk.drive || "?"} ${disk.percent} % voll`);
    if (row.cpu_percent != null && row.cpu_percent >= LIMITS.cpu[1]) add("warning", `CPU ${Math.round(row.cpu_percent)} %`);
    if (row.mem_percent != null && row.mem_percent >= LIMITS.mem[1]) add("warning", `RAM ${Math.round(row.mem_percent)} %`);
  }
  if (row.defender_ok === false) add("critical", "Virenschutz aus");
  if (row.firewall_ok === false) add("critical", "Firewall aus");
  if (row.patches_open > 0) add("warning", `${row.patches_open} ${row.patches_open === 1 ? "Update" : "Updates"} offen`);
  if (row.pending_reboot === true || row.heartbeat_state === "pending_reboot") add("warning", "Neustart ausstehend");

  const state = offline ? "offline" : issues.some((i) => i.level === "critical") ? "critical" : issues.length ? "warning" : "ok";
  return {
    state,
    issues,
    disk,
    online: !offline && minutes <= ONLINE_MINUTES,
    lastSeenMinutes: Number.isFinite(minutes) ? Math.round(minutes) : null,
  };
}

// Reihenfolge der Liste: das Dringendste oben (URGENCY_RANK), bei Gleichstand mehr Befunde zuerst, dann Name.
function compareFleet(a, b) {
  return (URGENCY_RANK[a.state] - URGENCY_RANK[b.state])
    || (b.issues.length - a.issues.length)
    || String(a.name).localeCompare(String(b.name), "de");
}

// Review Abschluss-Fixrunde 3 M1: „Updates offen“ wie überall (lib/patch-states.js).
const { PENDING_PATCH_SQL } = require("./patch-states");

const FLEET_SQL = `
  SELECT gd.id, gd.name, NULLIF(btrim(gd.os), '') AS os, NULLIF(btrim(gd.geraetetyp), '') AS kind,
         gd.customer_id, c.name AS customer_name,
         COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
         a.id AS agent_id, a.agent_version, a.status AS agent_status, a.heartbeat_state, a.approval_pending_at,
         COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at) AS seen,
         m.cpu_percent, m.mem_percent, m.disks, m.defender_ok, m.firewall_ok, m.bitlocker, m.pending_reboot,
         COALESCE(al.n, 0) AS open_alerts, al.worst AS worst_severity, COALESCE(pt.n, 0) AS patches_open,
         ${DEVICE_IN_MAINTENANCE_SQL("gd")} AS in_maintenance
    FROM rmm_agents a
    JOIN general_devices gd ON gd.id = a.general_device_id
    JOIN customers c ON c.id = gd.customer_id
    LEFT JOIN locations l ON l.id = gd.location_id
    LEFT JOIN LATERAL (SELECT cpu_percent, mem_percent, disks, defender_ok, firewall_ok, bitlocker, pending_reboot
                         FROM rmm_device_metrics WHERE general_device_id = gd.id
                        ORDER BY collected_at DESC LIMIT 1) m ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS n,
                              (array_agg(severity ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END))[1] AS worst
                         FROM rmm_alerts WHERE general_device_id = gd.id AND status IN ('open', 'acknowledged')) al ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS n FROM rmm_device_patches dp
                        WHERE dp.agent_id = a.id AND dp.status IN (${PENDING_PATCH_SQL})) pt ON true
   WHERE a.status NOT IN ('revoked', 'disabled') AND ${alive("gd.customer_id", SYSTEM)}
   ORDER BY gd.id`;

// Übersicht, Filter und Blättern laden dasselbe Lagebild; 30 s Zwischenspeicher je Kunde (bzw.
// alle) halten das bei ein paar tausend Agenten bei einer Abfrage pro halbe Minute.
const CACHE_MS = 30000;
const cache = new Map();

// Kundenkreis (Rechte je Kunde): der Zwischenspeicher hält das Lagebild aller Kunden (SYSTEM, eine
// Abfrage für alle Benutzer); gefiltert wird beim Ausliefern mit opts.scope — PFLICHT (req.scope oder
// SYSTEM für Läufe ohne Benutzer). Ohne Kundenkreis wird geworfen, nie still alles geliefert.
async function loadFleet(pool, opts = {}) {
  const scope = opts.scope;
  if (!scope || typeof scope.filterRows !== "function") throw new TypeError("loadFleet: Kundenkreis fehlt (opts.scope)");
  const key = String(opts.customerId || "all");
  const hit = cache.get(key);
  if (!opts.now && hit && Date.now() - hit.at < CACHE_MS) return scope.filterRows(hit.items, "customerId");
  const items = await queryFleet(pool, opts);
  cache.set(key, { at: Date.now(), items });
  return scope.filterRows(items, "customerId");
}

async function queryFleet(pool, { customerId = null, now = Date.now() } = {}) {
  const sql = customerId ? FLEET_SQL.replace("ORDER BY gd.id", "AND gd.customer_id = $1 ORDER BY gd.id") : FLEET_SQL;
  const { rows } = await pool.query(sql, customerId ? [customerId] : []);
  return rows.map((r) => {
    const verdict = classify(r, now);
    return {
      id: r.id, name: r.name, os: r.os || "", kind: r.kind || "",
      customerId: r.customer_id, customerName: r.customer_name, location: r.location || "",
      agentVersion: r.agent_version || "",
      // Für Gesundheit und Filter (lib/rmm-health.js): welcher Agent, Freigabe, Quarantäne, Neustart, schlimmster Alarm.
      agentId: r.agent_id,
      pendingApproval: Boolean(r.approval_pending_at),
      quarantined: r.agent_status === "quarantined",
      pendingReboot: r.pending_reboot === true || r.heartbeat_state === "pending_reboot",
      worstSeverity: r.worst_severity || null,
      cpu: r.cpu_percent == null ? null : Math.round(r.cpu_percent),
      mem: r.mem_percent == null ? null : Math.round(r.mem_percent),
      disk: verdict.disk,
      defender: r.defender_ok, firewall: r.firewall_ok,
      bitlocker: r.bitlocker ? String(r.bitlocker).startsWith("Aktiv") : null,
      openAlerts: r.open_alerts, patchesOpen: r.patches_open,
      inMaintenance: r.in_maintenance === true,
      lastSeenAt: r.seen ? new Date(r.seen).toISOString() : null,
      ...verdict,
    };
  }).sort(compareFleet);
}

// Das Lagebild liefert je Agent eine Zeile — ein Gerät mit zwei Agenten zählt einmal, mit dem
// schlechteren Zustand (Review Abschluss-Fixrunde M2; dieselbe Regel wie fleetStateIndex in
// device-file-routes.js). Reihenfolge der Eingabe bleibt.
function dedupeByDevice(items) {
  const best = new Map();
  for (const i of items || []) {
    const prev = best.get(i.id);
    if (!prev || (STATE_RANK[i.state] ?? 9) < (STATE_RANK[prev.state] ?? 9)) best.set(i.id, i);
  }
  return [...best.values()];
}

// Betriebszustand (Ninja-Umbau Welle 2): Geräte mit Agent in vier Eimern — gesund, Aufmerksamkeit
// (Warnung), kritisch, offline. Grundlage der Leiste „Geräte-Betriebszustand" im RMM-Dashboard und im
// Kunden-Überblick; jede Zahl führt in die passend gefilterte Geräteliste.
function healthBuckets(items) {
  const out = { ok: 0, warning: 0, critical: 0, offline: 0 };
  for (const i of dedupeByDevice(items)) if (out[i.state] !== undefined) out[i.state] += 1;
  return out;
}

// Filter, Zähler je Zustand (für die Schalter) und eine Seite. device: genau ein Doku-Gerät (die
// Geräteseite holt ihre Zeile gezielt, statt nach dem Namen zu suchen — Review B, L5).
function pageFleet(items, { state = "", q = "", page = 1, pageSize = 100, device = null } = {}) {
  const needle = String(q || "").trim().toLowerCase();
  const deviceId = Number.parseInt(device, 10);
  const matchQ = (i) => !needle || [i.name, i.customerName, i.location, i.os].some((v) => String(v || "").toLowerCase().includes(needle));
  const searched = items.filter((i) => (!(deviceId > 0) || i.id === deviceId) && matchQ(i));
  const counts = { all: searched.length, problems: 0, offline: 0, critical: 0, warning: 0, ok: 0 };
  for (const i of searched) { counts[i.state] += 1; if (i.state !== "ok") counts.problems += 1; }
  const filtered = state === "problems" ? searched.filter((i) => i.state !== "ok")
    : STATE_RANK[state] !== undefined ? searched.filter((i) => i.state === state) : searched;
  const size = Math.min(500, Math.max(1, Number(pageSize) || 100));
  const p = Math.max(1, Number(page) || 1);
  return { items: filtered.slice((p - 1) * size, p * size), total: filtered.length, page: p, pageSize: size, counts };
}

module.exports = { classify, compareFleet, worstDisk, loadFleet, pageFleet, dedupeByDevice, healthBuckets, LIMITS };
