// Jobs ausführen (Masterplan Kap. 67, 73, 89, 93, 126).
//
// Ein Job ist eine Schrittfolge (Dienst anhalten → Skript → Dienst starten → Prüfskript) plus Ziel
// und Zeitplan. Ein LAUF kopiert die Schritte, legt je Zielgerät einen Eintrag an und reicht
// Schritt 0 als Befehl ein. Wird ein Befehl fertig, geht es für dieses Gerät mit dem nächsten
// Schritt weiter — oder es endet (Fehler ohne continueOnError). Nichts läuft parallel auf einem
// Gerät; verschiedene Geräte laufen unabhängig voneinander.
//
// Gültigkeit (Kap. 93): alle Befehle eines Laufs laufen bis expires_at (Start + Fenster). Ein Gerät,
// das in dieser Zeit online kommt, holt die Schritte nach; danach verfällt der Rest.
//
// Die Datenbank ist die Wahrheit: tick() gleicht jede Minute ab, was die Hooks verpasst haben
// (Neustart des Prozesses mitten im Lauf, abgelaufene Befehle).
const commandQueue = require("./command-queue");
const schedule = require("./job-schedule");
const scripts = require("./scripts");
const { encryptField, decryptField, fieldAad } = require("./crypto-fields");

const FINAL = new Set(["success", "failed", "expired", "cancelled"]);
const LOCK_JOBS = 7743;

// Dieselbe AAD-Form wie der Startselbsttest (fieldAad(table, column, customer_id), auch mit NULL
// für kundenübergreifende Jobs) — sonst meldete der Selbsttest jeden Job als nicht entschlüsselbar.
function jobSecretAad(customerId) {
  return fieldAad("rmm_jobs", "secret_args", customerId ?? null);
}
function sealJobSecrets(customerId, perStep) {
  const keys = Object.keys(perStep || {}).filter((k) => Object.keys(perStep[k] || {}).length);
  return keys.length ? encryptField(JSON.stringify(perStep), jobSecretAad(customerId)) : "";
}
function openJobSecrets(job) {
  if (!job.secret_args) return {};
  try { return JSON.parse(decryptField(job.secret_args, jobSecretAad(job.customer_id))) || {}; } catch { return {}; }
}

// Zielgeräte eines Jobs auflösen. Liefert Agent-Zeilen (aktiv, Kunde nicht gelöscht).
async function resolveTargets(db, job, { groupMembers } = {}) {
  const t = job.target || {};
  const base = `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
                 WHERE a.status IN ('active', 'quarantined')`;
  let rows = [];
  if (Array.isArray(t.agentIds) && t.agentIds.length) {
    rows = (await db.query(`${base} AND a.id = ANY($1::int[])`, [t.agentIds.map(Number).filter(Number.isInteger)])).rows;
  } else if (t.groupId && groupMembers) {
    const group = (await db.query(`SELECT * FROM rmm_device_groups WHERE id = $1`, [t.groupId])).rows[0];
    if (group) {
      const members = await groupMembers(db, group, job.customer_id || group.customer_id || null);
      const ids = members.map((m) => m.agent && m.agent.id).filter(Boolean);
      if (ids.length) rows = (await db.query(`${base} AND a.id = ANY($1::int[])`, [ids])).rows;
    }
  } else if (t.customerId) {
    rows = (await db.query(`${base} AND a.customer_id = $1 AND ($2::int IS NULL OR a.location_id = $2)`,
      [t.customerId, t.locationId || null])).rows;
  }
  // Ein kundengebundener Job erreicht nie Geräte eines anderen Kunden — auch nicht über eine
  // globale Gruppe oder eine eingeschmuggelte Agent-ID.
  if (job.customer_id) rows = rows.filter((a) => a.customer_id === job.customer_id);
  return rows;
}

// Einen Schritt für ein Gerät einreichen. Aktualisiert den Zieleintrag.
async function submitStep(db, run, target, agent, stepIndex, { logAudit, secretsByStep }) {
  const step = run.steps[stepIndex];
  const params = step.params || {};
  const res = await commandQueue.enqueue(db, {
    agent, type: step.type, params,
    secrets: (secretsByStep && secretsByStep[stepIndex]) || null,
    createdBy: `Job: ${run.job_name}`, source: run.trigger === "onboarding" ? "onboarding" : "job",
    expiresAt: run.expires_at, scriptVersionId: step.type === "RUN_SCRIPT" ? params.versionId : null,
    jobRunId: run.id, logAudit,
    auditDetail: `${step.type} (Job „${run.job_name}", Schritt ${stepIndex + 1}/${run.steps.length})`,
  });
  if (res.error) {
    await db.query(
      `UPDATE rmm_job_run_targets SET status = 'skipped', step_index = $3, detail = $4, updated_at = now()
        WHERE run_id = $1 AND agent_id = $2`,
      [run.id, target.agent_id, stepIndex, res.error]);
    return false;
  }
  await db.query(
    `UPDATE rmm_job_run_targets SET status = 'running', step_index = $3, command_id = $4, detail = '', updated_at = now()
      WHERE run_id = $1 AND agent_id = $2`,
    [run.id, target.agent_id, stepIndex, res.id]);
  return true;
}

// Einen Lauf starten. agentIds überschreibt das Ziel (Onboarding: genau der neue Agent).
async function startRun(db, job, { trigger = "manual", startedBy = "", logAudit = null, groupMembers = null, agentIds = null } = {}) {
  const agents = agentIds
    ? await resolveTargets(db, { ...job, target: { agentIds } })
    : await resolveTargets(db, job, { groupMembers });
  const { rows } = await db.query(
    `INSERT INTO rmm_job_runs (job_id, customer_id, job_name, steps, trigger, started_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' minutes')::interval) RETURNING *`,
    [job.id, job.customer_id, job.name, JSON.stringify(job.steps), trigger, startedBy, String(job.window_minutes || 480)]
  );
  const run = rows[0];
  if (job.id) await db.query(`UPDATE rmm_jobs SET last_run_at = now() WHERE id = $1`, [job.id]);
  const secretsByStep = openJobSecrets(job);
  for (const agent of agents) {
    await db.query(
      `INSERT INTO rmm_job_run_targets (run_id, agent_id, hostname) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [run.id, agent.id, agent.hostname]);
    await submitStep(db, run, { agent_id: agent.id }, agent, 0, { logAudit, secretsByStep });
  }
  if (agents.length === 0) await db.query(`UPDATE rmm_job_runs SET finished_at = now() WHERE id = $1`, [run.id]);
  if (logAudit) {
    await logAudit(db, {
      customerId: job.customer_id || undefined, entityType: "rmm_jobs", entityName: job.name, action: "job-started",
      detail: `Lauf #${run.id} (${trigger}) auf ${agents.length} ${agents.length === 1 ? "Gerät" : "Geräten"}`,
      actor: startedBy || "system",
    });
  }
  return { run, targets: agents.length };
}

// Ein Befehl ist fertig: den passenden Zieleintrag weiterschalten. Idempotent — ein zweiter
// Aufruf für denselben Befehl findet keinen laufenden Eintrag mehr.
async function onCommandFinished(db, command, { logAudit } = {}) {
  if (!command || !command.job_run_id || !FINAL.has(command.status)) return;
  const t = (await db.query(
    `SELECT t.*, r.steps, r.job_name, r.trigger, r.expires_at, r.id AS run_id, r.job_id
       FROM rmm_job_run_targets t JOIN rmm_job_runs r ON r.id = t.run_id
      WHERE t.command_id = $1 AND t.status = 'running'`,
    [command.id])).rows[0];
  if (!t) return;
  const run = { id: t.run_id, steps: t.steps, job_name: t.job_name, trigger: t.trigger, expires_at: t.expires_at };
  const step = run.steps[t.step_index] || {};
  const ok = command.status === "success";
  const goOn = ok || step.continueOnError === true;
  const last = t.step_index >= run.steps.length - 1;
  if (!goOn || last) {
    // Ein Fehlschlag mit continueOnError im LETZTEN Schritt macht den Lauf trotzdem "failed" für
    // dieses Gerät — continueOnError heißt "weitermachen", nicht "ignorieren".
    const status = ok ? "success" : command.status === "expired" ? "expired" : "failed";
    await db.query(
      `UPDATE rmm_job_run_targets SET status = $3, detail = $4, updated_at = now() WHERE run_id = $1 AND agent_id = $2 AND status = 'running'`,
      [t.run_id, t.agent_id, status, ok ? "" : `Schritt ${t.step_index + 1}: ${command.status}`]);
    await finishRunIfDone(db, t.run_id);
    return;
  }
  const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [t.agent_id])).rows[0];
  const job = t.job_id ? (await db.query(`SELECT secret_args, customer_id FROM rmm_jobs WHERE id = $1`, [t.job_id])).rows[0] : null;
  const submitted = await submitStep(db, run, t, agent, t.step_index + 1, { logAudit, secretsByStep: job ? openJobSecrets(job) : {} });
  if (!submitted) await finishRunIfDone(db, t.run_id);
}

async function finishRunIfDone(db, runId) {
  await db.query(
    `UPDATE rmm_job_runs SET finished_at = now()
      WHERE id = $1 AND finished_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM rmm_job_run_targets WHERE run_id = $1 AND status IN ('pending', 'running'))`,
    [runId]);
}

// Jede Minute (server.js, unter Advisory-Lock): fällige Jobs starten, Verpasstes nachziehen,
// abgelaufene Läufe schließen.
async function tick(pool, { logAudit = null, groupMembers = null } = {}) {
  const client = await pool.connect();
  try {
    const lock = await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_JOBS]);
    if (!lock.rows[0].ok) return null;
    let started = 0;
    try {
      // 1. Befehle, die fertig sind, deren Zieleintrag aber noch "running" steht (Hook verpasst,
      //    Befehl serverseitig abgelaufen oder abgebrochen).
      const stale = await client.query(
        `SELECT c.* FROM rmm_job_run_targets t JOIN rmm_commands c ON c.id = t.command_id
          WHERE t.status = 'running' AND c.status IN ('success', 'failed', 'expired', 'cancelled')
          LIMIT 500`);
      for (const c of stale.rows) await onCommandFinished(client, c, { logAudit });

      // 2. Abgelaufene Läufe: was bis jetzt nicht fertig ist, verfällt (Kap. 93).
      const expired = await client.query(
        `UPDATE rmm_job_run_targets t SET status = 'expired', detail = 'Zeitfenster abgelaufen', updated_at = now()
           FROM rmm_job_runs r
          WHERE r.id = t.run_id AND r.finished_at IS NULL AND r.expires_at < now() AND t.status IN ('pending', 'running')
          RETURNING t.run_id`);
      for (const runId of new Set(expired.rows.map((r) => r.run_id))) await finishRunIfDone(client, runId);
      await client.query(
        `UPDATE rmm_job_runs r SET finished_at = now() WHERE finished_at IS NULL AND expires_at < now()
            AND NOT EXISTS (SELECT 1 FROM rmm_job_run_targets t WHERE t.run_id = r.id AND t.status IN ('pending', 'running'))`);

      // 3. Fällige Jobs.
      const due = await client.query(
        `SELECT * FROM rmm_jobs WHERE enabled AND next_run_at IS NOT NULL AND next_run_at <= now() ORDER BY next_run_at LIMIT 50`);
      for (const job of due.rows) {
        // Erst den nächsten Termin setzen, dann starten: scheitert der Start, läuft der Job nicht
        // in jeder Minute erneut los.
        const next = schedule.nextRunAt(job.schedule, new Date());
        await client.query(`UPDATE rmm_jobs SET next_run_at = $2 WHERE id = $1`, [job.id, next]);
        try {
          await startRun(client, job, { trigger: "schedule", startedBy: `Zeitplan (${job.created_by})`, logAudit, groupMembers });
          started++;
        } catch (err) {
          console.error(`Job ${job.id} konnte nicht starten:`, err.message);
        }
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_JOBS]);
    }
    return { started };
  } finally {
    client.release();
  }
}

// Kap. 73: Onboarding-Jobs laufen einmal für jeden neu registrierten Agenten ihres Kunden (oder
// jeden, wenn der Job kundenübergreifend ist).
async function onAgentEnrolled(db, agent, { logAudit = null } = {}) {
  const jobs = (await db.query(
    `SELECT * FROM rmm_jobs WHERE enabled AND schedule->>'kind' = 'onboarding'
        AND (customer_id IS NULL OR customer_id = $1)`, [agent.customer_id])).rows;
  for (const job of jobs) {
    try {
      await startRun(db, job, { trigger: "onboarding", startedBy: "Onboarding", logAudit, agentIds: [agent.id] });
    } catch (err) {
      console.error(`Onboarding-Job ${job.id}:`, err.message);
    }
  }
  return jobs.length;
}

// Schritte eines Jobs aus der Oberfläche prüfen und für die Speicherung aufbereiten. Skript-
// Schritte werden an eine konkrete Version samt Hash gebunden; geheime Werte getrennt.
// versionLookup(id) → Zeile aus rmm_script_versions (mit language) oder null.
async function prepareSteps(rawSteps, versionLookup, commandState) {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return { error: "Mindestens ein Schritt." };
  if (rawSteps.length > 20) return { error: "Höchstens 20 Schritte." };
  const steps = [];
  const secrets = {};
  for (let i = 0; i < rawSteps.length; i++) {
    const s = rawSteps[i] || {};
    const def = commandState.commandDef(s.type);
    if (!def) return { error: `Schritt ${i + 1}: unbekannter Typ.` };
    if (def.lane === "interactive" && def.result) return { error: `Schritt ${i + 1}: ${def.label} ist eine Anzeige, kein Arbeitsschritt.` };
    let params = s.params && typeof s.params === "object" ? { ...s.params } : {};
    if (s.type === "RUN_SCRIPT") {
      const v = await versionLookup(Number(s.scriptVersionId || params.versionId));
      if (!v) return { error: `Schritt ${i + 1}: Skriptversion nicht gefunden.` };
      const a = scripts.validateArgs(v.parameters || [], s.args || {});
      if (a.error) return { error: `Schritt ${i + 1}: ${a.error}` };
      params = { versionId: v.id, sha256: v.sha256, ...(Object.keys(a.values).length ? { args: a.values } : {}) };
      if (Object.keys(a.secrets).length) secrets[i] = a.secrets;
    }
    const err = commandState.validateParams(s.type, params);
    if (err) return { error: `Schritt ${i + 1}: ${err}` };
    steps.push({ type: s.type, params, continueOnError: s.continueOnError === true, label: def.label });
  }
  return { steps, secrets };
}

module.exports = {
  startRun, onCommandFinished, tick, onAgentEnrolled, resolveTargets, prepareSteps,
  sealJobSecrets, openJobSecrets, FINAL,
};
