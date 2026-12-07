"use strict";
// Software-Updates (Drittanbieter, WinGet) — Routen (Welle 1, 2026-09-30).
//
//   rmm.view           Übersicht je Kunde (Kunde › RMM-Einstellungen › Software-Updates), Lagebild-Zahl
//   rmm.patch.scan     „Jetzt suchen" (SOFTWARE_UPGRADES an die Geräte des Kunden)
//   rmm.patch.approve  „Jetzt freigeben", „Nie aktualisieren", Entscheidung zurücknehmen
// Rechte wie Windows Update (patch-routes.js): rmm-operator sieht und sucht, rmm-admin entscheidet.
const swupdates = require("./swupdates");
const swEngine = require("./swupdate-engine");
const winget = require("../lib/winget");
const policies = require("./policies");
const policyStore = require("./policy-store");
const featureFlags = require("../feature-flags");
const commandQueue = require("./command-queue");
const rmmHold = require("../lib/rmm-hold");
const { scopeOf, allows } = require("../lib/rmm-scope");

const TZ = swupdates.TZ;
const fmt = (d) => (d ? new Date(d).toLocaleString("de-DE", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");

// Warum steht eine Zeile so, wie sie steht? Ein Satz für die Oberfläche.
function rowReason(row, d, ready, { brake, window, next }) {
  if (row.status === "installing") return "wird installiert";
  if (row.status === "installed") return row.installed_at ? `aktualisiert ${fmt(row.installed_at)}` : "aktualisiert";
  if (row.status === "reboot_required") return "aktualisiert — Neustart ausstehend";
  if (d.decision !== "approved") return d.reason;
  if (!ready.ok) return ready.reason;
  if (brake) return "Patch-Notbremse gezogen — wird nicht installiert";
  if (window) return `bereit — läuft im aktuellen Fenster (bis ${fmt(window.end)})`;
  return next ? `bereit — nächstes Fenster ${fmt(next)}` : "bereit";
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  // sc: Kundenkreis der Anfrage — ein fremder Kunde ist „nicht gefunden" (gleiche 404 wie unbekannt).
  async function liveCustomer(id, sc) {
    return id ? (await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${sc.sql("id")}`, [id])).rows[0] : null;
  }

  // Übersicht eines Kunden: je Paket, je Gerät, Verlauf.
  app.get("/api/rmm/swupdates", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customer = await liveCustomer(intId(req.query.customerId), scopeOf(req));
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const now = new Date();
    const custEff = policies.effectivePolicy(await policyStore.loadLayers(pool, { customerId: customer.id }));
    const agents = (await pool.query(
      `SELECT a.*, gd.name AS device_name FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
        WHERE a.customer_id = $1 AND a.status = 'active' ORDER BY lower(a.hostname)`, [customer.id])).rows;
    const byId = new Map(agents.map((a) => [a.id, a]));
    const rows = agents.length ? (await pool.query(
      `SELECT * FROM rmm_swupdate_state WHERE agent_id = ANY($1::int[]) ORDER BY lower(name), agent_id`, [agents.map((a) => a.id)])).rows : [];
    const effOf = new Map();
    for (const a of agents) effOf.set(a.id, (await policyStore.effectiveForAgent(pool, a)).values);
    const pkgs = [...new Set(rows.map((r) => r.package_id.toLowerCase()))];
    const approvalRows = pkgs.length ? (await pool.query(
      `SELECT * FROM rmm_swupdate_approvals WHERE lower(package_id) = ANY($1::text[]) AND (customer_id IS NULL OR customer_id = $2)`,
      [pkgs, customer.id])).rows : [];
    const approvals = new Map();
    for (const a of approvalRows) {
      const k = a.package_id.toLowerCase();
      if (!approvals.has(k)) approvals.set(k, []);
      approvals.get(k).push(a);
    }
    const info = swupdates.ringInfo(rows, swEngine.ringAgents(agents, effOf, approvals, now));
    const brakes = new Map();
    for (const a of agents) {
      brakes.set(a.id, !(await featureFlags.isEnabled(pool, "patch_rollout", { customerId: a.customer_id, locationId: a.location_id, deviceId: a.general_device_id })));
    }

    const devices = rows.map((r) => {
      const a = byId.get(r.agent_id);
      const v = effOf.get(r.agent_id);
      const d = swupdates.decide(r, approvals.get(r.package_id.toLowerCase()), v, a.customer_id, now);
      const ready = d.decision === "approved" ? swupdates.readiness(r, d, v, info.get(`${a.customer_id}|${swupdates.soakKey(r)}`), now) : { ok: false, reason: d.reason };
      const window = swupdates.currentWindow(v, now);
      return {
        agentId: r.agent_id, hostname: a.hostname, deviceId: a.general_device_id, deviceName: a.device_name || a.hostname,
        packageId: r.package_id, name: r.name, installed: r.installed_version, available: r.available, source: r.source,
        status: r.status, statusLabel: swupdates.STATUS_LABELS[r.status] || r.status,
        decision: d.decision, decisionLabel: swupdates.DECISION_LABELS[d.decision] || d.decision,
        ready: ["detected", "failed"].includes(r.status) && d.decision === "approved" && ready.ok && !brakes.get(r.agent_id),
        reason: rowReason(r, d, ready, { brake: brakes.get(r.agent_id), window, next: swupdates.nextWindowStart(v, now) }),
        ring: swupdates.ringOf(v), attempts: r.attempts, failStreak: r.fail_streak,
        lastResult: r.last_result, lastAttemptAt: r.last_attempt_at, availableSince: r.available_since,
      };
    });

    const packages = new Map();
    for (const d of devices) {
      const k = d.packageId.toLowerCase();
      if (!packages.has(k)) {
        const own = (approvals.get(k) || []).find((x) => x.customer_id === customer.id);
        const global = (approvals.get(k) || []).find((x) => x.customer_id === null);
        const ap = own || global;
        packages.set(k, {
          packageId: d.packageId, name: d.name, available: d.available, source: d.source,
          manageable: winget.validPackageId(d.packageId) && d.decision !== "unmanaged",
          open: 0, failed: 0, installing: 0, updated: 0, ready: 0, devices: 0, decisions: {},
          approval: ap ? { scope: own ? "customer" : "global", decision: ap.decision, decidedBy: ap.decided_by, decidedAt: ap.decided_at, effectiveAt: ap.effective_at } : null,
        });
      }
      const p = packages.get(k);
      p.devices++;
      if (d.status === "detected") p.open++;
      if (d.status === "failed") p.failed++;
      if (d.status === "installing") p.installing++;
      if (d.status === "installed" || d.status === "reboot_required") p.updated++;
      if (d.ready) p.ready++;
      if (["detected", "failed"].includes(d.status)) p.decisions[d.decision] = (p.decisions[d.decision] || 0) + 1;
      // Die höchste gemeldete Version (Geräte können einen Tag auseinander liegen).
      if (d.available && d.available.localeCompare(p.available, undefined, { numeric: true }) > 0) p.available = d.available;
      if (d.decision === "unmanaged") p.manageable = false;
    }
    const history = (await pool.query(
      `SELECT l.*, a.general_device_id FROM rmm_swupdate_log l LEFT JOIN rmm_agents a ON a.id = l.agent_id
        WHERE l.customer_id = $1 ORDER BY l.created_at DESC LIMIT 100`, [customer.id])).rows.map((l) => ({
      at: l.created_at, hostname: l.hostname, deviceId: l.general_device_id, packageId: l.package_id, name: l.name,
      from: l.from_version, to: l.to_version, outcome: l.outcome, reason: l.reason, by: l.created_by,
    }));
    const v = custEff.values;
    const brakeCustomer = !(await featureFlags.isEnabled(pool, "patch_rollout", { customerId: customer.id }));
    res.json({
      customer,
      policy: {
        mode: v.swUpdateMode, modeLabel: policies.SETTINGS.swUpdateMode.valueLabels[v.swUpdateMode] || v.swUpdateMode,
        source: custEff.sources.swUpdateMode ? custEff.sources.swUpdateMode.label : "",
        day: policies.SETTINGS.swUpdateDay.valueLabels[v.swUpdateDay] || v.swUpdateDay, hour: v.swUpdateHour, hours: v.swUpdateHours,
        ring: v.swUpdateRing, delayDays: v.swUpdateDelayDays, allow: v.swUpdateAllow || [], block: v.swUpdateBlock || [],
        reboot: policies.SETTINGS.swUpdateReboot.valueLabels[v.swUpdateReboot] || v.swUpdateReboot, alertAfter: v.swUpdateAlertAfter,
        nextWindow: swupdates.nextWindowStart(v, now), inWindow: Boolean(swupdates.currentWindow(v, now)),
      },
      brake: brakeCustomer,
      packages: [...packages.values()].sort((a, b) => (b.open + b.failed) - (a.open + a.failed) || a.name.localeCompare(b.name, "de")),
      devices,
      history,
      counts: {
        ...(({ open, failed, unmanaged }) => ({ open, failed, unmanaged }))(swupdates.countOpen(rows)),
        ready: devices.filter((d) => d.ready).length,
        agents: agents.length,
        scannedAgents: agents.filter((a) => a.upgrades_scanned_at || rows.some((r) => r.agent_id === a.id)).length,
      },
    });
  });

  // Lagebild: ausstehende Software-Updates je Kunde (Gerät × Paket aus der WinGet-Quelle).
  app.get("/api/rmm/swupdates/summary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Gezählt wird mit swupdates.countOpen, derselben Regel wie auf der Kundenseite.
    const states = (await pool.query(
      `SELECT a.customer_id, c.name AS customer_name, s.status, s.source, s.package_id, s.available, s.truncated, s.pinned
         FROM rmm_swupdate_state s
         JOIN rmm_agents a ON a.id = s.agent_id AND a.status = 'active'
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE s.status IN ('detected', 'failed') AND ${scopeOf(req).sql("a.customer_id")}`)).rows;
    const byCustomer = new Map();
    for (const r of states) {
      if (!byCustomer.has(r.customer_id)) byCustomer.set(r.customer_id, { name: r.customer_name, rows: [] });
      byCustomer.get(r.customer_id).rows.push(r);
    }
    const rows = [...byCustomer.entries()]
      .map(([customer_id, c]) => ({ customer_id, name: c.name, ...swupdates.countOpen(c.rows) }))
      .filter((r) => r.open > 0)
      .sort((a, b) => b.open - a.open || String(a.name).localeCompare(String(b.name), "de"));
    res.json({
      open: rows.reduce((n, r) => n + r.open, 0), failed: rows.reduce((n, r) => n + r.failed, 0),
      customers: rows.map((r) => ({ id: r.customer_id, name: r.name, open: r.open, failed: r.failed })),
    });
  });

  // Entscheidung je Paket: approved („Jetzt freigeben"), declined („Nie aktualisieren") oder null
  // (zurücknehmen). customerId fehlt = für alle Kunden.
  app.put("/api/rmm/swupdates/approval", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.approve")) return;
    const packageId = String(req.body?.packageId || "");
    if (!winget.validPackageId(packageId)) return res.status(400).json({ error: "Ungültige Paket-ID." });
    const decision = req.body?.decision ?? null;
    if (decision !== null && !["approved", "declined"].includes(decision)) return res.status(400).json({ error: "Ungültige Entscheidung." });
    const rawCustomer = req.body?.customerId;
    const customerId = rawCustomer === null || rawCustomer === undefined || rawCustomer === "" ? null : intId(rawCustomer);
    if (rawCustomer !== null && rawCustomer !== undefined && rawCustomer !== "" && !customerId) return res.status(400).json({ error: "Ungültiger Kunde." });
    // Kundenkreis: Freigabe für alle Kunden nur Unbeschränkte, fremder Kunde wie unbekannt.
    if (!allows(scopeOf(req), customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const customer = customerId ? await liveCustomer(customerId, scopeOf(req)) : null;
    if (customerId && !customer) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const note = String(req.body?.note || "").trim().slice(0, 500);
    let effectiveAt = null;
    if (decision === null) {
      await pool.query(`DELETE FROM rmm_swupdate_approvals WHERE lower(package_id) = lower($1) AND COALESCE(customer_id, 0) = COALESCE($2::int, 0)`, [packageId, customerId]);
    } else {
      // Bedenkzeit des Kunden: eine Freigabe wirkt erst nach Ablauf (bis dahin zurücknehmbar).
      const holdMin = decision === "approved" && customerId && (await rmmHold.isEnabled(pool, customerId)) ? rmmHold.holdMinutes() : 0;
      const row = (await pool.query(
        `INSERT INTO rmm_swupdate_approvals (customer_id, package_id, decision, skip_rings, note, decided_by, decided_at, effective_at)
         VALUES ($1, $2, $3, true, $4, $5, now(), now() + ($6 || ' minutes')::interval)
         ON CONFLICT (lower(package_id), COALESCE(customer_id, 0)) DO UPDATE SET decision = EXCLUDED.decision, skip_rings = EXCLUDED.skip_rings,
           note = EXCLUDED.note, decided_by = EXCLUDED.decided_by, decided_at = now(), effective_at = EXCLUDED.effective_at
         RETURNING effective_at`,
        [customerId, packageId, decision, note, currentUser(req), String(holdMin)])).rows[0];
      effectiveAt = holdMin ? row.effective_at : null;
      // Freigeben heißt auch: nach drei Fehlversuchen neu anfangen.
      if (decision === "approved") {
        await pool.query(
          `UPDATE rmm_swupdate_state s SET attempts = 0, fail_streak = 0
            FROM rmm_agents a WHERE a.id = s.agent_id AND lower(s.package_id) = lower($1) AND s.status = 'failed'
              AND ($2::int IS NULL OR a.customer_id = $2)`, [packageId, customerId]);
      }
    }
    const word = decision === "approved" ? "jetzt freigegeben" : decision === "declined" ? "nie aktualisieren" : "Entscheidung zurückgenommen";
    await logAudit(pool, {
      customerId: customerId || undefined, entityType: "rmm_swupdate_approvals", entityName: packageId, action: decision || "reset",
      detail: `Software-Update ${packageId}: ${word}${customerId ? "" : " (alle Kunden)"}${effectiveAt ? `, wirkt nach der Bedenkzeit ab ${fmt(effectiveAt)}` : ""}${note ? ` — ${note}` : ""}`,
      actor: currentUser(req),
    });
    const devices = (await pool.query(
      `SELECT count(*)::int AS n FROM rmm_swupdate_state s JOIN rmm_agents a ON a.id = s.agent_id AND a.status = 'active'
        WHERE lower(s.package_id) = lower($1) AND s.status IN ('detected', 'failed') AND ($2::int IS NULL OR a.customer_id = $2)`,
      [packageId, customerId])).rows[0].n;
    res.json({ ok: true, decision, devices, effectiveAt });
  });

  // „Jetzt suchen": WinGet-Liste an allen erreichbaren Geräten des Kunden neu abfragen.
  app.post("/api/rmm/swupdates/scan", async (req, res) => {
    if (!requirePermission(req, res, "rmm.patch.scan")) return;
    const customer = await liveCustomer(intId(req.body?.customerId), scopeOf(req));
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const all = (await pool.query(
      `SELECT *, last_heartbeat_at > now() - interval '10 minutes' AS online FROM rmm_agents
        WHERE customer_id = $1 AND status = 'active' AND service_mode ORDER BY id LIMIT 500`, [customer.id])).rows;
    const agents = all.filter((a) => a.online).slice(0, 200);
    let queued = 0;
    const refused = [];
    for (const agent of agents) {
      const open = (await pool.query(
        `SELECT 1 FROM rmm_commands WHERE agent_id = $1 AND type = 'SOFTWARE_UPGRADES' AND status IN ('queued', 'delivered', 'running') LIMIT 1`, [agent.id])).rows[0];
      if (open) { queued++; continue; }
      const out = await commandQueue.enqueue(pool, { agent, type: "SOFTWARE_UPGRADES", params: {}, createdBy: currentUser(req) });
      if (out.error) refused.push({ hostname: agent.hostname, reason: out.error });
      else queued++;
    }
    await logAudit(pool, { customerId: customer.id, entityType: "rmm_swupdate_state", entityName: customer.name, action: "scan",
      detail: `Software-Updates: Suche an ${queued} Geräten angestoßen${refused.length ? `, ${refused.length} abgelehnt` : ""}`, actor: currentUser(req) });
    res.json({ queued, offline: all.length - agents.length, refused, total: all.length });
  });
}

module.exports = { register, rowReason };
