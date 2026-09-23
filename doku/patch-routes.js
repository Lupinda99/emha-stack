// Patchmanagement-Routen (Masterplan Kap. 90–94).
//
//   rmm.view          ausstehende Updates ansehen (je Gerät, über alle Geräte)
//   rmm.patch.scan    Suche anstoßen
//   rmm.patch.install von Hand installieren
//   rmm.patch.approve freigeben, ablehnen, zurückstellen
const patches = require("./patches");
const policyStore = require("./policy-store");
const commandQueue = require("./command-queue");
const commandBus = require("./lib/command-bus");

const DECISION_LABELS = { approved: "freigegeben", declined: "abgelehnt", deferred: "zurückgestellt", pending: "wartet auf Freigabe" };

function register(app, { pool, requirePermission, logAudit, currentUser }) {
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
      `SELECT p.update_id, max(p.title) AS title, max(p.kb) AS kb, max(p.severity) AS severity,
              max(p.update_type) AS update_type, max(p.released_at) AS released_at,
              (array_agg(p.categories ORDER BY p.last_seen_at DESC))[1] AS categories,
              count(*) FILTER (WHERE p.status IN ('detected', 'installing'))::int AS missing,
              count(*) FILTER (WHERE p.status = 'failed')::int AS failed,
              count(*) FILTER (WHERE p.status IN ('installed', 'reboot_required'))::int AS installed
         FROM rmm_device_patches p
         JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE ($1::int IS NULL OR a.customer_id = $1)
        GROUP BY p.update_id
        HAVING count(*) FILTER (WHERE p.status IN ('detected', 'installing', 'failed')) > 0 OR $2::boolean
        ORDER BY CASE max(p.severity) WHEN 'Critical' THEN 0 WHEN 'Important' THEN 1 ELSE 2 END, max(p.released_at) DESC NULLS LAST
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

  // Freigabe setzen oder zurücknehmen (decision null). customerId null = für alle Kunden.
  app.put("/api/rmm/patches/:updateId/approval", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.approve")) return;
    const updateId = String(req.params.updateId || "").toLowerCase();
    if (!patches.GUID.test(updateId)) return res.status(400).json({ error: "Ungültige Update-ID." });
    const customerId = intId(req.body?.customerId);
    const decision = req.body?.decision ?? null;
    if (decision !== null && !["approved", "declined", "deferred"].includes(decision)) return res.status(400).json({ error: "Ungültige Entscheidung." });
    const deferDays = decision === "deferred" ? Math.min(90, Math.max(1, parseInt(req.body?.deferDays, 10) || 7)) : null;
    const title = (await pool.query(`SELECT title FROM rmm_device_patches WHERE update_id = $1 LIMIT 1`, [updateId])).rows[0]?.title || updateId;
    if (decision === null) {
      await pool.query(`DELETE FROM rmm_patch_approvals WHERE update_id = $1 AND COALESCE(customer_id, 0) = COALESCE($2::int, 0)`, [updateId, customerId]);
    } else {
      await pool.query(
        `INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, defer_until, note, decided_by)
         VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + ($4 || ' days')::interval END, $5, $6)
         ON CONFLICT (update_id, COALESCE(customer_id, 0)) DO UPDATE SET decision = EXCLUDED.decision, defer_until = EXCLUDED.defer_until,
           note = EXCLUDED.note, decided_by = EXCLUDED.decided_by, decided_at = now()`,
        [updateId, customerId, decision, deferDays, String(req.body?.note || "").slice(0, 500), currentUser(req)]);
    }
    await logAudit(pool, {
      customerId: customerId || undefined, entityType: "rmm_patch_approvals", entityName: title.slice(0, 200), action: decision || "reset",
      detail: `${DECISION_LABELS[decision] || "Entscheidung zurückgenommen"}${customerId ? "" : " (alle Kunden)"}${deferDays ? ` für ${deferDays} Tage` : ""}`,
      actor: currentUser(req),
    });
    res.json({ ok: true });
  });
}

module.exports = { register };
