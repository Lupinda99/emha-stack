"use strict";
// Backup-Überwachung — Routen (Welle 2, 2026-09-30).
//
//   rmm.view               Übersicht je Kunde oder Gerät, Job-Detail, Lagebild-Zahl
//   rmm.command.inventory  „Jetzt abfragen" (nur lesendes Bibliotheksskript an die Geräte)
//   rmm.checks.edit        Schwelle je Job, Job aus der Überwachung nehmen
// Wer Checks einstellt, stellt auch die Backup-Schwellen ein; abfragen darf, wer Inventar abfragen darf.
const backups = require("./backups");
const engine = require("./backup-engine");
const parse = require("../lib/backup-parse");
const policies = require("./policies");
const policyStore = require("./policy-store");
const demoCustomers = require("../lib/demo-customers");
const { scopeOf } = require("../lib/rmm-scope");

const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

function productsView(products) {
  return Object.keys(parse.PRODUCTS).map((k) => {
    const p = (products || {})[k] || { state: "unknown", detail: "" };
    return { key: k, label: parse.PRODUCTS[k], state: p.state, stateLabel: backups.PRODUCT_STATE_LABELS[p.state] || p.state, detail: p.detail || "" };
  });
}

// Jobs mit Ampel für eine Menge Agenten. Gemeinsam für Kunde, Gerät, Lagebild und Monatsbericht.
// effectiveOf(agent) → wirksame Richtlinie; ohne Angabe je Agent aus der Datenbank (policyStore), s. av-routes.loadAgents.
async function loadJobs(db, agents, { now = new Date(), withStrip = true, effectiveOf = null } = {}) {
  if (!agents.length) return { jobs: [], agentViews: [] };
  const ids = agents.map((a) => a.id);
  const states = new Map((await db.query(`SELECT * FROM rmm_backup_agents WHERE agent_id = ANY($1::int[])`, [ids])).rows.map((r) => [r.agent_id, r]));
  const rows = (await db.query(`SELECT * FROM rmm_backup_jobs WHERE agent_id = ANY($1::int[]) ORDER BY lower(name), id`, [ids])).rows;
  const runsBy = new Map();
  if (withStrip && rows.length) {
    const runs = (await db.query(
      `SELECT job_id, started_at, result FROM (
         SELECT job_id, started_at, result, row_number() OVER (PARTITION BY job_id ORDER BY started_at DESC) AS n
           FROM rmm_backup_runs WHERE job_id = ANY($1::int[])) x
        WHERE n <= $2`, [rows.map((r) => r.id), backups.STRIP_RUNS])).rows;
    for (const r of runs) {
      if (!runsBy.has(r.job_id)) runsBy.set(r.job_id, []);
      runsBy.get(r.job_id).push(r);
    }
  }
  // Letzter Erfolg / letzte Warnung je Job aus dem gesamten Verlauf (nicht nur den 14 der Leiste).
  const aggBy = new Map();
  if (rows.length) {
    const agg = (await db.query(
      `SELECT job_id, max(started_at) FILTER (WHERE result = 'success') AS clean, max(started_at) FILTER (WHERE result = 'warning') AS warn
         FROM rmm_backup_runs WHERE job_id = ANY($1::int[]) GROUP BY job_id`, [rows.map((r) => r.id)])).rows;
    for (const r of agg) aggBy.set(r.job_id, r);
  }
  const open = rows.length ? new Set((await db.query(
    `SELECT ticket_external_id FROM rmm_alerts WHERE kind = $1 AND ticket_external_id = ANY($2::text[]) AND status IN ('open', 'acknowledged', 'suppressed')`,
    [engine.ALERT_KIND, rows.map((r) => engine.externalId(r.id))])).rows.map((r) => r.ticket_external_id)) : new Set();
  const effOf = new Map();
  for (const a of agents) effOf.set(a.id, effectiveOf ? await effectiveOf(a) : await policyStore.effectiveForAgent(db, a));
  const byId = new Map(agents.map((a) => [a.id, a]));

  const jobs = rows.map((j) => {
    const a = byId.get(j.agent_id);
    const eff = effOf.get(j.agent_id);
    const st = states.get(j.agent_id);
    const s = backups.settingsFrom(eff.values);
    const v = s.mode === "off"
      ? { status: "off", label: backups.STATUS.off.label, kind: "info", reason: "Backup-Überwachung in der Richtlinie ausgeschaltet", maxAgeHours: j.max_age_hours || s.maxAgeHours }
      : backups.evaluate(j, { values: eff.values, now, lastResultAt: st && st.last_result_at });
    const sv = backups.successView(aggBy.get(j.id), j.last_success_at);
    return {
      id: j.id, agentId: j.agent_id, hostname: a.hostname, deviceId: a.general_device_id, deviceName: a.device_name || a.hostname,
      customerId: a.customer_id,
      product: j.product, productLabel: parse.PRODUCTS[j.product] || j.product,
      name: j.name, type: j.job_type, typeLabel: backups.jobTypeLabel(j.job_type), target: j.target,
      scheduleEnabled: j.schedule_enabled, nextRunAt: j.next_run_at, nextRunNote: j.next_run_note,
      lastRunAt: j.last_run_at, lastResult: j.last_result, lastResultLabel: backups.RESULT_LABELS[j.last_result] || j.last_result,
      durationSeconds: j.last_duration_seconds, sizeBytes: j.last_size_bytes === null ? null : Number(j.last_size_bytes),
      lastSuccessAt: sv.lastSuccessAt, lastWarningAt: sv.lastWarningAt, warningAfterSuccess: sv.warningAfterSuccess, lastMessage: j.last_message, running: j.running,
      failStreak: j.fail_streak, warnStreak: j.warn_streak,
      maxAgeHours: v.maxAgeHours, ownMaxAge: j.max_age_hours, policyMaxAgeHours: s.maxAgeHours, monitored: j.monitored, missing: j.missing,
      status: v.status, statusLabel: backups.STATUS[v.status].label, statusKind: backups.STATUS[v.status].kind, reason: v.reason,
      alertOpen: open.has(engine.externalId(j.id)),
      strip: withStrip ? backups.strip(runsBy.get(j.id) || []) : [],
    };
  }).sort((x, y) => backups.STATUS[x.status].order - backups.STATUS[y.status].order || x.deviceName.localeCompare(y.deviceName, "de") || x.name.localeCompare(y.name, "de"));

  const agentViews = agents.map((a) => {
    const st = states.get(a.id) || {};
    const eff = effOf.get(a.id);
    return {
      agentId: a.id, hostname: a.hostname, deviceId: a.general_device_id, deviceName: a.device_name || a.hostname,
      role: eff.role, products: productsView(st.products), lastResultAt: st.last_result_at || null, lastRequestedAt: st.last_requested_at || null,
      nextDueAt: st.next_due_at || null, lastError: st.last_error || "",
      monitoring: backups.monitoringLabel(eff.values, { role: eff.role, products: st.products }),
      online: engine.isOnline(a), jobs: jobs.filter((j) => j.agentId === a.id).length,
    };
  });
  return { jobs, agentViews };
}

function countsOf(jobs) {
  const c = { jobs: jobs.length, ok: 0, warning: 0, failed: 0, overdue: 0, unknown: 0, off: 0 };
  for (const j of jobs) c[j.status]++;
  c.problems = c.failed + c.overdue + c.warning;
  return c;
}

function policyView(eff) {
  const v = eff.values;
  const s = backups.settingsFrom(v);
  return {
    mode: s.mode, modeLabel: (policies.SETTINGS.backupMonitor.valueLabels || {})[s.mode] || s.mode,
    source: eff.sources && eff.sources.backupMonitor ? eff.sources.backupMonitor.label : "",
    intervalMinutes: s.intervalMinutes, maxAgeHours: s.maxAgeHours, warnAfter: s.warnAfter, ticket: s.ticket,
  };
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  // sc: Kundenkreis der Anfrage — ein fremder Kunde ist „nicht gefunden" (gleiche 404 wie unbekannt).
  async function liveCustomer(id, sc) {
    return id ? (await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${sc.sql("id")}`, [id])).rows[0] : null;
  }
  async function agentsOf({ customerId = null, deviceId = null }, sc) {
    return (await pool.query(
      `SELECT a.*, gd.name AS device_name FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
        WHERE a.status = 'active' AND ($1::int IS NULL OR a.customer_id = $1) AND ($2::int IS NULL OR a.general_device_id = $2)
          AND ${sc.sql("a.customer_id")}
        ORDER BY lower(a.hostname)`, [customerId, deviceId])).rows;
  }

  // Übersicht: ?customerId= (Kunde › RMM › Datensicherung) oder ?deviceId= (Geräteansicht).
  app.get("/api/rmm/backups", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const deviceId = intId(req.query.deviceId);
    let customer;
    if (deviceId) {
      const d = (await pool.query(`SELECT customer_id FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
      customer = d ? await liveCustomer(d.customer_id, scopeOf(req)) : null;
    } else customer = await liveCustomer(intId(req.query.customerId), scopeOf(req));
    if (!customer) return res.status(404).json({ error: deviceId ? "Gerät nicht gefunden." : "Kunde nicht gefunden." });
    const agents = await agentsOf({ customerId: customer.id, deviceId }, scopeOf(req));
    const { jobs, agentViews } = await loadJobs(pool, agents);
    const custEff = policies.effectivePolicy(await policyStore.loadLayers(pool, { customerId: customer.id }));
    const demo = (await demoCustomers.among(pool, [customer.id])).has(customer.id);
    // Doppelt überwacht: die ältere Check-Vorlage „Backup-Überwachung Server" gilt auch hier — auf
    // den von der Datensicherung überwachten Geräten schweigt sie (rmm-monitor.js); die Oberfläche
    // sagt das und verlinkt zum Entfernen.
    const legacyChecks = (await pool.query(
      `SELECT count(*)::int AS n FROM rmm_checks WHERE enabled AND template_key = ANY($1::text[]) AND (customer_id IS NULL OR customer_id = $2)`,
      [[...backups.LEGACY_KEYS], customer.id])).rows[0].n;
    const covered = legacyChecks ? await engine.coveredDevices(pool, { customerId: customer.id }) : new Set();
    const coveredHere = deviceId ? (covered.has(deviceId) ? 1 : 0) : covered.size;
    res.json({ customer, demo, policy: policyView(custEff), agents: agentViews, jobs, counts: countsOf(jobs),
      legacy: { checks: legacyChecks, suppressedDevices: coveredHere } });
  });

  // Ein Job mit Verlauf (30 Tage) und den Alarmen dazu.
  app.get("/api/rmm/backups/jobs/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const job = id ? (await pool.query(`SELECT * FROM rmm_backup_jobs WHERE id = $1`, [id])).rows[0] : null;
    const agent = job ? (await pool.query(
      `SELECT a.*, gd.name AS device_name FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
        JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL WHERE a.id = $1 AND ${scopeOf(req).sql("a.customer_id")}`, [job.agent_id])).rows[0] : null;
    if (!job || !agent) return res.status(404).json({ error: "Sicherungsjob nicht gefunden." });
    const { jobs } = await loadJobs(pool, [agent]);
    const view = jobs.find((j) => j.id === job.id);
    const runs = (await pool.query(
      `SELECT started_at, ended_at, result, duration_seconds, size_bytes, message FROM rmm_backup_runs
        WHERE job_id = $1 AND started_at > now() - interval '30 days' ORDER BY started_at DESC LIMIT 200`, [job.id])).rows.map((r) => ({
      startedAt: r.started_at, endedAt: r.ended_at, result: r.result, resultLabel: backups.RESULT_LABELS[r.result] || r.result,
      durationSeconds: r.duration_seconds, sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes), message: r.message,
    }));
    const alerts = (await pool.query(
      `SELECT id, title, severity, status, opened_at, resolved_at, ticket_label, ticket_url FROM rmm_alerts
        WHERE kind = $1 AND ticket_external_id = $2 ORDER BY opened_at DESC LIMIT 10`, [engine.ALERT_KIND, engine.externalId(job.id)])).rows;
    res.json({ job: view, runs, alerts });
  });

  // Schwelle je Job (null = Richtlinie) und „überwachen" an/aus.
  app.patch("/api/rmm/backups/jobs/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const id = intId(req.params.id);
    const job = id ? (await pool.query(`SELECT * FROM rmm_backup_jobs WHERE id = $1`, [id])).rows[0] : null;
    const agent = job ? (await pool.query(
      `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL WHERE a.id = $1 AND ${scopeOf(req).sql("a.customer_id")}`, [job.agent_id])).rows[0] : null;
    if (!job || !agent) return res.status(404).json({ error: "Sicherungsjob nicht gefunden." });
    const b = req.body || {};
    const sets = [];
    const params = [job.id];
    const changes = [];
    if (Object.prototype.hasOwnProperty.call(b, "maxAgeHours")) {
      const raw = b.maxAgeHours;
      const val = raw === null || raw === "" ? null : Number(raw);
      if (val !== null && !(Number.isInteger(val) && val >= 1 && val <= 720)) return res.status(400).json({ error: "Schwelle: ganze Stunden von 1 bis 720 — oder leer für den Wert der Richtlinie." });
      params.push(val);
      sets.push(`max_age_hours = $${params.length}`);
      changes.push(val === null ? "Schwelle wie Richtlinie" : `Schwelle ${val} h`);
    }
    if (Object.prototype.hasOwnProperty.call(b, "monitored")) {
      if (typeof b.monitored !== "boolean") return res.status(400).json({ error: "„überwachen“ muss ja oder nein sein." });
      params.push(b.monitored);
      sets.push(`monitored = $${params.length}`);
      changes.push(b.monitored ? "wird überwacht" : "aus der Überwachung genommen");
    }
    if (!sets.length) return res.status(400).json({ error: "Nichts zu ändern." });
    await pool.query(`UPDATE rmm_backup_jobs SET ${sets.join(", ")} WHERE id = $1`, params);
    // Sofort neu bewerten: eine größere Schwelle schließt einen Überfällig-Alarm gleich. Nicht bei
    // Demo-Kunden — wie der Takt: ihre Alarme sind gesät, eine Neubewertung öffnete echte Alarme
    // und über flush Tickets für erfundene Geräte. Die Werte sind trotzdem gespeichert.
    if (!(await demoCustomers.among(pool, [agent.customer_id])).has(agent.customer_id)) {
      const events = [];
      await engine.evaluateLocked(pool, agent, { events, logAudit }); // gleiche Sperre wie der Takt
      if (events.length) await require("../lib/alert-tickets").flush(pool, events, { logAudit }).catch(() => 0);
    }
    await logAudit(pool, {
      customerId: agent.customer_id, entityType: "rmm_backup_jobs", entityName: job.name, action: "updated",
      agentId: agent.id, deviceId: agent.general_device_id || undefined, detail: `Datensicherung „${job.name}" (${agent.hostname}): ${changes.join(", ")}`,
      actor: currentUser(req),
    });
    const { jobs } = await loadJobs(pool, [agent]);
    res.json({ ok: true, job: jobs.find((j) => j.id === job.id) || null });
  });

  // „Jetzt abfragen": an allen erreichbaren Geräten des Kunden (bzw. am Gerät), bei denen die
  // Überwachung nicht aus ist.
  app.post("/api/rmm/backups/poll", async (req, res) => {
    if (!requirePermission(req, res, "rmm.command.inventory")) return;
    const deviceId = intId(req.body && req.body.deviceId);
    let customer;
    if (deviceId) {
      const d = (await pool.query(`SELECT customer_id FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
      customer = d ? await liveCustomer(d.customer_id, scopeOf(req)) : null;
    } else customer = await liveCustomer(intId(req.body && req.body.customerId), scopeOf(req));
    if (!customer) return res.status(404).json({ error: deviceId ? "Gerät nicht gefunden." : "Kunde nicht gefunden." });
    if ((await demoCustomers.among(pool, [customer.id])).has(customer.id)) {
      return res.status(409).json({ error: "Demo-Kunde: die Geräte gibt es nicht, es wird nichts abgefragt." });
    }
    const all = await agentsOf({ customerId: customer.id, deviceId }, scopeOf(req));
    const targets = [];
    let off = 0;
    for (const a of all.slice(0, 500)) {
      const eff = await policyStore.effectiveForAgent(pool, a);
      if (backups.settingsFrom(eff.values).mode === "off") off++;
      else targets.push(a);
    }
    const out = await engine.pollAgents(pool, targets.slice(0, 200), { createdBy: currentUser(req), logAudit });
    if (out.error) return res.status(503).json({ error: out.error });
    await logAudit(pool, {
      customerId: customer.id, entityType: "rmm_backup_agents", entityName: customer.name, action: "poll",
      detail: `Datensicherung: Abfrage an ${out.queued} ${out.queued === 1 ? "Gerät" : "Geräten"} angestoßen${out.refused.length ? `, ${out.refused.length} abgelehnt` : ""}`,
      actor: currentUser(req),
    });
    res.json({ ...out, off, total: all.length });
  });

  // Lagebild: Sicherungen mit Problemen je Kunde (Fehler, Überfällig, Warnung).
  app.get("/api/rmm/backups/summary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agents = (await pool.query(
      `SELECT a.*, gd.name AS device_name, c.name AS customer_name FROM rmm_agents a
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
         LEFT JOIN general_devices gd ON gd.id = a.general_device_id
        WHERE a.status = 'active' AND EXISTS (SELECT 1 FROM rmm_backup_jobs j WHERE j.agent_id = a.id) AND ${scopeOf(req).sql("a.customer_id")}`)).rows;
    const { jobs } = await loadJobs(pool, agents, { withStrip: false });
    const names = new Map(agents.map((a) => [a.customer_id, a.customer_name]));
    const per = new Map();
    for (const j of jobs) {
      if (!per.has(j.customerId)) per.set(j.customerId, { id: j.customerId, name: names.get(j.customerId), jobs: 0, failed: 0, overdue: 0, warning: 0, unknown: 0 });
      const c = per.get(j.customerId);
      c.jobs++;
      if (c[j.status] !== undefined) c[j.status]++;
    }
    const customers = [...per.values()].map((c) => ({ ...c, problems: c.failed + c.overdue + c.warning }))
      .sort((a, b) => b.problems - a.problems || a.name.localeCompare(b.name, "de"));
    const counts = countsOf(jobs);
    res.json({ jobs: counts.jobs, problems: counts.problems, failed: counts.failed, overdue: counts.overdue, warning: counts.warning, unknown: counts.unknown, customers });
  });
}

module.exports = { register, loadJobs, countsOf, productsView };
