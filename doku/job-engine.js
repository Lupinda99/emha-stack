// Jobs ausführen (Masterplan Kap. 67, 73, 89, 93, 126).
//
// Ein Job ist eine Schrittfolge (Dienst anhalten → Skript → Dienst starten → Prüfskript) plus Ziel
// und Zeitplan. Ein LAUF kopiert die Schritte (und die geheimen Parameter), legt je Zielgerät einen
// Eintrag an und reicht Schritt 0 als Befehl ein. Wird ein Befehl fertig, geht es für dieses Gerät
// mit dem nächsten Schritt weiter — oder es endet (Fehler ohne continueOnError). Nichts läuft
// parallel auf einem Gerät; verschiedene Geräte laufen unabhängig voneinander.
//
// Gültigkeit (Kap. 93): alle Befehle eines Laufs laufen bis expires_at (Start + Fenster). Ein Gerät,
// das in dieser Zeit online kommt, holt die Schritte nach; danach verfällt der Rest.
//
// Die Datenbank ist die Wahrheit: tick() gleicht jede Minute ab, was die Hooks verpasst haben
// (Neustart des Prozesses mitten im Lauf, abgelaufene Befehle).
//
// Geheime Parameter hängen an einem stabilen SCHLÜSSEL je Schritt (step.key), nicht an seiner
// Position: wer Schritte umsortiert oder löscht, soll keinem anderen Skript ein fremdes Kennwort
// unterschieben (Review 2026-09-23, Befund 1).
const nodeCrypto = require("crypto");
const commandQueue = require("./command-queue");
const schedule = require("./job-schedule");
const scripts = require("./scripts");
const { encryptField, decryptField, fieldAad } = require("./crypto-fields");

const FINAL = new Set(["success", "failed", "warning", "expired", "cancelled"]);
const LOCK_JOBS = 7743;
const STEP_KEY = /^[a-z0-9]{6,16}$/;

// Dieselbe AAD-Form wie der Startselbsttest (fieldAad(table, column, customer_id), auch mit NULL
// für kundenübergreifende Jobs) — sonst meldete der Selbsttest jeden Job als nicht entschlüsselbar.
const aadFor = (table, customerId) => fieldAad(table, "secret_args", customerId ?? null);

function seal(table, customerId, perKey) {
  const clean = {};
  for (const [k, v] of Object.entries(perKey || {})) if (v && Object.keys(v).length) clean[k] = v;
  return Object.keys(clean).length ? encryptField(JSON.stringify(clean), aadFor(table, customerId)) : "";
}
function open(table, row) {
  if (!row || !row.secret_args) return {};
  try {
    const parsed = JSON.parse(decryptField(row.secret_args, aadFor(table, row.customer_id)));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
const sealJobSecrets = (customerId, perKey) => seal("rmm_jobs", customerId, perKey);
const openJobSecrets = (job) => open("rmm_jobs", job);

const newStepKey = () => nodeCrypto.randomBytes(6).toString("hex");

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
async function submitStep(db, run, agentId, agent, stepIndex, { logAudit, secrets }) {
  const step = run.steps[stepIndex];
  const params = step.params || {};
  const res = agent
    ? await commandQueue.enqueue(db, {
        agent, type: step.type, params,
        secrets: (secrets && step.key && secrets[step.key]) || null,
        createdBy: `Job: ${run.job_name}`, source: run.trigger === "onboarding" ? "onboarding" : "job",
        expiresAt: run.expires_at, scriptVersionId: step.type === "RUN_SCRIPT" ? params.versionId : null,
        jobRunId: run.id, logAudit,
        auditDetail: `${step.type} (Job „${run.job_name}", Schritt ${stepIndex + 1}/${run.steps.length})`,
      })
    : { error: "Agent nicht mehr vorhanden." };
  if (res.error) {
    await db.query(
      `UPDATE rmm_job_run_targets SET status = 'skipped', step_index = $3, detail = $4, updated_at = now()
        WHERE run_id = $1 AND agent_id = $2`,
      [run.id, agentId, stepIndex, res.error]);
    return false;
  }
  await db.query(
    `UPDATE rmm_job_run_targets SET status = 'running', step_index = $3, command_id = $4, detail = '', updated_at = now()
      WHERE run_id = $1 AND agent_id = $2`,
    [run.id, agentId, stepIndex, res.id]);
  return true;
}

// Einen Lauf starten. agentIds überschreibt das Ziel (Onboarding: genau der neue Agent).
async function startRun(db, job, { trigger = "manual", startedBy = "", logAudit = null, groupMembers = null, agentIds = null } = {}) {
  const agents = agentIds
    ? await resolveTargets(db, { ...job, target: { agentIds } })
    : await resolveTargets(db, job, { groupMembers });
  const secrets = openJobSecrets(job);
  const { rows } = await db.query(
    `INSERT INTO rmm_job_runs (job_id, customer_id, job_name, steps, trigger, started_by, expires_at, secret_args)
     VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' minutes')::interval, $8) RETURNING *`,
    [job.id, job.customer_id, job.name, JSON.stringify(job.steps), trigger, startedBy, String(job.window_minutes || 480),
     seal("rmm_job_runs", job.customer_id, secrets)]
  );
  const run = rows[0];
  if (job.id) await db.query(`UPDATE rmm_jobs SET last_run_at = now() WHERE id = $1`, [job.id]);
  for (const agent of agents) {
    await db.query(
      `INSERT INTO rmm_job_run_targets (run_id, agent_id, hostname) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [run.id, agent.id, agent.hostname]);
    await submitStep(db, run, agent.id, agent, 0, { logAudit, secrets });
  }
  // Auch wenn jedes Gerät schon beim ersten Schritt abgewiesen wurde (Richtlinie, Flag, zu alt):
  // dann ist der Lauf jetzt fertig und soll nicht bis zum Ende des Fensters "läuft" zeigen.
  await finishRunIfDone(db, run.id);
  if (logAudit) {
    await logAudit(db, {
      customerId: job.customer_id || undefined, entityType: "rmm_jobs", entityName: job.name, action: "job-started",
      detail: `Lauf #${run.id} (${trigger}) auf ${agents.length} ${agents.length === 1 ? "Gerät" : "Geräten"}`,
      actor: startedBy || "system",
    });
  }
  return { run, targets: agents.length };
}

// Ein Befehl ist fertig: den passenden Zieleintrag weiterschalten.
//
// Atomar beansprucht (Review 2026-09-23, Befund 5): der Hook in der Ergebnisroute und tick()
// können denselben Befehl gleichzeitig sehen, und ein doppelt gemeldetes Ergebnis ebenso. Ohne den
// Anspruch reichten beide Schritt N+1 ein — ein Neustart oder Skript liefe zweimal. Das UPDATE …
// WHERE status = 'running' RETURNING gewinnt genau einer.
async function onCommandFinished(db, command, { logAudit } = {}) {
  if (!command || !command.job_run_id || !FINAL.has(command.status)) return;
  const claimed = (await db.query(
    `UPDATE rmm_job_run_targets SET status = 'pending', updated_at = now()
      WHERE command_id = $1 AND status = 'running' RETURNING run_id, agent_id, step_index`,
    [command.id])).rows[0];
  if (!claimed) return;
  const run = (await db.query(`SELECT * FROM rmm_job_runs WHERE id = $1`, [claimed.run_id])).rows[0];
  const step = run.steps[claimed.step_index] || {};
  const ok = command.status === "success";
  // "warning" (Skriptbibliothekskonvention, docs/module/doku.md: Exitcode 1 = Warnung, kein
  // Fehler): der Lauf macht damit weiter wie bei Erfolg — eine Warnung ist kein Grund, den Rest
  // der Schrittfolge auf diesem Gerät abzubrechen.
  const warned = command.status === "warning";
  const goOn = ok || warned || step.continueOnError === true;
  const last = claimed.step_index >= run.steps.length - 1;
  if (!goOn || last) {
    // Ein Fehlschlag mit continueOnError im LETZTEN Schritt macht den Lauf trotzdem "failed" für
    // dieses Gerät — continueOnError heißt "weitermachen", nicht "ignorieren". Eine Warnung im
    // letzten Schritt macht den Lauf für dieses Gerät "warning", keinen Fehlschlag.
    const status = ok ? "success" : warned ? "warning" : command.status === "expired" ? "expired" : "failed";
    const detail = ok ? "" : warned ? `Schritt ${claimed.step_index + 1}: Warnung` : `Schritt ${claimed.step_index + 1}: ${command.status}`;
    await db.query(
      `UPDATE rmm_job_run_targets SET status = $3, detail = $4, updated_at = now() WHERE run_id = $1 AND agent_id = $2`,
      [claimed.run_id, claimed.agent_id, status, detail]);
    await finishRunIfDone(db, claimed.run_id);
    return;
  }
  // Fenster vorbei (der letzte Schritt lief über das Ende hinaus): kein neuer Schritt mehr.
  if (new Date(run.expires_at) < new Date()) {
    await db.query(
      `UPDATE rmm_job_run_targets SET status = 'expired', detail = 'Zeitfenster abgelaufen', updated_at = now() WHERE run_id = $1 AND agent_id = $2`,
      [claimed.run_id, claimed.agent_id]);
    await finishRunIfDone(db, claimed.run_id);
    return;
  }
  const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [claimed.agent_id])).rows[0];
  const submitted = await submitStep(db, run, claimed.agent_id, agent, claimed.step_index + 1,
    { logAudit, secrets: open("rmm_job_runs", run) });
  if (!submitted) await finishRunIfDone(db, claimed.run_id);
}

// Fertig, wenn kein Gerät mehr wartet oder läuft. Die Kopie der geheimen Parameter wird dabei
// geleert — sie wird nicht mehr gebraucht (Kap. 88).
async function finishRunIfDone(db, runId) {
  await db.query(
    `UPDATE rmm_job_runs SET finished_at = now(), secret_args = ''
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
          WHERE t.status = 'running' AND c.status IN ('success', 'failed', 'warning', 'expired', 'cancelled')
          LIMIT 500`);
      for (const c of stale.rows) await onCommandFinished(client, c, { logAudit });

      // 2. Abgelaufene Läufe: was bis jetzt nicht fertig ist, verfällt (Kap. 93).
      const expired = await client.query(
        `UPDATE rmm_job_run_targets t SET status = 'expired', detail = 'Zeitfenster abgelaufen', updated_at = now()
           FROM rmm_job_runs r
          WHERE r.id = t.run_id AND r.finished_at IS NULL AND r.expires_at < now() AND t.status IN ('pending', 'running')
            -- Was gerade auf dem Gerät LÄUFT, läuft zu Ende (ein Skript darf länger dauern als das
            -- Fenster, in dem es starten durfte); sein Ergebnis schaltet den Eintrag dann weiter.
            AND NOT EXISTS (SELECT 1 FROM rmm_commands c WHERE c.id = t.command_id AND c.status = 'running')
          RETURNING t.run_id`);
      for (const runId of new Set(expired.rows.map((r) => r.run_id))) await finishRunIfDone(client, runId);
      await client.query(
        `UPDATE rmm_job_runs r SET finished_at = now(), secret_args = '' WHERE finished_at IS NULL AND expires_at < now()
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
// Schritte werden an eine konkrete Version samt Hash gebunden; geheime Werte getrennt, je
// Schrittschlüssel.
//
// versionLookup(id) → Zeile aus rmm_script_versions (mit script_id) oder null.
// existing: { steps, secrets } des bisherigen Jobs beim Bearbeiten. Ein geheimer Wert wird nur dann
// übernommen (carry), wenn der Schritt mit demselben Schlüssel weiterhin DASSELBE Skript ausführt
// und der Parameter dort weiterhin geheim ist.
async function prepareSteps(rawSteps, versionLookup, commandState, { existing = null, catalogLookup = null } = {}) {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return { error: "Mindestens ein Schritt." };
  if (rawSteps.length > 20) return { error: "Höchstens 20 Schritte." };
  const oldSteps = new Map(((existing && existing.steps) || []).filter((s) => s && s.key).map((s) => [s.key, s]));
  const oldSecrets = (existing && existing.secrets) || {};
  const steps = [];
  const secrets = {};
  const carry = {};
  const usedKeys = new Set();
  for (let i = 0; i < rawSteps.length; i++) {
    const s = rawSteps[i] || {};
    const def = commandState.commandDef(s.type);
    if (!def) return { error: `Schritt ${i + 1}: unbekannter Typ.` };
    if (def.lane === "interactive" && def.result) return { error: `Schritt ${i + 1}: ${def.label} ist eine Anzeige, kein Arbeitsschritt.` };
    // Befehle mit eigener Route prüfen dort mehr als ihre Parameter (Übertragungseintrag, Terminal-
    // Sitzung, MeshCentral-Adresse, Softwarekatalog). Als Jobschritt ginge das an dieser Prüfung
    // vorbei — erlaubt sind nur die beiden, deren Prüfung hier nachgebaut ist.
    if (def.dedicatedRoute && s.type !== "RUN_SCRIPT" && s.type !== "WINGET_INSTALL") {
      return { error: `Schritt ${i + 1}: ${def.label} geht nicht als Jobschritt.` };
    }
    let key = typeof s.key === "string" && STEP_KEY.test(s.key) && oldSteps.has(s.key) && !usedKeys.has(s.key) ? s.key : newStepKey();
    usedKeys.add(key);
    let params = s.params && typeof s.params === "object" ? { ...s.params } : {};
    if (s.type === "RUN_SCRIPT") {
      const v = await versionLookup(Number(s.scriptVersionId || params.versionId));
      if (!v) return { error: `Schritt ${i + 1}: Skriptversion nicht gefunden.` };
      // Welche geheimen Werte von vorher gelten weiter?
      const old = oldSteps.get(key);
      let present = new Set();
      if (old && old.type === "RUN_SCRIPT" && oldSecrets[key]) {
        const oldVersion = await versionLookup(Number(old.params && old.params.versionId));
        if (oldVersion && oldVersion.script_id === v.script_id) {
          const secretNames = new Set((v.parameters || []).filter((p) => p.type === "secret").map((p) => p.name));
          const kept = {};
          for (const [name, val] of Object.entries(oldSecrets[key])) if (secretNames.has(name)) kept[name] = val;
          if (Object.keys(kept).length) { carry[key] = kept; present = new Set(Object.keys(kept)); }
        }
      }
      const a = scripts.validateArgs(v.parameters || [], s.args || {}, { presentSecrets: present });
      if (a.error) return { error: `Schritt ${i + 1}: ${a.error}` };
      params = { versionId: v.id, sha256: v.sha256, ...(Object.keys(a.values).length ? { args: a.values } : {}) };
      if (Object.keys(a.secrets).length) secrets[key] = a.secrets;
    }
    // Installieren nur aus dem Softwarekatalog — wie software-routes.js. Paket-ID und Version
    // kommen aus dem Katalog, nie aus der Anfrage; ob der Eintrag zum Kunden des Jobs passt, prüft
    // der Aufrufer über step.catalogCustomerId.
    let catalog = null;
    if (s.type === "WINGET_INSTALL") {
      const entry = catalogLookup ? await catalogLookup(Number(params.catalogId || s.catalogId)) : null;
      if (!entry) return { error: `Schritt ${i + 1}: Paket nicht im Softwarekatalog.` };
      params = { packageId: entry.winget_id, ...(entry.version ? { version: entry.version } : {}) };
      catalog = { catalogId: entry.id, catalogCustomerId: entry.customer_id || null };
    }
    const err = commandState.validateParams(s.type, params);
    if (err) return { error: `Schritt ${i + 1}: ${err}` };
    steps.push({ key, type: s.type, params, continueOnError: s.continueOnError === true, label: def.label, ...(catalog || {}) });
  }
  // Übernommenes und neu Eingegebenes zusammen — neu Eingegebenes gewinnt.
  const merged = {};
  for (const k of new Set([...Object.keys(carry), ...Object.keys(secrets)])) merged[k] = { ...(carry[k] || {}), ...(secrets[k] || {}) };
  return { steps, secrets: merged };
}

module.exports = {
  startRun, onCommandFinished, tick, onAgentEnrolled, resolveTargets, prepareSteps,
  sealJobSecrets, openJobSecrets, FINAL,
};
