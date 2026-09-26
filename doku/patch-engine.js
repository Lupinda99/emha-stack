// Patchmanagement, Datenbankseite (Masterplan Kap. 90–94).
//
//   ingestScan()     Suchergebnis eines Agenten → rmm_device_patches
//   ingestInstall()  Installationsergebnis → Zustände je Update
//   tick()           alle fünf Minuten: fällige Suchen anstoßen, Gesundheits-Tor prüfen, im
//                    Wartungsfenster installieren
//   evaluateGates()  Gesundheits-Tor (P1-3): auffällige Updates überall anhalten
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
              last_result = $4, last_attempt_at = now()
        WHERE agent_id = $1 AND update_id = $2`,
      [agent.id, i.update_id, i.ok ? (res.rebootRequired ? "reboot_required" : "installed") : "failed",
       i.ok ? `ok (${i.resultCode})` : `Fehler ${i.resultCode}${i.hresult ? ` / 0x${(i.hresult >>> 0).toString(16).toUpperCase()}` : ""}`]);
  }
  // Angefragt, aber nicht im Ergebnis (Befehl scheiterte ganz, Update war schon weg): zurück auf
  // "detected" — der nächste Scan klärt es. Ein Fehlschlag zählt als Versuch.
  const missing = asked.filter((id) => !reported.has(id));
  if (missing.length) {
    await db.query(
      `UPDATE rmm_device_patches SET status = CASE WHEN $3 THEN 'detected' ELSE 'failed' END, last_result = $4, last_attempt_at = now()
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

// --- Gesundheits-Tor (Tiefen-Audit A8, P1-3) ----------------------------------------------------
//
// Je Update, das in den letzten GATE.windowHours irgendwo installiert wurde oder scheiterte und
// anderswo noch aussteht: auffällige Geräte zählen (patches.gateStats). Über der Grenze ein Halt
// für alle Kunden (rmm_patch_holds, source 'gate') und je betroffenem Kunden ein interner
// kritischer Alarm (kind 'patch-gate'). Wurde ein Tor-Halt von Hand aufgehoben, zählen nur
// Installationen danach — sonst hielte das Tor sofort wieder an.
const GATE_ALERT_KIND = "patch-gate";

async function evaluateGates(db, { logAudit = null, now = new Date(), opts = patches.GATE } = {}) {
  const rows = (await db.query(
    `SELECT p.update_id, p.agent_id, p.status, p.kb, p.title,
            CASE WHEN p.status = 'failed' THEN p.last_attempt_at ELSE p.installed_at END AS at,
            GREATEST(a.last_seen_at, a.last_heartbeat_at) AS last_contact, a.customer_id, a.general_device_id, a.hostname
       FROM rmm_device_patches p
       JOIN rmm_agents a ON a.id = p.agent_id AND a.status = 'active'
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
      WHERE ((p.status IN ('installed', 'reboot_required') AND p.installed_at > $1::timestamptz - ($2 || ' hours')::interval)
          OR (p.status = 'failed' AND p.last_attempt_at > $1::timestamptz - ($2 || ' hours')::interval))
        AND EXISTS (SELECT 1 FROM rmm_device_patches o WHERE o.update_id = p.update_id AND o.status IN ('detected', 'failed'))`,
    [now, String(opts.windowHours)])).rows;
  if (!rows.length) return { held: 0 };
  const deviceIds = [...new Set(rows.map((r) => r.general_device_id).filter(Boolean))];
  const alertTimes = new Map();
  if (deviceIds.length) {
    for (const a of (await db.query(
      `SELECT general_device_id, opened_at FROM rmm_alerts
        WHERE general_device_id = ANY($1::int[]) AND severity IN ('error', 'critical')
          AND opened_at > $2::timestamptz - ($3 || ' hours')::interval AND kind NOT IN ('patch-gate', 'incident', 'site')`,
      [deviceIds, now, String(opts.windowHours)])).rows) {
      if (!alertTimes.has(a.general_device_id)) alertTimes.set(a.general_device_id, []);
      alertTimes.get(a.general_device_id).push(a.opened_at);
    }
  }
  const byUpdate = new Map();
  for (const r of rows) {
    if (!byUpdate.has(r.update_id)) byUpdate.set(r.update_id, []);
    byUpdate.get(r.update_id).push({ ...r, alert_times: alertTimes.get(r.general_device_id) || [] });
  }
  const gateHolds = (await db.query(
    `SELECT update_id, lifted_at FROM rmm_patch_holds WHERE source = 'gate' AND update_id = ANY($1::text[]) ORDER BY held_at DESC`,
    [[...byUpdate.keys()]])).rows;
  const liveGlobal = new Set((await db.query(
    `SELECT update_id FROM rmm_patch_holds WHERE lifted_at IS NULL AND customer_id IS NULL AND update_id = ANY($1::text[])`,
    [[...byUpdate.keys()]])).rows.map((h) => h.update_id));
  let held = 0;
  for (const [updateId, list] of byUpdate) {
    if (liveGlobal.has(updateId)) continue;
    const lifted = gateHolds.find((h) => h.update_id === updateId && h.lifted_at);
    const stats = patches.gateStats(list, now, { opts, since: lifted ? lifted.lifted_at : null });
    if (!patches.gateTripped(stats, opts)) continue;
    const label = list[0].kb ? `KB${list[0].kb}` : list[0].title;
    const reason = `Gesundheits-Tor: ${patches.gateText(stats)}`;
    const ins = await db.query(
      `INSERT INTO rmm_patch_holds (update_id, customer_id, source, reason, stats, held_by)
       VALUES ($1, NULL, 'gate', $2, $3, 'Gesundheits-Tor') ON CONFLICT DO NOTHING RETURNING id`,
      [updateId, reason.slice(0, 1000), JSON.stringify({ ...stats, devices: stats.devices.slice(0, 50) })]);
    if (!ins.rowCount) continue;
    held++;
    // Je betroffenem Kunden ein Alarm — in der Arbeitsliste und über die Benachrichtigungsregeln.
    const badAgents = new Set(stats.devices.map((d) => d.agentId));
    const perCustomer = new Map();
    for (const r of list) if (badAgents.has(r.agent_id)) {
      if (!perCustomer.has(r.customer_id)) perCustomer.set(r.customer_id, []);
      perCustomer.get(r.customer_id).push(r.hostname);
    }
    for (const [customerId, hosts] of perCustomer) {
      await db.query(
        `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind)
         VALUES ($1, NULL, $2, NULL, $3, $4, 'critical', $5)`,
        [customerId, "Windows Update", `Update zurückgehalten: ${label}`.slice(0, 200),
         `${reason}. Auffällig: ${[...new Set(hosts)].slice(0, 20).join(", ")}. Weitere Ringe installieren es nicht, bis jemand den Halt in Windows Update aufhebt. (Update ${updateId})`.slice(0, 2000),
         GATE_ALERT_KIND]);
    }
    if (logAudit) {
      await logAudit(db, { entityType: "rmm_patch_holds", entityName: String(label).slice(0, 200), action: "patch-held",
        detail: `${reason} — für alle Kunden angehalten`, actor: "system" }).catch(() => {});
    }
  }
  return { held };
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
      // P1-3: erst das Tor (kann Updates anhalten), dann die lebenden Halte laden.
      await evaluateGates(client, { logAudit, now }).catch((err) => console.error("Gesundheits-Tor:", err.message));
      const holds = (await client.query(`SELECT update_id, customer_id FROM rmm_patch_holds WHERE lifted_at IS NULL`)).rows;

      const effOf = new Map();
      const staleBefore = now.getTime() - patches.GATE.staleDays * 86400000;
      const ringOf = new Map();
      for (const agent of agents) {
        const eff = await policyStore.effectiveForAgent(client, agent);
        effOf.set(agent.id, eff.values);
        const contact = Math.max(new Date(agent.last_seen_at || 0).getTime(), new Date(agent.last_heartbeat_at || 0).getTime());
        if (contact >= staleBefore) ringOf.set(agent.id, Math.max(0, Math.min(3, Number(eff.values.patchRing) || 0)));
      }

      const candidates = [];
      for (const agent of agents) {
        const v = effOf.get(agent.id);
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
          return d.decision === "approved" && patches.ringAllows(v.patchRing, d.since, now) && !patches.heldFor(holds, p.update_id, agent.customer_id);
        }).map((p) => p.update_id);
        if (ids.length) candidates.push({ agent, v, win, ids });
      }

      // Beobachtungszeit je Ring (P1-3): eine Abfrage für alle Kandidaten-Updates.
      const candidateIds = [...new Set(candidates.flatMap((c) => c.ids))];
      const ringInfo = candidateIds.length ? patches.ringInfoByUpdate((await client.query(
        `SELECT agent_id, update_id, status, installed_at FROM rmm_device_patches WHERE update_id = ANY($1::text[])`, [candidateIds])).rows, ringOf) : new Map();
      for (const { agent, v, win, ids: all } of candidates) {
        const ids = all.filter((id) => patches.soakAllows(v.patchRing, ringInfo.get(id), v.patchGateHours, now).ok).slice(0, 100);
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

module.exports = { ingestScan, ingestInstall, tick, currentWindow, evaluateGates, GATE_ALERT_KIND };
