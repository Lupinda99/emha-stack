"use strict";
// Virenschutz-Überwachung (Welle 4, 2026-09-30) — Datenbankseite. Vorbild: backup-engine.js.
//
//   tick()          alle fünf Minuten: fälligen Geräten das Bibliotheksskript av-monitor als
//                   RUN_SCRIPT einreihen (Richtlinie avMonitor/avIntervalMinutes) und die
//                   Zustandsalarme nachziehen (Signaturen veralten mit der Zeit, ohne Ergebnis)
//   ingestIfOwn()   Ergebnis eines RUN_SCRIPT (agent-api.js): nur wenn es der zuletzt von hier
//                   eingereihte Befehl dieses Agenten ist → Produkte, Bedrohungen, Alarme
//   pollAgents()    „Jetzt abfragen" (av-routes.js)
//   evaluateAgent() Urteil + Zustandsalarm eines Agenten (rmm_alerts kind 'av', stabile Ticket-ID
//                   av:agent:<id>); Bedrohungen: ein Alarm je Gerät (av:threats:<id>), neue
//                   Erkennungen landen im offenen Alarm statt in einem zweiten
//
// Kein neuer Agent: RUN_SCRIPT mit einer übernommenen Bibliotheksfassung (lib/library-adopt.js),
// source 'check' wie die Prüfskripte: Notaus „Skripte und Automatik", Vorfall-Modus und die
// Richtlinie scriptsEnabled greifen (command-queue.enqueue lehnt dann ab, der Grund steht am Gerät).
// Ein offener Befehl je Gerät, höchstens 200 neue Abfragen je Takt, Demo-Kunden bekommen weder
// Befehle noch Alarme (nur refreshDemo).
const av = require("./av");
const parse = require("../lib/av-parse");
const policyStore = require("./policy-store");
const commandQueue = require("./command-queue");
const demoCustomers = require("../lib/demo-customers");
const { withXactLock } = require("../lib/engine-lock");

const LOCK = 7773;
const LIBRARY_ID = "av-monitor";
const SCAN_LIBRARY_ID = "defender-quick-scan";
const ALERT_KIND = "av";
const CREATED_BY = "Virenschutz (Überwachung)";
const ONLINE_MS = 15 * 60000;
const MAX_POLLS_PER_TICK = 200;
const OPEN_STATUSES = ["queued", "delivered", "running", "held"];

const agentExternalId = (agentId) => `av:agent:${agentId}`;
const threatExternalId = (agentId) => `av:threats:${agentId}`;

async function ensureAgentRow(db, agentId) {
  await db.query(`INSERT INTO rmm_av_agents (agent_id) VALUES ($1) ON CONFLICT (agent_id) DO NOTHING`, [agentId]);
  return (await db.query(`SELECT * FROM rmm_av_agents WHERE agent_id = $1`, [agentId])).rows[0];
}

// --- Alarme --------------------------------------------------------------------------------------

async function upsertAlert(db, agent, externalId, { title, detail, severity }) {
  if (!agent.general_device_id) return null;
  const findOpen = async () => (await db.query(
    `SELECT id FROM rmm_alerts WHERE kind = $1 AND ticket_external_id = $2 AND status IN ('open', 'acknowledged', 'suppressed') ORDER BY id DESC LIMIT 1`,
    [ALERT_KIND, externalId])).rows[0];
  const update = async (id) => {
    await db.query(`UPDATE rmm_alerts SET title = $2, detail = $3, severity = $4 WHERE id = $1`, [id, title, detail, severity]);
    return { id, fresh: false };
  };
  const open = await findOpen();
  if (open) return update(open.id);
  const device = (await db.query(`SELECT name, location_id FROM general_devices WHERE id = $1`, [agent.general_device_id])).rows[0];
  // ON CONFLICT: der Eindeutigkeitsindex aus Migration 055 (ein offener Alarm je kind + Ticket-ID)
  // ist die letzte Sicherung, falls doch zwei Wege gleichzeitig anlegen — dann gilt der vorhandene.
  const inserted = (await db.query(
    `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind, location_id, ticket_external_id)
     VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
    [agent.customer_id, agent.general_device_id, (device && device.name) || agent.hostname, title, detail, severity, ALERT_KIND,
     (device && device.location_id) || null, externalId])).rows[0];
  if (inserted) return { id: inserted.id, fresh: true };
  const winner = await findOpen();
  return winner ? update(winner.id) : null;
}

async function resolveAlerts(db, externalId, why) {
  const { rows } = await db.query(
    `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto', detail = detail || $3
      WHERE kind = $1 AND ticket_external_id = $2 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
    [ALERT_KIND, externalId, ` — geschlossen: ${why}`]);
  return rows.map((r) => r.id);
}

// Urteil, Zustandsalarm und Bedrohungsalarm eines Agenten. events sammelt Meldungen an tickets
// (flush danach, außerhalb von Sperren). values: Richtlinie des Agenten (sonst geladen).
async function evaluateAgent(db, agent, { values = null, now = new Date(), events = [], logAudit = null } = {}) {
  const v = values || (await policyStore.effectiveForAgent(db, agent)).values;
  const s = av.settingsFrom(v);
  const row = (await db.query(`SELECT * FROM rmm_av_agents WHERE agent_id = $1`, [agent.id])).rows[0];
  if (!row) return { opened: 0, resolved: 0 };
  let opened = 0, resolved = 0;
  const verdict = av.evaluate(row, { values: v, now });
  const d = av.alarmDecision(row, verdict);
  const audit = async (detail) => {
    if (!logAudit) return;
    await logAudit(db, { customerId: agent.customer_id, entityType: "rmm_alerts", entityName: agent.hostname, action: "alert-opened",
      agentId: agent.id, deviceId: agent.general_device_id || undefined, detail, actor: "system" }).catch(() => {});
  };
  if (d.action === "open") {
    const out = await upsertAlert(db, agent, agentExternalId(agent.id), {
      title: av.alertTitle(d.state), detail: av.alertDetail(verdict, { hostname: agent.hostname }), severity: d.severity });
    await db.query(`UPDATE rmm_av_agents SET alert_state = $2 WHERE agent_id = $1`, [agent.id, d.state]);
    if (out) {
      opened++;
      events.push({ alertId: out.id, state: "firing", mode: s.ticket ? "inherit" : "never" });
      await audit(`${av.alertTitle(d.state)}: ${verdict.reason}`);
    }
  } else if (d.action === "resolve") {
    const why = verdict.status === "off" ? verdict.reason : `${verdict.label} — ${verdict.reason}`;
    const ids = await resolveAlerts(db, agentExternalId(agent.id), why);
    await db.query(`UPDATE rmm_av_agents SET alert_state = '' WHERE agent_id = $1`, [agent.id]);
    for (const id of ids) { resolved++; events.push({ alertId: id, state: "resolved" }); }
  }

  // Bedrohungen: nur mit eingeschalteter Überwachung und nur für neue, alarmwürdige Erkennungen.
  if (s.mode !== "off") {
    const threats = (await db.query(
      `SELECT * FROM rmm_av_threats WHERE agent_id = $1 AND NOT alerted AND detected_at > now() - interval '30 days' ORDER BY detected_at DESC`, [agent.id])).rows;
    const fresh = av.threatsToAlert(threats, { now });
    // Meldet schon ein Ereignis-Check der Vorlage „Sicherheit" den Fund (offener Alarm am Gerät),
    // bekommt dessen Alarm die Einzelheiten — kein zweiter Alarm, kein zweites Ticket.
    const eventAlert = fresh.length && agent.general_device_id ? (await db.query(
      `SELECT al.id FROM rmm_alerts al JOIN rmm_checks c ON c.id = al.check_id
        WHERE al.general_device_id = $1 AND al.status IN ('open', 'acknowledged', 'suppressed')
          AND c.type = 'eventlog_match' AND c.template_key = ANY($2::text[])
        ORDER BY al.id DESC LIMIT 1`, [agent.general_device_id, [...av.DEFENDER_DETECTION_TEMPLATES]])).rows[0] : null;
    if (eventAlert) {
      await db.query(`UPDATE rmm_alerts SET detail = left(detail || $2, 4000) WHERE id = $1`, [eventAlert.id, av.threatAppendText(fresh)]);
      await db.query(`UPDATE rmm_av_threats SET alerted = true WHERE id = ANY($1::int[])`, [fresh.map((x) => x.id)]);
    } else if (fresh.length) {
      const out = await upsertAlert(db, agent, threatExternalId(agent.id), {
        title: av.threatAlertTitle(fresh), detail: av.threatAlertDetail(fresh, { hostname: agent.hostname }), severity: "critical" });
      await db.query(`UPDATE rmm_av_threats SET alerted = true WHERE id = ANY($1::int[])`, [fresh.map((x) => x.id)]);
      if (out) {
        opened += out.fresh ? 1 : 0;
        events.push({ alertId: out.id, state: "firing", mode: s.ticket ? "inherit" : "never" });
        await audit(`${av.threatAlertTitle(fresh)}`);
      }
    }
    // Ereignis-Rückgrat: av.threat für neue alarmwürdige Funde — in beiden Zweigen oben.
    if (fresh.length) await require("../lib/doku-events").avThreat(db, agent, fresh);
  }
  return { opened, resolved, status: verdict.status };
}

async function flushTickets(db, events, logAudit) {
  if (!events.length) return 0;
  return require("../lib/alert-tickets").flush(db, events, { logAudit }).catch((err) => {
    console.error("Virenschutz-Alarm → Ticket:", err.message);
    return 0;
  });
}

// --- Ergebnis -------------------------------------------------------------------------------------

// Ausgewertetes Skriptergebnis speichern. Rein aus parse.parseOutput().
async function storeParsed(db, agent, parsed, { now = new Date() } = {}) {
  const products = av.mergeProducts(parsed);
  const def = parsed.defender || {};
  const scans = [[def.quickScanAt, "Schnellscan"], [def.fullScanAt, "Vollständiger Scan"]].filter(([t]) => t).sort((a, b) => b[0] - a[0]);
  const sigAt = def.sigUpdatedAt || (Number.isFinite(def.sigAgeDays) && def.sigAgeDays !== null ? new Date(now.getTime() - def.sigAgeDays * 86400000) : null);
  const partial = [...(parsed.complete ? [] : ["Ergebnis unvollständig (Ausgabe gekürzt)"]), ...(parsed.partial || []),
    parsed.securityCenter.state === "error" ? `Sicherheitscenter: ${parsed.securityCenter.detail || "nicht lesbar"}` : ""].filter(Boolean);
  await db.query(
    `INSERT INTO rmm_av_agents (agent_id, last_result_at, last_error, os_server, sc_state, products, defender, firewall, sig_updated_at, last_scan_at, last_scan_type)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (agent_id) DO UPDATE SET last_result_at = EXCLUDED.last_result_at, last_error = EXCLUDED.last_error, os_server = EXCLUDED.os_server,
       sc_state = EXCLUDED.sc_state, products = EXCLUDED.products, defender = EXCLUDED.defender, firewall = EXCLUDED.firewall,
       sig_updated_at = EXCLUDED.sig_updated_at, last_scan_at = EXCLUDED.last_scan_at, last_scan_type = EXCLUDED.last_scan_type`,
    [agent.id, now, partial.join(" · ").slice(0, 500), parsed.os.server, parsed.securityCenter.state,
     JSON.stringify(products), JSON.stringify(def), JSON.stringify(parsed.firewall || {}), sigAt, scans[0] ? scans[0][0] : null, scans[0] ? scans[0][1] : ""]);
  for (const t of parsed.threats) {
    await db.query(
      `INSERT INTO rmm_av_threats (agent_id, detection_key, threat_id, name, severity, path, status, detected_at, remediated_at, first_seen_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       ON CONFLICT (agent_id, detection_key) DO UPDATE SET name = EXCLUDED.name, severity = EXCLUDED.severity, path = EXCLUDED.path,
         status = EXCLUDED.status, remediated_at = EXCLUDED.remediated_at, last_seen_at = EXCLUDED.last_seen_at`,
      [agent.id, t.key, t.threatId, t.name, t.severity, t.path, t.status, t.detectedAt, t.remediatedAt, now]);
  }
  return { products: products.length, threats: parsed.threats.length };
}

// evaluateAgent unter der Takt-Sperre (lib/engine-lock.js) — für alle Aufrufer außerhalb des Takts
// (Ergebnis eines Befehls, Änderung in der Oberfläche). Der Takt selbst hält die Sperre schon.
function evaluateLocked(pool, agent, opts = {}) {
  return withXactLock(pool, LOCK, (client) => evaluateAgent(client, agent, opts));
}

// Ergebnis eines RUN_SCRIPT (agent-api.js, nach dem Speichern). cmd: { id, status, output, exit_code }.
async function ingestIfOwn(db, agent, cmd, { logAudit = null, now = new Date() } = {}) {
  if (!cmd || !cmd.id || OPEN_STATUSES.includes(cmd.status)) return null;
  const own = (await db.query(`SELECT 1 FROM rmm_av_agents WHERE agent_id = $1 AND last_command_id = $2`, [agent.id, cmd.id])).rows[0];
  if (!own) return null;
  if (cmd.status === "expired" || cmd.status === "cancelled") {
    await db.query(`UPDATE rmm_av_agents SET last_error = $2 WHERE agent_id = $1`,
      [agent.id, cmd.status === "expired" ? "Abfrage nicht rechtzeitig ausgeführt (Gerät nicht erreichbar)" : "Abfrage abgebrochen"]);
    return { ok: false };
  }
  const parsed = parse.parseOutput(cmd.output || "", { now });
  if (!parsed.ok) {
    await db.query(`UPDATE rmm_av_agents SET last_error = $2 WHERE agent_id = $1`, [agent.id, String(parsed.error).slice(0, 500)]);
    return { ok: false, error: parsed.error };
  }
  const n = await storeParsed(db, agent, parsed, { now });
  const events = [];
  // Unter derselben Sperre wie der Takt (lib/engine-lock.js): sonst legen Takt und Ergebnis
  // gleichzeitig je einen Alarm an. Tickets erst danach, außerhalb der Sperre.
  const out = await evaluateLocked(db, agent, { now, events, logAudit });
  await flushTickets(db, events, logAudit);
  return { ok: true, ...n, ...out };
}

// --- Abfragen ------------------------------------------------------------------------------------

const libraryCache = new Map();
async function libraryVersion(pool, logAudit, id = LIBRARY_ID) {
  const { ensureLibraryVersion } = require("../lib/library-adopt");
  const hit = libraryCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.v;
  const v = await ensureLibraryVersion(pool, id, { actor: "system", logAudit });
  if (!v.error) libraryCache.set(id, { at: Date.now(), v });
  return v;
}

async function pollAgent(db, agent, version, { createdBy = CREATED_BY, intervalMinutes = 240, logAudit = null, auditDetail = "" } = {}) {
  const expiresAt = new Date(Date.now() + Math.max(30, Math.min(intervalMinutes, 240)) * 60000);
  const out = await commandQueue.enqueue(db, {
    agent, type: "RUN_SCRIPT", params: { versionId: version.versionId, sha256: version.sha256 }, scriptVersionId: version.versionId,
    createdBy, source: "check", expiresAt, logAudit, auditDetail: auditDetail || `Virenschutz abfragen (${LIBRARY_ID} v${version.version})`,
  });
  const next = new Date(Date.now() + intervalMinutes * 60000);
  if (out.error) {
    await db.query(
      `INSERT INTO rmm_av_agents (agent_id, next_due_at, last_error) VALUES ($1, $2, $3)
       ON CONFLICT (agent_id) DO UPDATE SET next_due_at = EXCLUDED.next_due_at, last_error = EXCLUDED.last_error`,
      [agent.id, next, `Abfrage nicht gestartet: ${out.error}`.slice(0, 500)]);
    return { error: out.error };
  }
  await db.query(
    `INSERT INTO rmm_av_agents (agent_id, last_command_id, last_requested_at, next_due_at) VALUES ($1, $2, now(), $3)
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
    const out = await pollAgent(pool, agent, version, { createdBy, intervalMinutes: av.settingsFrom(eff.values).intervalMinutes, logAudit,
      auditDetail: `Virenschutz jetzt abfragen (${LIBRARY_ID})` });
    if (out.error) refused.push({ hostname: agent.hostname, reason: out.error });
    else queued++;
  }
  return { queued, running, offline, refused };
}

// „Schnellscan starten" (Defender): das Bibliotheksskript defender-quick-scan mit Apply — ein
// gewöhnlicher Skriptlauf von Hand (source 'manual'): die Bedenkzeit (lib/rmm-hold.js) und die
// Richtlinie greifen in command-queue.enqueue wie bei jeder anderen Aktion. Die nächste Abfrage
// rückt auf 30 Minuten danach, damit „letzter Scan" bald den neuen Stand zeigt.
async function quickScan(pool, agent, { createdBy, logAudit = null } = {}) {
  const version = await libraryVersion(pool, logAudit, SCAN_LIBRARY_ID);
  if (version.error) return { error: version.error };
  // Wie scripts-routes.js: Parameter gegen die Deklaration der Fassung prüfen und typisieren.
  const a = require("./scripts").validateArgs(version.parameters || [], { Apply: true });
  if (a.error) return { error: a.error };
  const out = await commandQueue.enqueue(pool, {
    agent, type: "RUN_SCRIPT", params: { versionId: version.versionId, sha256: version.sha256, args: a.values },
    scriptVersionId: version.versionId, createdBy, source: "manual", logAudit,
    auditDetail: `Defender-Schnellscan (${SCAN_LIBRARY_ID} v${version.version}, Virenschutz)`,
  });
  if (out.error) return out;
  await pool.query(
    `INSERT INTO rmm_av_agents (agent_id, next_due_at) VALUES ($1, now() + interval '30 minutes')
     ON CONFLICT (agent_id) DO UPDATE SET next_due_at = LEAST(COALESCE(rmm_av_agents.next_due_at, 'infinity'), EXCLUDED.next_due_at)`, [agent.id]);
  return out;
}

// --- Doppelt überwacht -------------------------------------------------------------------------------
// Geräte mit eingeschalteter Überwachung und einem Ergebnis aus den letzten zwei Tagen. Dort
// schweigt die Check-Art „Defender deaktiviert" (rmm-monitor.js, av.supersedes).
const COVERED_SQL = `
  SELECT DISTINCT a.general_device_id FROM rmm_av_agents v
    JOIN rmm_agents a ON a.id = v.agent_id AND a.status = 'active' AND a.general_device_id IS NOT NULL
   WHERE v.monitoring AND v.last_result_at > now() - interval '2 days'`;
async function coveredDevices(db) {
  return new Set((await db.query(COVERED_SQL)).rows.map((r) => r.general_device_id));
}

// --- Demo fortschreiben --------------------------------------------------------------------------
//
// Demo-Kunden (seed-demo.js) haben erfundene Agenten, die sich nie melden. Ohne Nachschub würde
// „Geschützt" nach zwölf Stunden „Unbekannt" und die Signaturen nach drei Tagen „veraltet". Der Takt
// verschiebt deshalb NUR für Demo-Kunden alle Zeitpunkte um die seit dem letzten Stand vergangene
// Zeit (Signaturen, letzter Scan, Erkennungen) — das Szenario bleibt, wie es gesät wurde, auch die
// absichtlich veralteten Signaturen. Echte Kunden erreicht diese Funktion nie: der Aufrufer
// übergibt nur Kunden aus lib/demo-customers.js, und die Abfrage filtert noch einmal darauf.
async function refreshDemo(db, customerIds, { now = new Date() } = {}) {
  if (!customerIds.length) return 0;
  const demo = await demoCustomers.among(db, customerIds);
  const ids = customerIds.filter((c) => demo.has(c));
  if (!ids.length) return 0;
  const rows = (await db.query(
    `SELECT v.agent_id, v.last_result_at FROM rmm_av_agents v JOIN rmm_agents a ON a.id = v.agent_id
      WHERE a.customer_id = ANY($1::int[]) AND v.last_result_at IS NOT NULL AND v.last_result_at < $2`, [ids, now])).rows;
  for (const r of rows) {
    const shift = `${Math.round((now.getTime() - new Date(r.last_result_at).getTime()) / 1000)} seconds`;
    await db.query(
      `UPDATE rmm_av_agents SET last_result_at = $2, last_requested_at = $2,
              sig_updated_at = sig_updated_at + $3::interval, last_scan_at = last_scan_at + $3::interval
        WHERE agent_id = $1`, [r.agent_id, now, shift]);
    await db.query(
      `UPDATE rmm_av_threats SET detected_at = detected_at + $2::interval, remediated_at = remediated_at + $2::interval,
              first_seen_at = first_seen_at + $2::interval, last_seen_at = $3
        WHERE agent_id = $1`, [r.agent_id, shift, now]);
  }
  return rows.length;
}

// --- Takt ----------------------------------------------------------------------------------------

async function tick(pool, { logAudit = null, now = new Date() } = {}) {
  const client = await pool.connect();
  const events = [];
  let polls = 0, opened = 0, resolved = 0, demo = 0;
  try {
    if (!(await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK])).rows[0].ok) return null;
    try {
      const all = (await client.query(
        `SELECT a.*, v.next_due_at, v.last_command_id, v.monitoring, (v.agent_id IS NOT NULL) AS has_state
           FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
           LEFT JOIN rmm_av_agents v ON v.agent_id = a.id
          WHERE a.status = 'active'`)).rows;
      // Demo-Kunden (seed-demo.js) bekommen keine Befehle und keine Alarme — ihre Agenten gibt es nicht.
      const demoSet = await demoCustomers.among(client, all.map((a) => a.customer_id));
      const agents = all.filter((a) => !demoSet.has(a.customer_id));
      demo = await refreshDemo(client, [...new Set(all.filter((a) => demoSet.has(a.customer_id)).map((a) => a.customer_id))], { now })
        .catch((err) => { console.error("Virenschutz, Demo fortschreiben:", err.message); return 0; });
      let version = null;
      for (const agent of agents) {
        const dueByTime = !agent.next_due_at || new Date(agent.next_due_at) <= now;
        const online = isOnline(agent, now.getTime());
        if (!agent.has_state && !(dueByTime && online)) continue;
        const eff = await policyStore.effectiveForAgent(client, agent);
        const s = av.settingsFrom(eff.values);
        const on = s.mode !== "off";
        if (agent.has_state && agent.monitoring !== on) {
          await client.query(`UPDATE rmm_av_agents SET monitoring = $2 WHERE agent_id = $1`, [agent.id, on]);
        }
        if (!on && dueByTime) {
          // Überwachung aus: in einer Stunde wieder nachsehen (Richtlinie kann sich ändern).
          await client.query(
            `INSERT INTO rmm_av_agents (agent_id, next_due_at, monitoring) VALUES ($1, $2, false)
             ON CONFLICT (agent_id) DO UPDATE SET next_due_at = EXCLUDED.next_due_at`, [agent.id, new Date(now.getTime() + 3600000)]);
        }
        if (on && online && dueByTime && polls < MAX_POLLS_PER_TICK && !(await hasOpenCommand(client, agent.last_command_id))) {
          if (!version) {
            version = await libraryVersion(pool, logAudit);
            if (version.error) console.error("Virenschutz-Überwachung:", version.error);
          }
          if (!version.error) {
            const out = await pollAgent(client, agent, version, { intervalMinutes: s.intervalMinutes, logAudit });
            if (!out.error) polls++;
          }
        }
        if (agent.has_state) {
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
  return { polls, opened, resolved, demo };
}

module.exports = {
  tick, ingestIfOwn, storeParsed, refreshDemo, coveredDevices, evaluateLocked, evaluateAgent, pollAgents, pollAgent, quickScan, isOnline,
  agentExternalId, threatExternalId, ALERT_KIND, LIBRARY_ID, SCAN_LIBRARY_ID, CREATED_BY, LOCK,
  _resetLibraryCache: () => { libraryCache.clear(); },
};
