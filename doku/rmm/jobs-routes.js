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
const commandGuard = require("../lib/command-guard");
const rmmHold = require("../lib/rmm-hold");
const { scopeOf, allows, requireRows, unrestricted } = require("../lib/rmm-scope");

// Kundenkreis (Rechte je Kunde): Beschränkte legen nur kundengebundene Jobs an (ein Job „für alle
// Kunden" erreicht Geräte jedes Kunden) — job-engine.resolveTargets schneidet die Ziele eines
// kundengebundenen Jobs auf dessen Kunden. Zusätzlich lehnt targetsInScope die GANZE Anfrage ab, wenn
// ein genanntes Ziel (Agent, Gruppe) außerhalb liegt, statt es still auszulassen.
async function targetsInScope(sc, pool, target) {
  // requireRows kehrt für Unbeschränkte ohne Abfrage zurück und meldet im Probebetrieb (Review W1 Nr. 8).
  if (!target) return;
  if (Array.isArray(target.agentIds)) await requireRows(sc, pool, "rmm_agents", target.agentIds);
  if (target.groupId) await requireRows(sc, pool, "rmm_device_groups", [target.groupId], { allowGlobal: true });
}
// Zähler der Läufe (Ziele je Zustand) für Beschränkte nur über sichtbare Agenten: ein Job „für alle
// Kunden" trifft auch fremde Geräte, deren Zahl hier nicht erscheinen darf.
const targetCountScope = (sc) => (unrestricted(sc, "zielzaehler") ? "" : ` AND agent_id IN (SELECT id FROM rmm_agents WHERE ${sc.sql("customer_id")})`);

const MAX_TARGETS_WITHOUT_CONFIRM = 50;

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser }) {
  // --- Bedenkzeit (lib/rmm-hold.js) --------------------------------------------------------------
  // Jobs per Zeitplan/Onboarding laufen ohne Menschen und werden nie gehalten — deshalb wird ihre
  // ANLAGE bzw. ÄNDERUNG gehalten, wenn ein Lauf riskant wäre. Ein Job „nur von Hand" oder ein
  // ausgeschalteter braucht das nicht: sein Lauf von Hand wird selbst geprüft (POST …/run).
  // Ausnahme (Audit C2): startet eine eingeschaltete Automatik-Regel den Job „nur von Hand", läuft er
  // doch ohne Menschen — dann zählt er wie ein Onboarding-Job für jedes Gerät der Regel-Kunden.
  async function jobRisk(j, jobId = null) {
    if (!j.enabled || !j.schedule) return null;
    const extraTargets = [];
    if (j.schedule.kind === "manual") {
      const rules = jobId ? (await pool.query(
        `SELECT DISTINCT customer_id FROM rmm_automation_rules WHERE enabled AND actions @> $1::jsonb`,
        [JSON.stringify([{ kind: "run_job", params: { jobId } }])])).rows : [];
      if (!rules.length) return null;
      const ids = rules.some((r) => !r.customer_id)
        ? (await pool.query(`SELECT customer_id FROM rmm_hold_settings WHERE enabled`)).rows.map((r) => r.customer_id)
        : rules.map((r) => r.customer_id);
      for (const id of ids) extraTargets.push({ customerId: id, server: true });
    }
    const agents = await jobEngine.resolveTargets(pool, { customer_id: j.customerId, target: j.target }, { groupMembers: rmmMonitor.groupMembers });
    if (j.schedule.kind === "onboarding") {
      // Onboarding trifft künftige Geräte — jedes davon kann ein Server sein.
      const ids = j.customerId ? [j.customerId]
        : (await pool.query(`SELECT customer_id FROM rmm_hold_settings WHERE enabled`)).rows.map((r) => r.customer_id);
      for (const id of ids) extraTargets.push({ customerId: id, server: true });
    }
    return rmmHold.decideBatch(pool, { steps: j.steps, agents, extraTargets });
  }
  // write(holdId) schreibt den Job (INSERT/UPDATE) gleich MIT hold_id und liefert seine ID — so gibt
  // es keinen Moment, in dem der Zeitplan den Job schon ohne Bedenkzeit sähe.
  async function holdJob(req, j, risk, write) {
    let jobId;
    const { hold } = await rmmHold.createHold(pool, {
      kind: "job", customerId: j.customerId, riskClass: "job", requestedBy: currentUser(req),
      summary: `Job „${j.name}" (${rmmHold.RISK_LABELS[risk.riskClass] || risk.riskClass})`, detail: { stepRisk: risk.riskClass },
    }, { logAudit, attach: async (h) => { jobId = await write(h.id); return { jobId }; } });
    return { jobId, hold };
  }
  // Lauf in der Bedenkzeit anlegen: alle Ziele 'held', gestartet wird nach Ablauf (releaseRunHold).
  async function startHeldRun(req, job, runOpts, risk, count) {
    const minutes = rmmHold.holdMinutes();
    let out;
    const { hold } = await rmmHold.createHold(pool, {
      kind: "job_run", customerId: job.customer_id, riskClass: risk.riskClass, requestedBy: currentUser(req),
      summary: `${job.name} auf ${count} ${count === 1 ? "Gerät" : "Geräten"}`, detail: { trigger: runOpts.trigger, targets: count },
    }, {
      logAudit, minutes,
      attach: async (h) => {
        out = await jobEngine.startRun(pool, job, { ...runOpts, holdId: h.id, holdMinutes: minutes });
        if (out.error) throw Object.assign(new Error(out.error), { userFacing: true });
        return { jobRunId: out.run.id };
      },
    });
    return { run: out.run, targets: out.targets, held: rmmHold.heldResponse(hold) };
  }

  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const versionLookup = async (id) => (id ? (await pool.query(
    `SELECT v.*, s.language, s.archived_at, s.customer_id AS script_customer_id FROM rmm_script_versions v
       JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`, [id])).rows[0] || null : null);
  const catalogLookup = async (id) => (Number.isInteger(id) && id > 0 ? (await pool.query(
    `SELECT * FROM rmm_software_catalog WHERE id = $1 AND archived_at IS NULL`, [id])).rows[0] || null : null);

  // includeServers (Review M3): Neustart-Schritte erreichen Server/DCs nur, wenn das Ziel es
  // ausdrücklich erlaubt — readJob prüft dafür rmm.mass.unlimited.
  function validateTarget(t, customerId) {
    const out = validateTargetBase(t, customerId);
    if (out.target && t.includeServers === true) out.target.includeServers = true;
    return out;
  }
  function validateTargetBase(t, customerId) {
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
    // Kundenkreis: fremder Kunde wie ein unbekannter; Job für alle Kunden nur für Unbeschränkte.
    const sc = scopeOf(req);
    if (!allows(sc, customerId)) return { error: "Kunde nicht gefunden.", status: 404 };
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
    await targetsInScope(sc, pool, target.target);
    if (target.target.includeServers && prepared.steps.some((s) => commandGuard.isPowerCommand(s.type, s.params))
        && !hasPermission(req, "rmm.mass.unlimited")) {
      return { error: "Neustart-Schritte auf Servern und Domänencontrollern erlaubt nur das Recht „Massen-Neustarts ohne Obergrenze“ (rmm.mass.unlimited).", status: 403 };
    }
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
    // Kundenkreis: Jobs sichtbarer Kunden und Jobs für alle Kunden (lesen ja, ändern nur Unbeschränkte).
    const sc = scopeOf(req);
    const { rows } = await pool.query(
      `SELECT j.id, j.customer_id, j.name, j.description, j.steps, j.target, j.schedule, j.window_minutes, j.enabled, j.paused_reason,
              j.next_run_at, j.last_run_at, j.created_by, j.updated_at, c.name AS customer_name,
              r.id AS last_run_id, r.finished_at AS last_run_finished,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id${targetCountScope(sc)} GROUP BY status) x) AS last_run_counts
         FROM rmm_jobs j
         LEFT JOIN customers c ON c.id = j.customer_id
         LEFT JOIN LATERAL (SELECT * FROM rmm_job_runs WHERE job_id = j.id ORDER BY started_at DESC LIMIT 1) r ON true
        WHERE ($1::int IS NULL OR j.customer_id IS NULL OR j.customer_id = $1) AND ${sc.sqlOrGlobal("j.customer_id")}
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
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id${targetCountScope(scopeOf(req))} GROUP BY status) x) AS counts
         FROM rmm_job_runs r WHERE r.job_id = $1 ORDER BY r.started_at DESC LIMIT 20`, [id])).rows;
    res.json({ ...job, scheduleText: schedule.describe(job.schedule), runs });
  });

  app.post("/api/rmm/jobs", async (req, res) => {
    if (!requirePermission(req, res, "rmm.jobs.edit")) return;
    const j = await readJob(req);
    if (j.error) return res.status(j.status || 400).json({ error: j.error });
    const risk = await jobRisk(j);
    const next = schedule.nextRunAt(j.schedule, new Date());
    const insert = async (holdId) => (await pool.query(
      `INSERT INTO rmm_jobs (customer_id, name, description, steps, target, schedule, window_minutes, enabled, next_run_at,
                             secret_args, created_by, updated_by, hold_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12) RETURNING id`,
      [j.customerId, j.name, j.description, JSON.stringify(j.steps), JSON.stringify(j.target), JSON.stringify(j.schedule),
       j.windowMinutes, j.enabled, j.enabled ? next : null, jobEngine.sealJobSecrets(j.customerId, j.secrets), currentUser(req), holdId])).rows[0].id;
    const audit = () => logAudit(pool, {
      customerId: j.customerId || undefined, entityType: "rmm_jobs", entityName: j.name, action: "created",
      detail: `${j.steps.map((s) => s.type).join(" → ")}; ${schedule.describe(j.schedule)}`, actor: currentUser(req),
    });
    if (risk) {
      const { jobId, hold } = await holdJob(req, j, risk, insert);
      await audit();
      return res.status(202).json({ id: jobId, ...rmmHold.heldResponse(hold) });
    }
    const id = await insert(null);
    await audit();
    res.json({ id });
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
    const risk = await jobRisk(j, id);
    const next = schedule.nextRunAt(j.schedule, new Date());
    // Eine noch wartende Bedenkzeit gilt der alten Fassung — sie wird durch diese Änderung ersetzt.
    // Mit Audit (hold-cancel); das UPDATE unten schreibt enabled und hold_id danach neu.
    if (cur.hold_id) {
      await rmmHold.cancelHold(pool, cur.hold_id, { user: currentUser(req), reason: "durch eine neuere Änderung ersetzt", logAudit });
    }
    const update = async (holdId) => {
      await pool.query(
        `UPDATE rmm_jobs SET customer_id = $2, name = $3, description = $4, steps = $5, target = $6, schedule = $7,
                window_minutes = $8, enabled = $9, next_run_at = $10, secret_args = $11, updated_by = $12, updated_at = now(),
                paused_reason = '', hold_id = $13
          WHERE id = $1`,
        [id, j.customerId, j.name, j.description, JSON.stringify(j.steps), JSON.stringify(j.target), JSON.stringify(j.schedule),
         j.windowMinutes, j.enabled, j.enabled ? next : null, jobEngine.sealJobSecrets(j.customerId, merged), currentUser(req), holdId]);
      return id;
    };
    const held = risk ? (await holdJob(req, j, risk, update)).hold : (await update(null), null);
    await logAudit(pool, {
      customerId: j.customerId || undefined, entityType: "rmm_jobs", entityName: j.name, action: "updated",
      detail: `${j.steps.map((s) => s.type).join(" → ")}; ${schedule.describe(j.schedule)}${j.enabled ? "" : " (aus)"}`, actor: currentUser(req),
    });
    if (held) return res.status(202).json({ ok: true, ...rmmHold.heldResponse(held) });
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
    // Kundenkreis: Vorschau ohne Kunden (alle Kunden) nur für Unbeschränkte; fremde Ziele → ganze Anfrage ab.
    const sc = scopeOf(req);
    if (!allows(sc, intId(req.body?.customerId))) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const t = validateTarget(req.body?.target, intId(req.body?.customerId));
    if (t.error) return res.status(400).json({ error: t.error });
    await targetsInScope(sc, pool, t.target);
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
    if (job.hold_id) {
      const h = (await pool.query(`SELECT hold_until FROM rmm_holds WHERE id = $1`, [job.hold_id])).rows[0];
      return res.status(409).json({ error: `Die letzte Änderung dieses Jobs ist noch in der Bedenkzeit${h ? ` (bis ${rmmHold.berlinTime(h.hold_until)} Uhr)` : ""}.` });
    }
    const runOpts = { trigger: "manual", startedBy: currentUser(req), logAudit, groupMembers: rmmMonitor.groupMembers, rollout: ro.rollout };
    // Lauf von Hand: riskant (Server, neue Skriptversion, mehr als 20 Ziele) → Bedenkzeit.
    let agents = await jobEngine.resolveTargets(pool, job, { groupMembers: rmmMonitor.groupMembers });
    // agentIds (öffentliche API, lib/rmm-api.js): nur ein Teil der Ziele dieses Jobs. Jede Kennung
    // muss zu den Zielen gehören — der Job erreicht so nie ein Gerät außerhalb seines Ziels.
    if (req.body?.agentIds !== undefined) {
      const raw = req.body.agentIds;
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500) return res.status(400).json({ error: "agentIds: Liste mit 1 bis 500 Agenten." });
      const want = [...new Set(raw.map((v) => intId(v)))];
      if (want.some((v) => !v)) return res.status(400).json({ error: "agentIds: nur positive ganze Zahlen." });
      const subset = agents.filter((a) => want.includes(a.id));
      if (subset.length !== want.length) return res.status(400).json({ error: "agentIds: mindestens ein Agent gehört nicht zu den Zielen dieses Jobs." });
      agents = subset;
      runOpts.agentIds = want;
    }
    const risk = await rmmHold.decideBatch(pool, { steps: job.steps, agents });
    if (risk) {
      try {
        const out = await startHeldRun(req, job, runOpts, risk, agents.length);
        return res.status(202).json({ runId: out.run.id, targets: out.targets, ...out.held });
      } catch (err) {
        if (err.userFacing) return res.status(400).json({ error: err.message });
        throw err;
      }
    }
    const out = await jobEngine.startRun(pool, job, runOpts);
    if (out.error) return res.status(400).json({ error: out.error });
    res.json({ runId: out.run.id, targets: out.targets });
  });

  // Massenaktion (Kap. 65): EIN Befehl an viele Geräte, ohne vorher einen Job anzulegen. Intern ein
  // Lauf ohne Job, damit Fortschritt und Ergebnis genauso nachvollziehbar sind. Mehr als 50 Geräte
  // nur mit ausdrücklicher Bestätigung (confirm: true) — die Oberfläche zeigt vorher die Zahl.
  // Neustart/Abschalten (und PATCH_INSTALL mit Neustart) haben eigene, strengere Hürden
  // (lib/command-guard.js massPowerCheck).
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
    if (commandGuard.isPowerCommand(b.type, b.params)) {
      power = await commandGuard.massPowerCheck(pool, { agents, body: b, unlimited: hasPermission(req, "rmm.mass.unlimited") });
      if (power.reject) return res.status(power.reject.status).json(power.reject.body);
      agents = power.agents;
    } else if (agents.length > MAX_TARGETS_WITHOUT_CONFIRM && b.confirm !== true) {
      return res.status(409).json({ error: `Das trifft ${agents.length} Geräte. Bitte ausdrücklich bestätigen.`, needsConfirm: true, total: agents.length });
    }
    const def = commandState.commandDef(b.type);
    const job = {
      id: null, customer_id: customerId, name: `${j.name}: ${def.label}`, steps: j.steps,
      target: { ...j.target, includeServers: b.includeServers === true },
      window_minutes: j.windowMinutes, secret_args: jobEngine.sealJobSecrets(customerId, j.secrets),
    };
    const runOpts = {
      trigger: "mass-action", startedBy: currentUser(req), logAudit, groupMembers: rmmMonitor.groupMembers, rollout: ro.rollout,
      // Server/DC ausgelassen → nur die verbliebenen Ziele (resolveTargets würde sie sonst neu finden).
      ...(power ? { agentIds: agents.map((a) => a.id), notBefore: power.notBefore, powerOverride: power.override } : {}),
    };
    // Bedenkzeit: mehr als 20 Ziele, Server bei Ad-hoc/Neustart, neue Skriptversion.
    const risk = await rmmHold.decideBatch(pool, { steps: j.steps, agents });
    let out;
    let held = null;
    if (risk) {
      try {
        const h = await startHeldRun(req, job, runOpts, risk, agents.length);
        out = { run: h.run, targets: h.targets };
        held = h.held;
      } catch (err) {
        if (err.userFacing) return res.status(400).json({ error: err.message });
        throw err;
      }
    } else {
      out = await jobEngine.startRun(pool, job, runOpts);
    }
    if (out.error) return res.status(400).json({ error: out.error });
    if (power) {
      await logAudit(pool, {
        customerId: customerId || undefined, entityType: "rmm_jobs", entityName: job.name, action: "mass-power",
        detail: `Lauf #${out.run.id}: ${def.label} auf ${agents.length} Geräten, Vorlauf ${power.delayMinutes} min${power.skippedServers ? `, ${power.skippedServers} Server/DC ausgelassen` : ""}${power.serversIncluded ? `, ${power.serversIncluded} Server/DC eingeschlossen` : ""}${power.override ? ", Bremse aufgehoben (rmm.mass.unlimited)" : ""}`,
        actor: currentUser(req),
      });
    }
    res.status(held ? 202 : 200).json({ runId: out.run.id, targets: out.targets, ...(power ? { notBefore: power.notBefore, skippedServers: power.skippedServers } : {}), ...(held || {}) });
  });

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
        WHERE t.run_id = $1 AND ${scopeOf(req).sql("a.customer_id")} ORDER BY t.status, lower(t.hostname)`, [id])).rows;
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
    // Kundenkreis: nur Läufe sichtbarer Kunden; Läufe ohne Kunden (Massenaktion/Job über alle Kunden)
    // tragen fremde Ziele und bleiben Unbeschränkten vorbehalten.
    const sc = scopeOf(req);
    const { rows } = await pool.query(
      `SELECT r.id, r.job_id, r.job_name, r.trigger, r.started_by, r.started_at, r.expires_at, r.finished_at, r.customer_id,
              r.cancelled_at, r.cancelled_by, r.rollout, r.retry_of,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS counts,
              count(*) OVER ()::int AS total_count
         FROM rmm_job_runs r
        WHERE ($1 = '' OR ($1 = 'open' AND r.finished_at IS NULL) OR ($1 = 'finished' AND r.finished_at IS NOT NULL))
          AND ($2 = '' OR r.trigger = $2) AND ${sc.sql("r.customer_id")}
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
    const retryJob = {
      id: run.job_id && job ? run.job_id : null, customer_id: run.customer_id, name: run.job_name, steps: run.steps,
      window_minutes: job ? job.window_minutes : 480, secret_args: secretArgs,
      // includeServers des Jobs gilt auch für die Wiederholung (Review M3).
      target: job ? job.target : undefined,
    };
    const runOpts = { trigger: "retry", startedBy: currentUser(req), logAudit, agentIds, retryOf: run.id };
    // Auch die Wiederholung ist ein Lauf von Hand → dieselbe Bedenkzeit-Prüfung.
    const agents = await jobEngine.resolveTargets(pool, { ...retryJob, target: { agentIds } });
    const risk = await rmmHold.decideBatch(pool, { steps: run.steps, agents });
    if (risk) {
      try {
        const h = await startHeldRun(req, retryJob, runOpts, risk, agents.length);
        return res.status(202).json({ runId: h.run.id, targets: h.targets, ...h.held });
      } catch (err) {
        if (err.userFacing) return res.status(400).json({ error: err.message });
        throw err;
      }
    }
    const out = await jobEngine.startRun(pool, retryJob, runOpts);
    res.json({ runId: out.run.id, targets: out.targets });
  });
}

module.exports = { register };
