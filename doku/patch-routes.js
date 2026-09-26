// Patchmanagement-Routen (Masterplan Kap. 90–94).
//
//   rmm.view          ausstehende Updates ansehen (je Gerät, über alle Geräte)
//   rmm.patch.scan    Suche anstoßen
//   rmm.patch.install von Hand installieren
//   rmm.patch.approve freigeben, ablehnen, zurückstellen
const patches = require("./patches");
const policyStore = require("./policy-store");
const commandQueue = require("./command-queue");
const commandGuard = require("./lib/command-guard");
const commandBus = require("./lib/command-bus");

const DECISION_LABELS = { approved: "freigegeben", declined: "abgelehnt", deferred: "zurückgestellt", pending: "wartet auf Freigabe" };

// Häufige Windows-Update-Fehlercodes im Klartext (Tiefe-Runde R10, Drill-down je Update).
const WU_ERRORS = {
  "0x80070005": "Zugriff verweigert",
  "0x80070070": "Zu wenig Speicherplatz",
  "0x80070643": "Installationsfehler des Pakets (MSI)",
  "0x800f081f": "Quelldateien fehlen (Komponentenspeicher)",
  "0x800f0922": "Systemreservierte Partition zu klein oder keine Verbindung zum Update-Dienst",
  "0x80073712": "Komponentenspeicher beschädigt (DISM /RestoreHealth)",
  "0x8024001e": "Update-Dienst wurde beendet oder abgebrochen",
  "0x80240017": "Update gilt für dieses System nicht",
  "0x80240022": "Alle Updates der Sitzung fehlgeschlagen",
  "0x8024200d": "Download unvollständig",
  "0x80242016": "Zustand nach dem Neustart unklar",
  "0x80244022": "Update-Server nicht erreichbar (HTTP 503)",
  "0x8024402c": "Proxy- oder Netzwerkfehler",
  "0x80246007": "Download fehlgeschlagen",
  "0x80d02002": "Zeitüberschreitung beim Download",
};
function explainWuError(text) {
  const m = String(text || "").match(/0x[0-9a-f]{8}/i);
  if (!m) return "";
  return WU_ERRORS[m[0].toLowerCase()] || "";
}

// "Sicherheits- oder kritisches Update"? Kategorien kommen in der Sprache des Systems.
function isSecurityOrCritical(row) {
  if (row.severity === "Critical" || row.severity === "Important") return true;
  return (row.categories || []).some((c) => /security|sicherheit|critical|kritisch/i.test(String(c)));
}

function register(app, { pool, requirePermission, hasPermission = () => false, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const agentById = async (id) => (id ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null);

  app.get("/api/agents/:id/patches", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agent = await agentById(intId(req.params.id));
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const { rows } = await pool.query(
      `SELECT * FROM rmm_device_patches WHERE agent_id = $1
        ORDER BY CASE status WHEN 'failed' THEN 0 WHEN 'detected' THEN 1 WHEN 'installing' THEN 2 WHEN 'reboot_required' THEN 3 ELSE 4 END,
                 CASE severity WHEN 'Critical' THEN 0 WHEN 'Important' THEN 1 ELSE 2 END, released_at DESC NULLS LAST
        LIMIT 500`, [agent.id]);
    const approvals = rows.length ? (await pool.query(
      `SELECT * FROM rmm_patch_approvals WHERE update_id = ANY($1::text[]) AND (customer_id IS NULL OR customer_id = $2)`,
      [rows.map((r) => r.update_id), agent.customer_id])).rows : [];
    const now = new Date();
    const items = rows.map((p) => {
      const d = patches.decide(p, approvals.filter((a) => a.update_id === p.update_id), eff.values, agent.customer_id, now);
      return { ...p, decision: d.decision, decisionLabel: DECISION_LABELS[d.decision], decisionSource: d.source,
               ringReady: d.decision === "approved" && patches.ringAllows(eff.values.patchRing, d.since, now) };
    });
    res.json({
      items,
      agent: { id: agent.id, lastScanAt: agent.last_patch_scan_at, lastInstallAt: agent.last_patch_install_at, pendingReboot: agent.patch_pending_reboot },
      policy: {
        patchMode: eff.values.patchMode, patchAutoApprove: eff.values.patchAutoApprove, patchDay: eff.values.patchDay,
        patchHour: eff.values.patchHour, patchHours: eff.values.patchHours, rebootPolicy: eff.values.rebootPolicy, patchRing: eff.values.patchRing,
      },
    });
  });

  app.post("/api/agents/:id/patches/scan", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.scan")) return;
    const agent = await agentById(intId(req.params.id));
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const out = await commandQueue.enqueue(pool, { agent, type: "PATCH_SCAN", params: {}, createdBy: currentUser(req), logAudit });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json(out);
  });

  app.post("/api/agents/:id/patches/install", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.install")) return;
    const agent = await agentById(intId(req.params.id));
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const ids = Array.isArray(req.body?.updateIds) ? [...new Set(req.body.updateIds.map((x) => String(x).toLowerCase()))].filter((x) => patches.GUID.test(x)).slice(0, 200) : [];
    if (ids.length === 0) return res.status(400).json({ error: "Keine Updates gewählt." });
    // Nur, was dieses Gerät tatsächlich als ausstehend gemeldet hat.
    const known = (await pool.query(
      `SELECT update_id FROM rmm_device_patches WHERE agent_id = $1 AND update_id = ANY($2::text[]) AND status IN ('detected', 'failed')`,
      [agent.id, ids])).rows.map((r) => r.update_id);
    if (known.length === 0) return res.status(409).json({ error: "Keines der Updates steht auf diesem Gerät aus." });
    const eff = await policyStore.effectiveForAgent(pool, agent);
    // Von Hand angestoßen: kein automatischer Neustart, außer die Richtlinie verlangt nach Frist einen.
    const reboot = req.body?.reboot === "now" ? "window" : eff.values.rebootPolicy === "force_after_deadline" ? "force_after_deadline" : "notify";
    const out = await commandQueue.enqueue(pool, {
      agent, type: "PATCH_INSTALL", params: { updateIds: known, reboot, deadlineHours: eff.values.rebootDeadlineHours },
      createdBy: currentUser(req), logAudit, auditDetail: `PATCH_INSTALL von Hand: ${known.length} Updates${reboot === "window" ? ", mit Neustart" : ""}`,
    });
    if (out.error) return res.status(409).json({ error: out.error });
    await pool.query(
      `UPDATE rmm_device_patches SET status = 'installing', attempts = attempts + 1 WHERE agent_id = $1 AND update_id = ANY($2::text[])`,
      [agent.id, known]);
    commandBus.notifyAgent(agent.id);
    res.json({ ...out, count: known.length });
  });

  // Übersicht über alle Geräte: je Update, auf wie vielen es fehlt, scheiterte, installiert wurde.
  app.get("/api/rmm/patches", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = intId(req.query.customerId);
    const { rows } = await pool.query(
      // Schwere nach Rang (Critical > Important > Moderate > Low), nicht nach Alphabet; Kategorien
      // aus der jüngsten Meldung per Unterabfrage — array_agg über Arrays verschiedener Länge
      // scheitert in Postgres (Review R10, M3).
      `SELECT p.update_id, max(p.title) AS title, max(p.kb) AS kb, COALESCE((ARRAY['Critical','Important','Moderate','Low'])[min(CASE p.severity WHEN 'Critical' THEN 1 WHEN 'Important' THEN 2 WHEN 'Moderate' THEN 3 WHEN 'Low' THEN 4 END)], '') AS severity,
              max(p.update_type) AS update_type, max(p.released_at) AS released_at,
              (SELECT p2.categories FROM rmm_device_patches p2 WHERE p2.update_id = p.update_id ORDER BY p2.last_seen_at DESC LIMIT 1) AS categories,
              count(*) FILTER (WHERE p.status IN ('detected', 'installing'))::int AS missing,
              count(*) FILTER (WHERE p.status = 'failed')::int AS failed,
              count(*) FILTER (WHERE p.status IN ('installed', 'reboot_required'))::int AS installed
         FROM rmm_device_patches p
         JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE ($1::int IS NULL OR a.customer_id = $1)
        GROUP BY p.update_id
        HAVING count(*) FILTER (WHERE p.status IN ('detected', 'installing', 'failed')) > 0 OR $2::boolean
        ORDER BY COALESCE(min(CASE p.severity WHEN 'Critical' THEN 1 WHEN 'Important' THEN 2 WHEN 'Moderate' THEN 3 WHEN 'Low' THEN 4 END), 5), max(p.released_at) DESC NULLS LAST
        LIMIT 500`,
      [customerId, req.query.all === "1"]);
    const approvals = rows.length ? (await pool.query(
      `SELECT ap.*, c.name AS customer_name FROM rmm_patch_approvals ap LEFT JOIN customers c ON c.id = ap.customer_id
        WHERE ap.update_id = ANY($1::text[])`, [rows.map((r) => r.update_id)])).rows : [];
    res.json({
      items: rows.map((r) => ({
        ...r,
        approvals: approvals.filter((a) => a.update_id === r.update_id).map((a) => ({
          customerId: a.customer_id, customerName: a.customer_name || "", decision: a.decision, deferUntil: a.defer_until,
          decidedBy: a.decided_by, decidedAt: a.decided_at, note: a.note,
        })),
      })),
      decisionLabels: DECISION_LABELS,
    });
  });

  // Eine Entscheidung speichern (einzeln und in der Sammelfreigabe gleich).
  async function decide(req, updateId, { customerId, decision, deferDays, note }) {
    const title = (await pool.query(`SELECT title FROM rmm_device_patches WHERE update_id = $1 LIMIT 1`, [updateId])).rows[0]?.title || updateId;
    if (decision === null) {
      await pool.query(`DELETE FROM rmm_patch_approvals WHERE update_id = $1 AND COALESCE(customer_id, 0) = COALESCE($2::int, 0)`, [updateId, customerId]);
    } else {
      await pool.query(
        `INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, defer_until, note, decided_by)
         VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + ($4 || ' days')::interval END, $5, $6)
         ON CONFLICT (update_id, COALESCE(customer_id, 0)) DO UPDATE SET decision = EXCLUDED.decision, defer_until = EXCLUDED.defer_until,
           note = EXCLUDED.note, decided_by = EXCLUDED.decided_by, decided_at = now()`,
        [updateId, customerId, decision, deferDays, String(note || "").slice(0, 500), currentUser(req)]);
    }
    await logAudit(pool, {
      customerId: customerId || undefined, entityType: "rmm_patch_approvals", entityName: title.slice(0, 200), action: decision || "reset",
      detail: `${DECISION_LABELS[decision] || "Entscheidung zurückgenommen"}${customerId ? "" : " (alle Kunden)"}${deferDays ? ` für ${deferDays} Tage` : ""}`,
      actor: currentUser(req),
    });
  }

  function readDecision(body) {
    const customerId = intId(body?.customerId);
    const decision = body?.decision ?? null;
    if (decision !== null && !["approved", "declined", "deferred"].includes(decision)) return { error: "Ungültige Entscheidung." };
    const deferDays = decision === "deferred" ? Math.min(90, Math.max(1, parseInt(body?.deferDays, 10) || 7)) : null;
    return { customerId, decision, deferDays, note: body?.note || "" };
  }

  // Sammelfreigabe (R10): dieselbe Entscheidung für viele Updates.
  app.put("/api/rmm/patches/approval-bulk", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.approve")) return;
    const ids = [...new Set((Array.isArray(req.body?.updateIds) ? req.body.updateIds : []).map((x) => String(x).toLowerCase()))].filter((x) => patches.GUID.test(x));
    if (!ids.length) return res.status(400).json({ error: "Keine Updates gewählt." });
    if (ids.length > 500) return res.status(400).json({ error: "Höchstens 500 Updates auf einmal." });
    const d = readDecision(req.body);
    if (d.error) return res.status(400).json({ error: d.error });
    for (const id of ids) await decide(req, id, d);
    res.json({ updated: ids.length });
  });

  // Schnellregel (R10): alle ausstehenden Sicherheits- und kritischen Updates der letzten n Tage
  // (Vorgabe 31) freigeben. Bestehende Entscheidungen für denselben Bereich (auch Ablehnungen)
  // bleiben unberührt — die Regel ergänzt nur, was noch offen ist.
  app.post("/api/rmm/patches/quick-approve", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.approve")) return;
    const customerId = intId(req.body?.customerId);
    const days = Math.min(365, Math.max(1, parseInt(req.body?.days, 10) || 31));
    const { rows } = await pool.query(
      `SELECT p.update_id, COALESCE((ARRAY['Critical','Important','Moderate','Low'])[min(CASE p.severity WHEN 'Critical' THEN 1 WHEN 'Important' THEN 2 WHEN 'Moderate' THEN 3 WHEN 'Low' THEN 4 END)], '') AS severity, (SELECT p2.categories FROM rmm_device_patches p2 WHERE p2.update_id = p.update_id ORDER BY p2.last_seen_at DESC LIMIT 1) AS categories
         FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE p.status IN ('detected', 'failed') AND COALESCE(p.released_at, p.first_seen_at) > now() - ($1 || ' days')::interval
          AND ($2::int IS NULL OR a.customer_id = $2)
          AND NOT EXISTS (SELECT 1 FROM rmm_patch_approvals ap WHERE ap.update_id = p.update_id AND COALESCE(ap.customer_id, 0) = COALESCE($2::int, 0))
        GROUP BY p.update_id`, [String(days), customerId]);
    const hit = rows.filter(isSecurityOrCritical);
    const dryRun = req.body?.dryRun === true;
    if (!dryRun) for (const r of hit) await decide(req, r.update_id, { customerId, decision: "approved", deferDays: null, note: `Schnellregel: Sicherheit/kritisch, letzte ${days} Tage` });
    res.json({ approved: dryRun ? 0 : hit.length, matching: hit.length, dryRun });
  });

  // Drill-down (R10): auf welchen Geräten fehlt ein Update, wo ist es gescheitert (mit Klartext).
  app.get("/api/rmm/patches/:updateId/devices", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const updateId = String(req.params.updateId || "").toLowerCase();
    if (!patches.GUID.test(updateId)) return res.status(400).json({ error: "Ungültige Update-ID." });
    const customerId = intId(req.query.customerId);
    const { rows } = await pool.query(
      `SELECT p.agent_id, p.status, p.attempts, p.last_result, p.last_seen_at, p.installed_at, p.title, p.kb,
              a.hostname, a.customer_id, a.general_device_id, c.name AS customer_name
         FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE p.update_id = $1 AND ($2::int IS NULL OR a.customer_id = $2)
        ORDER BY CASE p.status WHEN 'failed' THEN 0 WHEN 'detected' THEN 1 WHEN 'installing' THEN 2 WHEN 'reboot_required' THEN 3 ELSE 4 END, c.name, lower(a.hostname)
        LIMIT 2000`, [updateId, customerId]);
    res.json({ items: rows.map((r) => ({ ...r, errorText: r.status === "failed" ? explainWuError(r.last_result) : "" })) });
  });

  // Jetzt installieren auf vielen Geräten (R10, aus dem Drill-down). Je Gerät derselbe Weg wie
  // POST /api/agents/:id/patches/install — nur Geräte, die das Update als ausstehend melden.
  app.post("/api/rmm/patches/:updateId/install", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.install")) return;
    const updateId = String(req.params.updateId || "").toLowerCase();
    if (!patches.GUID.test(updateId)) return res.status(400).json({ error: "Ungültige Update-ID." });
    const ids = [...new Set((Array.isArray(req.body?.agentIds) ? req.body.agentIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 1000);
    if (!ids.length) return res.status(400).json({ error: "Keine Geräte gewählt." });
    const agents = (await pool.query(
      `SELECT a.* FROM rmm_agents a JOIN rmm_device_patches p ON p.agent_id = a.id AND p.update_id = $2 AND p.status IN ('detected', 'failed')
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE a.id = ANY($1::int[]) AND a.status IN ('active', 'quarantined')`, [ids, updateId])).rows;
    let queued = 0;
    const skipped = [];
    const approvals = (await pool.query(`SELECT * FROM rmm_patch_approvals WHERE update_id = $1`, [updateId])).rows;
    // Erst planen, dann einreihen: je Gerät Richtlinie, Ablehnung und Neustart-Art.
    const plan = [];
    for (const agent of agents) {
      const eff = await policyStore.effectiveForAgent(pool, agent);
      // Abgelehnt (für den Kunden oder alle) heißt nie installieren — auch nicht von Hand in Masse.
      if (patches.decide({}, approvals, eff.values, agent.customer_id).decision === "declined") {
        skipped.push({ hostname: agent.hostname, reason: "Update ist abgelehnt" });
        continue;
      }
      const reboot = req.body?.reboot === "now" ? "window" : eff.values.rebootPolicy === "force_after_deadline" ? "force_after_deadline" : "notify";
      plan.push({ agent, reboot, deadlineHours: eff.values.rebootDeadlineHours });
    }
    // Review M1: Installationen mit Neustart sind ein Massen-Neustart — dieselben Hürden wie die
    // Massenaktion (Server/DC nur mit Haken und Recht, Obergrenze, Bremse, Zahl, Vorlauf).
    const powered = plan.filter((x) => commandGuard.isPowerCommand("PATCH_INSTALL", { reboot: x.reboot }));
    let power = null;
    if (powered.length) {
      power = await commandGuard.massPowerCheck(pool, {
        agents: powered.map((x) => x.agent), body: req.body || {}, unlimited: hasPermission(req, "rmm.mass.unlimited"), verb: "installiert und startet",
      });
      if (power.reject) return res.status(power.reject.status).json(power.reject.body);
    }
    const allowed = power ? new Set(power.agents.map((a) => a.id)) : null;
    for (const { agent, reboot, deadlineHours } of plan) {
      const isPower = commandGuard.isPowerCommand("PATCH_INSTALL", { reboot });
      if (isPower && !allowed.has(agent.id)) {
        skipped.push({ hostname: agent.hostname, reason: "Server/DC ausgelassen (Neustart)" });
        continue;
      }
      const out = await commandQueue.enqueue(pool, {
        agent, type: "PATCH_INSTALL", params: { updateIds: [updateId], reboot, deadlineHours },
        createdBy: currentUser(req), logAudit, auditDetail: `PATCH_INSTALL als Sammelaktion: ${updateId}${reboot === "window" ? ", mit Neustart" : ""}`,
        ...(isPower ? { notBefore: power.notBefore, powerOverride: power.override } : {}),
      });
      if (out.error) { skipped.push({ hostname: agent.hostname, reason: out.error }); continue; }
      await pool.query(`UPDATE rmm_device_patches SET status = 'installing', attempts = attempts + 1 WHERE agent_id = $1 AND update_id = $2`, [agent.id, updateId]);
      commandBus.notifyAgent(agent.id);
      queued++;
    }
    res.json({ queued, skipped, notPending: ids.length - agents.length, ...(power ? { notBefore: power.notBefore, skippedServers: power.skippedServers } : {}) });
  });

  // Freigabe setzen oder zurücknehmen (decision null). customerId null = für alle Kunden.
  app.put("/api/rmm/patches/:updateId/approval", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.approve")) return;
    const updateId = String(req.params.updateId || "").toLowerCase();
    if (!patches.GUID.test(updateId)) return res.status(400).json({ error: "Ungültige Update-ID." });
    const d = readDecision(req.body);
    if (d.error) return res.status(400).json({ error: d.error });
    await decide(req, updateId, d);
    res.json({ ok: true });
  });
}

module.exports = { register };
