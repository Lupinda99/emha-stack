// Bedenkzeit für riskante RMM-Aktionen (Härtung Welle 3; Konzept 2026-09-26 §3 V3, §6).
//
// Ein-Personen-Betrieb: statt einer zweiten Person hält der Server riskante, von Menschen angelegte
// Aktionen HOLD_MINUTES lang zurück (Standard 10, Env RMM_HOLD_MINUTES 1–60), benachrichtigt alle
// Admins und lässt jeden Berechtigten in der Zeit abbrechen. Keine Notfall-Umgehung, kein
// „sofort freigeben". Danach läuft die Aktion normal weiter — mit allen Prüfungen noch einmal
// (Richtlinie, Flag, Agentenzustand, Neustart-Bremse; den Notaus wertet ohnehin der Zustellpfad aus).
//
// Schalter je Kunde (rmm_hold_settings, Standard aus). Ausschalten ist selbst gehalten.
//
// Riskant (nur menschlicher Auslöser, source 'manual' bzw. Massenaktion/Job von Hand):
//   adhoc-server   RUN_POWERSHELL / RUN_CMD / TERMINAL_OPEN auf einem Server/DC
//   power-server   REBOOT / SHUTDOWN auf einem Server/DC
//   new-script     RUN_SCRIPT mit einer Version, die bei diesem Kunden noch nie erfolgreich lief
//   agent-remove   UNINSTALL_AGENT
//   mass           Massenaktion oder Joblauf von Hand mit mehr als MASS_LIMIT Zielen
//   agent-revoke / profile-revoke / job / setting-off  (eigene Wege, siehe Aufrufer)
// Automatik (Jobs per Zeitplan, Patch, Checks, Auto-Remediation, Automatik-Regeln) wird nie gehalten;
// stattdessen wird die Anlage/Änderung eines riskanten Jobs (kind 'job'), eines Checks mit neuem
// Skript (kind 'check') und einer Automatik-Regel mit Geräte-Aktion (kind 'automation_rule',
// automation-routes.js, Migration 078) gehalten.
//
// Durchgesetzt wird das Halten im Datenmodell: ein gehaltener Befehl steht auf 'held' und damit in
// keiner Zustellabfrage (agent-api.js fragt nur queued/delivered ab). Nur releaseDue() setzt ihn nach
// hold_until auf 'queued'; ein abgebrochener wird 'cancelled' und nie zugestellt.
"use strict";

const commandState = require("../rmm/command-state");
const commandGuard = require("./command-guard");
const commandBus = require("./command-bus");

const DEFAULT_MINUTES = 10;
const MIN_MINUTES = 1;
const MAX_MINUTES = 60;
const MASS_LIMIT = 20;
const AD_HOC_TYPES = ["RUN_POWERSHELL", "RUN_CMD", "TERMINAL_OPEN"];
const SERVER_POWER_TYPES = ["REBOOT", "SHUTDOWN"];
const AGENT_REMOVE_TYPES = ["UNINSTALL_AGENT"];
// Typen, die überhaupt riskant sein können — alles andere spart sich die Datenbank.
// PATCH_INSTALL zählt, wenn es neu startet (commandGuard.isPowerCommand) — wie REBOOT.
const CANDIDATE_TYPES = new Set([...AD_HOC_TYPES, ...SERVER_POWER_TYPES, ...AGENT_REMOVE_TYPES, "RUN_SCRIPT", "PATCH_INSTALL"]);
// Menschliche Auslöser: von Hand in der Oberfläche ('manual') und über die öffentliche API ('api',
// lib/rmm-api.js — ein Skript eines Technikers, kein Zeitplan). Beide bekommen die Bedenkzeit.
const HUMAN_SOURCES = ["manual", "api"];

const RISK_LABELS = {
  "adhoc-server": "Befehl oder Terminal auf einem Server",
  "power-server": "Neustart/Herunterfahren eines Servers",
  "new-script": "Skriptversion lief bei diesem Kunden noch nie erfolgreich",
  "agent-remove": "Agent deinstallieren",
  mass: `Massenaktion mit mehr als ${MASS_LIMIT} Zielen`,
  "agent-revoke": "Agent sperren",
  "agent-retire": "Agenten außer Betrieb nehmen",
  "profile-revoke": "Alle Agenten eines Registrierungsprofils sperren",
  job: "Job mit riskanten Schritten angelegt oder geändert",
  check: "Check mit Skript, das bei einem Kunden noch nie erfolgreich lief",
  "reboot-request": "Neustart-Rückfrage an einen Server",
  "setting-off": "Bedenkzeit ausschalten",
  "automation-rule": "Automatik-Regel mit Geräte-Aktion angelegt, geändert oder eingeschaltet",
};

// Wer einen Antrag abbrechen darf: dasselbe Recht, das die Aktion selbst braucht (Admins haben alle).
const CANCEL_PERMISSION = {
  job_run: "rmm.jobs.edit", job: "rmm.jobs.edit", check: "rmm.checks.edit",
  agent_revoke: "rmm.agent.revoke", agent_retire: "rmm.agent.revoke", profile_revoke: "rmm.agent.revoke",
  reboot_request: "rmm.command.reboot", setting_off: "rmm.flags.edit", automation_rule: "rmm.automation.edit",
};

// Laufzeit-Abhängigkeiten (server.js setzt sie beim Start, Tests eigene).
const state = {
  notify: null, // (payload) => {ok, reason}; Vorgabe lib/stack-mail.js notify
  pool: null,   // für die Benachrichtigung im Hintergrund
  baseUrl: "",
  logAudit: null,
  actions: {}, // agent_revoke(hold), profile_revoke(hold), reboot_request(hold) → {error?, note?}
};
function configure(opts = {}) {
  for (const k of Object.keys(opts)) {
    if (k === "actions") Object.assign(state.actions, opts.actions || {});
    else if (k in state) state[k] = opts[k];
  }
  return state;
}
// Einzelne Aktion nachtragen (z. B. reboot-requests.js beim Registrieren).
function registerAction(kind, fn) {
  state.actions[kind] = fn;
}

function holdMinutes(env = process.env) {
  const n = parseInt(env.RMM_HOLD_MINUTES, 10);
  if (!Number.isFinite(n)) return DEFAULT_MINUTES;
  return Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, n));
}

// --- Klassifizierung (rein) --------------------------------------------------------------------

// Ein Befehl an ein Gerät. null = nicht riskant.
function classifyCommand({ type, params = {}, server = false, scriptKnown = true, source = "manual" } = {}) {
  if (!HUMAN_SOURCES.includes(source)) return null;
  if (AD_HOC_TYPES.includes(type) && server) return { riskClass: "adhoc-server" };
  if (SERVER_POWER_TYPES.includes(type) && server) return { riskClass: "power-server" };
  if (type === "PATCH_INSTALL" && server && commandGuard.isPowerCommand(type, params)) return { riskClass: "power-server" };
  if (type === "RUN_SCRIPT" && scriptKnown !== true) return { riskClass: "new-script" };
  if (AGENT_REMOVE_TYPES.includes(type)) return { riskClass: "agent-remove" };
  return null;
}

// Mehrere Schritte auf mehreren Zielen (Massenaktion, Joblauf, Job-Anlage).
//   steps:   [{ type, knownFor: Set<customerId> }]   knownFor nur für RUN_SCRIPT
//   targets: [{ customerId, server }]
function classifyBatch({ steps = [], targets = [] } = {}) {
  if (targets.length > MASS_LIMIT) return { riskClass: "mass", count: targets.length };
  for (const s of steps) {
    for (const t of targets) {
      const known = s.type !== "RUN_SCRIPT" || Boolean(s.knownFor && s.knownFor.has(t.customerId));
      const r = classifyCommand({ type: s.type, params: s.params || {}, server: t.server === true, scriptKnown: known });
      if (r) return r;
    }
  }
  return null;
}

function cancelPermission(hold, commandType = "") {
  if (hold.kind === "command" || hold.kind === "command_batch") {
    return commandState.commandDef(commandType || (hold.detail && hold.detail.type))?.permission || "rmm.command.reboot";
  }
  return CANCEL_PERMISSION[hold.kind] || "rmm.flags.edit";
}

// --- Datenbank -------------------------------------------------------------------------------

async function enabledCustomers(db, customerIds) {
  const ids = [...new Set((customerIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return new Set();
  const { rows } = await db.query(
    `SELECT customer_id FROM rmm_hold_settings WHERE enabled AND customer_id = ANY($1::int[])`, [ids]);
  return new Set(rows.map((r) => r.customer_id));
}

async function isEnabled(db, customerId) {
  return (await enabledCustomers(db, [customerId])).has(Number(customerId));
}

// Bei welchen dieser Kunden lief die Skriptversion schon einmal erfolgreich (egal über welchen Weg)?
async function knownScriptCustomers(db, versionId, customerIds) {
  const vid = Number(versionId);
  if (!Number.isInteger(vid) || vid <= 0) return new Set();
  const { rows } = await db.query(
    `SELECT DISTINCT customer_id FROM rmm_commands
      WHERE script_version_id = $1 AND status = 'success' AND customer_id = ANY($2::int[])`,
    [vid, [...new Set(customerIds)]]);
  return new Set(rows.map((r) => r.customer_id));
}

// Ein einzelner Befehl (command-queue.enqueue, server.js POST /api/agents/:id/commands).
async function decideCommand(db, { agent, type, params = {}, source = "manual", scriptVersionId = null }) {
  if (!HUMAN_SOURCES.includes(source) || !CANDIDATE_TYPES.has(type) || !agent) return null;
  if (!(await isEnabled(db, agent.customer_id))) return null;
  let scriptKnown = true;
  if (type === "RUN_SCRIPT") {
    const vid = scriptVersionId || (params && params.versionId);
    scriptKnown = (await knownScriptCustomers(db, vid, [agent.customer_id])).has(agent.customer_id);
  }
  return classifyCommand({ type, params, server: commandGuard.isServerAgent(agent), scriptKnown, source });
}

// Massenaktion/Joblauf/Job: steps wie im Job ({type, params}), agents = aufgelöste Ziele.
// extraTargets: Ziele ohne aufgelöstes Gerät (Onboarding-Job trifft künftige Geräte).
// Bewertet und gezählt werden nur Ziele von Kunden mit eingeschalteter Bedenkzeit — 15 Geräte bei
// einem Kunden mit und 10 bei einem ohne sind keine „Massenaktion über 20" für die Bedenkzeit.
async function decideBatch(db, { steps = [], agents = [], extraTargets = [] }) {
  const all = [
    ...agents.map((a) => ({ customerId: a.customer_id, server: commandGuard.isServerAgent(a) })),
    ...extraTargets,
  ];
  if (!all.length) return null;
  const enabled = await enabledCustomers(db, all.map((t) => t.customerId));
  if (!enabled.size) return null;
  const targets = all.filter((t) => enabled.has(Number(t.customerId)));
  const customerIds = [...new Set(targets.map((t) => t.customerId))];
  const prepared = [];
  for (const s of steps) {
    const p = { type: s.type, params: s.params || {} };
    if (s.type === "RUN_SCRIPT") p.knownFor = await knownScriptCustomers(db, s.params && s.params.versionId, customerIds);
    prepared.push(p);
  }
  return classifyBatch({ steps: prepared, targets });
}

// --- Antrag anlegen ---------------------------------------------------------------------------

function berlinTime(date) {
  return new Date(date).toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
}

// Für Antworten an die Oberfläche.
function heldResponse(hold, extra = {}) {
  const minutes = Math.max(1, Math.round((new Date(hold.hold_until) - Date.now()) / 60000));
  return {
    held: true, holdId: hold.id, holdUntil: hold.hold_until, holdMinutes: minutes,
    message: `Bedenkzeit: wird um ${berlinTime(hold.hold_until)} Uhr ausgeführt (in ${minutes} min), falls niemand abbricht. Admins und doku-Team sind benachrichtigt.`,
    ...extra,
  };
}

// fields: { kind, customerId, commandId?, jobRunId?, jobId?, agentId?, profileId?, riskClass,
//           summary, detail?, requestedBy }
// attach(hold): optional, läuft zwischen Anlage und Benachrichtigung (z. B. Lauf anlegen und dessen
// Nummer eintragen). Wirft attach, wird der Antrag 'failed' und der Fehler weitergereicht.
// Liefert { hold, notice } — notice ist das Versprechen der Benachrichtigung (wirft nie).
async function createHold(db, fields, { logAudit = state.logAudit, attach = null, minutes = holdMinutes() } = {}) {
  const { rows } = await db.query(
    `INSERT INTO rmm_holds (customer_id, kind, command_id, job_run_id, job_id, agent_id, profile_id, risk_class,
                            summary, detail, requested_by, hold_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + ($12 || ' minutes')::interval) RETURNING *`,
    [fields.customerId || null, fields.kind, fields.commandId || null, fields.jobRunId || null, fields.jobId || null,
     fields.agentId || null, fields.profileId || null, fields.riskClass, String(fields.summary || "").slice(0, 500),
     JSON.stringify(fields.detail || {}), String(fields.requestedBy || "unbekannt"), String(minutes)]);
  let hold = rows[0];
  if (attach) {
    try {
      const set = (await attach(hold)) || {};
      if (set.jobRunId || set.jobId) {
        hold = (await db.query(
          `UPDATE rmm_holds SET job_run_id = COALESCE($2, job_run_id), job_id = COALESCE($3, job_id) WHERE id = $1 RETURNING *`,
          [hold.id, set.jobRunId || null, set.jobId || null])).rows[0];
      }
    } catch (err) {
      await db.query(`UPDATE rmm_holds SET status = 'failed', release_note = $2 WHERE id = $1`, [hold.id, String(err.message || err).slice(0, 300)]);
      throw err;
    }
  }
  return announce(db, hold, { logAudit, minutes });
}

// Audit hold-create und Benachrichtigung für einen schon gespeicherten Antrag (auch für Anträge,
// die zusammen mit ihrem Befehl in EINER Anweisung entstanden sind, command-queue.js).
async function announce(db, hold, { logAudit = state.logAudit, minutes = holdMinutes() } = {}) {
  if (logAudit) {
    await logAudit(db, {
      customerId: hold.customer_id || undefined, entityType: "rmm_holds", entityName: hold.summary.slice(0, 120),
      action: "hold-create", agentId: hold.agent_id || undefined,
      detail: `Bedenkzeit bis ${berlinTime(hold.hold_until)} Uhr (${minutes} min): ${RISK_LABELS[hold.risk_class] || hold.risk_class} — ${hold.summary}`,
      actor: hold.requested_by,
    });
  }
  // Über den Pool, nicht über db: db kann ein geliehener Client sein, der zurückgegeben ist, bevor
  // die Benachrichtigung (bis 35 s) fertig ist.
  const notice = notifyAdmins(state.pool || db, hold);
  return { hold, notice };
}

// Benachrichtigung an Admins und das doku-Team über den zentralen Weg (settings /api/internal/notify,
// Ereignis doku.rmm_hold). Nicht nur „admins": die Gruppe ist im Ein-Personen-Betrieb leer (das
// Tageskonto ist bewusst kein Admin), und die Meldung muss den erreichen, der abbrechen kann. Fail-closed: ein Fehlschlag steht nur in notify_error — der Antrag bleibt
// gehalten und läuft trotzdem erst nach hold_until.
async function notifyAdmins(db, hold) {
  try {
    const notify = state.notify || require("@emha/stack-core/stack-mail").notify;
    const names = (await db.query(
      `SELECT c.name AS customer_name, c.central_id AS customer_central, a.hostname
         FROM (SELECT $1::int AS customer_id, $2::int AS agent_id) x
         LEFT JOIN customers c ON c.id = x.customer_id
         LEFT JOIN rmm_agents a ON a.id = x.agent_id`, [hold.customer_id, hold.agent_id])).rows[0] || {};
    const link = `${String(state.baseUrl || "").replace(/\/+$/, "")}/#/rmm?bedenkzeit=${hold.id}`;
    const text = [
      "Eine riskante RMM-Aktion wartet in der Bedenkzeit.",
      "",
      `Kunde:      ${names.customer_name || "–"}`,
      `Gerät:      ${names.hostname || hold.detail?.hostname || "–"}`,
      `Aktion:     ${hold.summary}`,
      `Warum:      ${RISK_LABELS[hold.risk_class] || hold.risk_class}`,
      `Ausgelöst:  ${hold.requested_by}`,
      `Ausführung: ${berlinTime(hold.hold_until)} Uhr, falls niemand abbricht`,
      "",
      `Abbrechen: ${link}`,
    ].join("\n");
    const r = await notify({
      app: "doku", event: "doku.rmm_hold", actor: hold.requested_by,
      recipients: { groups: ["admins", "tool-doku"] },
      subject: `Bedenkzeit: ${hold.summary}${names.customer_name ? ` (${names.customer_name})` : ""}`.slice(0, 200),
      text, url: link, dedupeKey: `rmm-hold-${hold.id}`,
      // Kundenkreis (P7): nur wer den Kunden sieht (oder unbeschränkt ist); ein globaler Antrag nur an Unbeschränkte.
      customerId: require("./notify-audience").forCustomer(names.customer_central),
    });
    if (r && r.ok) {
      await db.query(`UPDATE rmm_holds SET notified_at = now(), notify_error = '' WHERE id = $1`, [hold.id]);
      return { ok: true };
    }
    const reason = String((r && r.reason) || "unbekannt").slice(0, 200);
    await db.query(`UPDATE rmm_holds SET notify_error = $2 WHERE id = $1`, [hold.id, reason]);
    return { ok: false, reason };
  } catch (err) {
    const reason = String(err && err.message ? err.message : err).slice(0, 200);
    await db.query(`UPDATE rmm_holds SET notify_error = $2 WHERE id = $1`, [hold.id, reason]).catch(() => {});
    return { ok: false, reason };
  }
}

// --- Abbrechen --------------------------------------------------------------------------------

// Das Recht prüft der Aufrufer (cancelPermission). Liefert {status, body}; 409 nennt den Endzustand.
async function cancelHold(db, id, { user, reason = "", logAudit = state.logAudit } = {}) {
  const why = String(reason || "").trim().slice(0, 300);
  const hold = (await db.query(
    `UPDATE rmm_holds SET status = 'cancelled', cancelled_by = $2, cancelled_at = now(), cancel_reason = $3
      WHERE id = $1 AND status = 'waiting' RETURNING *`, [id, user || "unbekannt", why])).rows[0];
  if (!hold) {
    const cur = (await db.query(`SELECT status, cancelled_by, released_at FROM rmm_holds WHERE id = $1`, [id])).rows[0];
    const what = !cur ? "gibt es nicht" : cur.status === "cancelled" ? `ist schon abgebrochen (${cur.cancelled_by || "?"})`
      : cur.status === "failed" ? "ist abgelaufen, die Aktion wurde nicht ausgeführt" : "ist abgelaufen, die Aktion läuft bereits";
    return { status: cur ? 409 : 404, body: { error: `Nicht mehr in der Bedenkzeit — der Antrag ${what}.`, status: cur ? cur.status : null } };
  }
  const note = `In der Bedenkzeit abgebrochen von ${user}${why ? `: ${why}` : ""}`;
  if (hold.kind === "command") {
    await db.query(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), output = $2, secret_params = '' WHERE id = $1 AND status = 'held'`,
      [hold.command_id, note]);
  } else if (hold.kind === "command_batch") {
    await db.query(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), output = $2, secret_params = '' WHERE hold_id = $1 AND status = 'held'`,
      [hold.id, note]);
  } else if (hold.kind === "job_run" && hold.job_run_id) {
    await require("../rmm/job-engine").cancelRun(db, hold.job_run_id, { actor: user, logAudit });
  } else if (hold.kind === "job" && hold.job_id) {
    await db.query(
      `UPDATE rmm_jobs SET hold_id = NULL, enabled = false, next_run_at = NULL, paused_reason = $3, updated_at = now()
        WHERE id = $1 AND hold_id = $2`, [hold.job_id, hold.id, `Bedenkzeit abgebrochen von ${user}`.slice(0, 200)]);
  } else if (hold.kind === "check") {
    // Wie beim Job: der Check bleibt, ist aber aus — ein Mensch muss ihn bewusst wieder einschalten.
    await db.query(`UPDATE rmm_checks SET hold_id = NULL, enabled = false WHERE hold_id = $1`, [hold.id]);
  } else if (hold.kind === "automation_rule") {
    // Wie Check und Job: die Regel bleibt, ist aber aus — ein Mensch muss sie bewusst wieder einschalten.
    await db.query(`UPDATE rmm_automation_rules SET hold_id = NULL, enabled = false, updated_at = now() WHERE hold_id = $1`, [hold.id]);
  }
  if (logAudit) {
    await logAudit(db, {
      customerId: hold.customer_id || undefined, entityType: "rmm_holds", entityName: hold.summary.slice(0, 120),
      action: "hold-cancel", agentId: hold.agent_id || undefined,
      detail: `Abgebrochen (angefordert von ${hold.requested_by})${why ? ` — Begründung: ${why}` : ""}: ${hold.summary}`,
      actor: user,
    });
  }
  return { status: 200, body: { cancelled: true, id: hold.id } };
}

// --- Freigeben nach Ablauf --------------------------------------------------------------------

// Ein gehaltener Befehl → queued, nach erneuter Prüfung (Agentenzustand, Flag, Richtlinie,
// Neustart-Bremse). Den Notaus prüft der Zustellpfad (deliverableSql) bei jedem Abruf ohnehin.
async function releaseCommandRow(db, cmd) {
  if (!cmd || cmd.status !== "held") return { error: `Befehl steht nicht mehr auf „gehalten" (${cmd ? cmd.status : "gelöscht"}).` };
  const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [cmd.agent_id])).rows[0];
  const why = await require("../rmm/command-queue").refusal(db, agent, cmd.type, { source: cmd.source, params: cmd.params || {} });
  if (why) {
    await db.query(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), output = $2, secret_params = '' WHERE id = $1 AND status = 'held'`,
      [cmd.id, `Nach der Bedenkzeit abgewiesen: ${why}`]);
    return { error: why };
  }
  const def = commandState.commandDef(cmd.type);
  const moved = await db.query(
    `UPDATE rmm_commands SET status = 'queued', expires_at = GREATEST(expires_at, now() + ($2 || ' minutes')::interval)
      WHERE id = $1 AND status = 'held'`, [cmd.id, String((def && def.expiresMinutes) || 10)]);
  if (!moved.rowCount) return { error: "Befehl wurde in der Zwischenzeit geändert." };
  return { agentId: cmd.agent_id };
}

async function runAction(db, hold, { logAudit }) {
  switch (hold.kind) {
    case "command": {
      const cmd = (await db.query(`SELECT * FROM rmm_commands WHERE id = $1`, [hold.command_id])).rows[0];
      const out = await releaseCommandRow(db, cmd);
      return out.error ? out : { wake: [out.agentId] };
    }
    case "command_batch": {
      const cmds = (await db.query(`SELECT * FROM rmm_commands WHERE hold_id = $1 AND status = 'held'`, [hold.id])).rows;
      const wake = [];
      const refused = [];
      for (const c of cmds) {
        const out = await releaseCommandRow(db, c);
        if (out.error) refused.push(out.error); else wake.push(out.agentId);
      }
      if (!wake.length) return { error: refused[0] || "Keine gehaltenen Befehle mehr." };
      return { wake, note: `${wake.length} von ${cmds.length} eingereiht${refused.length ? `, ${refused.length} abgewiesen (${refused[0]})` : ""}` };
    }
    case "job_run": return require("../rmm/job-engine").releaseRunHold(db, hold.job_run_id, { logAudit });
    case "job": {
      const r = await db.query(`UPDATE rmm_jobs SET hold_id = NULL WHERE id = $1 AND hold_id = $2`, [hold.job_id, hold.id]);
      return r.rowCount ? {} : { error: "Job inzwischen gelöscht oder erneut geändert." };
    }
    case "check": {
      const r = await db.query(`UPDATE rmm_checks SET hold_id = NULL WHERE hold_id = $1`, [hold.id]);
      if (!r.rowCount) return { error: "Check inzwischen gelöscht oder erneut geändert." };
      return { invalidateWatch: true, note: r.rowCount > 1 ? `${r.rowCount} Checks aktiv` : "" };
    }
    case "automation_rule": {
      const r = await db.query(`UPDATE rmm_automation_rules SET hold_id = NULL WHERE hold_id = $1`, [hold.id]);
      return r.rowCount ? {} : { error: "Regel inzwischen gelöscht oder erneut geändert." };
    }
    case "setting_off":
      await db.query(
        `INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by, updated_at) VALUES ($1, false, $2, now())
         ON CONFLICT (customer_id) DO UPDATE SET enabled = false, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [hold.customer_id, hold.requested_by]);
      return {};
    default: {
      const action = state.actions[hold.kind];
      return action ? (await action(hold, db)) || {} : { error: "Aktion ist in diesem Prozess nicht verfügbar." };
    }
  }
}

// Beanspruchen und Ausführen in EINER Transaktion (wenn db ein Pool ist): stirbt der Prozess
// dazwischen, bleibt der Antrag 'waiting' und der nächste Takt versucht es erneut — nie
// 'released' mit einem Befehl, der für immer auf 'held' steht.
async function releaseOne(db, id, { logAudit = state.logAudit } = {}) {
  const own = typeof db.connect === "function" && typeof db.release !== "function";
  const conn = own ? await db.connect() : db;
  let hold = null;
  let out;
  try {
    if (own) await conn.query("BEGIN");
    hold = (await conn.query(
      `UPDATE rmm_holds SET status = 'released', released_at = now()
        WHERE id = $1 AND status = 'waiting' AND mode = 'delay' AND hold_until <= now() RETURNING *`, [id])).rows[0];
    if (!hold) {
      if (own) await conn.query("ROLLBACK");
      return null;
    }
    out = (await runAction(conn, hold, { logAudit })) || {};
    if (out.error) {
      await conn.query(`UPDATE rmm_holds SET status = 'failed', release_note = $2 WHERE id = $1`, [hold.id, String(out.error).slice(0, 300)]);
    } else if (out.note) {
      await conn.query(`UPDATE rmm_holds SET release_note = $2 WHERE id = $1`, [hold.id, String(out.note).slice(0, 300)]);
    }
    if (own) await conn.query("COMMIT");
  } catch (err) {
    if (own) await conn.query("ROLLBACK").catch(() => {});
    if (!hold) throw err;
    // Aktion ist gescheitert: Antrag als 'failed' festhalten (außerhalb der zurückgerollten
    // Transaktion), damit er nicht bei jedem Takt erneut anläuft.
    out = { error: String(err && err.message ? err.message : err) };
    await db.query(`UPDATE rmm_holds SET status = 'failed', released_at = now(), release_note = $2 WHERE id = $1 AND status = 'waiting'`,
      [hold.id, out.error.slice(0, 300)]).catch(() => {});
  } finally {
    if (own) conn.release();
  }
  for (const agentId of out.wake || []) commandBus.notifyAgent(agentId);
  if (out.invalidateWatch) {
    try { require("../rmm/agent-api").invalidateWatchCache(); } catch { /* nur Cache */ }
  }
  if (logAudit) {
    await logAudit(db, {
      customerId: hold.customer_id || undefined, entityType: "rmm_holds", entityName: hold.summary.slice(0, 120),
      action: "hold-release", agentId: hold.agent_id || undefined, result: out.error ? "error" : "ok",
      detail: out.error
        ? `Bedenkzeit abgelaufen, Aktion nicht ausgeführt: ${out.error} — ${hold.summary}`
        : `Bedenkzeit abgelaufen, Aktion freigegeben (angefordert von ${hold.requested_by}): ${hold.summary}${out.note ? ` (${out.note})` : ""}`,
      actor: "system",
    });
  }
  return { id: hold.id, error: out.error || null };
}

// Takt (server.js, alle 30 s): fällige Anträge freigeben. Jeder Antrag wird atomar beansprucht
// (UPDATE … WHERE status = 'waiting'), zwei Prozesse geben also nie denselben frei.
async function releaseDue(db, { logAudit = state.logAudit, limit = 100 } = {}) {
  const { rows } = await db.query(
    `SELECT id FROM rmm_holds WHERE status = 'waiting' AND mode = 'delay' AND hold_until <= now()
      ORDER BY hold_until LIMIT $1`, [limit]);
  const out = [];
  for (const r of rows) {
    const res = await releaseOne(db, r.id, { logAudit });
    if (res) out.push(res);
  }
  return out;
}

// Liste für die Oberfläche. status: 'waiting' (Vorgabe) oder 'all' (letzte 50).
// scope (Pflicht): Kundenkreis des Lesers (req.scope oder SYSTEM). Anträge ohne Kunden (z. B. ein
// Check für alle Kunden) bleiben lesbar (sqlOrGlobal); abbrechen dürfen sie nur Unbeschränkte (Riegel).
async function listHolds(db, { customerId = null, status = "waiting", limit = 100, scope } = {}) {
  if (!scope || typeof scope.sqlOrGlobal !== "function") throw new TypeError("listHolds: Kundenkreis fehlt (scope)");
  const { rows } = await db.query(
    `SELECT h.id, h.customer_id, h.kind, h.risk_class, h.summary, h.requested_by, h.requested_at, h.hold_until,
            h.status, h.cancelled_by, h.cancelled_at, h.cancel_reason, h.released_at, h.release_note,
            h.notified_at, h.notify_error, h.command_id, h.job_run_id, h.job_id, h.agent_id,
            c.name AS customer_name, a.hostname, a.general_device_id, cmd.type AS command_type
       FROM rmm_holds h
       LEFT JOIN customers c ON c.id = h.customer_id
       LEFT JOIN rmm_agents a ON a.id = h.agent_id
       LEFT JOIN rmm_commands cmd ON cmd.id = h.command_id
      WHERE ($1::int IS NULL OR h.customer_id = $1)
        AND ($2 = 'all' OR h.status = 'waiting') AND ${scope.sqlOrGlobal("h.customer_id")}
      ORDER BY CASE WHEN h.status = 'waiting' THEN 0 ELSE 1 END, h.hold_until ${status === "all" ? "DESC" : "ASC"}
      LIMIT $3`, [customerId, status === "all" ? "all" : "waiting", Math.min(200, Math.max(1, limit))]);
  return rows.map((r) => ({ ...r, risk_label: RISK_LABELS[r.risk_class] || r.risk_class }));
}

module.exports = {
  DEFAULT_MINUTES, MIN_MINUTES, MAX_MINUTES, MASS_LIMIT, AD_HOC_TYPES, SERVER_POWER_TYPES, RISK_LABELS, HUMAN_SOURCES,
  configure, holdMinutes, classifyCommand, classifyBatch, cancelPermission,
  enabledCustomers, isEnabled, knownScriptCustomers, decideCommand, decideBatch,
  createHold, announce, notifyAdmins, cancelHold, releaseOne, releaseDue, listHolds, heldResponse, berlinTime, registerAction,
};
