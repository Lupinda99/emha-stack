// rmm-health.js — Gesundheit der Geräte für RMM-Dashboard und Kunden-Überblick (Ninja-Umbau Welle 2, Paket C).
//
// Aus dem Geräte-Lagebild (lib/rmm-fleet.js, 30-s-Zwischenspeicher) und den Überwachungen (Datensicherung,
// Virenschutz, Software-Updates, Windows-Updates) entsteht EINMAL für alle Kunden:
//   - je Gerät mit Agent eine Liste von Merkern (`flags`, Schlüssel aus public/rmm-health-map.js), nach denen
//     die Gerätetabellen filtern (?filter=…),
//   - die Betriebszustands-Eimer (gesund · Aufmerksamkeit · kritisch · offline),
//   - die Zahlen der Karte „Gerätegesundheit" gesamt und je Kunde.
// Der Bereich (alle Kunden oder ein Kunde) filtert danach im Speicher — eine Anfrage je Seite, keine je Kunde.
//
// Der reine Teil (deviceFlags, tally, summaryFor, …) ist ohne Datenbank getestet (rmm-health.test.js). Die
// Überwachungen laden über dieselben Funktionen wie ihre Lagebild-Zusammenfassungen (backup-routes,
// av-routes, swupdates) — erst beim ersten Aufruf, damit dieses Modul ohne sie ladbar bleibt.
"use strict";

const fleet = require("./rmm-fleet");
const policies = require("../rmm/policies");
const policyStore = require("../rmm/policy-store");
const { alive } = require("./alive-customer");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const { PENDING_PATCH_SQL } = require("./patch-states");
const map = require("../public/rmm-health-map");

const CACHE_MS = 30000;
// „Neu laden" (?frisch=1) umgeht den Zwischenspeicher, aber höchstens alle 5 s: der Aufbau ist die schwerste Abfrage des Dashboards.
const FRESH_MIN_MS = 5000;
const SEEN_SQL = "COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)";
const STATE_KEY = { ok: "gesund", warning: "aufmerksamkeit", critical: "kritisch", offline: "offline" };
const STATE_KEYS = Object.values(STATE_KEY);

const isServer = (i) => /server/i.test(`${i.kind || ""} ${i.os || ""}`);

// Merker eines Geräts. x = Überwachungen zu seinem Agenten: { backup: {failed, overdue, warning},
// av: {noEffective, outdated, threatsOpen}, sw: {open, failed}, wuFailed }.
function deviceFlags(item, x = {}) {
  const f = [];
  if (STATE_KEY[item.state]) f.push(STATE_KEY[item.state]);
  if (item.online) f.push("online");
  if (item.state === "offline" && isServer(item)) f.push("server-offline");
  if (item.patchesOpen > 0) f.push("updates");
  if (item.pendingReboot) f.push("neustart");
  if (item.inMaintenance) f.push("wartung");
  if (item.pendingApproval) f.push("freigabe");
  if (item.quarantined) f.push("quarantaene");
  if (x.wuFailed > 0) f.push("wu-fehler");
  if (x.backup) {
    if (x.backup.failed + x.backup.overdue > 0) f.push("backup");
    if (x.backup.warning > 0) f.push("backup-warnung");
  }
  if (x.av) {
    if (x.av.noEffective) f.push("av-fehlt");
    if (x.av.threatsOpen > 0) f.push("av-bedrohung");
    if (x.av.outdated) f.push("av-veraltet");
  }
  if (x.sw) {
    if (x.sw.open > 0) f.push("sw-updates");
    if (x.sw.failed > 0) f.push("sw-fehler");
  }
  return f;
}

// Lagebild-Zeilen (je Agent) → je Gerät eine Zeile mit Merkern. Ein Gerät mit zwei Agenten zählt
// einmal, mit dem schlechteren Zustand und den Merkern beider.
function withFlags(rows, extras = {}) {
  const flagged = (rows || []).map((i) => {
    const a = i.agentId;
    const x = {
      backup: extras.backup && extras.backup.get(a), av: extras.av && extras.av.get(a),
      sw: extras.sw && extras.sw.get(a), wuFailed: (extras.wuFailed && extras.wuFailed.get(a)) || 0,
    };
    return { ...i, flags: deviceFlags(i, x) };
  });
  const byDevice = new Map();
  for (const i of flagged) {
    const prev = byDevice.get(i.id);
    if (!prev) { byDevice.set(i.id, i); continue; }
    const worse = fleet.dedupeByDevice([prev, i])[0] === i ? i : prev;
    // Zustandsmerker gelten für den schlechteren Agenten, alle anderen Merker beider.
    const own = STATE_KEY[worse.state];
    worse.flags = [...new Set([...prev.flags, ...i.flags])].filter((f) => f === own || !STATE_KEYS.includes(f));
    byDevice.set(i.id, worse);
  }
  return [...byDevice.values()];
}

// Zahlen einer Menge Geräte: Eimer, Zahl der Geräte je Merker.
function tally(items) {
  const buckets = { ok: 0, warning: 0, critical: 0, offline: 0 };
  const counts = {};
  for (const i of items) {
    if (buckets[i.state] !== undefined) buckets[i.state] += 1;
    for (const f of i.flags || []) counts[f] = (counts[f] || 0) + 1;
  }
  return { devices: items.length, buckets, counts };
}

const EMPTY_AGENTS = { total: 0, online: 0, service: 0, unlinked: 0, pending: 0, quarantined: 0 };
const EMPTY_ALERTS = { critical: 0, warning: 0, info: 0 };

// Dringlichkeit einer Kundenzeile wie bei den Geräten (lib/rmm-fleet.js URGENCY_RANK): kritisch, Warnung, offline (je mehr zuerst),
// dann Name — ein Kunde mit einem Hinweis steht vor einem, bei dem nur Geräte aus sind.
function compareCustomers(a, b) {
  return (b.buckets.critical - a.buckets.critical) || (b.buckets.warning - a.buckets.warning)
    || (b.buckets.offline - a.buckets.offline) || String(a.name).localeCompare(String(b.name), "de");
}

// Die Zahlen, die eine Zeile der Karte zeigt (Schlüssel wie in rmm-health-map.js). Zeilen, deren Zahl kein
// Gerät zählt (Alarme, Agenten, Inventar, Gerät × Update), tragen ihre eigene Einheit; alles andere ist
// die Zahl der Geräte in der Liste, auf die die Zeile führt.
function valuesOf({ counts, agents, alerts, inventory, units }) {
  const v = { ...counts };
  v["alarme-kritisch"] = alerts.critical;
  v["alarme-warnung"] = alerts.warning;
  v["alarme-hinweis"] = alerts.info;
  v.freigabe = agents.pending;
  v.quarantaene = agents.quarantined;
  v["ohne-geraet"] = agents.unlinked;
  v.inventar = inventory;
  v.agenten = agents.total;
  v.updates = units.updates;
  v["sw-updates"] = units.swUpdates;
  for (const r of map.ROWS) if (!(r.key in v) && r.kind !== "config") v[r.key] = 0;
  return v;
}

// Bereich → Antwort der Route. health = Ergebnis von buildHealth; customerId null = alle Kunden.
function summaryFor(health, customerId = null) {
  const id = customerId === null ? null : Number(customerId);
  const items = id === null ? health.items : health.items.filter((i) => i.customerId === id);
  const t = tally(items);
  const pick = (m) => (id === null ? null : m.get(id));
  const sumOf = (m, pickField) => [...m.values()].reduce((n, x) => n + pickField(x), 0);
  const agents = id === null
    ? [...health.agents.values()].reduce((acc, a) => { for (const k of Object.keys(acc)) acc[k] += a[k]; return acc; }, { ...EMPTY_AGENTS })
    : { ...EMPTY_AGENTS, ...(pick(health.agents) || {}) };
  const alerts = id === null
    ? [...health.alerts.values()].reduce((acc, a) => { for (const k of Object.keys(acc)) acc[k] += a[k]; return acc; }, { ...EMPTY_ALERTS })
    : { ...EMPTY_ALERTS, ...(pick(health.alerts) || {}) };
  const inventory = id === null ? sumOf(health.inventory, (n) => n) : pick(health.inventory) || 0;
  const units = id === null
    ? { updates: sumOf(health.patchUnits, (n) => n), swUpdates: sumOf(health.swUnits, (n) => n) }
    : { updates: pick(health.patchUnits) || 0, swUpdates: pick(health.swUnits) || 0 };
  const docDevices = id === null ? sumOf(health.docDevices, (n) => n) : pick(health.docDevices) || 0;
  const out = {
    generatedAt: health.generatedAt, customerId: id,
    devices: docDevices, agentDevices: t.devices, agents, buckets: t.buckets, counts: t.counts,
    values: valuesOf({ counts: t.counts, agents, alerts, inventory, units }),
    units, available: health.available,
    alerts: { ...alerts, total: alerts.critical + alerts.warning + alerts.info },
  };
  if (id === null) {
    out.customers = [...health.names.keys()].map((cid) => {
      const mine = tally(health.items.filter((i) => i.customerId === cid));
      const ag = { ...EMPTY_AGENTS, ...(health.agents.get(cid) || {}) };
      const al = { ...EMPTY_ALERTS, ...(health.alerts.get(cid) || {}) };
      const inv = health.inventory.get(cid) || 0;
      const un = { updates: health.patchUnits.get(cid) || 0, swUpdates: health.swUnits.get(cid) || 0 };
      return {
        id: cid, name: health.names.get(cid), devices: health.docDevices.get(cid) || 0, agentDevices: mine.devices,
        agents: ag, buckets: mine.buckets, counts: mine.counts, alerts: al,
        values: valuesOf({ counts: mine.counts, agents: ag, alerts: al, inventory: inv, units: un }),
      };
    }).sort(compareCustomers);
  }
  return out;
}

// --- Richtlinien gesammelt --------------------------------------------------------------------------------

// Wirksame Richtlinie eines Agenten ohne Abfrage je Agent: alle Richtlinienzeilen einmal laden, die fünf Ebenen im
// Speicher wählen wie policy-store.loadLayers (Rolle, Kunde, Standort — der des verknüpften Geräts geht vor —, Gerät)
// und wie policies.effectivePolicy vererben, gemerkt je Rolle/Kunde/Standort/Gerät. Gleiches Ergebnis wie
// policyStore.effectiveForAgent (DB-Test), aber eine Abfrage statt einer je Agent (Review Welle 2, N1).
function bulkPolicyResolver(policyRows) {
  const cache = new Map();
  return function effectiveOf(a) {
    const role = policyStore.roleOf(a);
    const loc = a.device_location_id != null ? a.device_location_id : (a.location_id || 0);
    const key = `${role}|${a.customer_id || 0}|${loc}|${a.general_device_id || 0}`;
    let eff = cache.get(key);
    if (!eff) {
      const layers = policyRows.filter((p) => (
        p.scope === "global"
        || (p.scope === "role" && p.role === role)
        || (p.scope === "customer" && p.customer_id === (a.customer_id || 0))
        || (p.scope === "location" && p.location_id === loc)
        || (p.scope === "device" && p.general_device_id === (a.general_device_id || 0))
      )).map((p) => ({ scope: p.scope, label: "", role: p.role || null, settings: p.settings || {} }));
      eff = { role, layers, ...policies.effectivePolicy(layers) };
      cache.set(key, eff);
    }
    return eff;
  };
}

// --- Laden ------------------------------------------------------------------------------------------

// Kundenkreis: loadBase/loadExtras/buildHealth rechnen EINMAL für alle Kunden (SYSTEM) — der
// Zwischenspeicher ist für alle Benutzer derselbe. Jede Auslieferung an einen Benutzer geht durch
// scopeHealth()/loadFlaggedFleet() mit dessen Kundenkreis.
async function loadBase(pool) {
  const [agentsRes, alertsRes, docRes, invRes, patchRes, failedRes] = await Promise.all([
    pool.query(
      `SELECT a.customer_id, c.name,
              count(*)::int AS total,
              count(*) FILTER (WHERE ${SEEN_SQL} > now() - interval '10 minutes')::int AS online,
              count(*) FILTER (WHERE a.service_mode)::int AS service,
              count(*) FILTER (WHERE a.general_device_id IS NULL)::int AS unlinked,
              count(*) FILTER (WHERE a.approval_pending_at IS NOT NULL)::int AS pending,
              count(*) FILTER (WHERE a.status = 'quarantined')::int AS quarantined
         FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE a.status NOT IN ('revoked', 'disabled')
        GROUP BY a.customer_id, c.name`),
    pool.query(
      `SELECT customer_id, severity, count(*)::int AS n FROM rmm_alerts
        WHERE status IN ('open', 'acknowledged') AND ${alive("customer_id", SYSTEM)} GROUP BY customer_id, severity`),
    pool.query(`SELECT customer_id, count(*)::int AS n FROM general_devices WHERE ${alive("customer_id", SYSTEM)} GROUP BY customer_id`),
    pool.query(
      `SELECT customer_id, count(*)::int AS n FROM rmm_inventory_uploads
        WHERE status = 'pending' AND ${alive("customer_id", SYSTEM)} GROUP BY customer_id`),
    pool.query(
      `SELECT a.customer_id, count(*)::int AS n FROM rmm_device_patches p
         JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
        WHERE p.status IN (${PENDING_PATCH_SQL}) AND ${alive("a.customer_id", SYSTEM)} GROUP BY a.customer_id`),
    pool.query(
      `SELECT p.agent_id, count(*)::int AS n FROM rmm_device_patches p
         JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
        WHERE p.status = 'failed' AND ${alive("a.customer_id", SYSTEM)} GROUP BY p.agent_id`),
  ]);
  const names = new Map();
  const agents = new Map();
  for (const r of agentsRes.rows) {
    names.set(r.customer_id, r.name);
    agents.set(r.customer_id, { total: r.total, online: r.online, service: r.service, unlinked: r.unlinked, pending: r.pending, quarantined: r.quarantined });
  }
  const alerts = new Map();
  for (const r of alertsRes.rows) {
    if (!alerts.has(r.customer_id)) alerts.set(r.customer_id, { ...EMPTY_ALERTS });
    const a = alerts.get(r.customer_id);
    if (r.severity === "critical" || r.severity === "error") a.critical += r.n;
    else if (r.severity === "warning") a.warning += r.n;
    else a.info += r.n;
  }
  return {
    names, agents, alerts,
    docDevices: new Map(docRes.rows.map((r) => [r.customer_id, r.n])),
    inventory: new Map(invRes.rows.map((r) => [r.customer_id, r.n])),
    patchUnits: new Map(patchRes.rows.map((r) => [r.customer_id, r.n])),
    wuFailed: new Map(failedRes.rows.map((r) => [r.agent_id, r.n])),
  };
}

// Überwachungen mit denselben Funktionen wie ihre Lagebild-Zusammenfassungen; jede darf ausfallen
// (dann fehlen ihre Zeilen, das Übrige bleibt).
async function loadExtras(pool, log = console) {
  const out = { backup: new Map(), av: new Map(), sw: new Map(), swUnits: new Map(), available: { backup: false, av: false, sw: false } };
  const safe = async (name, fn) => { try { await fn(); } catch (err) { log.error(`rmm-health ${name}:`, err.message); } };
  // Eine Abfrage für alle Richtlinien statt einer je Agent; fällt sie aus, rechnen die Überwachungen wie bisher je Agent.
  let effectiveOf = null;
  await safe("policies", async () => {
    effectiveOf = bulkPolicyResolver((await pool.query(`SELECT scope, role, customer_id, location_id, general_device_id, settings FROM rmm_policies`)).rows);
  });
  await Promise.all([
    safe("backup", async () => {
      const backupRoutes = require("../rmm/backup-routes");
      const agents = (await pool.query(
        `SELECT a.*, gd.name AS device_name, gd.location_id AS device_location_id, c.name AS customer_name FROM rmm_agents a
           JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
           LEFT JOIN general_devices gd ON gd.id = a.general_device_id
          WHERE a.status = 'active' AND EXISTS (SELECT 1 FROM rmm_backup_jobs j WHERE j.agent_id = a.id)`)).rows;
      const { jobs } = await backupRoutes.loadJobs(pool, agents, { withStrip: false, effectiveOf });
      for (const j of jobs) {
        if (!out.backup.has(j.agentId)) out.backup.set(j.agentId, { failed: 0, overdue: 0, warning: 0 });
        const b = out.backup.get(j.agentId);
        if (j.status === "failed" || j.status === "overdue" || j.status === "warning") b[j.status] += 1;
      }
      out.available.backup = jobs.length > 0;
    }),
    safe("av", async () => {
      const avRoutes = require("../rmm/av-routes");
      const agents = (await pool.query(
        `SELECT a.*, gd.name AS device_name, gd.location_id AS device_location_id, c.name AS customer_name FROM rmm_agents a
           JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
           JOIN rmm_av_agents v ON v.agent_id = a.id AND v.last_result_at IS NOT NULL
           LEFT JOIN general_devices gd ON gd.id = a.general_device_id
          WHERE a.status = 'active'`)).rows;
      const list = await avRoutes.loadAgents(pool, agents, { effectiveOf });
      for (const a of list) {
        out.av.set(a.agentId, { noEffective: a.status === "none" || a.status === "rtp_off", outdated: a.status === "outdated", threatsOpen: a.threats.open });
      }
      out.available.av = list.length > 0;
    }),
    safe("sw", async () => {
      const swupdates = require("../rmm/swupdates");
      const rows = (await pool.query(
        `SELECT s.agent_id, a.customer_id, s.status, s.source, s.package_id, s.available, s.truncated, s.pinned
           FROM rmm_swupdate_state s
           JOIN rmm_agents a ON a.id = s.agent_id AND a.status = 'active'
           JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
          WHERE s.status IN ('detected', 'failed')`)).rows;
      const byAgent = new Map();
      for (const r of rows) {
        if (!byAgent.has(r.agent_id)) byAgent.set(r.agent_id, { customerId: r.customer_id, rows: [] });
        byAgent.get(r.agent_id).rows.push(r);
      }
      for (const [agentId, x] of byAgent) {
        const c = swupdates.countOpen(x.rows);
        out.sw.set(agentId, { open: c.open, failed: c.failed });
        out.swUnits.set(x.customerId, (out.swUnits.get(x.customerId) || 0) + c.open);
      }
      out.available.sw = true;
    }),
  ]);
  return out;
}

// Alles zusammen, einmal für alle Kunden. opts.fresh: auch das Lagebild neu laden (statt aus dessen 30-s-Speicher).
async function buildHealth(pool, opts = {}) {
  const now = opts.now || Date.now();
  const log = opts.log || console;
  const [base, rows, extras] = await Promise.all([loadBase(pool), fleet.loadFleet(pool, opts.now || opts.fresh ? { now, scope: SYSTEM } : { scope: SYSTEM }), loadExtras(pool, log)]);
  return {
    generatedAt: new Date(now).toISOString(),
    items: withFlags(rows, { backup: extras.backup, av: extras.av, sw: extras.sw, wuFailed: base.wuFailed }),
    names: base.names, agents: base.agents, alerts: base.alerts, docDevices: base.docDevices, inventory: base.inventory,
    patchUnits: base.patchUnits, swUnits: extras.swUnits, available: extras.available,
  };
}

let cache = null;   // { at, promise }
// 30 s Zwischenspeicher; eine gleichzeitige zweite Anfrage wartet auf dieselbe Abfrage. Fehler bleiben nicht hängen.
// opts.fresh („Neu laden"): neu aufbauen und den Speicher aktualisieren — außer der Stand ist jünger als freshMinMs (Vorgabe 5 s).
function loadHealth(pool, opts = {}) {
  const age = cache ? Date.now() - cache.at : Infinity;
  const min = opts.freshMinMs === undefined ? FRESH_MIN_MS : opts.freshMinMs;
  if (!opts.now && cache && age < CACHE_MS && !(opts.fresh && age >= min)) return cache.promise;
  const promise = buildHealth(pool, opts);
  if (!opts.now) {
    cache = { at: Date.now(), promise };
    promise.catch(() => { if (cache && cache.promise === promise) cache = null; });
  }
  return promise;
}
function resetHealthCache() { cache = null; }

// Geräte (Lagebild-Zeilen mit Merkern) eines Bereichs — für /api/rmm/fleet?flags=1 und die globale Liste.
// scope (Pflicht): Kundenkreis des Aufrufers (req.scope) oder SYSTEM.
async function loadFlaggedFleet(pool, { customerId = null, scope } = {}) {
  if (!scope || typeof scope.filterRows !== "function") throw new TypeError("loadFlaggedFleet: Kundenkreis fehlt (scope)");
  const health = await loadHealth(pool);
  const items = customerId ? health.items.filter((i) => i.customerId === Number(customerId)) : health.items;
  return scope.filterRows(items, "customerId");
}

// Lagebild auf den Kundenkreis eines Benutzers zuschneiden (Rechte je Kunde): Geräte und alle Maps je
// Kunde nur für sichtbare Kunden; wuFailed/available tragen keinen Kundenbezug (je Agent bzw. global).
// Unbeschränkt: dasselbe Objekt (keine Kopie, kein Unterschied zur bisherigen Antwort).
function scopeHealth(health, scope) {
  if (!scope || typeof scope.has !== "function") throw new TypeError("scopeHealth: Kundenkreis fehlt (scope)");
  if (scope.all) {
    // Probebetrieb (log): melden, was der strenge Kreis verbergen würde — ohne etwas wegzulassen.
    if (scope.strict !== scope) scope.filterRows(health.items, "customerId");
    return health;
  }
  const keep = (m) => new Map([...m].filter(([cid]) => scope.has(cid)));
  return {
    ...health,
    items: scope.filterRows(health.items, "customerId"),
    names: keep(health.names), agents: keep(health.agents), alerts: keep(health.alerts), docDevices: keep(health.docDevices),
    inventory: keep(health.inventory), patchUnits: keep(health.patchUnits), swUnits: keep(health.swUnits),
  };
}

// Schlüssel g<id> der Geräte mit einem Merker (globale Liste, ?filter=).
function keysWithFlag(items, flag) {
  return (items || []).filter((i) => (i.flags || []).includes(flag)).map((i) => `g${i.id}`);
}

module.exports = {
  deviceFlags, withFlags, tally, summaryFor, valuesOf, compareCustomers, isServer, bulkPolicyResolver,
  loadHealth, loadFlaggedFleet, scopeHealth, resetHealthCache, keysWithFlag,
};
