// compliance-store.js — Grundschutz aus der Datenbank (Paket G2, Welle G 2026-10-02).
//
// Sammelt je Agent das Gerätebild (Software, Updates, Messwerte, Virenschutz, Datensicherung, Sicher-
// heitsblock), rechnet mit lib/compliance.js die wirksamen Soll-Vorgaben dagegen und speichert das
// Ergebnis in rmm_compliance (Migration 067). Liest es für Geräteseite, Kundenakte, Lagebild, Kachel
// im Kundenstamm, Attention, Monatsbericht und Nachweis-PDF.
//
// Welche Geräte zählen: aktive Agenten (nicht in Quarantäne, nicht auf Freigabe wartend) lebender
// Kunden. Ein bewusst ohne Agent geführtes Gerät (general_devices.rmm_exempt) wird bewertet, fließt
// aber nicht in die Zahlen des Kunden, des Lagebilds und des Nachweises ein (wie der Gesundheitsscore).
//
// Abgleich: Tagesjob 05:45 Berlin (nach dem Gesundheitsscore um 05:30, beim Start einmal nachholen),
// nach jedem Inventar und jeder Programmliste für das betroffene Gerät, nach jeder Änderung der Soll-
// Vorgaben für alle. Idempotent: UPSERT je (Agent, Regel); first_at bleibt, solange der Zustand
// bleibt. Ereignis policy.deviation nur beim Wechsel in eine Abweichung mit Schwere hoch — nicht beim
// ersten Abgleich eines Paares (kein Schwall beim Anlegen einer Regel), nicht nach einer Änderung der
// Regel seit dem letzten Abgleich, nie für Demo-Kunden.
"use strict";

const C = require("./compliance");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const hs = require("./health-score");
const { PENDING_PATCH_SQL } = require("./patch-states");
const policies = require("../rmm/policies");
const policyStore = require("../rmm/policy-store");

const LOCK = 74265067;
const RUN_AT_MINUTES = 5 * 60 + 45;
const DAY_MS = 86400000;
const iso = (v) => (v ? new Date(v).toISOString() : null);
const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

// --- Laden ----------------------------------------------------------------------------------------

async function loadAgents(db, { agentIds = null, customerId = null } = {}) {
  const { rows } = await db.query(
    `SELECT a.id, a.customer_id, a.location_id, a.general_device_id, a.hostname, a.os, a.device_type, a.role, a.detected_role,
            a.software_scanned_at, a.last_patch_scan_at, COALESCE(gd.name, a.hostname) AS name,
            gd.location_id AS device_location_id, COALESCE(gd.rmm_exempt, false) AS exempt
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

// Alle Richtlinien-Ebenen (mit Namen für „gilt aus …“) und alle Soll-Vorgaben — beides kleine Tabellen.
async function loadRules(db) {
  const [policyRes, ruleRes] = await Promise.all([
    db.query(
      `SELECT p.id, p.scope, p.role, p.customer_id, p.location_id, p.general_device_id, p.settings,
              c.name AS customer_name, l.name AS location_name, d.name AS device_name,
              COALESCE(p.customer_id, l.customer_id, d.customer_id) AS owner_customer_id
         FROM rmm_policies p
         LEFT JOIN customers c ON c.id = p.customer_id
         LEFT JOIN locations l ON l.id = p.location_id
         LEFT JOIN general_devices d ON d.id = p.general_device_id`),
    db.query(`SELECT id, policy_id, kind, config, severity, active, updated_at FROM rmm_policy_rules ORDER BY id`),
  ]);
  return { policies: policyRes.rows, rules: ruleRes.rows };
}

// Ebenen eines Agenten — dieselbe Auswahl wie policy-store.loadLayers (Standort des verknüpften Geräts
// geht vor), nur aus den einmal geladenen Zeilen.
function layersFor(agent, policyRows) {
  const role = policyStore.roleOf(agent);
  const loc = agent.device_location_id != null ? agent.device_location_id : (agent.location_id || 0);
  const layers = policyRows.filter((p) => (
    p.scope === "global"
    || (p.scope === "role" && p.role === role)
    || (p.scope === "customer" && p.customer_id === (agent.customer_id || 0))
    || (p.scope === "location" && p.location_id === loc)
    || (p.scope === "device" && p.general_device_id === (agent.general_device_id || 0))
  )).map((p) => ({ id: p.id, scope: p.scope, label: policyStore.layerLabel(p), settings: p.settings || {}, customerId: p.owner_customer_id || null, role: p.role || null, locationId: p.location_id || null, deviceId: p.general_device_id || null }));
  return { role, layers };
}

// Gerätebild je Agent (Eingabe für compliance.evaluate). Die Zeitpunkte bleiben ISO-Text.
async function loadPictures(db, agents, { now = Date.now(), policyRows = [] } = {}) {
  const ids = agents.map((a) => a.id);
  const devs = [...new Set(agents.map((a) => a.general_device_id).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const at = new Date(now);
  const [swRes, patchRes, seenRes, metricRes, avRes, bAgentRes, bJobRes, secRes, hwRes] = await Promise.all([
    db.query(`SELECT agent_id, name, version FROM rmm_device_software WHERE agent_id = ANY($1::int[])`, [ids]),
    // Wie der Gesundheitsscore: kritische/wichtige ausstehende Updates, abgelehnte zählen nicht.
    db.query(
      `SELECT p.agent_id, EXTRACT(EPOCH FROM ($2::timestamptz - p.first_seen_at)) / 86400 AS age
         FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id
        WHERE p.agent_id = ANY($1::int[]) AND p.status IN (${PENDING_PATCH_SQL}) AND p.severity IN ('Critical', 'Important')
          AND COALESCE(
                (SELECT pa.decision FROM rmm_patch_approvals pa WHERE pa.update_id = p.update_id AND pa.customer_id = a.customer_id ORDER BY pa.id DESC LIMIT 1),
                (SELECT pa.decision FROM rmm_patch_approvals pa WHERE pa.update_id = p.update_id AND pa.customer_id IS NULL ORDER BY pa.id DESC LIMIT 1),
                '') <> 'declined'`, [ids, at]),
    db.query(`SELECT agent_id, max(last_seen_at) AS seen FROM rmm_device_patches WHERE agent_id = ANY($1::int[]) GROUP BY agent_id`, [ids]),
    // Letzter Messwert je Gerät und — steht ein Neustart aus — seit wann ununterbrochen (wie der Gesundheitsscore).
    db.query(
      `SELECT d.id, m.collected_at, m.pending_reboot, m.bitlocker, m.firewall_ok,
              CASE WHEN m.pending_reboot THEN (
                SELECT min(x.collected_at) FROM rmm_device_metrics x
                 WHERE x.general_device_id = d.id
                   AND x.collected_at > COALESCE((SELECT max(y.collected_at) FROM rmm_device_metrics y
                                                   WHERE y.general_device_id = d.id AND y.pending_reboot IS NOT TRUE), '-infinity'::timestamptz))
              END AS reboot_since
         FROM unnest($1::int[]) AS d(id)
         JOIN LATERAL (SELECT collected_at, pending_reboot, bitlocker, firewall_ok FROM rmm_device_metrics
                        WHERE general_device_id = d.id ORDER BY collected_at DESC LIMIT 1) m ON true`, [devs]),
    db.query(`SELECT * FROM rmm_av_agents WHERE agent_id = ANY($1::int[])`, [ids]),
    db.query(`SELECT agent_id, monitoring, last_result_at FROM rmm_backup_agents WHERE agent_id = ANY($1::int[])`, [ids]),
    db.query(
      `SELECT j.agent_id, count(*)::int AS jobs,
              max(EXTRACT(EPOCH FROM ($2::timestamptz - COALESCE(j.last_success_at, j.first_seen_at))) / 86400) AS stale_days
         FROM rmm_backup_jobs j
        WHERE j.agent_id = ANY($1::int[]) AND j.monitored AND NOT j.missing
        GROUP BY j.agent_id`, [ids, at]),
    db.query(`SELECT agent_id, data, collected_at, received_at FROM rmm_device_security WHERE agent_id = ANY($1::int[])`, [ids]),
    // Inventar-Tiefe ab Agent 2.9 (Migration 080): nur was TPM und Secure Boot brauchen, nicht der ganze Block.
    db.query(
      `SELECT agent_id, jsonb_build_object('tpm', data->'tpm', 'secureBoot', data->'secureBoot', 'bios', data->'bios', 'notes', data->'notes') AS data,
              collected_at, received_at
         FROM rmm_device_hardware WHERE agent_id = ANY($1::int[])`, [ids]),
  ]);

  const software = new Map();
  for (const r of swRes.rows) {
    if (!software.has(r.agent_id)) software.set(r.agent_id, []);
    software.get(r.agent_id).push({ name: r.name, version: r.version });
  }
  const ages = new Map();
  for (const r of patchRes.rows) {
    if (!ages.has(r.agent_id)) ages.set(r.agent_id, []);
    ages.get(r.agent_id).push(Number(r.age));
  }
  const patchSeen = new Map(seenRes.rows.map((r) => [r.agent_id, r.seen]));
  const metrics = new Map(metricRes.rows.map((r) => [r.id, r]));
  const avRows = new Map(avRes.rows.map((r) => [r.agent_id, r]));
  const bAgents = new Map(bAgentRes.rows.map((r) => [r.agent_id, r]));
  const bJobs = new Map(bJobRes.rows.map((r) => [r.agent_id, r]));
  const security = new Map(secRes.rows.map((r) => [r.agent_id, r]));
  const hardware = new Map(hwRes.rows.map((r) => [r.agent_id, r]));
  // Virenschutz wie die Überwachung selbst: wirksame Richtlinie je Agent und av.evaluate.
  const av = require("../rmm/av");
  const { bulkPolicyResolver } = require("./rmm-health");
  const effectiveOf = bulkPolicyResolver(policyRows);

  for (const a of agents) {
    const list = software.get(a.id) || [];
    const m = a.general_device_id ? metrics.get(a.general_device_id) : null;
    const picture = {
      role: policyStore.roleOf(a),
      software: a.software_scanned_at || list.length ? { at: iso(a.software_scanned_at), list } : null,
      patches: a.last_patch_scan_at || patchSeen.has(a.id) ? { at: iso(a.last_patch_scan_at || patchSeen.get(a.id)), ages: ages.get(a.id) || [] } : null,
      metrics: m ? {
        at: iso(m.collected_at), pendingReboot: typeof m.pending_reboot === "boolean" ? m.pending_reboot : null,
        rebootDays: m.reboot_since ? (now - new Date(m.reboot_since).getTime()) / DAY_MS : null,
        bitlocker: m.bitlocker || "", firewallOk: typeof m.firewall_ok === "boolean" ? m.firewall_ok : null,
      } : null,
      av: null,
      backup: null,
      security: null,
      hardware: null,
    };
    const avRow = avRows.get(a.id);
    if (avRow) {
      const v = av.evaluate(avRow, { values: effectiveOf(a).values, now: at });
      const d = avRow.defender || {};
      const profiles = avRow.firewall && avRow.firewall.profiles ? avRow.firewall.profiles : null;
      const lower = profiles ? Object.fromEntries(Object.entries(profiles).map(([k, val]) => [String(k).toLowerCase(), val])) : null;
      picture.av = {
        at: iso(avRow.last_result_at), status: v.status, text: v.reason || "", product: v.primary || "",
        sigAgeDays: v.sig && v.sig.ageDays !== undefined ? num(v.sig.ageDays) : null, sigState: v.sig ? v.sig.state : "unknown",
        defender: d && d.present !== undefined ? { present: d.present === true, passive: /passiv/i.test(String(d.mode || "")), tamper: typeof d.tamper === "boolean" ? d.tamper : null } : null,
        firewallProfiles: lower,
      };
    }
    const bAgent = bAgents.get(a.id);
    if (bAgent) {
      const j = bJobs.get(a.id);
      picture.backup = { monitoring: bAgent.monitoring !== false, at: iso(bAgent.last_result_at), jobs: j ? j.jobs : 0, staleDays: j ? num(j.stale_days) : null };
    }
    const sec = security.get(a.id);
    if (sec) picture.security = { ...(sec.data || {}), collected_at: iso(sec.collected_at || sec.received_at) };
    const hw = hardware.get(a.id);
    if (hw) picture.hardware = { ...(hw.data || {}), collected_at: iso(hw.collected_at || hw.received_at) };
    out.set(a.id, picture);
  }
  return out;
}

// Ergebnis je (Agent, wirksame Regel): nur aktive Regeln, die für die Geräterolle gelten.
async function computeResults(db, agents, { now = Date.now(), policyRows, ruleRows }) {
  const pictures = await loadPictures(db, agents, { now, policyRows });
  const results = [];
  for (const a of agents) {
    const { role, layers } = layersFor(a, policyRows);
    const picture = pictures.get(a.id) || { role };
    for (const rule of C.effectiveRules(layers, ruleRows)) {
      if (!rule.active || !C.appliesTo(rule.config, role)) continue;
      const r = C.evaluate(rule.kind, rule.config, picture, { now });
      results.push({
        agentId: a.id, customerId: a.customer_id, deviceId: a.general_device_id || null, name: a.name || a.hostname || `Agent ${a.id}`,
        exempt: a.exempt === true, ruleId: rule.id, kind: rule.kind, severity: rule.severity, ruleUpdatedAt: rule.updated_at,
        layer: rule.layer, state: r.state, detail: r.detail,
      });
    }
  }
  return results;
}

// --- Abgleich (Tagesjob, nach Inventar, nach Regeländerung) ---------------------------------------

// Die Sperre kommt VOR dem Lesen und Rechnen (Nachbesserung Welle G): zwei Läufe zugleich (Tagesjob und Abgleich nach einem
// Inventar) rechneten vorher beide mit ihrem Stand und gingen erst zum Schreiben hintereinander durch die Sperre — der
// langsamere überschrieb den frischeren mit seinem älteren Stand und konnte eine Abweichung melden, die längst behoben war.
// Jetzt läuft der zweite Lauf erst, wenn der erste fertig ist, und rechnet auf den Daten von danach.
async function evaluate(pool, { agentIds = null, customerId = null, now = Date.now(), emit = true, log = console, events = null, demoAmong = null } = {}) {
  const stamp = new Date(now);
  const emitter = events || require("./doku-events");
  const client = await pool.connect();
  let raised = 0;
  let agents = [];
  let results = [];
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    agents = await loadAgents(pool, { agentIds, customerId });
    const { policies: policyRows, rules: ruleRows } = await loadRules(pool);
    results = await computeResults(pool, agents, { now, policyRows, ruleRows });
    const ids = agents.map((a) => a.id);
    const prevRes = await client.query(`SELECT agent_id, rule_id, state, last_at FROM rmm_compliance WHERE agent_id = ANY($1::int[])`, [ids]);
    const prev = new Map(prevRes.rows.map((r) => [`${r.agent_id}:${r.rule_id}`, r]));
    if (results.length) {
      await client.query(
        `INSERT INTO rmm_compliance (agent_id, rule_id, state, detail, first_at, last_at)
         SELECT t.agent_id, t.rule_id, t.state, t.detail, $5::timestamptz, $5::timestamptz
           FROM unnest($1::int[], $2::int[], $3::text[], $4::jsonb[]) AS t(agent_id, rule_id, state, detail)
          WHERE EXISTS (SELECT 1 FROM rmm_policy_rules r WHERE r.id = t.rule_id)
         ON CONFLICT (agent_id, rule_id) DO UPDATE SET
           first_at = CASE WHEN rmm_compliance.state = EXCLUDED.state THEN rmm_compliance.first_at ELSE EXCLUDED.first_at END,
           state = EXCLUDED.state, detail = EXCLUDED.detail, last_at = EXCLUDED.last_at`,
        [results.map((r) => r.agentId), results.map((r) => r.ruleId), results.map((r) => r.state), results.map((r) => JSON.stringify(r.detail)), stamp]);
    }
    // Was für diese Agenten nicht mehr gilt (Regel abgeschaltet, überschrieben, Rolle passt nicht mehr).
    await client.query(
      `DELETE FROM rmm_compliance c
        WHERE c.agent_id = ANY($1::int[])
          AND NOT EXISTS (SELECT 1 FROM unnest($2::int[], $3::int[]) AS k(agent_id, rule_id) WHERE k.agent_id = c.agent_id AND k.rule_id = c.rule_id)`,
      [ids, results.map((r) => r.agentId), results.map((r) => r.ruleId)]);
    // Agenten, die nicht (mehr) zählen: Quarantäne, Freigabe, gesperrt, Kunde im Papierkorb.
    if (agentIds) await client.query(`DELETE FROM rmm_compliance WHERE agent_id = ANY($1::int[]) AND NOT (agent_id = ANY($2::int[]))`, [agentIds, ids]);
    else if (customerId) await client.query(`DELETE FROM rmm_compliance c USING rmm_agents a WHERE a.id = c.agent_id AND a.customer_id = $1 AND NOT (c.agent_id = ANY($2::int[]))`, [customerId, ids]);
    else await client.query(`DELETE FROM rmm_compliance WHERE NOT (agent_id = ANY($1::int[]))`, [ids]);

    if (emit) {
      const candidates = results.filter((r) => {
        if (r.state !== "deviation" || r.severity !== "high") return false;
        const p = prev.get(`${r.agentId}:${r.ruleId}`);
        if (!p || p.state === "deviation") return false;
        return !(r.ruleUpdatedAt && p.last_at && new Date(r.ruleUpdatedAt).getTime() > new Date(p.last_at).getTime());
      });
      if (candidates.length) {
        const demo = demoAmong
          ? await demoAmong(pool, [...new Set(candidates.map((r) => r.customerId))])
          : await require("./demo-customers").among(pool, [...new Set(candidates.map((r) => r.customerId))]);
        for (const r of candidates) {
          if (demo.has(r.customerId)) continue;
          const row = { agentId: r.agentId, customerId: r.customerId, deviceId: r.deviceId, name: r.name, kind: r.kind, rule: C.RULE_KINDS[r.kind].label, severity: r.severity, detail: r.detail.text };
          if (await emitter.policyDeviation(client, row, { client })) raised += 1;
        }
      }
    }
    const done = await client.query("COMMIT");
    if (done.command !== "COMMIT") raised = 0;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const deviations = results.filter((r) => r.state === "deviation").length;
  if (log && typeof log.log === "function" && agentIds === null && customerId === null && results.length) {
    log.log(`Grundschutz ${hs.berlinDay(now)}: ${agents.length} Geräte, ${results.length} Prüfungen, ${deviations} Abweichungen, ${raised} neu gemeldet`);
  }
  return { agents: agents.length, results: results.length, deviations, raised };
}

// Takt: alle paar Minuten tick(). Beim Start einmal (Nachholen nach Ausfall oder Deploy), danach je Tag
// genau ein Lauf ab 05:45 Berlin — nach dem Gesundheitsscore (05:30), der die Abweichungen als Abzug liest.
function createDailyJob({ pool, log = console, run = evaluate } = {}) {
  let doneDay = null;
  let startupDone = false;
  let running = false;
  async function tick({ now = Date.now() } = {}) {
    const day = hs.berlinDay(now);
    const after = hs.berlinMinutes(now) >= RUN_AT_MINUTES;
    if (running) return { skipped: "laeuft" };
    if (doneDay === day) return { skipped: "schon-gelaufen" };
    if (!after && startupDone) return { skipped: "vor-0545" };
    running = true;
    try {
      const result = await run(pool, { now, log });
      startupDone = true;
      if (after) doneDay = day;
      return { ran: true, ...result };
    } finally {
      running = false;
    }
  }
  return { tick };
}

// Nach Inventar und Programmliste: Agenten sammeln und gebündelt abgleichen (ein Lauf je Takt, nie zwei
// gleichzeitig). Fehler landen im Log, nie beim Agenten.
function createAgentQueue({ pool, delayMs = 2000, run = evaluate, log = console } = {}) {
  const pending = new Set();
  let timer = null;
  let running = null;
  async function flush() {
    timer = null;
    if (running) { await running; }
    if (!pending.size) return;
    const ids = [...pending];
    pending.clear();
    running = run(pool, { agentIds: ids, log })
      .catch((err) => log.error("Grundschutz (nach Inventar):", err.message))
      .finally(() => { running = null; });
    await running;
  }
  function push(agentId) {
    const id = Number(agentId);
    if (!Number.isInteger(id) || id <= 0) return;
    pending.add(id);
    if (!timer) {
      timer = setTimeout(() => { flush(); }, delayMs);
      if (typeof timer.unref === "function") timer.unref();
    }
  }
  return { push, flush, size: () => pending.size };
}

// Nach einer Änderung der Soll-Vorgaben: kurz sammeln, dann EIN Abgleich — für alle (Global, Geräterolle)
// oder je betroffenem Kunden. Läufe hintereinander, nie gleichzeitig; Fehler nur ins Log.
function createRecheck({ pool, delayMs = 1500, run = evaluate, log = console } = {}) {
  let all = false;
  const customers = new Set();
  let timer = null;
  let chain = Promise.resolve();
  function flush() {
    timer = null;
    const doAll = all;
    const list = [...customers];
    all = false;
    customers.clear();
    chain = chain.then(async () => {
      if (doAll) await run(pool, { log });
      else for (const customerId of list) await run(pool, { customerId, log });
    }).catch((err) => log.error("Grundschutz-Abgleich nach Änderung der Vorgaben:", err.message));
    return chain;
  }
  function request({ customerId = null } = {}) {
    const id = Number(customerId);
    if (Number.isInteger(id) && id > 0) customers.add(id);
    else all = true;
    if (!timer) {
      timer = setTimeout(flush, delayMs);
      if (typeof timer.unref === "function") timer.unref();
    }
  }
  return { request, flush: () => { if (timer) { clearTimeout(timer); return flush(); } return chain; } };
}

// --- Sicherheitsblock des Inventars (Agent 2.8) -----------------------------------------------------
// Bereinigt (compliance.normalizeSecurity) und je Agent der zuletzt gemeldete Stand. Ohne Block bleibt
// ein früher gemeldeter Stand stehen (ein Inventar ohne `security` heißt „alter Agent“, nicht „alles aus“).
async function saveSecurity(db, agentId, raw, { now = Date.now() } = {}) {
  const data = C.normalizeSecurity(raw, { now });
  if (!data) return null;
  const { collected_at: collectedAt, ...rest } = data;
  await db.query(
    `INSERT INTO rmm_device_security (agent_id, data, collected_at, received_at) VALUES ($1, $2::jsonb, $3, $4)
     ON CONFLICT (agent_id) DO UPDATE SET data = EXCLUDED.data, collected_at = EXCLUDED.collected_at, received_at = EXCLUDED.received_at`,
    [agentId, JSON.stringify(rest), collectedAt, new Date(now)]);
  return data;
}

// --- Lesen ----------------------------------------------------------------------------------------

const KIND_ORDER = new Map(C.KINDS.map((k, i) => [k, i]));
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const severityLabel = (s) => C.SEVERITY_LABELS[s] || s;

// Geräteseite: die wirksamen Regeln dieses Geräts mit gespeichertem Zustand. null = Agent unbekannt
// oder gehört nicht zu diesem Kunden (Kundenbindung in SQL → 404).
async function deviceCompliance(db, { agentId, customerId }) {
  const { rows } = await db.query(
    `SELECT a.id, a.customer_id, a.location_id, a.general_device_id, a.hostname, a.os, a.device_type, a.role, a.detected_role,
            a.status, a.approval_pending_at, COALESCE(gd.name, a.hostname) AS name, gd.location_id AS device_location_id
       FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE a.id = $1 AND a.customer_id = $2`, [agentId, customerId]);
  const a = rows[0];
  if (!a) return null;
  const base = { agentId: a.id, customerId: a.customer_id, deviceId: a.general_device_id || null, name: a.name };
  if (a.status !== "active" || a.approval_pending_at) {
    return { ...base, evaluated: false, note: "Der Agent wartet auf Freigabe, steht in Quarantäne oder ist gesperrt — erst danach wird abgeglichen.", items: [], summary: C.summarize([]) };
  }
  const { policies: policyRows, rules: ruleRows } = await loadRules(db);
  const { role, layers } = layersFor(a, policyRows);
  const stored = new Map((await db.query(`SELECT rule_id, state, detail, first_at, last_at FROM rmm_compliance WHERE agent_id = $1`, [a.id])).rows.map((r) => [r.rule_id, r]));
  const items = C.effectiveRules(layers, ruleRows)
    .filter((r) => r.active && C.appliesTo(r.config, role))
    .map((r) => {
      const s = stored.get(r.id);
      return {
        ruleId: r.id, kind: r.kind, label: C.RULE_KINDS[r.kind].label, group: C.RULE_KINDS[r.kind].group, text: C.ruleText(r.kind, r.config),
        severity: r.severity, severityLabel: severityLabel(r.severity), agent28: C.RULE_KINDS[r.kind].agent28 === true,
        layer: { scope: r.layer.scope, label: r.layer.label, ...layerRef(layers.find((l) => l.id === r.layer.id)) },
        state: s ? s.state : "pending", detail: s ? s.detail : { text: "Noch nicht geprüft — der Abgleich läuft nach jedem Inventar und täglich um 05:45." },
        since: s ? iso(s.first_at) : null, checkedAt: s ? iso(s.last_at) : null,
      };
    })
    .sort((x, y) => stateRank(x.state) - stateRank(y.state) || SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity] || KIND_ORDER.get(x.kind) - KIND_ORDER.get(y.kind));
  const checked = items.map((i) => i.checkedAt).filter(Boolean).sort();
  return { ...base, evaluated: true, role, roleLabel: policies.ROLES[role] || role, items, summary: C.summarize(items), checkedAt: checked.length ? checked[checked.length - 1] : null };
}
const stateRank = (s) => ({ deviation: 0, unknown: 1, pending: 2, ok: 3 }[s] ?? 4);
// Bezug der Ebene für den Link „gilt aus …“ (Oberfläche: policyLayerHref).
function layerRef(layer) {
  if (!layer) return {};
  return { customerId: layer.customerId || null, role: layer.role || null, locationId: layer.locationId || null, deviceId: layer.deviceId || null };
}

// Gespeicherte Zeilen aktiver, nicht ausgenommener Agenten (eines Kunden oder aller lebenden Kunden).
// Kundenkreis (Rechte je Kunde): scope ist Pflicht (req.scope oder SYSTEM); ohne wird geworfen.
function needScope(scope, fn) {
  if (!scope || typeof scope.sql !== "function") throw new TypeError(`${fn}: Kundenkreis fehlt (scope)`);
  return scope;
}

async function storedRows(db, { customerId = null, scope } = {}) {
  needScope(scope, "storedRows");
  const { rows } = await db.query(
    `SELECT c.agent_id, c.rule_id, c.state, c.detail, c.first_at, c.last_at, r.kind, r.severity, r.config, r.policy_id,
            a.customer_id, cu.name AS customer_name, a.general_device_id, COALESCE(gd.name, a.hostname) AS name,
            p.scope AS policy_scope, p.role AS policy_role, pc.name AS policy_customer_name, pl.name AS policy_location_name, pd.name AS policy_device_name,
            p.customer_id AS policy_customer_id, p.location_id AS policy_location_id, p.general_device_id AS policy_device_id
       FROM rmm_compliance c
       JOIN rmm_policy_rules r ON r.id = c.rule_id AND r.active
       JOIN rmm_policies p ON p.id = r.policy_id
       LEFT JOIN customers pc ON pc.id = p.customer_id
       LEFT JOIN locations pl ON pl.id = p.location_id
       LEFT JOIN general_devices pd ON pd.id = p.general_device_id
       JOIN rmm_agents a ON a.id = c.agent_id AND a.status = 'active' AND a.approval_pending_at IS NULL
       JOIN customers cu ON cu.id = a.customer_id AND cu.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE NOT COALESCE(gd.rmm_exempt, false) AND ($1::int IS NULL OR a.customer_id = $1::int) AND ${scope.sql("a.customer_id")}
      ORDER BY name, c.agent_id, c.rule_id`, [customerId]);
  return rows.map((r) => ({
    agentId: r.agent_id, ruleId: r.rule_id, state: r.state, detail: r.detail || {}, since: iso(r.first_at), checkedAt: iso(r.last_at),
    kind: r.kind, severity: r.severity, config: r.config || {}, customerId: r.customer_id, customerName: r.customer_name,
    deviceId: r.general_device_id || null, name: r.name,
    origin: policyStore.layerLabel({ scope: r.policy_scope, role: r.policy_role, customer_name: r.policy_customer_name, customer_id: r.policy_customer_id,
      location_name: r.policy_location_name, location_id: r.policy_location_id, device_name: r.policy_device_name, general_device_id: r.policy_device_id }),
  }));
}

function deviationRow(r) {
  return {
    agentId: r.agentId, deviceId: r.deviceId, name: r.name, customerId: r.customerId, customerName: r.customerName,
    kind: r.kind, label: C.RULE_KINDS[r.kind].label, severity: r.severity, severityLabel: severityLabel(r.severity),
    since: r.since, detail: String((r.detail && r.detail.text) || ""),
  };
}
const bySeverityThenSince = (x, y) => SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity] || String(x.since).localeCompare(String(y.since)) || String(x.name).localeCompare(String(y.name), "de");

// Kundenakte › RMM-Einstellungen › Grundschutz, Nachweis-PDF und Monatsbericht: Prozentwert, Zahl je
// Regel, Abweichungen (Gerät, Regel, seit, Schwere), Zahl je Gerät, Herkunft der Regeln.
async function customerCompliance(db, customerId) {
  // Ein Kunde (Kundenakte/Kachel; der Kunde selbst wird vom Riegel bzw. Aufrufer geprüft).
  const rows = await storedRows(db, { customerId, scope: SYSTEM });
  const summary = C.summarize(rows);
  const byKind = new Map();
  for (const r of rows) {
    if (!byKind.has(r.kind)) byKind.set(r.kind, { kind: r.kind, label: C.RULE_KINDS[r.kind].label, rows: [], severities: new Set(), origins: new Set(), texts: new Set() });
    const k = byKind.get(r.kind);
    k.rows.push(r);
    k.severities.add(r.severity);
    k.origins.add(r.origin);
    k.texts.add(C.ruleText(r.kind, r.config));
  }
  const rules = [...byKind.values()].sort((x, y) => KIND_ORDER.get(x.kind) - KIND_ORDER.get(y.kind)).map((k) => {
    const s = C.summarize(k.rows);
    const sev = ["high", "medium", "low"].find((x) => k.severities.has(x));
    return {
      kind: k.kind, label: k.label, ok: s.ok, deviation: s.deviation, unknown: s.unknown, severity: sev, severityLabel: severityLabel(sev),
      texts: [...k.texts], origins: [...k.origins], agent28: C.RULE_KINDS[k.kind].agent28 === true,
      unknownAgent28: k.rows.filter((r) => r.state === "unknown" && r.detail && r.detail.hint === "agent28").length,
      unknownAgent29: k.rows.filter((r) => r.state === "unknown" && r.detail && r.detail.hint === "agent29").length,
    };
  });
  const devices = new Map();
  for (const r of rows) {
    if (!devices.has(r.agentId)) devices.set(r.agentId, { agentId: r.agentId, deviceId: r.deviceId, name: r.name, rows: [] });
    devices.get(r.agentId).rows.push(r);
  }
  const deviceList = [...devices.values()].map((d) => ({ agentId: d.agentId, deviceId: d.deviceId, name: d.name, ...C.summarize(d.rows) }))
    .sort((x, y) => y.deviation - x.deviation || String(x.name).localeCompare(String(y.name), "de"));
  const deviations = rows.filter((r) => r.state === "deviation").map(deviationRow).sort(bySeverityThenSince);
  const checked = rows.map((r) => r.checkedAt).filter(Boolean).sort();
  return {
    customerId: Number(customerId), available: rows.length > 0, ...summary,
    high: deviations.filter((d) => d.severity === "high").length,
    devices: deviceList.length, devicesWithDeviation: deviceList.filter((d) => d.deviation > 0).length,
    unknownAgent28: rows.filter((r) => r.state === "unknown" && r.detail && r.detail.hint === "agent28").length,
    unknownAgent29: rows.filter((r) => r.state === "unknown" && r.detail && r.detail.hint === "agent29").length,
    origins: [...new Set(rows.map((r) => r.origin))],
    checkedAt: checked.length ? checked[checked.length - 1] : null,
    rules, deviations, deviceList,
  };
}

// Lagebild #/rmm: Abweichungen hoch über alle Kunden, Prozentwert, die ältesten hohen Abweichungen.
async function overview(db, { limit = 8, scope } = {}) {
  const rows = await storedRows(db, { scope: needScope(scope, "overview") });
  const s = C.summarize(rows);
  const high = rows.filter((r) => r.state === "deviation" && r.severity === "high");
  return {
    ...s,
    high: high.length,
    highDevices: new Set(high.map((r) => r.agentId)).size,
    highCustomers: new Set(high.map((r) => r.customerId)).size,
    devices: new Set(rows.map((r) => r.agentId)).size,
    customers: new Set(rows.map((r) => r.customerId)).size,
    top: high.map(deviationRow).sort(bySeverityThenSince).slice(0, limit),
  };
}

// Kachel fürs Cockpit des Kundenstamms (Fan-out summary) und das strukturierte Feld `grundschutz`. null
// = für die Geräte dieses Kunden gilt keine Soll-Vorgabe (keine Kachel).
async function summaryTile(db, customerId, { url } = {}) {
  const c = await customerCompliance(db, customerId);
  if (!c.available) return null;
  const grundschutz = { percent: c.percent, ok: c.ok, deviation: c.deviation, unknown: c.unknown, high: c.high, devices: c.devices, checkedAt: c.checkedAt };
  const value = c.percent === null ? "noch kein Befund" : `${c.percent} %${c.high ? ` · ${c.high} ${c.high === 1 ? "Abweichung" : "Abweichungen"} hoch` : ""}`;
  return {
    grundschutz,
    item: { kind: "count", label: "Grundschutz", value, url, ...(c.high ? { severity: "warning" } : {}), meta: { percent: c.percent, deviations: c.deviation, high: c.high, unknown: c.unknown, devices: c.devices } },
  };
}

// Attention (Console-Fan-out): „n Geräte mit verbotener Software“ (warning), Schlüssel mit Tag.
// Nur Dienstpfad (/api/internal/*, Console-Fan-out — spätere Welle): rechnet ausdrücklich mit SYSTEM.
async function attentionItems(db, { now = Date.now(), link, customer } = {}) {
  const scope = SYSTEM;
  const { rows } = await db.query(
    `SELECT a.customer_id, count(DISTINCT c.agent_id)::int AS n
       FROM rmm_compliance c
       JOIN rmm_policy_rules r ON r.id = c.rule_id AND r.active AND r.kind = 'forbidden_software'
       JOIN rmm_agents a ON a.id = c.agent_id AND a.status = 'active' AND a.approval_pending_at IS NULL
       JOIN customers cu ON cu.id = a.customer_id AND cu.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE c.state = 'deviation' AND NOT COALESCE(gd.rmm_exempt, false) AND ${scope.sql("a.customer_id")}
      GROUP BY a.customer_id ORDER BY a.customer_id`);
  const day = hs.berlinDay(now);
  return rows.map((r) => {
    const url = link(r.customer_id);
    const dedupeKey = `grundschutz-verboten:${r.customer_id}:${day}`;
    return {
      id: `doku:${dedupeKey}`,
      dedupeKey,
      severity: "warning",
      module: "doku",
      customer: customer(r.customer_id),
      object: { type: "Grundschutz", label: "Verbotene Software", url },
      problem: `${r.n} ${r.n === 1 ? "Gerät" : "Geräte"} mit verbotener Software`,
      since: null,
      impact: "Private Fernwartung und Tauschbörsen sind häufige Einbruchswege — prüfen und entfernen lassen.",
      owner: null,
      ownerName: null,
      action: { label: "Abweichungen ansehen", url },
      dueAt: null,
    };
  });
}

// Abschnitt „Sicherheits-Grundschutz“ für den Monatsbericht (doku-PDF und Kundenbericht im Service Desk):
// je Regel die Geräteanzahl erfüllt/abweichend/unbekannt, Stand. null = keine Soll-Vorgabe für den Kunden.
async function reportSection(db, customerId) {
  const c = await customerCompliance(db, customerId);
  if (!c.available) return null;
  return {
    checkedAt: c.checkedAt, checkedDay: c.checkedAt ? hs.berlinDay(Date.parse(c.checkedAt)) : null,
    percent: c.percent, ok: c.ok, deviation: c.deviation, unknown: c.unknown, high: c.high,
    devices: c.devices, unknownAgent28: c.unknownAgent28,
    rules: c.rules.map((r) => ({ kind: r.kind, label: r.label, ok: r.ok, deviation: r.deviation, unknown: r.unknown, severity: r.severity })),
  };
}

// Für den Gesundheitsscore (lib/health-score-store.js): Abzüge je Agent aus dem gespeicherten Abgleich.
async function scoreInputs(db, agentIds) {
  const out = new Map();
  if (!agentIds || !agentIds.length) return out;
  const { rows } = await db.query(
    `SELECT c.agent_id, r.kind, c.state, c.detail
       FROM rmm_compliance c JOIN rmm_policy_rules r ON r.id = c.rule_id AND r.active
      WHERE c.agent_id = ANY($1::int[]) AND c.state = 'deviation'
        AND r.kind IN ('forbidden_software', 'required_software', 'disk_encryption')`, [agentIds]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.agent_id)) by.set(r.agent_id, []);
    by.get(r.agent_id).push(r);
  }
  for (const [id, list] of by) out.set(id, C.scoreInput(list));
  return out;
}

module.exports = {
  LOCK, RUN_AT_MINUTES,
  loadAgents, loadRules, layersFor, loadPictures, computeResults, evaluate, createDailyJob, createAgentQueue, createRecheck, saveSecurity,
  deviceCompliance, customerCompliance, overview, summaryTile, attentionItems, reportSection, scoreInputs,
};
