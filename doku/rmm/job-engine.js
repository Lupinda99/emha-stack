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
const commandGuard = require("../lib/command-guard");
const schedule = require("./job-schedule");
const scripts = require("./scripts");
const { encryptField, decryptField, fieldAad } = require("../crypto-fields");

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

// Kundenkreis des Besitzers (P7): ein Job läuft im Namen seines Besitzers (owner, sonst created_by).
// Bei JEDEM Lauf — Zeitplan, Onboarding, Automatik, von Hand — werden die Ziele mit dessen HEUTIGEM
// Kreis geschnitten; ein enger gewordener Kreis wirkt also ab dem nächsten Lauf. ownerScope(name) →
// Scope (server: scopes.forUser mit der Uid aus dem Verzeichnis); wirft es (settings bei on nicht
// erreichbar), startet der Lauf nicht. Bei off liefert es null (kein Abruf), im Probebetrieb meldet
// filterRows, was on auslassen würde.
let ownerScopeFn = null;
function onOwnerScope(fn) {
  ownerScopeFn = typeof fn === "function" ? fn : null;
}
// → { kept, cut }: cut = Ziele, die der Kreis des Besitzers heute ausschließt (nur bei on nicht leer).
async function splitByOwnerScope(job, agents) {
  const owner = String(job.owner || job.created_by || "").trim();
  if (!ownerScopeFn || !owner || !agents.length) return { kept: agents, cut: [] };
  const sc = await ownerScopeFn(owner);
  if (!sc) return { kept: agents, cut: [] };
  const kept = sc.filterRows(agents, "customer_id");
  const keptIds = new Set(kept.map((a) => a.id));
  return { kept, cut: agents.filter((a) => !keptIds.has(a.id)) };
}
async function cutToOwnerScope(job, agents) {
  return (await splitByOwnerScope(job, agents)).kept;
}
const SKIPPED_SCOPE = "übersprungen (Kundenkreis): Kunde liegt außerhalb des Kreises des Job-Besitzers";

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
        // Massen-Neustart (P1-2, Migration 042): Vorlauf nur für den ersten Schritt, die Freigabe
        // der Bremse für den ganzen Lauf.
        notBefore: stepIndex === 0 && run.not_before ? run.not_before : null,
        powerOverride: run.power_override === true,
        auditDetail: `${step.type} (Job „${run.job_name}", Schritt ${stepIndex + 1}/${run.steps.length})`,
      })
    : { error: "Agent nicht mehr vorhanden." };
  if (res.error) {
    await db.query(
      `UPDATE rmm_job_run_targets SET status = 'skipped', step_index = $3, detail = $4, updated_at = now()
        WHERE run_id = $1 AND agent_id = $2 AND status = 'pending'`,
      [run.id, agentId, stepIndex, res.error]);
    return false;
  }
  // Nur, wenn der Eintrag noch wartet (Review R9, M2): hat cancelRun ihn inzwischen auf
  // 'cancelled' gesetzt, wird der eben eingereihte Befehl zurückgezogen statt auszulaufen.
  const moved = await db.query(
    `UPDATE rmm_job_run_targets SET status = 'running', step_index = $3, command_id = $4, detail = '', updated_at = now()
      WHERE run_id = $1 AND agent_id = $2 AND status = 'pending'`,
    [run.id, agentId, stepIndex, res.id]);
  if (moved.rowCount === 0) {
    await db.query(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status IN ('queued', 'delivered')`, [res.id]);
    return false;
  }
  return true;
}

// Stufenweise Ausrollung (Tiefe-Runde R9): welche Geräte gehören zur Testgruppe? Rein.
//   rollout: { testCount?, testAgentIds?, maxFailPercent?, auto? } → { testIds:Set, rollout } oder null
// Ohne Testgruppe oder wenn sie alle Geräte umfasst: null (normaler Lauf).
function planRollout(agents, rollout) {
  if (!rollout || typeof rollout !== "object") return null;
  const ids = agents.map((a) => a.id);
  let test = [];
  if (Array.isArray(rollout.testAgentIds) && rollout.testAgentIds.length) {
    const want = new Set(rollout.testAgentIds.map(Number));
    test = ids.filter((id) => want.has(id));
  } else {
    const n = Math.max(1, Math.min(ids.length, parseInt(rollout.testCount, 10) || 0));
    // Nach Hostname sortiert: nachvollziehbar, welche Geräte zuerst drankommen.
    test = agents.slice().sort((a, b) => String(a.hostname).localeCompare(String(b.hostname), "de") || a.id - b.id).slice(0, n).map((a) => a.id);
  }
  // Nie still auf alle (Review R9, M1): trifft die Testgruppe kein Gerät oder schon alle, ist das
  // ein Eingabefehler, kein normaler Lauf.
  if (!test.length) return { error: "Die Testgruppe trifft keines der Zielgeräte." };
  if (test.length >= ids.length) return { error: `Die Testgruppe umfasst alle ${ids.length} Zielgeräte — dann ist es keine stufenweise Ausrollung.` };
  const max = Number(rollout.maxFailPercent);
  return {
    testIds: new Set(test),
    rollout: {
      stage: "test", testAgentIds: test,
      maxFailPercent: Number.isFinite(max) && max >= 0 && max <= 100 ? max : 0,
      auto: rollout.auto === true,
    },
  };
}

// Anteil gescheiterter Testgeräte in Prozent (fehlgeschlagen, verfallen oder abgewiesen).
function testFailPercent(targets, testIds) {
  const test = targets.filter((t) => testIds.has(t.agent_id));
  if (!test.length) return 0;
  return Math.round((test.filter((t) => ["failed", "expired", "skipped"].includes(t.status)).length / test.length) * 100);
}

// Einen Lauf starten. agentIds überschreibt das Ziel (Onboarding: genau der neue Agent).
// rollout (R9): erst die Testgruppe, der Rest wartet als 'held' auf die Freigabe (releaseHeld).
// retryOf: Lauf, dessen fehlgeschlagene Geräte dieser Lauf wiederholt.
// notBefore/powerOverride (P1-2): Vorlauf und Freigabe der Neustart-Bremse, nur Massenaktion.
// holdId/holdMinutes (Bedenkzeit, lib/rmm-hold.js): der Lauf entsteht, aber kein Gerät bekommt etwas —
// alle Ziele stehen auf 'held', bis releaseRunHold() nach Ablauf die (Test-)Geräte startet. Das
// Zeitfenster verlängert sich um die Wartezeit.
async function startRun(db, job, { trigger = "manual", startedBy = "", logAudit = null, groupMembers = null, agentIds = null, rollout = null, retryOf = null, notBefore = null, powerOverride = false, holdId = null, holdMinutes = 0 } = {}) {
  let agents = agentIds
    ? await resolveTargets(db, { ...job, target: { agentIds } })
    : await resolveTargets(db, job, { groupMembers });
  const split = await splitByOwnerScope(job, agents);
  agents = split.kept;
  // Review M3: ein Job (auch per Zeitplan oder Onboarding) mit Neustart-Schritt — REBOOT,
  // SHUTDOWN, PATCH_INSTALL mit Neustart — lässt Server und Domänencontroller aus, außer sein Ziel
  // erlaubt sie ausdrücklich (includeServers, beim Anlegen nur mit rmm.mass.unlimited). Die
  // ausgelassenen stehen als „übersprungen" im Lauf, damit man sie sieht.
  let skippedServers = [];
  if ((job.steps || []).some((s) => commandGuard.isPowerCommand(s.type, s.params)) && !(job.target && job.target.includeServers === true)) {
    skippedServers = agents.filter((a) => commandGuard.isServerAgent(a));
    agents = agents.filter((a) => !commandGuard.isServerAgent(a));
  }
  const secrets = openJobSecrets(job);
  const plan = planRollout(agents, rollout);
  if (plan && plan.error) return { error: plan.error };
  const { rows } = await db.query(
    `INSERT INTO rmm_job_runs (job_id, customer_id, job_name, steps, trigger, started_by, expires_at, secret_args, rollout, retry_of,
                               not_before, power_override, hold_id)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($11::timestamptz, now()) + ($7 || ' minutes')::interval, $8, $9, $10, $11, $12, $13) RETURNING *`,
    [job.id, job.customer_id, job.name, JSON.stringify(job.steps), trigger, startedBy,
     String((job.window_minutes || 480) + (holdId ? holdMinutes : 0)),
     seal("rmm_job_runs", job.customer_id, secrets), plan ? JSON.stringify(plan.rollout) : null, retryOf,
     notBefore, powerOverride === true, holdId]
  );
  const run = rows[0];
  if (job.id) await db.query(`UPDATE rmm_jobs SET last_run_at = now() WHERE id = $1`, [job.id]);
  for (const agent of skippedServers) {
    await db.query(
      `INSERT INTO rmm_job_run_targets (run_id, agent_id, hostname, status, detail) VALUES ($1, $2, $3, 'skipped', $4) ON CONFLICT DO NOTHING`,
      [run.id, agent.id, agent.hostname, "Server/DC ausgelassen (Neustart-Schritt, im Ziel nicht erlaubt)"]);
  }
  // Review W4 doku Nr. 2: abgeschnittene Ziele nicht still verlieren, sondern im Lauf zeigen.
  for (const agent of split.cut) {
    await db.query(
      `INSERT INTO rmm_job_run_targets (run_id, agent_id, hostname, status, detail) VALUES ($1, $2, $3, 'skipped', $4) ON CONFLICT DO NOTHING`,
      [run.id, agent.id, agent.hostname, SKIPPED_SCOPE]);
  }
  for (const agent of agents) {
    const rolloutHeld = plan && !plan.testIds.has(agent.id);
    const held = rolloutHeld || Boolean(holdId);
    await db.query(
      `INSERT INTO rmm_job_run_targets (run_id, agent_id, hostname, status, detail) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [run.id, agent.id, agent.hostname, held ? "held" : "pending", rolloutHeld ? "wartet auf die Testgruppe" : held ? "Bedenkzeit" : ""]);
    if (!held) await submitStep(db, run, agent.id, agent, 0, { logAudit, secrets });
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
//
// Ein stornierter Befehl (Vorfall, Token-Leck, Abbruch; Nahtstellen R3, B2) beendet den Lauf auf
// diesem Gerät als „abgebrochen" — nicht als Fehlschlag: „Fehlgeschlagene wiederholen" nimmt das
// Gerät sonst mitten im Vorfall wieder mit, und continueOnError reichte sonst den nächsten Schritt
// nach. `reason` steht dann im Detail (Vorgabe „Schritt N: abgebrochen").
async function onCommandFinished(db, command, { logAudit, reason = "" } = {}) {
  if (!command || !command.job_run_id || !FINAL.has(command.status)) return;
  const claimed = (await db.query(
    `UPDATE rmm_job_run_targets SET status = 'pending', updated_at = now()
      WHERE command_id = $1 AND status = 'running' RETURNING run_id, agent_id, step_index`,
    [command.id])).rows[0];
  if (!claimed) return;
  if (command.status === "cancelled") {
    await db.query(
      `UPDATE rmm_job_run_targets SET status = 'cancelled', detail = $3, updated_at = now() WHERE run_id = $1 AND agent_id = $2`,
      [claimed.run_id, claimed.agent_id, String(reason || `Schritt ${claimed.step_index + 1}: abgebrochen`).slice(0, 200)]);
    await finishRunIfDone(db, claimed.run_id);
    return;
  }
  const run = (await db.query(`SELECT * FROM rmm_job_runs WHERE id = $1`, [claimed.run_id])).rows[0];
  if (run.cancelled_at) {
    // Abbruch kam zwischen Ergebnis und Weiterschalten (Review R9, M2): kein nächster Schritt.
    await db.query(
      `UPDATE rmm_job_run_targets SET status = 'cancelled', detail = 'abgebrochen', updated_at = now()
        WHERE run_id = $1 AND agent_id = $2 AND status = 'pending'`, [claimed.run_id, claimed.agent_id]);
    await finishRunIfDone(db, claimed.run_id);
    return;
  }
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
// Genau der Aufruf, der den Lauf abschließt, meldet job.finished (Paket api-rmm; nicht abgewartet,
// über den Pool von doku-events — nie über die Transaktion des Aufrufers).
async function finishRunIfDone(db, runId) {
  const { rows } = await db.query(
    `UPDATE rmm_job_runs SET finished_at = now(), secret_args = ''
      WHERE id = $1 AND finished_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM rmm_job_run_targets WHERE run_id = $1 AND status IN ('pending', 'running', 'held'))
      RETURNING id, job_id, job_name, customer_id, trigger, started_by, cancelled_at,
                (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = $1 GROUP BY status) x) AS counts`,
    [runId]);
  if (rows && rows[0]) require("../lib/doku-events").jobFinished(db, rows[0], rows[0].counts);
}

// Zweite Stufe freigeben (R9): alle wartenden Geräte bekommen Schritt 1. Nur, solange der Lauf
// offen und das Fenster nicht vorbei ist.
async function releaseHeld(db, runId, { logAudit = null, actor = "system" } = {}) {
  const run = (await db.query(`SELECT * FROM rmm_job_runs WHERE id = $1`, [runId])).rows[0];
  if (!run || run.finished_at || run.cancelled_at || new Date(run.expires_at) < new Date()) return { error: "Der Lauf ist schon beendet." };
  if (run.hold_id) return { error: "Der Lauf ist noch in der Bedenkzeit." };
  // Atomar gegen einen gleichzeitigen Abbruch: nur, solange der Lauf nicht abgebrochen ist.
  const held = (await db.query(
    `UPDATE rmm_job_run_targets t SET status = 'pending', detail = '', updated_at = now()
       FROM rmm_job_runs r
      WHERE r.id = t.run_id AND t.run_id = $1 AND t.status = 'held' AND r.cancelled_at IS NULL AND r.finished_at IS NULL
        AND r.hold_id IS NULL
      RETURNING t.agent_id`,
    [runId])).rows;
  await db.query(`UPDATE rmm_job_runs SET rollout = COALESCE(rollout, '{}'::jsonb) || '{"stage":"rest"}'::jsonb WHERE id = $1`, [runId]);
  const secrets = open("rmm_job_runs", run);
  for (const h of held) {
    const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [h.agent_id])).rows[0];
    await submitStep(db, run, h.agent_id, agent, 0, { logAudit, secrets });
  }
  await finishRunIfDone(db, runId);
  if (logAudit) {
    await logAudit(db, { customerId: run.customer_id || undefined, entityType: "rmm_jobs", entityName: run.job_name, action: "rollout-released",
      detail: `Lauf #${run.id}: zweite Stufe freigegeben (${held.length} Geräte)`, actor });
  }
  return { released: held.length };
}

// Bedenkzeit abgelaufen (lib/rmm-hold.js releaseOne): der Lauf startet wie ein normaler — bei einer
// stufenweisen Ausrollung nur die Testgruppe, der Rest wartet weiter auf sie.
async function releaseRunHold(db, runId, { logAudit = null } = {}) {
  const run = (await db.query(
    `UPDATE rmm_job_runs SET hold_id = NULL
      WHERE id = $1 AND hold_id IS NOT NULL AND cancelled_at IS NULL AND finished_at IS NULL RETURNING *`, [runId])).rows[0];
  if (!run) return { error: "Der Lauf ist schon beendet oder abgebrochen." };
  const testIds = run.rollout && Array.isArray(run.rollout.testAgentIds) ? run.rollout.testAgentIds.map(Number) : null;
  const start = (await db.query(
    `UPDATE rmm_job_run_targets SET status = 'pending', detail = '', updated_at = now()
      WHERE run_id = $1 AND status = 'held' AND ($2::int[] IS NULL OR agent_id = ANY($2::int[]))
      RETURNING agent_id`, [run.id, testIds])).rows;
  const secrets = open("rmm_job_runs", run);
  for (const t of start) {
    const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [t.agent_id])).rows[0];
    await submitStep(db, run, t.agent_id, agent, 0, { logAudit, secrets });
  }
  await finishRunIfDone(db, run.id);
  return { started: start.length };
}

// Ausrollung stoppen: wartende Geräte werden abgebrochen, der Rest läuft zu Ende.
async function stopHeld(db, run, reason) {
  await db.query(
    `UPDATE rmm_job_run_targets SET status = 'cancelled', detail = $2, updated_at = now() WHERE run_id = $1 AND status = 'held'`,
    [run.id, reason]);
  await db.query(`UPDATE rmm_job_runs SET rollout = COALESCE(rollout, '{}'::jsonb) || '{"stage":"stopped"}'::jsonb WHERE id = $1`, [run.id]);
  await finishRunIfDone(db, run.id);
}

// Nach jedem Takt: Läufe, deren Testgruppe fertig ist. Mehr Fehler als erlaubt → stoppen (auch
// ohne auto). Sonst mit auto → freigeben; ohne auto wartet der Lauf auf einen Menschen.
async function advanceRollouts(db, { logAudit = null } = {}) {
  const runs = (await db.query(
    `SELECT * FROM rmm_job_runs WHERE finished_at IS NULL AND cancelled_at IS NULL AND hold_id IS NULL AND rollout->>'stage' = 'test'`)).rows;
  for (const run of runs) {
    const targets = (await db.query(`SELECT agent_id, status FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows;
    const testIds = new Set((run.rollout.testAgentIds || []).map(Number));
    if (targets.some((t) => testIds.has(t.agent_id) && (t.status === "pending" || t.status === "running"))) continue;
    const fail = testFailPercent(targets, testIds);
    if (fail > (Number(run.rollout.maxFailPercent) || 0)) {
      await stopHeld(db, run, `Ausrollung gestoppt: ${fail} % Fehler in der Testgruppe`);
      if (logAudit) {
        await logAudit(db, { customerId: run.customer_id || undefined, entityType: "rmm_jobs", entityName: run.job_name, action: "rollout-stopped",
          detail: `Lauf #${run.id}: ${fail} % der Testgruppe fehlgeschlagen (erlaubt ${run.rollout.maxFailPercent} %)`, actor: "system" });
      }
    } else if (run.rollout.auto) {
      await releaseHeld(db, run.id, { logAudit, actor: "system" });
    } else if (run.rollout.waiting !== true) {
      await db.query(`UPDATE rmm_job_runs SET rollout = rollout || '{"waiting":true}'::jsonb WHERE id = $1`, [run.id]);
    }
  }
}

// Lauf abbrechen (R9): nichts Neues mehr einreichen, wartende Befehle zurückziehen. Was auf einem
// Gerät schon LÄUFT, läuft zu Ende (der Agent kennt kein Abbrechen) — sein Ergebnis schaltet
// nichts mehr weiter, weil der Zieleintrag nicht mehr auf 'running' steht.
async function cancelRun(db, runId, { actor = "", logAudit = null } = {}) {
  const run = (await db.query(
    `UPDATE rmm_job_runs SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1 AND finished_at IS NULL AND cancelled_at IS NULL RETURNING *`,
    [runId, actor])).rows[0];
  if (!run) return { error: "Der Lauf ist schon beendet oder abgebrochen." };
  const withdrawn = await db.query(
    `UPDATE rmm_commands SET status = 'cancelled', finished_at = now()
      WHERE job_run_id = $1 AND status IN ('queued', 'delivered') RETURNING id`, [runId]);
  const running = (await db.query(
    `SELECT count(*)::int AS n FROM rmm_job_run_targets t JOIN rmm_commands c ON c.id = t.command_id
      WHERE t.run_id = $1 AND t.status = 'running' AND c.status = 'running'`, [runId])).rows[0].n;
  await db.query(
    `UPDATE rmm_job_run_targets t SET status = 'cancelled', updated_at = now(),
            detail = CASE WHEN EXISTS (SELECT 1 FROM rmm_commands c WHERE c.id = t.command_id AND c.status = 'running')
                          THEN 'abgebrochen — der laufende Schritt läuft auf dem Gerät zu Ende' ELSE 'abgebrochen' END
      WHERE t.run_id = $1 AND t.status IN ('pending', 'running', 'held')`, [runId]);
  await finishRunIfDone(db, runId);
  if (logAudit) {
    await logAudit(db, { customerId: run.customer_id || undefined, entityType: "rmm_jobs", entityName: run.job_name, action: "job-cancelled",
      detail: `Lauf #${run.id} abgebrochen: ${withdrawn.rowCount} wartende Befehle zurückgezogen${running ? `, ${running} laufen zu Ende` : ""}`, actor });
  }
  return { withdrawn: withdrawn.rowCount, running };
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
          WHERE r.id = t.run_id AND r.finished_at IS NULL AND r.expires_at < now() AND t.status IN ('pending', 'running', 'held')
            -- Was gerade auf dem Gerät LÄUFT, läuft zu Ende (ein Skript darf länger dauern als das
            -- Fenster, in dem es starten durfte); sein Ergebnis schaltet den Eintrag dann weiter.
            AND NOT EXISTS (SELECT 1 FROM rmm_commands c WHERE c.id = t.command_id AND c.status = 'running')
          RETURNING t.run_id`);
      for (const runId of new Set(expired.rows.map((r) => r.run_id))) await finishRunIfDone(client, runId);
      await client.query(
        `UPDATE rmm_job_runs r SET finished_at = now(), secret_args = '' WHERE finished_at IS NULL AND expires_at < now()
            AND NOT EXISTS (SELECT 1 FROM rmm_job_run_targets t WHERE t.run_id = r.id AND t.status IN ('pending', 'running', 'held'))`);

      // 2b. Stufenweise Ausrollung: fertige Testgruppen weiterschalten (R9).
      await advanceRollouts(client, { logAudit });

      // 3. Fällige Jobs.
      const due = await client.query(
        // hold_id: Anlage/Änderung in der Bedenkzeit (lib/rmm-hold.js) — läuft erst danach.
        `SELECT * FROM rmm_jobs WHERE enabled AND hold_id IS NULL AND next_run_at IS NOT NULL AND next_run_at <= now() ORDER BY next_run_at LIMIT 50`);
      for (const job of due.rows) {
        // Erst den nächsten Termin setzen, dann starten: scheitert der Start, läuft der Job nicht
        // in jeder Minute erneut los.
        const next = schedule.nextRunAt(job.schedule, new Date());
        await client.query(`UPDATE rmm_jobs SET next_run_at = $2 WHERE id = $1`, [job.id, next]);
        try {
          // owner (Migration 045): wer den Job nach einer Übergabe (Offboarding) verantwortet.
          await startRun(client, job, { trigger: "schedule", startedBy: `Zeitplan (${job.owner || job.created_by})`, logAudit, groupMembers });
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
    `SELECT * FROM rmm_jobs WHERE enabled AND hold_id IS NULL AND schedule->>'kind' = 'onboarding'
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
  startRun, onCommandFinished, tick, onAgentEnrolled, resolveTargets, prepareSteps, onOwnerScope, cutToOwnerScope,
  planRollout, testFailPercent, releaseHeld, releaseRunHold, advanceRollouts, cancelRun,
  sealJobSecrets, openJobSecrets, FINAL,
};
