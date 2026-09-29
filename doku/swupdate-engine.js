"use strict";
// Software-Updates (Drittanbieter, WinGet) als Richtlinie — Datenbankseite (Welle 1, 2026-09-30).
//
//   ingestScan()     Ergebnis von SOFTWARE_UPGRADES (Tagestakt software-inventory.js oder von Hand)
//                    → rmm_swupdate_state
//   ingestResult()   Ergebnis eines WINGET_UPGRADE (Richtlinie ODER von Hand am Gerät) → Stand,
//                    Verlauf, Neustart-Rückfrage, Alarm nach n Fehlschlägen
//   releaseStuck()   'installing' ohne offenen Befehl zurücksetzen (Befehl abgelaufen/abgebrochen)
//   tick()           alle fünf Minuten: im Wartungsfenster freigegebene Pakete einreihen
//
// Kein neuer Agent nötig: Abfrage (SOFTWARE_UPGRADES) und Aktualisierung (WINGET_UPGRADE) kann der
// Agent seit 2.5. Die Richtlinie wertet nur der Server aus. Sicherheitsnetz wie bei Windows Update:
//   - Notbremse: WINGET_UPGRADE hängt am Feature Flag patch_rollout (command-state.js) — ein AUS
//     auf irgendeiner Ebene verhindert jeden neuen Befehl; wartende bricht lib/patch-brake.js ab.
//   - Notaus „Skripte und Automatik" und Vorfall-Modus: source 'patch' ist Automatik
//     (lib/command-guard.js AUTOMATION_SOURCES) — command-queue.enqueue lehnt dann ab.
//   - Richtlinie softwareEnabled muss die Installation erlauben (capability des Befehls).
//   - Ringe + Beobachtungszeit (swupdates.readiness), höchstens MAX_ATTEMPTS je Version.
//   - Paket-ID nur in Whitelist-Form (lib/winget.js); nur Quelle winget.
const swupdates = require("./swupdates");
const winget = require("./lib/winget");
const policyStore = require("./policy-store");
const policies = require("./policies");
const commandQueue = require("./command-queue");
const commandState = require("./command-state");

const LOCK = 7748;
const SETTLE_MINUTES = 2;
const ALERT_KIND = "swupdate";
const CREATED_BY = "Software-Updates (Wartungsfenster)";

// --- Eingang: verfügbare Aktualisierungen --------------------------------------------------------

async function ingestScan(db, agent, data) {
  const rows = winget.normalizeUpgrades(data);
  for (const r of rows) {
    await db.query(
      `INSERT INTO rmm_swupdate_state (agent_id, package_id, name, source, installed_version, available, truncated, pinned)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (agent_id, package_id) DO UPDATE SET
         name = EXCLUDED.name, source = EXCLUDED.source, installed_version = EXCLUDED.installed_version,
         truncated = EXCLUDED.truncated, pinned = EXCLUDED.pinned, last_seen_at = now(),
         -- Neue verfügbare Version: Ringe zählen neu, Versuche auch.
         available_since = CASE WHEN rmm_swupdate_state.available <> EXCLUDED.available THEN now() ELSE rmm_swupdate_state.available_since END,
         attempts = CASE WHEN rmm_swupdate_state.available <> EXCLUDED.available THEN 0 ELSE rmm_swupdate_state.attempts END,
         available = EXCLUDED.available,
         -- Wieder gemeldet, obwohl aktualisiert (neue Version oder das Update griff nicht): wieder offen.
         status = CASE WHEN rmm_swupdate_state.status = 'installing' THEN 'installing'
                       WHEN rmm_swupdate_state.status IN ('installed', 'reboot_required') THEN 'detected'
                       WHEN rmm_swupdate_state.status = 'failed' AND rmm_swupdate_state.available <> EXCLUDED.available THEN 'detected'
                       ELSE rmm_swupdate_state.status END`,
      [agent.id, r.package_id, r.name, r.source, r.installed_version, r.available, r.truncated, r.pinned]);
  }
  // Nicht mehr gemeldet = aktuell (oder entfernt). 'installing' klärt das Ergebnis des Befehls.
  const gone = await db.query(
    `UPDATE rmm_swupdate_state SET status = 'installed', installed_at = COALESCE(installed_at, now()), fail_streak = 0,
            installed_version = CASE WHEN available <> '' THEN available ELSE installed_version END,
            last_result = CASE WHEN status = 'failed' OR last_result = '' THEN 'nicht mehr gemeldet (aktuell oder entfernt)' ELSE last_result END
      WHERE agent_id = $1 AND status IN ('detected', 'failed') AND NOT (lower(package_id) = ANY($2::text[]))
      RETURNING package_id, name`,
    [agent.id, rows.map((r) => r.package_id.toLowerCase())]);
  for (const g of gone.rows) await resolveAlert(db, agent, g);
  return rows.length;
}

// --- Eingang: Ergebnis einer Aktualisierung ---------------------------------------------------

function alertTitle(row) {
  return `Software-Update fehlgeschlagen: ${row.name || row.package_id}`.slice(0, 200);
}

async function resolveAlert(db, agent, row) {
  if (!agent.general_device_id) return;
  await db.query(
    `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto'
      WHERE kind = $1 AND general_device_id = $2 AND title = $3 AND status IN ('open', 'acknowledged', 'suppressed')`,
    [ALERT_KIND, agent.general_device_id, alertTitle(row)]);
}

// Nach n Fehlschlägen in Folge (Richtlinie swUpdateAlertAfter) ein Alarm je Gerät und Paket —
// bestehende Alarmmechanik: Arbeitsliste, Benachrichtigungen, „Ticket anlegen". Schließt sich,
// sobald das Paket aktualisiert ist oder nicht mehr gemeldet wird.
async function raiseAlert(db, agent, row, reason, { logAudit = null } = {}) {
  if (!agent.general_device_id) return null;
  const title = alertTitle(row);
  const detail = `${row.fail_streak}× in Folge fehlgeschlagen: ${reason}. Paket ${row.package_id}, ${row.installed_version || "?"} → ${row.available || "?"}. Die Richtlinie versucht es im nächsten Wartungsfenster erneut (höchstens ${swupdates.MAX_ATTEMPTS}× je Version).`.slice(0, 2000);
  const open = (await db.query(
    `SELECT id FROM rmm_alerts WHERE kind = $1 AND general_device_id = $2 AND title = $3 AND status IN ('open', 'acknowledged', 'suppressed')`,
    [ALERT_KIND, agent.general_device_id, title])).rows[0];
  if (open) {
    await db.query(`UPDATE rmm_alerts SET detail = $2 WHERE id = $1`, [open.id, detail]);
    return open.id;
  }
  const device = (await db.query(`SELECT name FROM general_devices WHERE id = $1`, [agent.general_device_id])).rows[0];
  const id = (await db.query(
    `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind)
     VALUES ($1, $2, $3, NULL, $4, $5, 'warning', $6) RETURNING id`,
    [agent.customer_id, agent.general_device_id, (device && device.name) || agent.hostname, title, detail, ALERT_KIND])).rows[0].id;
  if (logAudit) {
    await logAudit(db, { customerId: agent.customer_id, entityType: "rmm_alerts", entityName: (device && device.name) || agent.hostname, action: "alert-opened",
      agentId: agent.id, deviceId: agent.general_device_id, detail: `${title} (${row.fail_streak}× in Folge)`, actor: "system" }).catch(() => {});
  }
  return id;
}

// cmd: die rmm_commands-Zeile mit dem neuen Status ({ ...cur, status: next, output, exit_code }).
async function ingestResult(db, agent, cmd, { logAudit = null } = {}) {
  const packageId = String((cmd.params && cmd.params.packageId) || "");
  if (!winget.validPackageId(packageId)) return null; // „--all" klärt der nächste Suchlauf
  const res = winget.classifyResult(cmd);
  const row = (await db.query(
    `SELECT * FROM rmm_swupdate_state WHERE agent_id = $1 AND lower(package_id) = lower($2)`, [agent.id, packageId])).rows[0];
  const eff = await policyStore.effectiveForAgent(db, agent);
  const v = eff.values;
  let updated = row;
  if (row) {
    if (res.outcome === "success" || res.outcome === "reboot") {
      updated = (await db.query(
        `UPDATE rmm_swupdate_state SET status = $3, installed_at = now(), fail_streak = 0, last_result = $4, last_attempt_at = now(),
                installed_version = CASE WHEN available <> '' THEN available ELSE installed_version END
          WHERE agent_id = $1 AND package_id = $2 RETURNING *`,
        [agent.id, row.package_id, res.outcome === "reboot" ? "reboot_required" : "installed", res.reason])).rows[0];
      await resolveAlert(db, agent, row);
    } else if (res.outcome === "not_applicable") {
      // WinGet bietet das Update an, kann es aber nicht einspielen (anderer Installer, Store-Kopie …):
      // für diese Version nicht noch einmal versuchen — kein Alarm, der Grund steht dabei.
      updated = (await db.query(
        `UPDATE rmm_swupdate_state SET status = 'failed', attempts = GREATEST(attempts, $3), last_result = $4, last_attempt_at = now()
          WHERE agent_id = $1 AND package_id = $2 RETURNING *`,
        [agent.id, row.package_id, swupdates.MAX_ATTEMPTS, `${res.reason} — WinGet kann diese Version nicht einspielen`])).rows[0];
    } else if (res.outcome === "cancelled") {
      // Nie zugestellt oder abgebrochen: der Versuch zählt nicht, nächstes Fenster.
      updated = (await db.query(
        `UPDATE rmm_swupdate_state SET status = 'detected', attempts = GREATEST(attempts - 1, 0), last_result = $3
          WHERE agent_id = $1 AND package_id = $2 AND status = 'installing' RETURNING *`,
        [agent.id, row.package_id, `${res.reason} — neuer Versuch im nächsten Fenster`])).rows[0] || row;
    } else {
      updated = (await db.query(
        `UPDATE rmm_swupdate_state SET status = 'failed', fail_streak = fail_streak + 1, last_result = $3, last_attempt_at = now()
          WHERE agent_id = $1 AND package_id = $2 RETURNING *`,
        [agent.id, row.package_id, res.reason])).rows[0];
      if (updated && updated.fail_streak >= (Number(v.swUpdateAlertAfter) || 3)) await raiseAlert(db, agent, updated, res.reason, { logAudit });
    }
  }
  await db.query(
    `INSERT INTO rmm_swupdate_log (customer_id, agent_id, hostname, package_id, name, from_version, to_version, outcome, reason, exit_code, command_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [agent.customer_id, agent.id, agent.hostname || "", row ? row.package_id : packageId, row ? row.name : packageId,
     row ? row.installed_version : "", row ? row.available : "", res.outcome, res.reason,
     Number.isFinite(Number(cmd.exit_code)) && cmd.exit_code !== null ? Number(cmd.exit_code) | 0 : null, cmd.id || null, String(cmd.created_by || "").slice(0, 200)]);
  // Neustart nie erzwingen: je nach Richtlinie den Benutzer fragen (Neustart-Rückfrage ohne Frist).
  if (res.outcome === "reboot" && v.swUpdateReboot === "notify") {
    await require("./reboot-requests").create(db, agent, {
      reason: "Software-Updates wurden installiert", requestedBy: "Software-Updates", deadlineHours: null, deferMinutes: 120, logAudit,
    }).catch((err) => console.error("Neustart-Anfrage (Software-Updates):", err.message));
  }
  return { ...res, row: updated || null };
}

// --- Hängende Installationen -------------------------------------------------------------------
//
// Ein abgelaufener oder abgebrochener Befehl liefert kein Ergebnis (expireStaleCommands,
// Notbremse, Abbrechen) — ohne diesen Lauf bliebe die Zeile für immer 'installing'.
async function releaseStuck(db) {
  const { rows } = await db.query(
    `SELECT s.agent_id, s.package_id, c.id AS command_id, c.status AS cmd_status, c.output, c.exit_code, c.params, c.created_by,
            c.delivered_at IS NOT NULL AS delivered
       FROM rmm_swupdate_state s
       LEFT JOIN rmm_commands c ON c.id = s.last_command_id
      WHERE s.status = 'installing'
        AND NOT EXISTS (SELECT 1 FROM rmm_commands o WHERE o.agent_id = s.agent_id AND o.type = 'WINGET_UPGRADE'
                          AND o.status IN ('queued', 'delivered', 'running', 'held') AND lower(o.params->>'packageId') = lower(s.package_id))
        AND (c.finished_at IS NULL OR c.finished_at < now() - ($1 || ' minutes')::interval)`,
    [String(SETTLE_MINUTES)]);
  let released = 0;
  for (const r of rows) {
    const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [r.agent_id])).rows[0];
    if (!agent) continue;
    if (r.cmd_status === "expired" || r.cmd_status === "cancelled") {
      const out = await ingestResult(db, agent, { id: r.command_id, status: r.cmd_status, output: r.output || "", exit_code: r.exit_code, params: r.params, created_by: r.created_by });
      // Zugestellt und dann abgelaufen: das Gerät hat es versucht — zählt als Fehlschlag.
      if (out && r.delivered && r.cmd_status === "expired") {
        await db.query(`UPDATE rmm_swupdate_state SET status = 'failed', last_result = 'ohne Ergebnis abgebrochen (Zeit überschritten)' WHERE agent_id = $1 AND package_id = $2`, [r.agent_id, r.package_id]);
      }
    } else {
      await db.query(
        `UPDATE rmm_swupdate_state SET status = 'detected', last_result = $3 WHERE agent_id = $1 AND package_id = $2 AND status = 'installing'`,
        [r.agent_id, r.package_id, r.command_id ? "Ergebnis nicht angekommen — der nächste Suchlauf klärt den Stand" : "ohne zugehörigen Befehl — neuer Versuch im nächsten Fenster"]);
    }
    released++;
  }
  return released;
}

// --- Takt ----------------------------------------------------------------------------------------

async function loadApprovals(db, packageIds) {
  if (!packageIds.length) return new Map();
  const { rows } = await db.query(`SELECT * FROM rmm_swupdate_approvals WHERE lower(package_id) = ANY($1::text[])`, [packageIds.map((p) => p.toLowerCase())]);
  const map = new Map();
  for (const a of rows) {
    const k = a.package_id.toLowerCase();
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(a);
  }
  return map;
}

// Geräte-Karte für die Beobachtungszeit (wie patch-engine ringAgents): Ring aus der Richtlinie,
// verstaubt, und ob das Gerät das Paket installieren KANN.
function ringAgents(agents, effOf, approvals, now) {
  const staleBefore = now.getTime() - 7 * 86400000;
  const map = new Map();
  for (const agent of agents) {
    const v = effOf.get(agent.id);
    if (!v) continue;
    const contact = Math.max(new Date(agent.last_seen_at || 0).getTime(), new Date(agent.last_heartbeat_at || 0).getTime());
    map.set(agent.id, {
      customer_id: agent.customer_id, ring: swupdates.ringOf(v), stale: contact < staleBefore,
      canInstall: (row) => policies.allows(v, "softwareEnabled") && !(row.status === "failed" && Number(row.attempts) >= swupdates.MAX_ATTEMPTS)
        && swupdates.decide(row, approvals.get(String(row.package_id).toLowerCase()), v, agent.customer_id, now).decision === "approved",
    });
  }
  return map;
}

async function tick(pool, { logAudit = null, now = new Date() } = {}) {
  const client = await pool.connect();
  let installs = 0, released = 0;
  try {
    if (!(await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK])).rows[0].ok) return null;
    try {
      released = await releaseStuck(client).catch((err) => { console.error("Software-Updates, hängende Installationen:", err.message); return 0; });
      const minVersion = commandState.commandDef("WINGET_UPGRADE").minAgent;
      const all = (await client.query(
        `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
          WHERE a.status = 'active' AND a.service_mode
            AND EXISTS (SELECT 1 FROM rmm_swupdate_state s WHERE s.agent_id = a.id AND s.status IN ('detected', 'failed'))`)).rows
        .filter((a) => commandState.compareVersions(a.agent_version || "0.0.0", minVersion) >= 0);
      // Demo-Kunden (seed-demo.js) bekommen keine Befehle — ihre Agenten gibt es nicht.
      const demo = await require("./lib/demo-customers").among(client, all.map((a) => a.customer_id));
      const agents = all.filter((a) => !demo.has(a.customer_id));
      const effOf = new Map();
      for (const a of agents) effOf.set(a.id, (await policyStore.effectiveForAgent(client, a)).values);
      const open = new Set((await client.query(
        `SELECT DISTINCT agent_id FROM rmm_commands WHERE type = 'WINGET_UPGRADE' AND source = 'patch' AND status IN ('queued', 'delivered', 'running', 'held')`)).rows.map((r) => r.agent_id));

      const candidates = [];
      for (const agent of agents) {
        const v = effOf.get(agent.id);
        if (!v || v.swUpdateMode === "off" || !policies.allows(v, "softwareEnabled") || open.has(agent.id)) continue;
        const win = swupdates.currentWindow(v, now);
        if (!win) continue;
        if (agent.last_swupdate_install_at && new Date(agent.last_swupdate_install_at) >= win.start) continue;
        const rows = (await client.query(
          `SELECT * FROM rmm_swupdate_state WHERE agent_id = $1 AND (status = 'detected' OR (status = 'failed' AND attempts < $2)) ORDER BY name`,
          [agent.id, swupdates.MAX_ATTEMPTS])).rows;
        if (rows.length) candidates.push({ agent, v, win, rows });
      }
      if (!candidates.length) return { installs, released };

      const pkgs = [...new Set(candidates.flatMap((c) => c.rows.map((r) => r.package_id)))];
      const approvals = await loadApprovals(client, pkgs);
      // Beobachtungszeit je Kunde, Paket und Version: alle Zeilen dieser Pakete bei den Kunden.
      const customerIds = [...new Set(candidates.map((c) => c.agent.customer_id))];
      const peers = (await client.query(`SELECT * FROM rmm_agents WHERE status = 'active' AND customer_id = ANY($1::int[])`, [customerIds])).rows;
      for (const p of peers) if (!effOf.has(p.id)) effOf.set(p.id, (await policyStore.effectiveForAgent(client, p)).values);
      const stateRows = (await client.query(
        `SELECT s.* FROM rmm_swupdate_state s JOIN rmm_agents a ON a.id = s.agent_id
          WHERE a.customer_id = ANY($1::int[]) AND lower(s.package_id) = ANY($2::text[])`,
        [customerIds, pkgs.map((p) => p.toLowerCase())])).rows;
      const info = swupdates.ringInfo(stateRows, ringAgents(peers, effOf, approvals, now));

      for (const { agent, v, win, rows } of candidates) {
        const ready = [];
        for (const row of rows) {
          const d = swupdates.decide(row, approvals.get(row.package_id.toLowerCase()), v, agent.customer_id, now);
          const r = swupdates.readiness(row, d, v, info.get(`${agent.customer_id}|${swupdates.soakKey(row)}`), now);
          if (r.ok) ready.push({ row, note: r.reason });
        }
        let started = 0;
        for (const { row, note } of ready.slice(0, swupdates.MAX_PER_WINDOW)) {
          const out = await commandQueue.enqueue(client, {
            agent, type: "WINGET_UPGRADE", params: { packageId: row.package_id },
            createdBy: CREATED_BY, source: "patch", expiresAt: win.end, logAudit,
            auditDetail: `WINGET_UPGRADE ${row.package_id} ${row.installed_version || "?"} → ${row.available} im Wartungsfenster${note ? ` (${note})` : ""}`,
          });
          if (out.error) {
            // Notbremse, Notaus, Vorfall, Richtlinie: der Grund steht an der Zeile, kein Versuch zählt.
            await client.query(`UPDATE rmm_swupdate_state SET last_result = $3 WHERE agent_id = $1 AND package_id = $2`,
              [agent.id, row.package_id, `nicht gestartet: ${out.error}`.slice(0, 500)]);
            break;
          }
          started++;
          await client.query(
            `UPDATE rmm_swupdate_state SET status = 'installing', attempts = attempts + 1, last_attempt_at = now(), last_command_id = $3, last_result = 'eingereiht'
              WHERE agent_id = $1 AND package_id = $2`, [agent.id, row.package_id, out.id]);
        }
        if (started) {
          installs += started;
          await client.query(`UPDATE rmm_agents SET last_swupdate_install_at = now() WHERE id = $1`, [agent.id]);
        }
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK]).catch(() => {});
    }
    return { installs, released };
  } finally {
    client.release();
  }
}

module.exports = { ingestScan, ingestResult, releaseStuck, tick, ringAgents, raiseAlert, resolveAlert, alertTitle, ALERT_KIND, CREATED_BY, LOCK };
