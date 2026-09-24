// Patchmanagement, Datenbankseite (Masterplan Kap. 90–94).
//
//   ingestScan()     Suchergebnis eines Agenten → rmm_device_patches
//   ingestInstall()  Installationsergebnis → Zustände je Update
//   tick()           alle fünf Minuten: fällige Suchen anstoßen, im Wartungsfenster installieren
//
// Die Pakete kommen weiter von Microsoft (Kap. 91). EMHA entscheidet, WAS und WANN — und was mit
// dem Neustart passiert (Kap. 94), das setzt der Agent nach der Richtlinie um.
const patches = require("./patches");
const policyStore = require("./policy-store");
const policies = require("./policies");
const commandState = require("./command-state");
const schedule = require("./job-schedule");
const commandQueue = require("./command-queue");

const LOCK_PATCH = 7744;
const SCAN_EVERY_HOURS = 24;
const MAX_ATTEMPTS = 3;
const TZ = "Europe/Berlin";

async function ingestScan(db, agent, data) {
  const scan = patches.normalizeScan(data);
  const seen = scan.updates.map((u) => u.update_id);
  for (const u of scan.updates) {
    await db.query(
      `INSERT INTO rmm_device_patches (agent_id, update_id, revision, title, kb, severity, categories, update_type, size_mb, reboot_behavior, released_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (agent_id, update_id) DO UPDATE SET
         revision = EXCLUDED.revision, title = EXCLUDED.title, kb = EXCLUDED.kb, severity = EXCLUDED.severity,
         categories = EXCLUDED.categories, update_type = EXCLUDED.update_type, size_mb = EXCLUDED.size_mb,
         reboot_behavior = EXCLUDED.reboot_behavior, released_at = EXCLUDED.released_at, last_seen_at = now(),
         -- Wieder aufgetaucht (Installation zurückgerollt, anderes Update ersetzt): wieder offen.
         status = CASE WHEN rmm_device_patches.status IN ('installed', 'reboot_required') THEN 'detected' ELSE rmm_device_patches.status END`,
      [agent.id, u.update_id, u.revision, u.title, u.kb, u.severity, u.categories, u.update_type, u.size_mb, u.reboot_behavior, u.released_at]);
  }
  // Nicht mehr gemeldet = installiert (oder durch ein neueres ersetzt). "installing" gehört dazu:
  // eine Installation, deren Ergebnis verloren ging, ist spätestens beim nächsten Scan geklärt.
  await db.query(
    `UPDATE rmm_device_patches SET status = 'installed', installed_at = COALESCE(installed_at, now())
      WHERE agent_id = $1 AND status IN ('detected', 'failed', 'installing') AND NOT (update_id = ANY($2::text[]))`,
    [agent.id, seen]);
  await db.query(
    `UPDATE rmm_agents SET last_patch_scan_at = now(), patch_pending_reboot = $2 WHERE id = $1`,
    [agent.id, scan.pendingReboot]);
  return scan.updates.length;
}

async function ingestInstall(db, agent, command, data) {
  const res = patches.normalizeInstall(data);
  const asked = Array.isArray(command.params && command.params.updateIds) ? command.params.updateIds.map((x) => String(x).toLowerCase()) : [];
  const reported = new Set();
  for (const i of res.items) {
    reported.add(i.update_id);
    await db.query(
      `UPDATE rmm_device_patches SET status = $3, installed_at = CASE WHEN $3 IN ('installed', 'reboot_required') THEN now() ELSE installed_at END,
              last_result = $4
        WHERE agent_id = $1 AND update_id = $2`,
      [agent.id, i.update_id, i.ok ? (res.rebootRequired ? "reboot_required" : "installed") : "failed",
       i.ok ? `ok (${i.resultCode})` : `Fehler ${i.resultCode}${i.hresult ? ` / 0x${(i.hresult >>> 0).toString(16).toUpperCase()}` : ""}`]);
  }
  // Angefragt, aber nicht im Ergebnis (Befehl scheiterte ganz, Update war schon weg): zurück auf
  // "detected" — der nächste Scan klärt es. Ein Fehlschlag zählt als Versuch.
  const missing = asked.filter((id) => !reported.has(id));
  if (missing.length) {
    await db.query(
      `UPDATE rmm_device_patches SET status = CASE WHEN $3 THEN 'detected' ELSE 'failed' END, last_result = $4
        WHERE agent_id = $1 AND update_id = ANY($2::text[]) AND status = 'installing'`,
      [agent.id, missing, command.status === "success", command.status === "success" ? "nicht mehr ausstehend" : String(command.output || "fehlgeschlagen").slice(0, 300)]);
  }
  await db.query(`UPDATE rmm_agents SET patch_pending_reboot = patch_pending_reboot OR $2 WHERE id = $1`, [agent.id, res.rebootRequired]);
  // Agent 2.6: "Benutzer benachrichtigen" und "nach Frist erzwingen" fragen den Benutzer (Neustart
  // jetzt/später) statt einer bloßen Meldung — reboot-requests.js übernimmt ab hier.
  const policy = command.params && command.params.reboot;
  if (res.rebootRequired && (policy === "notify" || policy === "force_after_deadline")) {
    await require("./reboot-requests").create(db, agent, {
      reason: "Windows-Updates wurden installiert", requestedBy: "Windows Update",
      deadlineHours: policy === "force_after_deadline" ? Number(command.params.deadlineHours) || 72 : null, deferMinutes: 120,
    }).catch((err) => console.error("Neustart-Anfrage:", err.message));
  }
}

// Wartungsfenster in der Zeitzone des Betreibers (Kap. 90). Liefert {start, end} des Fensters, in
// dem `now` liegt, oder null.
function currentWindow(values, now = new Date()) {
  const hours = Math.max(1, values.patchHours || 4);
  // Fensterbeginn heute und gestern prüfen (ein Fenster 22 Uhr + 4 h reicht in den nächsten Tag).
  const today = schedule.partsIn(now, TZ);
  for (let back = 0; back <= 1; back++) {
    const noon = new Date(Date.UTC(today.year, today.month - 1, today.day - back, 12));
    const start = schedule.zonedToUtc(noon.getUTCFullYear(), noon.getUTCMonth() + 1, noon.getUTCDate(), values.patchHour, 0, TZ);
    const end = new Date(start.getTime() + hours * 3600000);
    const day = schedule.partsIn(start, TZ).weekday;
    const dayOk = values.patchDay === "daily" || values.patchDay === day;
    if (dayOk && now >= start && now < end) return { start, end };
  }
  return null;
}

// Offene Befehle eines Typs je Agent (damit nicht zweimal gesucht oder installiert wird).
async function openCommandAgents(db, type) {
  const { rows } = await db.query(
    `SELECT DISTINCT agent_id FROM rmm_commands WHERE type = $1 AND status IN ('queued', 'delivered', 'running')`, [type]);
  return new Set(rows.map((r) => r.agent_id));
}

async function tick(pool, { logAudit = null, now = new Date() } = {}) {
  const client = await pool.connect();
  let scans = 0, installs = 0;
  try {
    const lock = await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_PATCH]);
    if (!lock.rows[0].ok) return null;
    try {
      const minVersion = commandState.commandDef("PATCH_SCAN").minAgent;
      const agents = (await client.query(
        `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
          WHERE a.status = 'active' AND a.service_mode`)).rows
        .filter((a) => commandState.compareVersions(a.agent_version || "0.0.0", minVersion) >= 0);
      const scanning = await openCommandAgents(client, "PATCH_SCAN");
      const installing = await openCommandAgents(client, "PATCH_INSTALL");
      const approvals = (await client.query(`SELECT * FROM rmm_patch_approvals`)).rows;
      const byUpdate = new Map();
      for (const a of approvals) {
        if (!byUpdate.has(a.update_id)) byUpdate.set(a.update_id, []);
        byUpdate.get(a.update_id).push(a);
      }

      for (const agent of agents) {
        const eff = await policyStore.effectiveForAgent(client, agent);
        const v = eff.values;
        if (!policies.allows(v, "patchMode")) continue;

        // 1. Täglich suchen — gestreut: nicht alle 3000 Geräte in derselben Minute.
        const scanDue = !agent.last_patch_scan_at || now - new Date(agent.last_patch_scan_at) > SCAN_EVERY_HOURS * 3600000;
        if (scanDue && !scanning.has(agent.id) && scans < 200) {
          const out = await commandQueue.enqueue(client, {
            agent, type: "PATCH_SCAN", params: {}, createdBy: "Patchverwaltung", source: "patch",
          });
          if (!out.error) scans++;
          else await client.query(`UPDATE rmm_agents SET last_patch_scan_at = now() WHERE id = $1`, [agent.id]); // nicht jede Runde neu versuchen
        }

        // 2. Im Wartungsfenster installieren (nur approve/auto).
        if (!policies.allows(v, "patchMode", "install") || installing.has(agent.id)) continue;
        const win = currentWindow(v, now);
        if (!win) continue;
        if (agent.last_patch_install_at && new Date(agent.last_patch_install_at) >= win.start) continue;
        const open = (await client.query(
          `SELECT * FROM rmm_device_patches WHERE agent_id = $1 AND (status = 'detected' OR (status = 'failed' AND attempts < $2))`,
          [agent.id, MAX_ATTEMPTS])).rows;
        const ids = open.filter((p) => {
          const d = patches.decide(p, byUpdate.get(p.update_id), v, agent.customer_id, now);
          return d.decision === "approved" && patches.ringAllows(v.patchRing, d.since, now);
        }).map((p) => p.update_id).slice(0, 100);
        if (ids.length === 0) continue;
        const out = await commandQueue.enqueue(client, {
          agent, type: "PATCH_INSTALL",
          params: { updateIds: ids, reboot: v.rebootPolicy, deadlineHours: v.rebootDeadlineHours },
          createdBy: "Patchverwaltung (Wartungsfenster)", source: "patch", expiresAt: win.end, logAudit,
          auditDetail: `PATCH_INSTALL: ${ids.length} Updates im Wartungsfenster`,
        });
        if (out.error) continue;
        installs++;
        await client.query(`UPDATE rmm_agents SET last_patch_install_at = now() WHERE id = $1`, [agent.id]);
        await client.query(
          `UPDATE rmm_device_patches SET status = 'installing', attempts = attempts + 1 WHERE agent_id = $1 AND update_id = ANY($2::text[])`,
          [agent.id, ids]);
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_PATCH]);
    }
    return { scans, installs };
  } finally {
    client.release();
  }
}

module.exports = { ingestScan, ingestInstall, tick, currentWindow };
