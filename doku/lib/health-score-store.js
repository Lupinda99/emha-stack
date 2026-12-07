// health-score-store.js — Gesundheitsscore aus der Datenbank (Paket D1, 2026-10-01).
//
// Sammelt je Agent die Eingaben für lib/health-score.js (die Berechnung selbst ist rein und dort
// getestet), schreibt die Tageswerte (rmm_health_daily, rmm_health_customer_daily, Migration 065) und
// liest sie für Geräteseite, Kundenakte, Lagebild, Kundenstamm-Kachel und Attention.
//
// Welche Geräte zählen: aktive Agenten (nicht in Quarantäne, nicht auf Freigabe wartend) lebender
// Kunden. Ein bewusst ohne Agent geführtes Gerät (general_devices.rmm_exempt, Migration 060) bekommt
// seinen eigenen Wert, fließt aber weder ins Kundenmittel noch ins Lagebild ein. Zwei Agenten an
// einem Gerät zählen im Kundenmittel einmal, mit dem schlechteren Wert.
//
// Tagesjob: 05:30 Berlin; fehlt beim Start schon der Wert von gestern, sofort (Nachholen). Ein
// zweiter Lauf am selben Tag überschreibt die Tageszeile (idempotent). Fällt ein Gerät dabei unter
// 60, entsteht einmal device.health_dropped — nie für Demo-Kunden, nie ohne Vortageswert.
"use strict";

const hs = require("./health-score");
const { alive } = require("./alive-customer");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const { PENDING_PATCH_SQL } = require("./patch-states");
const maintenance = require("./maintenance");
const { DEVICE_IN_MAINTENANCE_SQL } = maintenance;
const { safeDateSql } = require("./field-validate");

const DAY_MS = 86400000;
const HISTORY_DAYS = 30;
const RUN_AT_MINUTES = 5 * 60 + 30;
// Advisory-Lock des Tagesjobs (eigener Schlüssel; zwei Prozesse rechnen nie gleichzeitig).
const LOCK = 74265001;
const SEEN_SQL = "COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)";
// Kritische/wichtige Updates (MsrcSeverity), die zählen, solange sie ausstehen.
const HIGH_SEVERITY_SQL = "p.severity IN ('Critical', 'Important')";

const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const iso = (v) => (v ? new Date(v).toISOString() : null);
// Tage kommen als Text aus der Datenbank (to_char), nie als Date — pg legte DATE sonst in die lokale Zeitzone.
const dayText = (v) => String(v).slice(0, 10);

// Agenten, die einen Wert bekommen. agentIds/customerId schränken ein (null = alle).
async function loadAgents(db, { agentIds = null, customerId = null } = {}) {
  const { rows } = await db.query(
    `SELECT a.id, a.customer_id, a.location_id, a.general_device_id, a.hostname, a.os, a.device_type, a.role, a.detected_role,
            a.enrolled_at, ${SEEN_SQL} AS seen, c.name AS customer_name,
            gd.name AS device_name, gd.location_id AS device_location_id, COALESCE(gd.rmm_exempt, false) AS exempt,
            CASE WHEN gd.id IS NULL THEN false ELSE ${DEVICE_IN_MAINTENANCE_SQL("gd")} END AS in_maintenance,
            COALESCE(${safeDateSql("gd.warranty_until")} < CURRENT_DATE, false) AS warranty_expired
       FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE a.status = 'active' AND a.approval_pending_at IS NULL
        AND ($1::int[] IS NULL OR a.id = ANY($1::int[]))
        AND ($2::int IS NULL OR a.customer_id = $2::int)
      ORDER BY a.id`,
    [agentIds, customerId]);
  return rows;
}

// Anteil der Stunden ohne Messwerte in den letzten 7 Tagen (Stundenwerte aus retention.js). Ganz ohne
// Stundenwerte keine Aussage: entweder sammelt das Gerät keine Messwerte, oder es ist die ganze Woche
// aus — das sagt schon „offline seit …". Ein Agent, der jünger als ein Tag ist, ebenfalls nicht.
//
// Wartung-Delta (Paket G1): ein Gerät, das in einem Wartungsfenster bewusst aus war (Migration, Umzug), ist nicht
// unzuverlässig. Mit opts.windows ([{ from, to }] aus maintenance.windowsForDevices) und opts.hourStarts (die
// Stunden mit Messwerten) zählen die Stunden, die ein Fenster auch nur berührt, weder als erwartet noch als
// online. Bleiben so weniger als 24 erwartete Stunden übrig oder wurde außerhalb der Fenster nie gemessen, gibt
// es keine Aussage (statt 100 % offline). Ohne Fenster oder Stundenliste gilt die bisherige Rechnung.
function offlineShare(hours, agent, now, { windows = [], hourStarts = null } = {}) {
  if (!(hours > 0)) return null;
  const enrolled = agent.enrolled_at ? new Date(agent.enrolled_at).getTime() : now - 7 * DAY_MS;
  const expected = Math.min(168, Math.floor((now - enrolled) / 3600000));
  if (expected < 24) return null;
  const spans = (windows || []).map((w) => [new Date(w.from).getTime(), new Date(w.to).getTime()]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a);
  if (!spans.length || !hourStarts) return Math.max(0, Math.min(1, 1 - hours / expected));
  const top = Math.floor(now / 3600000) * 3600000;
  const online = new Set(hourStarts.map((h) => new Date(h).getTime()));
  let want = 0, got = 0;
  for (let k = 1; k <= expected; k += 1) {
    const start = top - k * 3600000;
    const end = start + 3600000;
    if (spans.some(([a, b]) => a < end && b > start)) continue;
    want += 1;
    if (online.has(start)) got += 1;
  }
  if (want < 24 || !(got > 0)) return null;
  return Math.max(0, Math.min(1, 1 - got / want));
}

async function loadInputs(db, agents, { now = Date.now() } = {}) {
  const ids = agents.map((a) => a.id);
  const devs = [...new Set(agents.map((a) => a.general_device_id).filter(Boolean))];
  const at = new Date(now);
  if (!ids.length) return new Map();
  const [hourlyRes, patchRes, avRes, threatRes, policyRes, backupRes, metricRes, alertRes, windowMap] = await Promise.all([
    db.query(
      `SELECT general_device_id AS id, count(*) FILTER (WHERE samples > 0)::int AS hours,
              COALESCE(array_agg(hour) FILTER (WHERE samples > 0), '{}') AS hour_list
         FROM rmm_device_metrics_hourly
        WHERE general_device_id = ANY($1::int[])
          AND hour >= date_trunc('hour', $2::timestamptz) - interval '168 hours' AND hour < date_trunc('hour', $2::timestamptz)
        GROUP BY general_device_id`, [devs, at]),
    // Abgelehnte Updates zählen nicht: die Entscheidung des Kunden geht vor der globalen.
    db.query(
      `SELECT p.agent_id,
              count(*) FILTER (WHERE ${HIGH_SEVERITY_SQL} AND p.status IN (${PENDING_PATCH_SQL}) AND p.first_seen_at < $2::timestamptz - interval '30 days')::int AS high_over30,
              count(*) FILTER (WHERE ${HIGH_SEVERITY_SQL} AND p.status IN (${PENDING_PATCH_SQL}) AND p.first_seen_at < $2::timestamptz - interval '7 days')::int AS high_over7,
              count(*) FILTER (WHERE p.status = 'failed')::int AS failed
         FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id
        WHERE p.agent_id = ANY($1::int[]) AND p.status IN (${PENDING_PATCH_SQL})
          AND COALESCE(
                (SELECT pa.decision FROM rmm_patch_approvals pa WHERE pa.update_id = p.update_id AND pa.customer_id = a.customer_id ORDER BY pa.id DESC LIMIT 1),
                (SELECT pa.decision FROM rmm_patch_approvals pa WHERE pa.update_id = p.update_id AND pa.customer_id IS NULL ORDER BY pa.id DESC LIMIT 1),
                '') <> 'declined'
        GROUP BY p.agent_id`, [ids, at]),
    db.query(`SELECT * FROM rmm_av_agents WHERE agent_id = ANY($1::int[])`, [ids]),
    db.query(`SELECT agent_id, status, detected_at FROM rmm_av_threats WHERE agent_id = ANY($1::int[]) AND detected_at > $2::timestamptz - interval '30 days'`, [ids, at]),
    db.query(`SELECT scope, role, customer_id, location_id, general_device_id, settings FROM rmm_policies`),
    // Überwachte Aufträge eines Agenten, dessen Backup-Überwachung nicht abgeschaltet ist.
    db.query(
      `SELECT j.agent_id, count(*)::int AS jobs, count(*) FILTER (WHERE j.last_result = 'failed')::int AS failed,
              max(EXTRACT(EPOCH FROM ($2::timestamptz - COALESCE(j.last_success_at, j.first_seen_at))) / 86400) AS stale_days
         FROM rmm_backup_jobs j
        WHERE j.agent_id = ANY($1::int[]) AND j.monitored AND NOT j.missing
          AND NOT EXISTS (SELECT 1 FROM rmm_backup_agents b WHERE b.agent_id = j.agent_id AND NOT b.monitoring)
        GROUP BY j.agent_id`, [ids, at]),
    // Letzter Messwert je Gerät (Laufwerke, Neustart) und — steht ein Neustart aus — seit wann ununterbrochen.
    db.query(
      `SELECT d.id, m.disks, m.pending_reboot,
              CASE WHEN m.pending_reboot THEN (
                SELECT min(x.collected_at) FROM rmm_device_metrics x
                 WHERE x.general_device_id = d.id
                   AND x.collected_at > COALESCE((SELECT max(y.collected_at) FROM rmm_device_metrics y
                                                   WHERE y.general_device_id = d.id AND y.pending_reboot IS NOT TRUE), '-infinity'::timestamptz))
              END AS reboot_since
         FROM unnest($1::int[]) AS d(id)
         JOIN LATERAL (SELECT disks, pending_reboot FROM rmm_device_metrics WHERE general_device_id = d.id ORDER BY collected_at DESC LIMIT 1) m ON true`, [devs]),
    db.query(
      `SELECT general_device_id AS id,
              count(*) FILTER (WHERE severity IN ('critical', 'error'))::int AS high,
              count(*) FILTER (WHERE severity = 'warning')::int AS medium
         FROM rmm_alerts
        WHERE general_device_id = ANY($1::int[]) AND status IN ('open', 'acknowledged')
        GROUP BY general_device_id`, [devs]),
    // Wartungsfenster der letzten 7 Tage je Gerät: diese Stunden zählen im Offline-Anteil nicht mit.
    devs.length ? maintenance.windowsForDevices(db, devs, { from: new Date(now - 168 * 3600000 - 3600000), to: at }) : new Map(),
  ]);

  const hourly = new Map(hourlyRes.rows.map((r) => [r.id, r.hours]));
  const hourLists = new Map(hourlyRes.rows.map((r) => [r.id, r.hour_list]));
  const patches = new Map(patchRes.rows.map((r) => [r.agent_id, { highOver30: r.high_over30, highOver7: r.high_over7, failed: r.failed }]));
  const backups = new Map(backupRes.rows.map((r) => [r.agent_id, { jobs: r.jobs, failed: r.failed, staleDays: num(r.stale_days) }]));
  const metrics = new Map(metricRes.rows.map((r) => [r.id, r]));
  const alerts = new Map(alertRes.rows.map((r) => [r.id, { high: r.high, medium: r.medium }]));
  const threats = new Map();
  for (const t of threatRes.rows) {
    if (!threats.has(t.agent_id)) threats.set(t.agent_id, []);
    threats.get(t.agent_id).push(t);
  }
  // Virenschutz wie die Überwachung selbst: wirksame Richtlinie je Agent (eine Abfrage für alle) und av.evaluate.
  const av = require("../rmm/av");
  const { bulkPolicyResolver } = require("./rmm-health");
  const effectiveOf = bulkPolicyResolver(policyRes.rows);
  const avRows = new Map(avRes.rows.map((r) => [r.agent_id, r]));
  // Grundschutz (Paket G2): Abzüge aus dem gespeicherten Abgleich (verbotene/fehlende Software, Verschlüsselung).
  const grundschutz = await require("./compliance-store").scoreInputs(db, ids);

  const out = new Map();
  for (const a of agents) {
    const m = a.general_device_id ? metrics.get(a.general_device_id) : null;
    let avInput = null;
    const row = avRows.get(a.id);
    if (row) {
      const v = av.evaluate(row, { values: effectiveOf(a).values, now: at });
      avInput = { status: v.status, threatsOpen: av.threatSummary(threats.get(a.id) || [], { now: at }).open, sigAgeDays: v.sig ? v.sig.ageDays : null };
    }
    const rebootSince = m && m.reboot_since ? new Date(m.reboot_since).getTime() : null;
    out.set(a.id, {
      lastSeenAt: iso(a.seen),
      inMaintenance: a.in_maintenance === true,
      offlineShare7d: a.general_device_id
        ? offlineShare(hourly.get(a.general_device_id) || 0, a, now, { windows: windowMap.get(a.general_device_id) || [], hourStarts: hourLists.get(a.general_device_id) || [] })
        : null,
      patches: patches.get(a.id) || null,
      av: avInput,
      backup: backups.get(a.id) || null,
      systemDisk: m ? hs.systemDisk(m.disks) : null,
      alerts: a.general_device_id ? alerts.get(a.general_device_id) || null : null,
      pendingRebootDays: rebootSince !== null ? (now - rebootSince) / DAY_MS : null,
      warrantyExpired: a.warranty_expired === true,
      grundschutz: grundschutz.get(a.id) || null,
    });
  }
  return out;
}

function shape(a, result) {
  return {
    agentId: a.id, customerId: a.customer_id, customerName: a.customer_name, deviceId: a.general_device_id || null,
    name: a.device_name || a.hostname || `Agent ${a.id}`, exempt: a.exempt === true, ...result,
  };
}

// Werte jetzt, ohne zu speichern (Geräteseite, Kunde ohne Tageswert, Lagebild vor dem ersten Lauf).
async function computeLive(db, { agentIds = null, customerId = null, now = Date.now() } = {}) {
  const agents = await loadAgents(db, { agentIds, customerId });
  const inputs = await loadInputs(db, agents, { now });
  return agents.map((a) => shape(a, hs.computeScore(inputs.get(a.id), { now })));
}

// Kundenmittel je Kunde: ohne ausgenommene Geräte, ein Gerät mit zwei Agenten einmal (schlechterer Wert).
function aggregateCustomers(rows) {
  const perCustomer = new Map();
  for (const r of rows) {
    if (r.exempt) continue;
    if (!perCustomer.has(r.customerId)) perCustomer.set(r.customerId, new Map());
    const key = r.deviceId ? `g${r.deviceId}` : `a${r.agentId}`;
    const m = perCustomer.get(r.customerId);
    if (!m.has(key) || r.score < m.get(key)) m.set(key, r.score);
  }
  const out = new Map();
  for (const [cid, m] of perCustomer) {
    const c = hs.customerScore([...m.values()]);
    if (c) out.set(cid, c);
  }
  return out;
}

// --- Tagesjob ---------------------------------------------------------------------------------------

async function runDaily(pool, { now = Date.now(), log = console, demoAmong = null, events = null } = {}) {
  const day = hs.berlinDay(now);
  const rows = await computeLive(pool, { now });
  const customers = aggregateCustomers(rows);
  const demo = demoAmong
    ? await demoAmong(pool, [...new Set(rows.map((r) => r.customerId))])
    : await require("./demo-customers").among(pool, [...new Set(rows.map((r) => r.customerId))]);
  const emitter = events || require("./doku-events");
  const client = await pool.connect();
  let dropped = 0;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    const ids = rows.map((r) => r.agentId);
    // Wert vor diesem Lauf: heute schon gespeichert (zweiter Lauf) oder der letzte frühere Tag (30 Tage).
    const [todayRes, prevRes] = await Promise.all([
      client.query(`SELECT agent_id, score FROM rmm_health_daily WHERE day = $1::date`, [day]),
      client.query(
        `SELECT DISTINCT ON (agent_id) agent_id, score FROM rmm_health_daily
          WHERE agent_id = ANY($2::int[]) AND day < $1::date AND day >= $1::date - 30
          ORDER BY agent_id, day DESC`, [day, ids]),
    ]);
    const today = new Map(todayRes.rows.map((r) => [r.agent_id, r.score]));
    const prev = new Map(prevRes.rows.map((r) => [r.agent_id, r.score]));

    await client.query(
      `INSERT INTO rmm_health_daily (agent_id, day, score, reasons_json)
       SELECT t.agent_id, $1::date, t.score, t.reasons
         FROM unnest($2::int[], $3::smallint[], $4::jsonb[]) AS t(agent_id, score, reasons)
       ON CONFLICT (agent_id, day) DO UPDATE SET score = EXCLUDED.score, reasons_json = EXCLUDED.reasons_json, created_at = now()`,
      [day, rows.map((r) => r.agentId), rows.map((r) => r.score), rows.map((r) => JSON.stringify(r.reasons))]);
    // Was heute nicht mehr zählt (Agent widerrufen, Kunde ohne Geräte), verschwindet aus dem heutigen Stand.
    await client.query(`DELETE FROM rmm_health_daily WHERE day = $1::date AND NOT (agent_id = ANY($2::int[]))`, [day, rows.map((r) => r.agentId)]);
    const cids = [...customers.keys()];
    await client.query(
      `INSERT INTO rmm_health_customer_daily (customer_id, day, score, devices)
       SELECT t.customer_id, $1::date, t.score, t.devices FROM unnest($2::int[], $3::smallint[], $4::int[]) AS t(customer_id, score, devices)
       ON CONFLICT (customer_id, day) DO UPDATE SET score = EXCLUDED.score, devices = EXCLUDED.devices, created_at = now()`,
      [day, cids, cids.map((c) => customers.get(c).score), cids.map((c) => customers.get(c).devices)]);
    await client.query(`DELETE FROM rmm_health_customer_daily WHERE day = $1::date AND NOT (customer_id = ANY($2::int[]))`, [day, cids]);

    // Unterschreitung: gegen den heutigen Stand, sonst gegen den letzten früheren Tag — einmal je Unterschreitung.
    for (const r of rows) {
      const before = today.has(r.agentId) ? today.get(r.agentId) : prev.has(r.agentId) ? prev.get(r.agentId) : null;
      if (!hs.droppedBelow(before, r.score) || demo.has(r.customerId)) continue;
      if (await emitter.healthDropped(client, { ...r, previous: before }, { client })) dropped += 1;
    }
    const done = await client.query("COMMIT");
    if (done.command !== "COMMIT") dropped = 0;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (log && typeof log.log === "function" && rows.length) log.log(`Gesundheitsscore ${day}: ${rows.length} Geräte, ${customers.size} Kunden, ${dropped} unter 60 gefallen`);
  return { day, agents: rows.length, customers: customers.size, dropped };
}

// Takt: alle paar Minuten tick(). Läuft, wenn für heute noch nichts gespeichert ist UND es nach 05:30
// ist — oder schon der Wert von gestern fehlt (Dienst war aus: beim Start nachholen).
function createDailyJob({ pool, log = console, run = runDaily, demoAmong = null } = {}) {
  let lastDay = null;
  let running = false;
  async function tick({ now = Date.now() } = {}) {
    const day = hs.berlinDay(now);
    if (lastDay === day) return { skipped: "schon-gelaufen" };
    if (running) return { skipped: "laeuft" };
    running = true;
    try {
      const { rows } = await pool.query(
        `SELECT EXISTS (SELECT 1 FROM rmm_health_daily WHERE day = $1::date) AS today,
                EXISTS (SELECT 1 FROM rmm_health_daily WHERE day = $1::date - 1) AS yesterday`, [day]);
      if (rows[0].today) {
        lastDay = day;
        return { skipped: "schon-gelaufen" };
      }
      if (hs.berlinMinutes(now) < RUN_AT_MINUTES && rows[0].yesterday) return { skipped: "vor-0530" };
      const result = await run(pool, { now, log, demoAmong });
      lastDay = day;
      return { ran: true, ...result };
    } finally {
      running = false;
    }
  }
  return { tick };
}

// --- Lesen ----------------------------------------------------------------------------------------

const levelFields = (score) => {
  const l = hs.levelOf(score);
  return l ? { level: l.key, word: l.word, sign: l.sign } : { level: null, word: null, sign: null };
};
const firstReason = (reasons) => {
  const m = hs.mainReason(Array.isArray(reasons) ? reasons : []);
  return m ? `−${m.points} ${m.text}` : "";
};

// Geräteseite: live gerechnet, dazu der gespeicherte Wert von heute und der Verlauf. null = Agent unbekannt.
// Kundenkreis (Rechte je Kunde): agentDetail, overview, attentionItems und storedDeviceRows nehmen
// `scope` als Pflichtangabe (req.scope oder SYSTEM); ohne wird geworfen.
function needScope(scope, fn) {
  if (!scope || typeof scope.sql !== "function") throw new TypeError(`${fn}: Kundenkreis fehlt (scope)`);
  return scope;
}

async function agentDetail(db, agentId, { now = Date.now(), scope } = {}) {
  needScope(scope, "agentDetail");
  const found = await db.query(
    `SELECT a.id, a.customer_id, a.general_device_id, a.status, a.approval_pending_at, COALESCE(gd.name, a.hostname) AS name
       FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE a.id = $1 AND ${alive("a.customer_id", scope)}`, [agentId]);
  if (!found.rows.length) return null;
  const a = found.rows[0];
  const today = hs.berlinDay(now);
  const base = { agentId: a.id, customerId: a.customer_id, deviceId: a.general_device_id || null, name: a.name, day: today };
  const [live] = await computeLive(db, { agentIds: [a.id], now });
  if (!live) {
    const note = a.approval_pending_at || a.status === "quarantined"
      ? "Der Agent wartet auf Freigabe oder steht in Quarantäne — erst danach gibt es einen Wert."
      : "Der Agent ist gesperrt oder widerrufen — dafür gibt es keinen Wert.";
    return { ...base, score: null, level: null, word: null, sign: null, reasons: [], hints: [], history: [], stored: null, note };
  }
  const { rows } = await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, score FROM rmm_health_daily WHERE agent_id = $1 AND day > $2::date - ${HISTORY_DAYS} AND day <= $2::date ORDER BY day`, [a.id, today]);
  const stored = rows.find((r) => dayText(r.day) === today);
  const history = hs.historySeries([...rows.filter((r) => dayText(r.day) !== today).map((r) => ({ day: dayText(r.day), score: r.score })), { day: today, score: live.score }], { today, days: HISTORY_DAYS });
  return { ...base, score: live.score, level: live.level, word: live.word, sign: live.sign, reasons: live.reasons, hints: live.hints, history, stored: stored ? stored.score : null, exempt: live.exempt };
}

// Gespeicherte Gerätezeilen eines Tags (ohne ausgenommene, nur aktive Agenten lebender Kunden).
async function storedDeviceRows(db, day, { customerId = null, scope } = {}) {
  needScope(scope, "storedDeviceRows");
  const { rows } = await db.query(
    `SELECT h.agent_id, h.score, h.reasons_json, a.customer_id, c.name AS customer_name, a.general_device_id,
            COALESCE(gd.name, a.hostname) AS name
       FROM rmm_health_daily h
       JOIN rmm_agents a ON a.id = h.agent_id AND a.status = 'active' AND a.approval_pending_at IS NULL
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE h.day = $1::date AND NOT COALESCE(gd.rmm_exempt, false) AND ($2::int IS NULL OR a.customer_id = $2::int)
        AND ${scope.sql("a.customer_id")}
      ORDER BY h.score ASC, name ASC`, [day, customerId]);
  return rows.map((r) => ({
    agentId: r.agent_id, customerId: r.customer_id, customerName: r.customer_name, deviceId: r.general_device_id || null,
    name: r.name, score: r.score, ...levelFields(r.score), reason: firstReason(r.reasons_json),
  }));
}
const worstOfLive = (rows) => rows.filter((r) => !r.exempt).sort((x, y) => x.score - y.score || String(x.name).localeCompare(String(y.name), "de"))
  .map((r) => ({ agentId: r.agentId, customerId: r.customerId, customerName: r.customerName, deviceId: r.deviceId, name: r.name, score: r.score, ...levelFields(r.score), reason: firstReason(r.reasons) }));
const countLevels = (list) => {
  const c = { gut: 0, beobachten: 0, kritisch: 0 };
  for (const x of list) if (c[x.level] !== undefined) c[x.level] += 1;
  return c;
};

// Kundenakte: Kundenwert mit Wort, Trend (gegen vor 7 Tagen, sonst den ältesten Wert der Woche), die
// schlechtesten Geräte und der Verlauf. Ohne gespeicherten Wert von heute/gestern: live.
async function customerHealth(db, customerId, { now = Date.now(), worst = 5 } = {}) {
  const today = hs.berlinDay(now);
  const { rows } = await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, score, devices FROM rmm_health_customer_daily
      WHERE customer_id = $1 AND day > $2::date - ${HISTORY_DAYS + 7} AND day <= $2::date ORDER BY day`, [customerId, today]);
  const series = rows.map((r) => ({ day: dayText(r.day), score: r.score, devices: r.devices }));
  const latest = [...series].reverse().find((r) => r.day >= hs.addDays(today, -1));
  if (!latest) {
    const live = await computeLive(db, { customerId, now });
    const agg = aggregateCustomers(live).get(Number(customerId));
    if (!agg) return { customerId: Number(customerId), available: false, live: true, score: null, level: null, word: null, sign: null, devices: 0, counts: { gut: 0, beobachten: 0, kritisch: 0 }, trend: null, worst: [], history: [] };
    return {
      customerId: Number(customerId), available: true, live: true, day: today, score: agg.score, ...levelFields(agg.score), devices: agg.devices,
      counts: agg.counts, trend: null, worst: worstOfLive(live).slice(0, worst), history: hs.historySeries([{ day: today, score: agg.score }], { today, days: HISTORY_DAYS }),
    };
  }
  const week = hs.addDays(latest.day, -7);
  const earlier = series.filter((r) => r.day < latest.day);
  const ref = [...earlier].reverse().find((r) => r.day <= week) || earlier.find((r) => r.day >= week) || null;
  const trend = ref ? { ...hs.trendOf(latest.score, ref.score), since: ref.day, before: ref.score } : null;
  // Ein Kunde (Kundenakte; der Riegel prüft den Kunden im Pfad): seine Geräte, ohne weiteren Kreis.
  const devices = await storedDeviceRows(db, latest.day, { customerId, scope: SYSTEM });
  return {
    customerId: Number(customerId), available: true, live: false, day: latest.day, score: latest.score, ...levelFields(latest.score), devices: latest.devices,
    counts: countLevels(devices), trend, worst: devices.slice(0, worst), history: hs.historySeries(series, { today: latest.day, days: HISTORY_DAYS }),
  };
}

// Lagebild #/rmm: Verteilung der Geräte und Kunden über die Stufen, die schlechtesten zehn Geräte.
// Vor dem ersten Tageslauf live (5 min gemerkt — die Rohzeilen aller Kunden; geschnitten wird je Aufruf
// mit dem Kundenkreis `scope`, Pflicht).
let liveOverview = null; // { at, promise }
async function overview(db, { now = Date.now(), limit = 10, scope } = {}) {
  needScope(scope, "overview");
  const today = hs.berlinDay(now);
  const { rows } = await db.query(`SELECT to_char(max(day), 'YYYY-MM-DD') AS day FROM rmm_health_daily WHERE day BETWEEN $1::date - 1 AND $1::date`, [today]);
  const day = rows[0] && rows[0].day ? dayText(rows[0].day) : null;
  if (!day) {
    if (!liveOverview || Date.now() - liveOverview.at > 5 * 60000) {
      const promise = computeLive(db, { now });
      liveOverview = { at: Date.now(), promise };
      promise.catch(() => { liveOverview = null; });
    }
    const live = scope.filterRows(await liveOverview.promise, "customerId");
    const list = worstOfLive(live);
    const customers = [...aggregateCustomers(live).values()].map((c) => ({ level: c.level }));
    return { day: today, live: true, devices: { total: list.length, ...countLevels(list) }, customers: { total: customers.length, ...countLevels(customers) }, worst: list.slice(0, limit) };
  }
  const [devices, custRes] = await Promise.all([
    storedDeviceRows(db, day, { scope }),
    db.query(`SELECT h.score FROM rmm_health_customer_daily h WHERE h.day = $1::date AND ${alive("h.customer_id", scope)}`, [day]),
  ]);
  const customers = custRes.rows.map((r) => levelFields(r.score));
  return {
    day, live: false,
    devices: { total: devices.length, ...countLevels(devices) },
    customers: { total: customers.length, ...countLevels(customers) },
    worst: devices.slice(0, limit),
  };
}

// Attention (Console-Fan-out): „Kunde unter 60: <n> Geräte kritisch", Schlüssel mit Tag.
// Nur Dienstpfad (/api/internal/*, Console-Fan-out — spätere Welle): rechnet ausdrücklich mit SYSTEM.
async function attentionItems(db, { now = Date.now(), link, customer } = {}) {
  const scope = SYSTEM;
  const today = hs.berlinDay(now);
  const { rows } = await db.query(
    `SELECT DISTINCT ON (h.customer_id) h.customer_id, to_char(h.day, 'YYYY-MM-DD') AS day, h.score,
            (SELECT count(*)::int FROM rmm_health_daily d
               JOIN rmm_agents a ON a.id = d.agent_id AND a.status = 'active' AND a.customer_id = h.customer_id
               LEFT JOIN general_devices gd ON gd.id = a.general_device_id
              WHERE d.day = h.day AND d.score < $2 AND NOT COALESCE(gd.rmm_exempt, false)) AS critical
       FROM rmm_health_customer_daily h
      WHERE h.day BETWEEN $1::date - 1 AND $1::date AND ${alive("h.customer_id", scope)}
      ORDER BY h.customer_id, h.day DESC`, [today, hs.THRESHOLD]);
  const items = [];
  for (const r of rows) {
    if (r.score >= hs.THRESHOLD) continue;
    const day = dayText(r.day);
    const url = link(r.customer_id);
    const dedupeKey = `health-low:${r.customer_id}:${day}`;
    const n = r.critical;
    items.push({
      id: `doku:${dedupeKey}`,
      dedupeKey,
      severity: "warning",
      module: "doku",
      customer: customer(r.customer_id),
      object: { type: "Gesundheitsscore", label: `Gesundheitsscore ${r.score} · kritisch`, url },
      problem: `Kunde unter 60: ${n} ${n === 1 ? "Gerät" : "Geräte"} kritisch`,
      since: null,
      impact: "Mehrere Geräte brauchen Pflege (Updates, Virenschutz, Datensicherung, Speicher oder Alarme).",
      owner: null,
      ownerName: null,
      action: { label: "Gesundheit ansehen", url },
      dueAt: null,
    });
  }
  return items;
}

// Kachel fürs Cockpit des Kundenstamms (Fan-out summary) und das strukturierte Feld `health`. null =
// der Kunde hat keine agentenfähigen Geräte (keine Kachel).
async function summaryTile(db, customerId, { now = Date.now(), url } = {}) {
  const c = await customerHealth(db, customerId, { now, worst: 0 });
  if (!c.available) return null;
  const health = {
    score: c.score, level: c.level, word: c.word, sign: c.sign, devices: c.devices, critical: c.counts.kritisch,
    trend: c.trend ? { dir: c.trend.dir, sign: c.trend.sign, word: c.trend.word, delta: c.trend.delta } : null, day: c.day, live: c.live,
  };
  const severity = c.level === "kritisch" ? "critical" : c.level === "beobachten" ? "warning" : undefined;
  const meta = { score: c.score, level: c.word, critical: c.counts.kritisch, devices: c.devices };
  if (c.trend) meta.trend = `${c.trend.sign} ${c.trend.word}`;
  return {
    health,
    item: { kind: "count", label: "Gesundheitsscore", value: `${c.score} · ${c.word}`, url, ...(severity ? { severity } : {}), meta },
  };
}

module.exports = {
  LOCK, RUN_AT_MINUTES, HISTORY_DAYS,
  loadAgents, loadInputs, computeLive, aggregateCustomers, offlineShare,
  runDaily, createDailyJob, agentDetail, customerHealth, overview, attentionItems, summaryTile,
  _resetOverviewCache: () => { liveOverview = null; },
};
