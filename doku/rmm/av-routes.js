"use strict";
// Virenschutz-Überwachung — Routen (Welle 4, 2026-09-30). Vorbild: backup-routes.js.
//
//   rmm.view               Übersicht je Kunde oder Gerät, Gerätedetail, Lagebild-Zahl
//   rmm.command.inventory  „Jetzt abfragen" (nur lesendes Bibliotheksskript an die Geräte)
//   rmm.command.service    „Schnellscan starten" (Defender) — dasselbe Recht wie „Dienst neu
//                          starten": eine harmlose Aktion am Gerät, die auch der rmm-operator darf
// Hersteller-Clouds (Sophos Central, ESET PROTECT): vorbereitete Erweiterungsstelle, siehe
// docs/module/doku.md „Virenschutz › Hersteller-Cloud" — hier bewusst noch keine Route.
const av = require("./av");
const engine = require("./av-engine");
const policies = require("./policies");
const policyStore = require("./policy-store");
const demoCustomers = require("../lib/demo-customers");
const { scopeOf } = require("../lib/rmm-scope");

const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

function productView(p, row, s, now) {
  const sig = av.sigState(p, row, { maxDays: s.maxSigAgeDays, now });
  return {
    key: p.key, label: p.label, name: p.name, source: p.source, sourceLabel: av.SOURCE_LABELS[p.source] || p.source,
    active: p.active === true, state: p.state, stateLabel: av.PRODUCT_STATE_LABELS[p.state] || p.state || "unbekannt",
    rtp: p.rtp === undefined ? null : p.rtp, sig: { state: sig.state, text: p.active ? av.sigText(sig) : "–" },
    version: p.version || "", service: p.service || "", running: p.running === undefined ? null : p.running, note: p.note || "",
  };
}

// Geräte (Agenten) mit Urteil. Gemeinsam für Kunde, Gerät und Lagebild.
// effectiveOf(agent) → wirksame Richtlinie; ohne Angabe je Agent aus der Datenbank (policyStore). Der Lagebild-Aufbau
// (lib/rmm-health.js) reicht eine Auflösung im Speicher, damit nicht je Agent eine Abfrage läuft.
async function loadAgents(db, agents, { now = new Date(), effectiveOf = null } = {}) {
  if (!agents.length) return [];
  const ids = agents.map((a) => a.id);
  const rows = new Map((await db.query(`SELECT * FROM rmm_av_agents WHERE agent_id = ANY($1::int[])`, [ids])).rows.map((r) => [r.agent_id, r]));
  const threatsBy = new Map();
  for (const t of (await db.query(
    `SELECT agent_id, status, detected_at FROM rmm_av_threats WHERE agent_id = ANY($1::int[]) AND detected_at > now() - interval '30 days'`, [ids])).rows) {
    if (!threatsBy.has(t.agent_id)) threatsBy.set(t.agent_id, []);
    threatsBy.get(t.agent_id).push(t);
  }
  const open = new Set((await db.query(
    `SELECT ticket_external_id FROM rmm_alerts WHERE kind = $1 AND ticket_external_id = ANY($2::text[]) AND status IN ('open', 'acknowledged', 'suppressed')`,
    [engine.ALERT_KIND, ids.flatMap((id) => [engine.agentExternalId(id), engine.threatExternalId(id)])])).rows.map((r) => r.ticket_external_id));
  const out = [];
  for (const a of agents) {
    const eff = effectiveOf ? await effectiveOf(a) : await policyStore.effectiveForAgent(db, a);
    const s = av.settingsFrom(eff.values);
    const row = rows.get(a.id) || null;
    const v = row ? av.evaluate(row, { values: eff.values, now })
      : s.mode === "off" ? av.evaluate({}, { values: eff.values, now })
      : { status: "unknown", label: av.STATUS.unknown.label, kind: "info", sign: "–", reason: "noch nicht abgefragt", hint: "", primary: "", sig: { state: "unknown", ageDays: null } };
    const products = row ? (row.products || []).map((p) => productView(p, row, s, now)) : [];
    const def = (row && row.defender) || {};
    const defProduct = products.find((p) => p.key === "defender");
    const ts = av.threatSummary(threatsBy.get(a.id) || [], { now });
    const scan = !defProduct || !defProduct.active
      ? { possible: false, reason: row ? "Microsoft Defender ist hier nicht der aktive Virenschutz." : "Noch kein Ergebnis — erst abfragen." }
      : { possible: true, reason: "" };
    out.push({
      agentId: a.id, hostname: a.hostname, deviceId: a.general_device_id, deviceName: a.device_name || a.hostname, customerId: a.customer_id,
      online: engine.isOnline(a), osServer: row ? row.os_server : null, securityCenter: row ? row.sc_state : "",
      status: v.status, statusLabel: v.label, statusKind: v.kind, sign: v.sign, reason: v.reason, hint: v.hint || "",
      primary: v.primary || (products.find((p) => p.active) || {}).label || "",
      sig: { state: v.sig ? v.sig.state : "unknown", text: v.sig ? av.sigText(v.sig) : "nicht prüfbar" },
      products, defender: { mode: def.mode || "", tamper: def.tamper === undefined ? null : def.tamper, sigVersion: def.sigVersion || "", engineVersion: def.engineVersion || "", error: def.error || "" },
      lastScanAt: row ? row.last_scan_at : null, lastScanType: row ? row.last_scan_type : "",
      threats: { ...ts, worstLabel: ts.worst ? av.THREAT_STATUS[ts.worst].label : "" },
      lastResultAt: row ? row.last_result_at : null, lastRequestedAt: row ? row.last_requested_at : null, nextDueAt: row ? row.next_due_at : null,
      lastError: row ? row.last_error : "",
      monitoring: s.mode === "off" ? "aus" : s.intervalMinutes % 60 === 0 ? `alle ${s.intervalMinutes / 60} h` : `alle ${s.intervalMinutes} min`,
      alertOpen: open.has(engine.agentExternalId(a.id)) || open.has(engine.threatExternalId(a.id)),
      scan,
    });
  }
  return out.sort((x, y) => av.STATUS[x.status].order - av.STATUS[y.status].order
    || (y.threats.open - x.threats.open) || x.deviceName.localeCompare(y.deviceName, "de"));
}

function countsOf(list) {
  const c = { devices: list.length, ok: 0, outdated: 0, rtp_off: 0, none: 0, unknown: 0, off: 0, threats: 0, threatDevices: 0, threatsOpen: 0, hints: 0 };
  for (const a of list) {
    c[a.status]++;
    c.threats += a.threats.count;
    c.threatsOpen += a.threats.open;
    if (a.threats.count) c.threatDevices++;
    if (a.hint) c.hints++;
  }
  c.noEffective = c.none + c.rtp_off;
  c.problems = c.noEffective + c.outdated;
  return c;
}

function policyView(eff) {
  const s = av.settingsFrom(eff.values);
  return {
    mode: s.mode, modeLabel: (policies.SETTINGS.avMonitor.valueLabels || {})[s.mode] || s.mode,
    source: eff.sources && eff.sources.avMonitor ? eff.sources.avMonitor.label : "",
    intervalMinutes: s.intervalMinutes, maxSigAgeDays: s.maxSigAgeDays, ticket: s.ticket,
  };
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  // sc: Kundenkreis der Anfrage — ein fremder Kunde ist „nicht gefunden" (gleiche 404 wie unbekannt).
  async function liveCustomer(id, sc) {
    return id ? (await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${sc.sql("id")}`, [id])).rows[0] : null;
  }
  async function agentsOf({ customerId = null, deviceId = null, agentId = null }, sc) {
    return (await pool.query(
      `SELECT a.*, gd.name AS device_name FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE a.status = 'active' AND ($1::int IS NULL OR a.customer_id = $1) AND ($2::int IS NULL OR a.general_device_id = $2)
          AND ($3::int IS NULL OR a.id = $3) AND ${sc.sql("a.customer_id")}
        ORDER BY lower(a.hostname)`, [customerId, deviceId, agentId])).rows;
  }
  async function customerOf(q, sc) {
    const deviceId = intId(q.deviceId);
    if (deviceId) {
      const d = (await pool.query(`SELECT customer_id FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
      return { deviceId, customer: d ? await liveCustomer(d.customer_id, sc) : null };
    }
    return { deviceId: null, customer: await liveCustomer(intId(q.customerId), sc) };
  }
  const isDemo = async (customerId) => (await demoCustomers.among(pool, [customerId])).has(customerId);

  // Übersicht: ?customerId= (Kunde › RMM › Virenschutz) oder ?deviceId= (Geräteansicht).
  app.get("/api/rmm/av", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { deviceId, customer } = await customerOf(req.query, scopeOf(req));
    if (!customer) return res.status(404).json({ error: deviceId ? "Gerät nicht gefunden." : "Kunde nicht gefunden." });
    const list = await loadAgents(pool, await agentsOf({ customerId: customer.id, deviceId }, scopeOf(req)));
    const custEff = policies.effectivePolicy(await policyStore.loadLayers(pool, { customerId: customer.id }));
    res.json({ customer, demo: await isDemo(customer.id), policy: policyView(custEff), agents: list, counts: countsOf(list) });
  });

  // Ein Gerät (Agent) mit allen Produkten, Bedrohungen (30 Tage) und den Alarmen dazu.
  app.get("/api/rmm/av/agents/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const agents = id ? await agentsOf({ agentId: id }, scopeOf(req)) : [];
    if (!agents.length) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const [view] = await loadAgents(pool, agents);
    const row = (await pool.query(`SELECT firewall FROM rmm_av_agents WHERE agent_id = $1`, [id])).rows[0];
    const threats = (await pool.query(
      `SELECT id, name, severity, path, status, detected_at, remediated_at, alerted FROM rmm_av_threats
        WHERE agent_id = $1 AND detected_at > now() - interval '30 days' ORDER BY detected_at DESC LIMIT 100`, [id])).rows.map((t) => ({
      id: t.id, name: t.name, severity: t.severity, path: t.path, status: t.status,
      statusLabel: (av.THREAT_STATUS[t.status] || av.THREAT_STATUS.unknown).label, statusKind: (av.THREAT_STATUS[t.status] || av.THREAT_STATUS.unknown).kind,
      detectedAt: t.detected_at, remediatedAt: t.remediated_at, alerted: t.alerted,
    }));
    const alerts = (await pool.query(
      `SELECT id, title, severity, status, opened_at, resolved_at, ticket_label, ticket_url FROM rmm_alerts
        WHERE kind = $1 AND ticket_external_id = ANY($2::text[]) ORDER BY opened_at DESC LIMIT 10`,
      [engine.ALERT_KIND, [engine.agentExternalId(id), engine.threatExternalId(id)]])).rows;
    res.json({ agent: view, firewall: (row && row.firewall) || {}, threats, alerts, demo: await isDemo(agents[0].customer_id) });
  });

  // „Jetzt abfragen": an allen erreichbaren Geräten des Kunden (bzw. am Gerät) mit Überwachung an.
  app.post("/api/rmm/av/poll", async (req, res) => {
    if (!requirePermission(req, res, "rmm.command.inventory")) return;
    const { deviceId, customer } = await customerOf(req.body || {}, scopeOf(req));
    if (!customer) return res.status(404).json({ error: deviceId ? "Gerät nicht gefunden." : "Kunde nicht gefunden." });
    if (await isDemo(customer.id)) return res.status(409).json({ error: "Demo-Kunde: die Geräte gibt es nicht, es wird nichts abgefragt." });
    const all = await agentsOf({ customerId: customer.id, deviceId }, scopeOf(req));
    const targets = [];
    let off = 0;
    for (const a of all.slice(0, 500)) {
      const eff = await policyStore.effectiveForAgent(pool, a);
      if (av.settingsFrom(eff.values).mode === "off") off++;
      else targets.push(a);
    }
    const out = await engine.pollAgents(pool, targets.slice(0, 200), { createdBy: currentUser(req), logAudit });
    if (out.error) return res.status(503).json({ error: out.error });
    await logAudit(pool, {
      customerId: customer.id, entityType: "rmm_av_agents", entityName: customer.name, action: "poll",
      detail: `Virenschutz: Abfrage an ${out.queued} ${out.queued === 1 ? "Gerät" : "Geräten"} angestoßen${out.refused.length ? `, ${out.refused.length} abgelehnt` : ""}`,
      actor: currentUser(req),
    });
    res.json({ ...out, off, total: all.length });
  });

  // „Schnellscan starten" (Defender). Die Rückfrage stellt die Oberfläche; die Bedenkzeit und die
  // Richtlinie entscheidet command-queue.enqueue wie bei jedem anderen Skriptlauf von Hand.
  app.post("/api/rmm/av/agents/:id/quick-scan", async (req, res) => {
    if (!requirePermission(req, res, "rmm.command.service")) return;
    const id = intId(req.params.id);
    const agents = id ? await agentsOf({ agentId: id }, scopeOf(req)) : [];
    if (!agents.length) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const agent = agents[0];
    if (await isDemo(agent.customer_id)) return res.status(409).json({ error: "Demo-Kunde: das Gerät gibt es nicht, es wird nichts gestartet." });
    const [view] = await loadAgents(pool, [agent]);
    if (!view.scan.possible) return res.status(409).json({ error: view.scan.reason });
    const out = await engine.quickScan(pool, agent, { createdBy: currentUser(req), logAudit });
    if (out.error) return res.status(409).json({ error: out.error });
    if (out.held) {
      const { notice, ...held } = out;
      return res.status(202).json({ ...held, status: "held" });
    }
    res.json({ ok: true, id: out.id, status: "queued" });
  });

  // Lagebild: Geräte ohne wirksamen Virenschutz je Kunde (+ veraltet, Bedrohungen).
  app.get("/api/rmm/av/summary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agents = (await pool.query(
      `SELECT a.*, gd.name AS device_name, c.name AS customer_name FROM rmm_agents a
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
         JOIN rmm_av_agents v ON v.agent_id = a.id AND v.last_result_at IS NOT NULL
         LEFT JOIN general_devices gd ON gd.id = a.general_device_id
        WHERE a.status = 'active' AND ${scopeOf(req).sql("a.customer_id")}`)).rows;
    const list = await loadAgents(pool, agents);
    const names = new Map(agents.map((a) => [a.customer_id, a.customer_name]));
    const per = new Map();
    for (const a of list) {
      if (!per.has(a.customerId)) per.set(a.customerId, { id: a.customerId, name: names.get(a.customerId), devices: [] });
      per.get(a.customerId).devices.push(a);
    }
    const customers = [...per.values()].map((c) => ({ id: c.id, name: c.name, ...countsOf(c.devices) }))
      .sort((a, b) => b.noEffective - a.noEffective || b.problems - a.problems || a.name.localeCompare(b.name, "de"));
    res.json({ ...countsOf(list), customers });
  });
}

module.exports = { register, loadAgents, countsOf };
