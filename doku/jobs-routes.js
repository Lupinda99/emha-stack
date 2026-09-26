// Jobs und Massenaktionen (Masterplan Kap. 65, 67, 73, 89, 93, 126, 162).
//
//   rmm.view       Jobs und Läufe ansehen (Ausgaben nur mit dem Recht des jeweiligen Befehls)
//   rmm.jobs.edit  anlegen, ändern, löschen, von Hand starten, Massenaktion
//
// Wer einen Job anlegt, braucht zusätzlich das Recht JEDES Schritts (einen Neustart-Schritt nur mit
// rmm.command.reboot usw.). Läuft der Job später per Zeitplan, gibt es keinen Request mehr, gegen
// den man prüfen könnte — die Prüfung beim Anlegen ist die, die zählt.
const commandState = require("./command-state");
const jobEngine = require("./job-engine");
const schedule = require("./job-schedule");
const rmmMonitor = require("./rmm-monitor");
const commandGuard = require("./lib/command-guard");

const MAX_TARGETS_WITHOUT_CONFIRM = 50;

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const versionLookup = async (id) => (id ? (await pool.query(
    `SELECT v.*, s.language, s.archived_at, s.customer_id AS script_customer_id FROM rmm_script_versions v
       JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`, [id])).rows[0] || null : null);
  const catalogLookup = async (id) => (Number.isInteger(id) && id > 0 ? (await pool.query(
    `SELECT * FROM rmm_software_catalog WHERE id = $1 AND archived_at IS NULL`, [id])).rows[0] || null : null);

  function validateTarget(t, customerId) {
    if (!t || typeof t !== "object") return { error: "Ziel fehlt." };
    if (Array.isArray(t.agentIds)) {
      const ids = [...new Set(t.agentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 5000);
      if (ids.length === 0) return { error: "Keine Geräte gewählt." };
      return { target: { agentIds: ids } };
    }
    if (intId(t.groupId)) return { target: { groupId: intId(t.groupId) } };
    if (intId(t.customerId)) {
      if (customerId && intId(t.customerId) !== customerId) return { error: "Ziel gehört zu einem anderen Kunden als der Job." };
      return { target: { customerId: intId(t.customerId), locationId: intId(t.locationId) || undefined } };
    }
    return { error: "Ziel: Geräte, Gruppe oder Kunde angeben." };
  }

  // Stufenweise Ausrollung (R9) aus dem Request: null = alles auf einmal.
  function readRollout(r) {
    if (!r || typeof r !== "object") return { rollout: null };
    const testCount = parseInt(r.testCount, 10);
    const ids = Array.isArray(r.testAgentIds) ? r.testAgentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5000) : [];
    if (!ids.length && !(testCount >= 1 && testCount <= 1000)) return { error: "Testgruppe: 1 bis 1000 Geräte." };
    const max = r.maxFailPercent === undefined || r.maxFailPercent === "" ? 0 : Number(r.maxFailPercent);
    if (!Number.isFinite(max) || max < 0 || max > 100) return { error: "Erlaubte Fehler in der Testgruppe: 0 bis 100 %." };
    return { rollout: { ...(ids.length ? { testAgentIds: ids } : { testCount }), maxFailPercent: max, auto: r.auto === true } };
  }

  // Liest und prüft einen Job aus dem Request. Liefert die Spalten oder {error, status}.
  // existing: {steps, secrets} des bisherigen Jobs beim Bearbeiten (siehe job-engine prepareSteps).
  async function readJob(req, body = req.body, existing = null) {
    const b = body || {};
    const name = String(b.name || "").trim().slice(0, 120);
    if (!name) return { error: "Name fehlt." };
    const customerId = intId(b.customerId);
    if (customerId) {
      const c = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
      if (!c.rowCount) return { error: "Kunde nicht gefunden.", status: 404 };
    }
    const prepared = await jobEngine.prepareSteps(b.steps, versionLookup, commandState, { existing, catalogLookup });
    if (prepared.error) return { error: prepared.error };
    for (const s of prepared.steps) {
      const def = commandState.commandDef(s.type);
      if (!hasPermission(req, def.permission)) return { error: `Für den Schritt „${def.label}" fehlt das Recht (${def.permission}).`, status: 403 };
      if (s.type === "RUN_SCRIPT") {
        const v = await versionLookup(s.params.versionId);
        if (v.archived_at) return { error: "Ein Schritt nutzt ein archiviertes Skript." };
        if (v.script_customer_id && v.script_customer_id !== customerId) return { error: "Ein kundeneigenes Skript geht nur in einem Job desselben Kunden." };
      }
      if (s.catalogCustomerId && s.catalogCustomerId !== customerId) return { error: "Ein kundeneigenes Katalogpaket geht nur in einem Job desselben Kunden." };
    }
    const target = validateTarget(b.target, customerId);
    if (target.error) return target;
    const sched = schedule.validateSchedule(b.schedule || { kind: "manual" });
    if (sched.error) return sched;
    const windowMinutes = b.windowMinutes === undefined ? 480 : Number(b.windowMinutes);
    if (!Number.isInteger(windowMinutes) || windowMinutes < 5 || windowMinutes > 10080) return { error: "Zeitfenster: 5 Minuten bis 7 Tage." };
    return {
      name, description: String(b.description || "").slice(0, 2000), customerId,
      steps: prepared.steps, secrets: prepared.secrets, target: target.target, schedule: sched.schedule,
      windowMinutes, enabled: b.enabled !== false,
    };
  }

  app.get("/api/rmm/jobs", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = intId(req.query.customerId);
    const { rows } = await pool.query(
      `SELECT j.id, j.customer_id, j.name, j.description, j.steps, j.target, j.schedule, j.window_minutes, j.enabled,
              j.next_run_at, j.last_run_at, j.created_by, j.updated_at, c.name AS customer_name,
              r.id AS last_run_id, r.finished_at AS last_run_finished,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS last_run_counts
         FROM rmm_jobs j
         LEFT JOIN customers c ON c.id = j.customer_id
         LEFT JOIN LATERAL (SELECT * FROM rmm_job_runs WHERE job_id = j.id ORDER BY started_at DESC LIMIT 1) r ON true
        WHERE ($1::int IS NULL OR j.customer_id IS NULL OR j.customer_id = $1)
        ORDER BY lower(j.name)`,
      [customerId]);
    res.json({ items: rows.map((j) => ({ ...j, scheduleText: schedule.describe(j.schedule) })), catalog: commandState.publicCatalog() });
  });

  app.get("/api/rmm/jobs/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const job = id ? (await pool.query(
      `SELECT j.*, c.name AS customer_name FROM rmm_jobs j LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id = $1`, [id])).rows[0] : null;
    if (!job) return res.status(404).json({ error: "Job nicht gefunden." });
    // Welche geheimen Parameter gespeichert sind (Namen, nie Werte) — die Oberfläche zeigt dann
    // "gespeichert" statt eines leeren Pflichtfelds.
    const stored = jobEngine.openJobSecrets(job);
    delete job.secret_args;
    // Skript-Schritte mit Name, Parametern und der neuesten Version anreichern: der Editor kennt
    // sonst nur die neueste Version jedes Skripts und fände eine ältere nicht wieder (Review,
    // Befund 3).
    const versionIds = job.steps.filter((s) => s.type === "RUN_SCRIPT").map((s) => Number(s.params && s.params.versionId)).filter(Boolean);
    if (versionIds.length) {
      const { rows: vs } = await pool.query(
        `SELECT v.id, v.version, v.parameters, s.name, s.id AS script_id,
                (SELECT id FROM rmm_script_versions WHERE script_id = s.id ORDER BY version DESC LIMIT 1) AS latest_id,
                (SELECT max(version) FROM rmm_script_versions WHERE script_id = s.id) AS latest_version
           FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = ANY($1::int[])`, [versionIds]);
      const byId = new Map(vs.map((v) => [v.id, v]));
      for (const s of job.steps) {
        const v = s.type === "RUN_SCRIPT" ? byId.get(Number(s.params && s.params.versionId)) : null;
        if (v) s.script = { name: v.name, version: v.version, parameters: v.parameters, latestId: v.latest_id, latestVersion: v.latest_version };
        if (s.key && stored[s.key]) s.storedSecrets = Object.keys(stored[s.key]);
      }
    }
    const runs = (await pool.query(
      `SELECT r.id, r.trigger, r.started_by, r.started_at, r.expires_at, r.finished_at,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS counts
         FROM rmm_job_runs r WHERE r.job_id = $1 ORDER BY r.started_at DESC LIMIT 20`, [id])).rows;
    res.json({ ...job, scheduleText: schedule.describe(job.schedule), runs });
  });

  app.post("/api/rmm/jobs", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const j = await readJob(req);
    if (j.error) return res.status(j.status || 400).json({ error: j.error });
    const next = schedule.nextRunAt(j.schedule, new Date());
    const { rows } = await pool.query(
      `INSERT INTO rmm_jobs (customer_id, name, description, steps, target, schedule, window_minutes, enabled, next_run_at,
                             secret_args, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
      [j.customerId, j.name, j.description, JSON.stringify(j.steps), JSON.stringify(j.target), JSON.stringify(j.schedule),
       j.windowMinutes, j.enabled, j.enabled ? next : null, jobEngine.sealJobSecrets(j.customerId, j.secrets), currentUser(req)]);
    await logAudit(pool, {
      customerId: j.customerId || undefined, entityType: "rmm_jobs", entityName: j.name, action: "created",
      detail: `${j.steps.map((s) => s.type).join(" → ")}; ${schedule.describe(j.schedule)}`, actor: currentUser(req),
    });
    res.json({ id: rows[0].id });
  });

  app.put("/api/rmm/jobs/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const id = intId(req.params.id);
    const cur = id ? (await pool.query(`SELECT * FROM rmm_jobs WHERE id = $1`, [id])).rows[0] : null;
    if (!cur) return res.status(404).json({ error: "Job nicht gefunden." });
    // Geheime Werte, die im Formular nicht erneut eingegeben wurden, bleiben erhalten — der Browser
    // bekommt sie nie zurück. Übernommen wird nur, was zum selben Schritt (Schlüssel) und demselben
    // Skript gehört; prepareSteps entscheidet das und liefert die fertige Zuordnung.
    const j = await readJob(req, req.body, { steps: cur.steps, secrets: jobEngine.openJobSecrets(cur) });
    if (j.error) return res.status(j.status || 400).json({ error: j.error });
    const merged = j.secrets;
    const next = schedule.nextRunAt(j.schedule, new Date());
    await pool.query(
      `UPDATE rmm_jobs SET customer_id = $2, name = $3, description = $4, steps = $5, target = $6, schedule = $7,
              window_minutes = $8, enabled = $9, next_run_at = $10, secret_args = $11, updated_by = $12, updated_at = now()
        WHERE id = $1`,
      [id, j.customerId, j.name, j.description, JSON.stringify(j.steps), JSON.stringify(j.target), JSON.stringify(j.schedule),
       j.windowMinutes, j.enabled, j.enabled ? next : null, jobEngine.sealJobSecrets(j.customerId, merged), currentUser(req)]);
    await logAudit(pool, {
      customerId: j.customerId || undefined, entityType: "rmm_jobs", entityName: j.name, action: "updated",
      detail: `${j.steps.map((s) => s.type).join(" → ")}; ${schedule.describe(j.schedule)}${j.enabled ? "" : " (aus)"}`, actor: currentUser(req),
    });
    res.json({ ok: true });
  });

  app.delete("/api/rmm/jobs/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const id = intId(req.params.id);
    const { rows } = id ? await pool.query(`DELETE FROM rmm_jobs WHERE id = $1 RETURNING name, customer_id`, [id]) : { rows: [] };
    if (!rows[0]) return res.status(404).json({ error: "Job nicht gefunden." });
    await logAudit(pool, { customerId: rows[0].customer_id || undefined, entityType: "rmm_jobs", entityName: rows[0].name, action: "deleted", actor: currentUser(req) });
    res.status(204).end();
  });

  // Vorschau: welche Geräte würde der Job jetzt erreichen?
  app.post("/api/rmm/jobs/preview-targets", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const t = validateTarget(req.body?.target, intId(req.body?.customerId));
    if (t.error) return res.status(400).json({ error: t.error });
    const agents = await jobEngine.resolveTargets(pool, { customer_id: intId(req.body?.customerId), target: t.target }, { groupMembers: rmmMonitor.groupMembers });
    res.json({ total: agents.length, sample: agents.slice(0, 20).map((a) => ({ id: a.id, hostname: a.hostname })) });
  });

  app.post("/api/rmm/jobs/:id/run", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const id = intId(req.params.id);
    const job = id ? (await pool.query(`SELECT * FROM rmm_jobs WHERE id = $1`, [id])).rows[0] : null;
    if (!job) return res.status(404).json({ error: "Job nicht gefunden." });
    for (const s of job.steps) {
      const def = commandState.commandDef(s.type);
      if (!def || !hasPermission(req, def.permission)) return res.status(403).json({ error: `Für den Schritt „${def ? def.label : s.type}" fehlt das Recht.` });
    }
    const ro = readRollout(req.body?.rollout);
    if (ro.error) return res.status(400).json({ error: ro.error });
    const out = await jobEngine.startRun(pool, job, { trigger: "manual", startedBy: currentUser(req), logAudit, groupMembers: rmmMonitor.groupMembers, rollout: ro.rollout });
    if (out.error) return res.status(400).json({ error: out.error });
    res.json({ runId: out.run.id, targets: out.targets });
  });

  // Massenaktion (Kap. 65): EIN Befehl an viele Geräte, ohne vorher einen Job anzulegen. Intern ein
  // Lauf ohne Job, damit Fortschritt und Ergebnis genauso nachvollziehbar sind. Mehr als 50 Geräte
  // nur mit ausdrücklicher Bestätigung (confirm: true) — die Oberfläche zeigt vorher die Zahl.
  // Neustart/Abschalten haben eigene, strengere Hürden (checkMassPower unten).
  app.post("/api/rmm/mass-action", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const b = req.body || {};
    const customerId = intId(b.customerId);
    const fake = { ...b, name: String(b.name || "").trim() || "Massenaktion", steps: [{ type: b.type, params: b.params, scriptVersionId: b.scriptVersionId, args: b.args }] };
    const j = await readJob(req, fake);
    if (j.error) return res.status(j.status || 400).json({ error: j.error });
    let agents = await jobEngine.resolveTargets(pool, { customer_id: customerId, target: j.target }, { groupMembers: rmmMonitor.groupMembers });
    const ro = readRollout(b.rollout);
    if (ro.error) return res.status(400).json({ error: ro.error });
    let power = null;
    if (commandGuard.POWER_TYPES.includes(b.type)) {
      power = await checkMassPower(req, b, agents);
      if (power.reject) return res.status(power.reject.status).json(power.reject.body);
      agents = power.agents;
    } else if (agents.length > MAX_TARGETS_WITHOUT_CONFIRM && b.confirm !== true) {
      return res.status(409).json({ error: `Das trifft ${agents.length} Geräte. Bitte ausdrücklich bestätigen.`, needsConfirm: true, total: agents.length });
    }
    const def = commandState.commandDef(b.type);
    const job = {
      id: null, customer_id: customerId, name: `${j.name}: ${def.label}`, steps: j.steps, target: j.target,
      window_minutes: j.windowMinutes, secret_args: jobEngine.sealJobSecrets(customerId, j.secrets),
    };
    const out = await jobEngine.startRun(pool, job, {
      trigger: "mass-action", startedBy: currentUser(req), logAudit, groupMembers: rmmMonitor.groupMembers, rollout: ro.rollout,
      // Server/DC ausgelassen → nur die verbliebenen Ziele (resolveTargets würde sie sonst neu finden).
      ...(power ? { agentIds: agents.map((a) => a.id), notBefore: power.notBefore, powerOverride: power.override } : {}),
    });
    if (out.error) return res.status(400).json({ error: out.error });
    if (power) {
      await logAudit(pool, {
        customerId: customerId || undefined, entityType: "rmm_jobs", entityName: job.name, action: "mass-power",
        detail: `Lauf #${out.run.id}: ${def.label} auf ${agents.length} Geräten, Vorlauf ${power.delayMinutes} min${power.skippedServers ? `, ${power.skippedServers} Server/DC ausgelassen` : ""}${power.serversIncluded ? `, ${power.serversIncluded} Server/DC eingeschlossen` : ""}${power.override ? ", Bremse aufgehoben (rmm.mass.unlimited)" : ""}`,
        actor: currentUser(req),
      });
    }
    res.json({ runId: out.run.id, targets: out.targets, ...(power ? { notBefore: power.notBefore, skippedServers: power.skippedServers } : {}) });
  });

  // Massen-Neustart/-Abschaltung (Tiefen-Audit A8, P1-2, Szenario 18). Reihenfolge der Hürden:
  //   1. Server und Domänencontroller: ohne includeServers ausgelassen; mit nur mit rmm.mass.unlimited.
  //   2. Mehr als MASS_POWER_MAX Ziele: nur mit rmm.mass.unlimited (409 sonst).
  //   3. Bremse je Kunde/global (offen + letzte 30 min): passt die Aktion nicht hinein → 409;
  //      mit rmm.mass.unlimited gilt sie für diesen Lauf nicht.
  //   4. Bestätigung mit eingetippter Anzahl (confirmCount === Zahl der Ziele), sonst 409 mit allem,
  //      was die Oberfläche für die Rückfrage braucht (Zahl, Server, Geschäftszeit, Bremse).
  //   5. Vorlauf delayMinutes (Standard 5, 0–60): bis dahin lässt sich der Lauf abbrechen.
  // Liefert { agents, notBefore, override, delayMinutes, skippedServers, serversIncluded } oder
  // { reject: { status, body } }.
  async function checkMassPower(req, b, all) {
    const unlimited = hasPermission(req, "rmm.mass.unlimited");
    const servers = all.filter((a) => commandGuard.isServerAgent(a));
    if (b.includeServers === true && servers.length && !unlimited) {
      return { reject: { status: 403, body: { error: "Server und Domänencontroller in einer Massenaktion neu starten darf nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ (rmm.mass.unlimited) hat.", code: "power-servers" } } };
    }
    const agents = b.includeServers === true ? all : all.filter((a) => !commandGuard.isServerAgent(a));
    const skippedServers = all.length - agents.length;
    if (!agents.length) {
      return { reject: { status: 400, body: { error: skippedServers ? `Alle ${skippedServers} Ziele sind Server oder Domänencontroller — dafür „Server einschließen“ wählen.` : "Keine Geräte gewählt.", code: "power-empty", skippedServers } } };
    }
    if (agents.length > commandGuard.MASS_POWER_MAX && !unlimited) {
      return { reject: { status: 409, body: {
        error: `Das trifft ${agents.length} Geräte. Mehr als ${commandGuard.MASS_POWER_MAX} Neustarts auf einmal darf nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat — bitte in kleineren Gruppen.`,
        code: "power-limit", total: agents.length, limit: commandGuard.MASS_POWER_MAX,
      } } };
    }
    const plan = commandGuard.planPower(agents, await commandGuard.powerUsage(pool));
    if (!plan.ok && !unlimited) {
      const names = plan.customers.length ? (await pool.query(`SELECT id, name FROM customers WHERE id = ANY($1::int[])`, [plan.customers.map((c) => c.customerId)])).rows : [];
      const nameOf = new Map(names.map((c) => [c.id, c.name]));
      const parts = plan.customers.slice(0, 5).map((c) => `${nameOf.get(c.customerId) || `Kunde #${c.customerId}`}: ${c.planned} geplant, ${c.free} frei`);
      if (plan.global.planned > plan.global.free) parts.push(`insgesamt ${plan.global.planned} geplant, ${plan.global.free} frei`);
      return { reject: { status: 409, body: {
        error: `Die Neustart-Bremse lässt das nicht zu (höchstens ${commandGuard.POWER_PER_CUSTOMER} je Kunde und ${commandGuard.POWER_GLOBAL} insgesamt in ${commandGuard.POWER_WINDOW_MINUTES} min): ${parts.join("; ")}.`,
        code: "power-brake", plan,
      } } };
    }
    const delay = b.delayMinutes === undefined || b.delayMinutes === "" ? commandGuard.MASS_POWER_DELAY_DEFAULT : Number(b.delayMinutes);
    if (!Number.isInteger(delay) || delay < 0 || delay > commandGuard.MASS_POWER_DELAY_MAX) {
      return { reject: { status: 400, body: { error: `Vorlauf: 0 bis ${commandGuard.MASS_POWER_DELAY_MAX} Minuten.` } } };
    }
    if (Number(b.confirmCount) !== agents.length) {
      const serversIn = agents.filter((a) => commandGuard.isServerAgent(a));
      return { reject: { status: 409, body: {
        error: `Das startet ${agents.length} ${agents.length === 1 ? "Gerät" : "Geräte"} neu. Zur Bestätigung bitte die Anzahl eintippen.`,
        code: "power-confirm", needsConfirm: true, needsCount: true, total: agents.length,
        skippedServers, servers: serversIn.length, serverNames: serversIn.slice(0, 10).map((a) => a.hostname),
        businessHours: commandGuard.businessHours(), delayMinutes: delay, overrideBrake: !plan.ok,
      } } };
    }
    return {
      agents, override: !plan.ok && unlimited, delayMinutes: delay, skippedServers,
      serversIncluded: agents.filter((a) => commandGuard.isServerAgent(a)).length,
      notBefore: delay > 0 ? new Date(Date.now() + delay * 60000).toISOString() : null,
    };
  }

  app.get("/api/rmm/job-runs/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const run = id ? (await pool.query(`SELECT * FROM rmm_job_runs WHERE id = $1`, [id])).rows[0] : null;
    if (!run) return res.status(404).json({ error: "Lauf nicht gefunden." });
    const targets = (await pool.query(
      `SELECT t.*, c.type AS command_type, c.status AS command_status, c.exit_code, c.output, c.finished_at AS command_finished_at,
              a.general_device_id, a.customer_id
         FROM rmm_job_run_targets t
         LEFT JOIN rmm_commands c ON c.id = t.command_id
         LEFT JOIN rmm_agents a ON a.id = t.agent_id
        WHERE t.run_id = $1 ORDER BY t.status, lower(t.hostname)`, [id])).rows;
    for (const t of targets) {
      const def = commandState.commandDef(t.command_type);
      if (def && !hasPermission(req, def.permission)) t.output = t.output ? "(Ausgabe nur mit dem Recht für diesen Befehl sichtbar)" : "";
    }
    res.json({ ...run, targets });
  });

  // Laufliste (R9): seitenweise, gefiltert nach Zustand (open|finished) und Anlass.
  app.get("/api/rmm/job-runs", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const state = String(req.query.state || "");
    const trigger = String(req.query.trigger || "");
    const { rows } = await pool.query(
      `SELECT r.id, r.job_id, r.job_name, r.trigger, r.started_by, r.started_at, r.expires_at, r.finished_at, r.customer_id,
              r.cancelled_at, r.cancelled_by, r.rollout, r.retry_of,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS counts,
              count(*) OVER ()::int AS total_count
         FROM rmm_job_runs r
        WHERE ($1 = '' OR ($1 = 'open' AND r.finished_at IS NULL) OR ($1 = 'finished' AND r.finished_at IS NOT NULL))
          AND ($2 = '' OR r.trigger = $2)
        ORDER BY r.started_at DESC, r.id DESC LIMIT $3 OFFSET $4`, [state, trigger, limit, offset]);
    const total = rows.length ? rows[0].total_count : 0;
    for (const r of rows) delete r.total_count;
    res.json({ items: rows, total, offset, limit });
  });

  // Lauf abbrechen (R9).
  app.post("/api/rmm/job-runs/:id/cancel", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const id = intId(req.params.id);
    if (!id) return res.status(404).json({ error: "Lauf nicht gefunden." });
    const out = await jobEngine.cancelRun(pool, id, { actor: currentUser(req), logAudit });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json(out);
  });

  // Zweite Stufe einer stufenweisen Ausrollung freigeben (R9).
  app.post("/api/rmm/job-runs/:id/release", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const id = intId(req.params.id);
    const run = id ? (await pool.query(`SELECT * FROM rmm_job_runs WHERE id = $1`, [id])).rows[0] : null;
    if (!run) return res.status(404).json({ error: "Lauf nicht gefunden." });
    for (const s of run.steps) {
      const def = commandState.commandDef(s.type);
      if (!def || !hasPermission(req, def.permission)) return res.status(403).json({ error: `Für den Schritt „${def ? def.label : s.type}" fehlt das Recht.` });
    }
    const out = await jobEngine.releaseHeld(pool, id, { logAudit, actor: currentUser(req) });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json(out);
  });

  // Fehlgeschlagene erneut ausführen (R9): ein neuer Lauf mit denselben Schritten, nur für die
  // Geräte, auf denen der Lauf fehlgeschlagen oder verfallen ist. Geheime Parameter sind nach dem
  // Lauf gelöscht (Kap. 88) — sie kommen nur aus dem Job, wenn dessen Schritte unverändert sind.
  app.post("/api/rmm/job-runs/:id/retry", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const id = intId(req.params.id);
    const run = id ? (await pool.query(`SELECT * FROM rmm_job_runs WHERE id = $1`, [id])).rows[0] : null;
    if (!run) return res.status(404).json({ error: "Lauf nicht gefunden." });
    if (!run.finished_at) return res.status(409).json({ error: "Der Lauf ist noch nicht fertig." });
    // Doppelklick-Schutz: derselbe Ursprungslauf höchstens einmal je Minute wiederholen.
    const recent = (await pool.query(
      `SELECT id FROM rmm_job_runs WHERE retry_of = $1 AND started_at > now() - interval '60 seconds' LIMIT 1`, [id])).rows[0];
    if (recent) return res.status(409).json({ error: `Dieser Lauf wurde gerade erst wiederholt (Lauf #${recent.id}).`, runId: recent.id });
    for (const s of run.steps) {
      const def = commandState.commandDef(s.type);
      if (!def || !hasPermission(req, def.permission)) return res.status(403).json({ error: `Für den Schritt „${def ? def.label : s.type}" fehlt das Recht.` });
    }
    const agentIds = (await pool.query(
      `SELECT agent_id FROM rmm_job_run_targets WHERE run_id = $1 AND status IN ('failed', 'expired')`, [id])).rows.map((r) => r.agent_id);
    if (!agentIds.length) return res.status(409).json({ error: "In diesem Lauf ist nichts fehlgeschlagen." });
    const job = run.job_id ? (await pool.query(`SELECT * FROM rmm_jobs WHERE id = $1`, [run.job_id])).rows[0] : null;
    const sameSteps = job && JSON.stringify(job.steps) === JSON.stringify(run.steps);
    let secretArgs = sameSteps ? job.secret_args : "";
    // Braucht ein Skript-Schritt geheime Werte, die es nicht mehr gibt? Dann lieber ablehnen als
    // ohne Kennwort laufen lassen.
    if (!secretArgs) {
      for (const s of run.steps.filter((x) => x.type === "RUN_SCRIPT")) {
        const v = await versionLookup(Number(s.params && s.params.versionId));
        if ((v?.parameters || []).some((p) => p.type === "secret" && p.required)) {
          return res.status(409).json({ error: "Ein Schritt braucht geheime Parameter, die nach dem Lauf gelöscht wurden. Bitte den Job neu starten." });
        }
      }
      secretArgs = "";
    }
    const out = await jobEngine.startRun(pool, {
      id: run.job_id && job ? run.job_id : null, customer_id: run.customer_id, name: run.job_name, steps: run.steps,
      window_minutes: job ? job.window_minutes : 480, secret_args: secretArgs,
    }, { trigger: "retry", startedBy: currentUser(req), logAudit, agentIds, retryOf: run.id });
    res.json({ runId: out.run.id, targets: out.targets });
  });
}

module.exports = { register };
