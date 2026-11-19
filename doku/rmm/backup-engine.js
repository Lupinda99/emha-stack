"use strict";
// Backup-Überwachung als Integration (Welle 2, 2026-09-30) — Datenbankseite.
//
//   tick()          alle fünf Minuten: fälligen Geräten das Bibliotheksskript backup-monitor als
//                   RUN_SCRIPT einreihen (Richtlinie backupMonitor/backupIntervalMinutes) und die
//                   Alarme aller Jobs nachziehen (Überfällig entsteht durch Zeitablauf, ohne Ergebnis)
//   ingestIfOwn()   Ergebnis eines RUN_SCRIPT (agent-api.js): nur wenn es der zuletzt von hier
//                   eingereihte Befehl dieses Agenten ist → Produkte, Jobs, Läufe, Alarme
//   pollAgents()    „Jetzt abfragen" (backup-routes.js)
//   evaluateAgent() Ampel + Alarm je Job eines Agenten (bestehende Alarmmechanik: rmm_alerts kind
//                   'backup', Arbeitsliste, Benachrichtigungen; Ticket über lib/alert-tickets.js mit
//                   stabiler externer ID je Job, damit ein neuer Alarm im offenen Ticket landet)
//
// Kein neuer Agent: RUN_SCRIPT mit einer übernommenen Bibliotheksfassung (lib/library-adopt.js) —
// wie Prüfskripte der Checks (source 'check'): Notaus „Skripte und Automatik", Vorfall-Modus und
// die Richtlinie scriptsEnabled greifen genauso (command-queue.enqueue lehnt dann ab, der Grund
// steht an der Abfrage). Das Skript ist nur lesend und hat keine Parameter.
const backups = require("./backups");
const parse = require("../lib/backup-parse");
const policyStore = require("./policy-store");
const commandQueue = require("./command-queue");
const demoCustomers = require("../lib/demo-customers");
const { withXactLock } = require("../lib/engine-lock");

const LOCK = 7763;
const LIBRARY_ID = "backup-monitor";
const ALERT_KIND = "backup";
const CREATED_BY = "Datensicherung (Überwachung)";
const ONLINE_MS = 15 * 60000;
const MAX_POLLS_PER_TICK = 200;
const OPEN_STATUSES = ["queued", "delivered", "running", "held"];

const externalId = (jobId) => `backup:job:${jobId}`;

async function ensureAgentRow(db, agentId) {
  await db.query(`INSERT INTO rmm_backup_agents (agent_id) VALUES ($1) ON CONFLICT (agent_id) DO NOTHING`, [agentId]);
  return (await db.query(`SELECT * FROM rmm_backup_agents WHERE agent_id = $1`, [agentId])).rows[0];
}

// --- Alarme --------------------------------------------------------------------------------------

async function openAlert(db, agent, job, v, severity) {
  if (!agent.general_device_id) return null;
  const title = backups.alertTitle(job);
  const detail = backups.alertDetail(job, v, { hostname: agent.hostname });
  const findOpen = async () => (await db.query(
    `SELECT id FROM rmm_alerts WHERE kind = $1 AND ticket_external_id = $2 AND status IN ('open', 'acknowledged', 'suppressed') ORDER BY id DESC LIMIT 1`,
    [ALERT_KIND, externalId(job.id)])).rows[0];
  const update = async (id) => {
    await db.query(`UPDATE rmm_alerts SET title = $2, detail = $3, severity = $4 WHERE id = $1`, [id, title, detail, severity]);
    return id;
  };
  const open = await findOpen();
  if (open) return update(open.id);
  const device = (await db.query(`SELECT name, location_id FROM general_devices WHERE id = $1`, [agent.general_device_id])).rows[0];
  // ON CONFLICT: Eindeutigkeitsindex aus Migration 055 als letzte Sicherung — dann gilt der vorhandene.
  const inserted = (await db.query(
    `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind, location_id, ticket_external_id)
     VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
    [agent.customer_id, agent.general_device_id, (device && device.name) || agent.hostname, title, detail, severity, ALERT_KIND,
     (device && device.location_id) || null, externalId(job.id)])).rows[0];
  if (inserted) return inserted.id;
  const winner = await findOpen();
  return winner ? update(winner.id) : null;
}

async function resolveAlerts(db, job, why) {
  const { rows } = await db.query(
    `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto', detail = detail || $3
      WHERE kind = $1 AND ticket_external_id = $2 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
    [ALERT_KIND, externalId(job.id), ` — geschlossen: ${why}`]);
  return rows.map((r) => r.id);
}

// Ampel und Alarm für alle Jobs eines Agenten. events sammelt Meldungen an tickets (flush danach,
// außerhalb von Sperren). values: Richtlinie des Agenten (sonst geladen).
async function evaluateAgent(db, agent, { values = null, now = new Date(), events = [], logAudit = null } = {}) {
  const v = values || (await policyStore.effectiveForAgent(db, agent)).values;
  const s = backups.settingsFrom(v);
  const state = (await db.query(`SELECT last_result_at FROM rmm_backup_agents WHERE agent_id = $1`, [agent.id])).rows[0];
  const jobs = (await db.query(`SELECT * FROM rmm_backup_jobs WHERE agent_id = $1 ORDER BY id`, [agent.id])).rows;
  let opened = 0, resolved = 0;
  for (const job of jobs) {
    // Richtlinie aus: keine Aussage mehr, offene Alarme schließen.
    const verdict = s.mode === "off"
      ? { status: "off", reason: "Backup-Überwachung in der Richtlinie ausgeschaltet", alert: null, hold: false }
      : backups.evaluate(job, { values: v, now, lastResultAt: state && state.last_result_at });
    const d = backups.alarmDecision(job, verdict);
    if (d.action === "open") {
      const id = await openAlert(db, agent, job, verdict, d.severity);
      await db.query(`UPDATE rmm_backup_jobs SET alert_state = $2 WHERE id = $1`, [job.id, d.state]);
      if (id) {
        opened++;
        // Richtlinie „bei Alarm ein Ticket anlegen“: an → Kundenvorgabe (Kundenschalter), aus → nie (P7).
        events.push({ alertId: id, state: "firing", mode: s.ticket ? "inherit" : "never" });
        if (logAudit) {
          await logAudit(db, { customerId: agent.customer_id, entityType: "rmm_alerts", entityName: agent.hostname, action: "alert-opened",
            agentId: agent.id, deviceId: agent.general_device_id || undefined, detail: `${backups.alertTitle(job)}: ${verdict.reason}`, actor: "system" }).catch(() => {});
        }
      }
    } else if (d.action === "resolve") {
      const ids = await resolveAlerts(db, job, verdict.status === "off" ? verdict.reason : `${backups.STATUS[verdict.status].label} — ${verdict.reason}`);
      await db.query(`UPDATE rmm_backup_jobs SET alert_state = '' WHERE id = $1`, [job.id]);
      for (const id of ids) { resolved++; events.push({ alertId: id, state: "resolved" }); }
    }
  }
  return { opened, resolved };
}

async function flushTickets(db, events, logAudit) {
  if (!events.length) return 0;
  return require("../lib/alert-tickets").flush(db, events, { logAudit }).catch((err) => {
    console.error("Backup-Alarm → Ticket:", err.message);
    return 0;
  });
}

// --- Ergebnis -------------------------------------------------------------------------------------

// Läufe eines Jobs neu zusammenfassen (backups.summarize) und in die Jobzeile schreiben.
async function refreshJob(db, jobId, { lsHint = null } = {}) {
  const job = (await db.query(`SELECT last_success_at FROM rmm_backup_jobs WHERE id = $1`, [jobId])).rows[0];
  const runs = (await db.query(
    `SELECT started_at, ended_at, result, duration_seconds, size_bytes, message FROM rmm_backup_runs
      WHERE job_id = $1 ORDER BY started_at DESC LIMIT 60`, [jobId])).rows;
  const sum = backups.summarize(runs, { lsHint, prevLastSuccess: job && job.last_success_at });
  await db.query(
    `UPDATE rmm_backup_jobs SET last_result = $2, last_run_at = $3, last_duration_seconds = $4, last_size_bytes = $5, last_message = $6,
            last_success_at = $7, fail_streak = $8, warn_streak = $9, running = $10
      WHERE id = $1`,
    [jobId, sum.lastResult, sum.lastRunAt, sum.lastDurationSeconds, sum.lastSizeBytes, sum.lastMessage, sum.lastSuccessAt,
     sum.failStreak, sum.warnStreak, sum.running]);
  return sum;
}

// Ausgewertetes Skriptergebnis eines Agenten speichern. Rein aus parse.parseOutput().
async function storeParsed(db, agent, parsed, { now = new Date() } = {}) {
  const keys = [];
  for (const j of parsed.jobs) {
    const row = (await db.query(
      `INSERT INTO rmm_backup_jobs (agent_id, job_key, product, name, job_type, target, schedule_enabled, next_run_at, next_run_note, first_seen_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       ON CONFLICT (agent_id, job_key) DO UPDATE SET product = EXCLUDED.product, name = EXCLUDED.name, job_type = EXCLUDED.job_type,
         target = EXCLUDED.target, schedule_enabled = EXCLUDED.schedule_enabled, next_run_at = EXCLUDED.next_run_at,
         next_run_note = EXCLUDED.next_run_note, last_seen_at = EXCLUDED.last_seen_at, missing = false
       RETURNING id`,
      [agent.id, j.key, j.product, j.name, j.type, j.target, j.scheduleEnabled, j.nextRunAt, j.nextRunNote, now])).rows[0];
    keys.push(j.key);
    for (const r of j.runs) {
      await db.query(
        `INSERT INTO rmm_backup_runs (job_id, started_at, ended_at, result, duration_seconds, size_bytes, message)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (job_id, started_at) DO UPDATE SET ended_at = EXCLUDED.ended_at, result = EXCLUDED.result,
           duration_seconds = EXCLUDED.duration_seconds, size_bytes = COALESCE(EXCLUDED.size_bytes, rmm_backup_runs.size_bytes),
           message = EXCLUDED.message`,
        [row.id, r.startedAt, r.endedAt, r.result, r.durationSeconds, r.sizeBytes, r.message]);
    }
    await refreshJob(db, row.id, { lsHint: j.lastSuccessAt });
  }
  // Nicht mehr gemeldet = im Sicherungsprogramm gelöscht/umbenannt — nur bei vollständigem Ergebnis
  // und nur für Produkte, deren Stand wir kennen (ein „nicht lesbar" löscht nichts).
  if (parsed.complete) {
    const known = Object.entries(parsed.products).filter(([, p]) => ["ok", "not_installed", "not_configured"].includes(p.state)).map(([k]) => k);
    if (known.length) {
      await db.query(
        `UPDATE rmm_backup_jobs SET missing = true WHERE agent_id = $1 AND NOT missing AND product = ANY($2::text[]) AND NOT (job_key = ANY($3::text[]))`,
        [agent.id, known, keys]);
    }
  }
  return keys.length;
}

// evaluateAgent unter der Takt-Sperre (lib/engine-lock.js) — für alle Aufrufer außerhalb des Takts
// (Ergebnis eines Befehls, Änderung in der Oberfläche). Der Takt selbst hält die Sperre schon.
function evaluateLocked(pool, agent, opts = {}) {
  return withXactLock(pool, LOCK, (client) => evaluateAgent(client, agent, opts));
}

// Ergebnis eines RUN_SCRIPT (agent-api.js, nach dem Speichern). cmd: { id, status, output, exit_code }.
// Nur der zuletzt von hier eingereihte Befehl zählt — ein von Hand gestartetes backup-monitor
// (Skriptbibliothek) liefert nur Rohdaten fürs Auge.
async function ingestIfOwn(db, agent, cmd, { logAudit = null, now = new Date() } = {}) {
  if (!cmd || !cmd.id || ["queued", "delivered", "running", "held"].includes(cmd.status)) return null;
  const own = (await db.query(`SELECT 1 FROM rmm_backup_agents WHERE agent_id = $1 AND last_command_id = $2`, [agent.id, cmd.id])).rows[0];
  if (!own) return null;
  if (cmd.status === "expired" || cmd.status === "cancelled") {
    await db.query(`UPDATE rmm_backup_agents SET last_error = $2 WHERE agent_id = $1`,
      [agent.id, cmd.status === "expired" ? "Abfrage nicht rechtzeitig ausgeführt (Gerät nicht erreichbar)" : "Abfrage abgebrochen"]);
    return { ok: false };
  }
  const parsed = parse.parseOutput(cmd.output || "", { now });
  if (!parsed.ok) {
    await db.query(`UPDATE rmm_backup_agents SET last_error = $2 WHERE agent_id = $1`, [agent.id, String(parsed.error).slice(0, 500)]);
    return { ok: false, error: parsed.error };
  }
  const n = await storeParsed(db, agent, parsed, { now });
  const errs = Object.entries(parsed.products).filter(([, p]) => p.state === "error").map(([k, p]) => `${parse.PRODUCTS[k]}: ${p.detail || "nicht lesbar"}`);
  await db.query(
    `UPDATE rmm_backup_agents SET products = $2, last_result_at = $3, last_error = $4 WHERE agent_id = $1`,
    [agent.id, JSON.stringify(parsed.products), now, [parsed.complete ? "" : "Ergebnis unvollständig (Ausgabe gekürzt)", ...errs].filter(Boolean).join(" · ").slice(0, 500)]);
  const events = [];
  // Unter derselben Sperre wie der Takt (lib/engine-lock.js): sonst legen Takt und Ergebnis
  // gleichzeitig je einen Alarm an. Tickets erst danach, außerhalb der Sperre.
  const out = await evaluateLocked(db, agent, { now, events, logAudit });
  await flushTickets(db, events, logAudit);
  return { ok: true, jobs: n, ...out };
}

// --- Abfragen ------------------------------------------------------------------------------------

let libraryCache = null;
async function libraryVersion(pool, logAudit) {
  const { ensureLibraryVersion } = require("../lib/library-adopt");
  if (libraryCache && Date.now() - libraryCache.at < 10 * 60000) return libraryCache.v;
  const v = await ensureLibraryVersion(pool, LIBRARY_ID, { actor: "system", logAudit });
  if (!v.error) libraryCache = { at: Date.now(), v };
  return v;
}

// Befehl für einen Agenten einreihen. Gibt { id } oder { error } zurück und merkt sich den Befehl.
async function pollAgent(db, agent, version, { createdBy = CREATED_BY, intervalMinutes = 120, logAudit = null, auditDetail = "" } = {}) {
  const expiresAt = new Date(Date.now() + Math.max(30, Math.min(intervalMinutes, 240)) * 60000);
  const out = await commandQueue.enqueue(db, {
    agent, type: "RUN_SCRIPT", params: { versionId: version.versionId, sha256: version.sha256 }, scriptVersionId: version.versionId,
    createdBy, source: "check", expiresAt, logAudit, auditDetail: auditDetail || `Datensicherung abfragen (${LIBRARY_ID} v${version.version})`,
  });
  const next = new Date(Date.now() + intervalMinutes * 60000);
  if (out.error) {
    await db.query(
      `INSERT INTO rmm_backup_agents (agent_id, next_due_at, last_error) VALUES ($1, $2, $3)
       ON CONFLICT (agent_id) DO UPDATE SET next_due_at = EXCLUDED.next_due_at, last_error = EXCLUDED.last_error`,
      [agent.id, next, `Abfrage nicht gestartet: ${out.error}`.slice(0, 500)]);
    return { error: out.error };
  }
  await db.query(
    `INSERT INTO rmm_backup_agents (agent_id, last_command_id, last_requested_at, next_due_at) VALUES ($1, $2, now(), $3)
     ON CONFLICT (agent_id) DO UPDATE SET last_command_id = EXCLUDED.last_command_id, last_requested_at = now(), next_due_at = EXCLUDED.next_due_at`,
    [agent.id, out.id, next]);
  return { id: out.id };
}

async function hasOpenCommand(db, commandId) {
  if (!commandId) return false;
  const r = (await db.query(`SELECT status FROM rmm_commands WHERE id = $1`, [commandId])).rows[0];
  return Boolean(r && OPEN_STATUSES.includes(r.status));
}

function isOnline(agent, now = Date.now()) {
  const t = Math.max(new Date(agent.last_heartbeat_at || 0).getTime(), new Date(agent.last_seen_at || 0).getTime());
  return now - t < ONLINE_MS;
}

// „Jetzt abfragen" für eine Liste von Agenten (Route). Offline-Geräte und solche mit laufender
// Abfrage werden übersprungen; Ablehnungen (Notaus, Richtlinie) kommen mit Grund zurück.
async function pollAgents(pool, agents, { createdBy, logAudit = null } = {}) {
  const version = await libraryVersion(pool, logAudit);
  if (version.error) return { error: version.error };
  let queued = 0, running = 0, offline = 0;
  const refused = [];
  for (const agent of agents) {
    if (!isOnline(agent)) { offline++; continue; }
    const st = await ensureAgentRow(pool, agent.id);
    if (await hasOpenCommand(pool, st.last_command_id)) { running++; continue; }
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const iv = backups.pollInterval(eff.values, { role: eff.role, products: st.products }) || backups.settingsFrom(eff.values).intervalMinutes;
    const out = await pollAgent(pool, agent, version, { createdBy, intervalMinutes: iv, logAudit, auditDetail: `Datensicherung jetzt abfragen (${LIBRARY_ID})` });
    if (out.error) refused.push({ hostname: agent.hostname, reason: out.error });
    else queued++;
  }
  return { queued, running, offline, refused };
}

// --- Doppelt überwacht -------------------------------------------------------------------------------
//
// Geräte, die die Datensicherung gerade wirklich überwacht: mindestens ein überwachter, noch
// gemeldeter Job, Richtlinie nicht aus, ein Ergebnis aus den letzten zwei Tagen. Dort schweigt die
// ältere Check-Vorlage „Backup-Überwachung Server" (rmm-monitor.js, backups.supersedes).
const COVERED_SQL = `
  SELECT DISTINCT a.general_device_id FROM rmm_backup_jobs j
    JOIN rmm_agents a ON a.id = j.agent_id AND a.status = 'active' AND a.general_device_id IS NOT NULL
    JOIN rmm_backup_agents b ON b.agent_id = a.id AND b.monitoring AND b.last_result_at > now() - interval '2 days'
   WHERE j.monitored AND NOT j.missing`;
async function coveredDevices(db, { customerId = null } = {}) {
  const sql = customerId ? `SELECT x.general_device_id FROM (${COVERED_SQL}) x JOIN general_devices d ON d.id = x.general_device_id WHERE d.customer_id = $1` : COVERED_SQL;
  return new Set((await db.query(sql, customerId ? [customerId] : [])).rows.map((r) => r.general_device_id));
}

// --- Demo fortschreiben --------------------------------------------------------------------------
//
// Demo-Kunden (seed-demo.js) haben erfundene Agenten, die sich nie melden. Ohne Nachschub würden
// ihre grünen Jobs nach ein paar Stunden „Unbekannt" und nach 26 h „Überfällig" — eine Vorführung
// zeigte dann das Falsche. Deshalb schreibt der Takt NUR für Demo-Kunden die Läufe nach dem
// Seed-Muster fort: je Tag ein Lauf mit dem Ergebnis des letzten (erfolgreich bleibt erfolgreich,
// Warnung bleibt Warnung), Meldung mit „[Demo]" markiert. Der absichtlich überfällige Job
// (alert_state 'overdue' aus dem Seed) bekommt keinen Lauf — seine Lücke ist das Szenario. Der Stand
// „zuletzt abgefragt" wird frisch gehalten. Echte Kunden erreicht diese Funktion nie: der Aufrufer
// übergibt nur Kunden aus lib/demo-customers.js, und die Abfrage filtert noch einmal darauf.
const DEMO_PREFIX = "[Demo] ";
const DAY_MS = 24 * 3600000;
async function refreshDemo(db, customerIds, { now = new Date() } = {}) {
  if (!customerIds.length) return 0;
  const demo = await demoCustomers.among(db, customerIds);
  const ids = customerIds.filter((c) => demo.has(c));
  if (!ids.length) return 0;
  const t = now.getTime();
  const jobs = (await db.query(
    `SELECT j.* FROM rmm_backup_jobs j JOIN rmm_agents a ON a.id = j.agent_id
      WHERE a.customer_id = ANY($1::int[]) AND j.monitored AND NOT j.missing AND j.alert_state <> 'overdue'`, [ids])).rows;
  let added = 0;
  for (const j of jobs) {
    const last = (await db.query(
      `SELECT * FROM rmm_backup_runs WHERE job_id = $1 AND result <> 'running' ORDER BY started_at DESC LIMIT 1`, [j.id])).rows[0];
    if (!last) continue;
    const durMs = Math.max(60, Number(last.duration_seconds) || 1800) * 1000;
    const base = String(last.message || "").replace(/^\[Demo\] /, "");
    const message = `${DEMO_PREFIX}${last.result === "success" ? "fortgeschriebener Lauf (erfunden)" : base || "fortgeschriebener Lauf (erfunden)"}`.slice(0, 300);
    let start = new Date(last.started_at).getTime() + DAY_MS;
    let n = 0;
    while (start + durMs <= t && n < 14) {
      await db.query(
        `INSERT INTO rmm_backup_runs (job_id, started_at, ended_at, result, duration_seconds, size_bytes, message)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (job_id, started_at) DO NOTHING`,
        [j.id, new Date(start), new Date(start + durMs), last.result, Math.round(durMs / 1000), last.size_bytes, message]);
      start += DAY_MS;
      n++;
    }
    if (n) {
      added += n;
      await refreshJob(db, j.id);
      if (j.next_run_at) await db.query(`UPDATE rmm_backup_jobs SET next_run_at = $2, last_seen_at = $3 WHERE id = $1`, [j.id, new Date(start), now]);
    }
  }
  await db.query(
    `UPDATE rmm_backup_agents b SET last_result_at = $2, last_requested_at = $2
       FROM rmm_agents a WHERE a.id = b.agent_id AND a.customer_id = ANY($1::int[])`, [ids, now]);
  return added;
}

// --- Takt ----------------------------------------------------------------------------------------

async function tick(pool, { logAudit = null, now = new Date() } = {}) {
  const client = await pool.connect();
  const events = [];
  let polls = 0, opened = 0, resolved = 0, demoRuns = 0;
  try {
    if (!(await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK])).rows[0].ok) return null;
    try {
      const all = (await client.query(
        `SELECT a.*, b.products, b.next_due_at, b.last_command_id, b.monitoring, (b.agent_id IS NOT NULL) AS has_state
           FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
           LEFT JOIN rmm_backup_agents b ON b.agent_id = a.id
          WHERE a.status = 'active'`)).rows;
      // Demo-Kunden (seed-demo.js) bekommen keine Befehle und keine Alarme — ihre Agenten gibt es nicht.
      const demo = await demoCustomers.among(client, all.map((a) => a.customer_id));
      const agents = all.filter((a) => !demo.has(a.customer_id));
      demoRuns = await refreshDemo(client, [...new Set(all.filter((a) => demo.has(a.customer_id)).map((a) => a.customer_id))], { now })
        .catch((err) => { console.error("Datensicherung, Demo fortschreiben:", err.message); return 0; });
      const withJobs = new Set((await client.query(`SELECT DISTINCT agent_id FROM rmm_backup_jobs`)).rows.map((r) => r.agent_id));
      let version = null;
      for (const agent of agents) {
        const dueByTime = !agent.next_due_at || new Date(agent.next_due_at) <= now;
        const online = isOnline(agent, now.getTime());
        // Nichts fällig und keine Jobs: die Richtlinie muss gar nicht erst geladen werden.
        if (!withJobs.has(agent.id) && !(dueByTime && online)) continue;
        const eff = await policyStore.effectiveForAgent(client, agent);
        const iv = backups.pollInterval(eff.values, { role: eff.role, products: agent.products });
        // Richtlinie aus/an merken — daran hängt, ob die ältere Check-Vorlage hier schweigt.
        if (agent.has_state && agent.monitoring !== (iv !== null)) {
          await client.query(`UPDATE rmm_backup_agents SET monitoring = $2 WHERE agent_id = $1`, [agent.id, iv !== null]);
        }
        if (iv === null && dueByTime) {
          // Überwachung aus: in einer Stunde wieder nachsehen (Richtlinie kann sich ändern).
          await client.query(
            `INSERT INTO rmm_backup_agents (agent_id, next_due_at) VALUES ($1, $2)
             ON CONFLICT (agent_id) DO UPDATE SET next_due_at = EXCLUDED.next_due_at`, [agent.id, new Date(now.getTime() + 3600000)]);
        }
        const due = iv !== null && online && dueByTime;
        if (due && polls < MAX_POLLS_PER_TICK && !(await hasOpenCommand(client, agent.last_command_id))) {
          if (!version) {
            version = await libraryVersion(pool, logAudit);
            if (version.error) console.error("Backup-Überwachung:", version.error);
          }
          if (!version.error) {
            const out = await pollAgent(client, agent, version, { intervalMinutes: iv, logAudit });
            if (!out.error) polls++;
          }
        }
        if (withJobs.has(agent.id)) {
          const r = await evaluateAgent(client, agent, { values: eff.values, now, events, logAudit });
          opened += r.opened;
          resolved += r.resolved;
        }
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK]).catch(() => {});
    }
  } finally {
    client.release();
  }
  await flushTickets(pool, events, logAudit);
  return { polls, opened, resolved, demoRuns };
}

module.exports = {
  tick, ingestIfOwn, storeParsed, refreshDemo, coveredDevices, evaluateLocked, DEMO_PREFIX, refreshJob, evaluateAgent, pollAgents, pollAgent, isOnline,
  externalId, ALERT_KIND, LIBRARY_ID, CREATED_BY, LOCK,
  _resetLibraryCache: () => { libraryCache = null; },
};
