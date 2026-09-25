// RMM-Routen: Alerts, Checks, Gruppen, globale Übersicht (Masterplan Kap. 63–69, 117–121).
// Eigenes Modul, damit server.js nicht weiter wächst; die Helfer (Rechte, Audit, Nutzer) kommen
// aus server.js herein — es gibt weiterhin genau eine Rechteprüfung und ein Audit.
const checks = require("./checks");
const deviceGroups = require("./device-groups");
const monitor = require("./rmm-monitor");
const { alive, aliveOrGlobal } = require("./lib/alive-customer");
const commandState = require("./command-state");
const jobEngine = require("./job-engine");
// Nur für invalidateWatchCache: eine neue Dienst-/Prozess-Überwachung soll mit dem nächsten
// Heartbeat beim Agenten ankommen, nicht erst nach Ablauf des Caches.
const { invalidateWatchCache } = require("./agent-api");

const ALERT_TRANSITIONS = {
  ack:      { from: ["open"], to: "acknowledged" },
  resolve:  { from: ["open", "acknowledged", "suppressed"], to: "resolved" },
  suppress: { from: ["open", "acknowledged"], to: "suppressed" },
  reopen:   { from: ["suppressed"], to: "open" },
};

// Lesen im RMM verlangt rmm.view (Sicherheitsbericht 1.14, AP-9).
//
// Heute ist das WIRKUNGSLOS: permissions.js gibt rmm.view jedem angemeldeten Nutzer bedingungslos.
// Die Prüfungen stehen trotzdem hier, und zwar jetzt — sie sind die Stelle, an der eine künftige
// Einschränkung greift. Wird rmm.view eines Tages über GROUP_GRANTS vergeben (offene
// Eigentümerentscheidung), wirken diese Zeilen ohne weiteres Zutun; ohne sie müsste man in dem
// Moment fünf Routen suchen und hoffen, keine zu übersehen.
//
// Was sie heute schon leisten: jede abgelehnte Prüfung landet im Audit (server.js:619-622), und
// der Unterschied zwischen „ungeschützt" und „geschützt, aber jeder hat das Recht" ist im
// Quelltext sichtbar statt nur in einem Dokument.
function register(app, { pool, requirePermission, logAudit, currentUser, isAdminReq, hasPermission }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const page = (req, max = 200) => ({
    offset: Math.max(0, parseInt(req.query.offset, 10) || 0),
    limit: Math.min(max, Math.max(1, parseInt(req.query.limit, 10) || 50)),
  });

  // --- Alerts (Kap. 69) --------------------------------------------------------------------------
  const ALERT_SELECT = `SELECT al.*, COALESCE(c.name, '') AS customer_name, COALESCE(ck.type, '') AS check_type
                          FROM rmm_alerts al LEFT JOIN customers c ON c.id = al.customer_id
                          LEFT JOIN rmm_checks ck ON ck.id = al.check_id`;
  const liveOrAll = (status) => (status === "all" ? "TRUE" : status === "resolved" ? "al.status = 'resolved'" : "al.status IN ('open','acknowledged','suppressed')");

  app.get("/api/customers/:id/alerts", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { offset, limit } = page(req);
    const { rows } = await pool.query(
      `${ALERT_SELECT} WHERE al.customer_id = $1 AND ${liveOrAll(String(req.query.status || ""))} AND ${alive("al.customer_id")}
        ORDER BY al.status = 'resolved', al.opened_at DESC LIMIT $2 OFFSET $3`,
      [req.params.id, limit, offset]
    );
    res.json({ items: rows, hasMore: rows.length === limit });
  });

  app.get("/api/rmm/alerts", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { offset, limit } = page(req);
    const customerId = intId(req.query.customer_id);
    const { rows } = await pool.query(
      `${ALERT_SELECT} WHERE ${liveOrAll(String(req.query.status || ""))} AND ${alive("al.customer_id")} ${customerId ? "AND al.customer_id = $3" : ""}
        ORDER BY CASE al.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, al.opened_at DESC
        LIMIT $1 OFFSET $2`,
      customerId ? [limit, offset, customerId] : [limit, offset]
    );
    res.json({ items: rows, hasMore: rows.length === limit });
  });

  app.post("/api/alerts/:id/:action", async (req, res) => {
    // hasOwnProperty: "constructor"/"__proto__" als :action trafen sonst den Objekt-Prototyp (Audit 2026-09-23).
    const t = Object.prototype.hasOwnProperty.call(ALERT_TRANSITIONS, req.params.action) ? ALERT_TRANSITIONS[req.params.action] : null;
    if (!t) return res.status(404).json({ error: "Unbekannte Aktion." });
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const actor = currentUser(req);
    const hours = Math.min(24 * 30, Math.max(1, parseInt(req.body?.hours, 10) || 24));
    const { rows } = await pool.query(
      `UPDATE rmm_alerts SET status = $2,
              acknowledged_at = CASE WHEN $2 = 'acknowledged' THEN now() ELSE acknowledged_at END,
              acknowledged_by = CASE WHEN $2 = 'acknowledged' THEN $3 ELSE acknowledged_by END,
              resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE resolved_at END,
              resolved_by = CASE WHEN $2 = 'resolved' THEN $3 ELSE resolved_by END,
              suppressed_until = CASE WHEN $2 = 'suppressed' THEN now() + ($4 || ' hours')::interval ELSE NULL END
        WHERE id = $1 AND status = ANY($5::text[]) RETURNING *`,
      [req.params.id, t.to, actor, String(hours), t.from]
    );
    if (rows.length === 0) return res.status(409).json({ error: "Dieser Übergang ist im aktuellen Zustand nicht möglich." });
    const a = rows[0];
    await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_alerts", entityName: a.device_name, action: `alert-${t.to}`,
      deviceId: a.general_device_id || undefined, detail: `${a.title}${t.to === "suppressed" ? ` für ${hours} h` : ""}`, actor });
    res.json(a);
  });

  // --- Checks (Kap. 66–68) ----------------------------------------------------------------------
  app.get("/api/rmm/checks", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT ck.*, COALESCE(c.name, '') AS customer_name,
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.check_id = ck.id AND al.status IN ('open','acknowledged')) AS open_alerts
         FROM rmm_checks ck LEFT JOIN customers c ON c.id = ck.customer_id
        WHERE ${aliveOrGlobal("ck.customer_id")}
        ORDER BY ck.customer_id NULLS FIRST, ck.name`
    );
    res.json({ items: rows, types: checks.CHECK_TYPES, severities: checks.SEVERITIES });
  });

  function checkBody(req) {
    const b = req.body || {};
    return {
      name: String(b.name || "").trim().slice(0, 120), type: String(b.type || ""),
      params: checks.normalizeParams(String(b.type || ""), b.params && typeof b.params === "object" ? b.params : {}),
      severity: String(b.severity || "warning"),
      failure_threshold: Number.isInteger(Number(b.failure_threshold)) ? Number(b.failure_threshold) : 3,
      enabled: b.enabled !== false,
      customer_id: b.customer_id === null || b.customer_id === undefined || b.customer_id === "" ? null : intId(b.customer_id),
      remediation: b.remediation && typeof b.remediation === "object" ? b.remediation : null,
    };
  }

  // Automatische Behebung (Kap. 71): ein einzelner Schritt wie in einem Job. Braucht das Recht,
  // Automatik zu bearbeiten, UND das Recht des Schritts selbst — die Behebung läuft später ohne
  // Menschen, also zählt die Prüfung jetzt. Geheime Parameter gehen hier nicht: eine Behebung
  // wird bei jedem Alarm neu erzeugt und hätte keinen Ort, an dem der Wert sicher wartet.
  // Prüfskript eines script_check (Review 2026-09-23, Befund 8): dieselben Regeln wie für Skripte
  // in Jobs und Behebungen — Version vorhanden und nicht archiviert, kundeneigenes Skript nur im
  // Check desselben Kunden, Recht zum Ausführen. Pflichtparameter ohne Vorgabe gehen nicht: ein
  // Prüflauf hat niemanden, der sie ausfüllt.
  async function checkScriptCheck(req, c) {
    if (c.type !== "script_check") return null;
    if (!hasPermission(req, "rmm.script.run")) return { error: "Für ein Prüfskript fehlt das Recht rmm.script.run.", status: 403 };
    const v = (await pool.query(
      `SELECT v.parameters, s.customer_id, s.archived_at FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
      [Number(c.params.versionId)])).rows[0];
    if (!v) return { error: "Skriptversion nicht gefunden." };
    if (v.archived_at) return { error: "Das Skript ist archiviert." };
    if (v.customer_id && v.customer_id !== c.customer_id) return { error: "Ein kundeneigenes Skript geht nur in einem Check desselben Kunden." };
    const missing = (v.parameters || []).filter((p) => p.required && p.default === undefined);
    if (missing.length) return { error: `Das Prüfskript hat Pflichtparameter ohne Vorgabe (${missing.map((p) => p.name).join(", ")}).` };
    return null;
  }

  async function prepareRemediation(req, raw, customerId) {
    if (!raw) return { remediation: null };
    if (!hasPermission(req, "rmm.automation.edit")) return { error: "Für eine automatische Behebung fehlt das Recht (rmm.automation.edit).", status: 403 };
    const versionLookup = async (id) => (id ? (await pool.query(
      `SELECT v.*, s.customer_id AS script_customer_id, s.archived_at FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
      [id])).rows[0] || null : null);
    const catalogLookup = async (id) => (Number.isInteger(id) && id > 0 ? (await pool.query(
      `SELECT * FROM rmm_software_catalog WHERE id = $1 AND archived_at IS NULL`, [id])).rows[0] || null : null);
    const prepared = await jobEngine.prepareSteps([raw], versionLookup, commandState, { catalogLookup });
    if (prepared.error) return { error: prepared.error.replace("Schritt 1: ", "Behebung: ") };
    if (Object.keys(prepared.secrets).length) return { error: "Behebung: geheime Parameter sind hier nicht möglich." };
    const step = prepared.steps[0];
    const def = commandState.commandDef(step.type);
    if (!hasPermission(req, def.permission)) return { error: `Für die Behebung „${def.label}" fehlt das Recht.`, status: 403 };
    if (step.type === "RUN_SCRIPT") {
      const v = await versionLookup(step.params.versionId);
      if (v.script_customer_id && v.script_customer_id !== customerId) return { error: "Behebung: kundeneigenes Skript passt nicht zum Check." };
    }
    if (step.catalogCustomerId && step.catalogCustomerId !== customerId) return { error: "Behebung: kundeneigenes Katalogpaket passt nicht zum Check." };
    return { remediation: step };
  }

  // Passt eine GESPEICHERTE Behebung (Schritt aus prepareRemediation) zum Kunden des Checks?
  // Fehlertext oder null. customerId null = Check für alle Kunden.
  async function remediationScopeError(step, customerId) {
    let owner = null, what = "";
    if (step.type === "RUN_SCRIPT") {
      const v = (await pool.query(
        `SELECT s.customer_id, s.name FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
        [Number(step.params?.versionId)])).rows[0];
      if (v && v.customer_id) { owner = v.customer_id; what = `das kundeneigene Skript „${v.name}“`; }
    }
    if (!owner && step.catalogCustomerId) { owner = step.catalogCustomerId; what = "ein kundeneigenes Katalogpaket"; }
    if (!owner || owner === customerId) return null;
    const name = (await pool.query(`SELECT name FROM customers WHERE id = $1`, [owner])).rows[0]?.name || `#${owner}`;
    return `Die Behebung nutzt ${what} von „${name}“. ${customerId === null ? "Für alle Kunden" : "Bei einem anderen Kunden"} ` +
      `liefe es auf fremden Geräten. Entferne zuerst die Behebung oder wähle ein Skript, das allen Kunden gehört.`;
  }

  app.post("/api/rmm/checks", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const c = checkBody(req);
    const err = checks.validateCheck(c);
    if (err) return res.status(400).json({ error: err });
    const sc = await checkScriptCheck(req, c);
    if (sc) return res.status(sc.status || 400).json({ error: sc.error });
    const rem = await prepareRemediation(req, c.remediation, c.customer_id);
    if (rem.error) return res.status(rem.status || 400).json({ error: rem.error });
    const { rows } = await pool.query(
      `INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled, created_by, remediation)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [c.customer_id, c.name, c.type, JSON.stringify(c.params), c.severity, c.failure_threshold, c.enabled, currentUser(req),
       rem.remediation ? JSON.stringify(rem.remediation) : null]
    );
    invalidateWatchCache();
    await logAudit(pool, { customerId: c.customer_id || undefined, entityType: "rmm_checks", entityName: c.name, action: "created", detail: `${c.type} ${JSON.stringify(c.params)}`, actor: currentUser(req) });
    res.json(rows[0]);
  });

  app.patch("/api/rmm/checks/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const cur = (await pool.query(`SELECT * FROM rmm_checks WHERE id = $1`, [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: "Check nicht gefunden." });
    const c = { ...cur, ...checkBody({ body: { ...cur, ...req.body } }) };
    const err = checks.validateCheck(c);
    if (err) return res.status(400).json({ error: err });
    if (req.body && (req.body.params || req.body.type || Object.prototype.hasOwnProperty.call(req.body, "customer_id"))) {
      const sc = await checkScriptCheck(req, c);
      if (sc) return res.status(sc.status || 400).json({ error: sc.error });
    }
    // Nur prüfen, wenn die Behebung mitgeschickt wurde — ein Umschalten "aktiv/aus" soll nicht an
    // einem Recht scheitern, das der Nutzer für die bestehende Behebung nicht hat.
    let remediation = cur.remediation;
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, "remediation")) {
      const rem = await prepareRemediation(req, c.remediation, c.customer_id);
      if (rem.error) return res.status(rem.status || 400).json({ error: rem.error });
      remediation = rem.remediation;
    } else if (remediation && (cur.customer_id ?? null) !== (c.customer_id ?? null)) {
      // Tiefe-Runde R2: der Kunde wechselt (auch auf "alle"), die gespeicherte Behebung bleibt.
      // Ein kundeneigenes Skript oder Katalogpaket liefe danach auf fremden Geräten — ablehnen,
      // nicht still entfernen: der Nutzer soll wissen, dass die Behebung dann fehlt.
      const scopeErr = await remediationScopeError(remediation, c.customer_id);
      if (scopeErr) return res.status(400).json({ error: scopeErr });
    }
    const { rows } = await pool.query(
      `UPDATE rmm_checks SET customer_id=$2, name=$3, type=$4, params=$5, severity=$6, failure_threshold=$7, enabled=$8, remediation=$9 WHERE id=$1 RETURNING *`,
      [cur.id, c.customer_id, c.name, c.type, JSON.stringify(c.params), c.severity, c.failure_threshold, c.enabled,
       remediation ? JSON.stringify(remediation) : null]
    );
    invalidateWatchCache();
    await logAudit(pool, { customerId: c.customer_id || undefined, entityType: "rmm_checks", entityName: c.name, action: "updated", detail: c.enabled ? "aktiv" : "deaktiviert", actor: currentUser(req) });
    res.json(rows[0]);
  });

  app.delete("/api/rmm/checks/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const { rows } = await pool.query(`DELETE FROM rmm_checks WHERE id = $1 RETURNING name, customer_id`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Check nicht gefunden." });
    invalidateWatchCache();
    await logAudit(pool, { customerId: rows[0].customer_id || undefined, entityType: "rmm_checks", entityName: rows[0].name, action: "deleted", detail: "offene Alerts bleiben, verlieren aber ihren Check", actor: currentUser(req) });
    res.status(204).end();
  });

  // --- Gruppen (Kap. 63–65) ---------------------------------------------------------------------
  app.get("/api/rmm/groups", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT g.*, COALESCE(c.name, '') AS customer_name FROM rmm_device_groups g LEFT JOIN customers c ON c.id = g.customer_id
        WHERE ${aliveOrGlobal("g.customer_id")}
        ORDER BY g.customer_id NULLS FIRST, g.name`
    );
    res.json({ items: rows, fields: deviceGroups.FIELDS, operators: deviceGroups.OPERATORS });
  });

  // Nicht im Auftrag genannt (der zählt :29, :39, :75, :136, :207), aber dieselbe Sorte Route:
  // beide liefern Gerätelisten über alle Kunden. Sie hier auszulassen hieße, in einem halben Jahr
  // dieselbe Suche noch einmal zu machen.
  app.get("/api/rmm/groups/:id/devices", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const group = (await pool.query(
      `SELECT g.* FROM rmm_device_groups g WHERE g.id = $1 AND ${aliveOrGlobal("g.customer_id")}`,
      [req.params.id]
    )).rows[0];
    if (!group) return res.status(404).json({ error: "Gruppe nicht gefunden." });
    const { offset, limit } = page(req, 500);
    const items = await monitor.groupMembers(pool, group, intId(req.query.customer_id));
    res.json({ total: items.length, items: items.slice(offset, offset + limit).map((d) => ({
      id: d.id, customer_id: d.customer_id, customer_name: d.customer_name, name: d.name, os: d.os, geraetetyp: d.geraetetyp,
      agent_version: d.agent.agent_version, last_heartbeat_at: d.agent.last_heartbeat_at, last_seen_at: d.agent.last_seen_at,
    })) });
  });

  // Vorschau ohne Speichern (Kap. 65: "37 Geräte betroffen" vor dem Ausführen).
  app.post("/api/rmm/groups/preview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const err = deviceGroups.validateRules(req.body?.rules);
    if (err) return res.status(400).json({ error: err });
    const snapshots = await monitor.loadSnapshots(pool, intId(req.body?.customer_id));
    const now = Date.now();
    const items = snapshots.filter((d) => deviceGroups.matchesGroup(req.body.rules, d, now));
    res.json({ total: items.length, sample: items.slice(0, 20).map((d) => ({ id: d.id, name: d.name, customer_name: d.customer_name })) });
  });

  app.post("/api/rmm/groups", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const name = String(req.body?.name || "").trim().slice(0, 120);
    const err = name ? deviceGroups.validateRules(req.body?.rules) : "Name fehlt.";
    if (err) return res.status(400).json({ error: err });
    const { rows } = await pool.query(
      `INSERT INTO rmm_device_groups (customer_id, name, rules, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [intId(req.body?.customer_id), name, JSON.stringify(req.body.rules), currentUser(req)]
    );
    monitor.invalidateGroupCache();
    await logAudit(pool, { entityType: "rmm_device_groups", entityName: name, action: "created", detail: JSON.stringify(req.body.rules).slice(0, 300), actor: currentUser(req) });
    res.json(rows[0]);
  });

  app.patch("/api/rmm/groups/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const cur = (await pool.query(`SELECT * FROM rmm_device_groups WHERE id = $1`, [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: "Gruppe nicht gefunden." });
    const name = String(req.body?.name ?? cur.name).trim().slice(0, 120);
    const rules = req.body?.rules ?? cur.rules;
    const err = name ? deviceGroups.validateRules(rules) : "Name fehlt.";
    if (err) return res.status(400).json({ error: err });
    const { rows } = await pool.query(`UPDATE rmm_device_groups SET name = $2, rules = $3 WHERE id = $1 RETURNING *`, [cur.id, name, JSON.stringify(rules)]);
    monitor.invalidateGroupCache();
    await logAudit(pool, { entityType: "rmm_device_groups", entityName: name, action: "updated", detail: JSON.stringify(rules).slice(0, 300), actor: currentUser(req) });
    res.json(rows[0]);
  });

  app.delete("/api/rmm/groups/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const { rows } = await pool.query(`DELETE FROM rmm_device_groups WHERE id = $1 RETURNING name`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Gruppe nicht gefunden." });
    monitor.invalidateGroupCache();
    await logAudit(pool, { entityType: "rmm_device_groups", entityName: rows[0].name, action: "deleted", actor: currentUser(req) });
    res.status(204).end();
  });

  // --- Globale Übersicht (Kap. 117) — fertige Zähler, keine Geräteliste ---------------------------
  app.get("/api/rmm/overview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const [agents, alerts, groups, checksRes, matrix] = await Promise.all([
      pool.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'quarantined')::int AS quarantined,
                count(*) FILTER (WHERE general_device_id IS NULL)::int AS unlinked,
                count(*) FILTER (WHERE COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) > now() - interval '10 minutes')::int AS online,
                count(*) FILTER (WHERE COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) < now() - interval '30 minutes' OR last_seen_at IS NULL)::int AS offline,
                -- Agenten ohne Gerät stehen in keiner Geräteliste; die Kachel nennt sie getrennt,
                -- damit ihre Zahl zur verlinkten Liste "Alle Geräte" passt.
                count(*) FILTER (WHERE general_device_id IS NULL AND (COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) < now() - interval '30 minutes' OR last_seen_at IS NULL))::int AS offline_unlinked,
                count(*) FILTER (WHERE heartbeat_state = 'pending_reboot')::int AS pending_reboot,
                count(*) FILTER (WHERE service_mode)::int AS service_mode,
                array_remove(array_agg(DISTINCT agent_version), NULL) AS versions
           FROM rmm_agents WHERE status <> 'revoked' AND ${alive("customer_id")}`
      ),
      pool.query(
        `SELECT severity, count(*)::int AS n FROM rmm_alerts WHERE status IN ('open','acknowledged') AND ${alive("customer_id")} GROUP BY severity`
      ),
      pool.query(`SELECT * FROM rmm_device_groups WHERE ${aliveOrGlobal("customer_id")} ORDER BY name`),
      pool.query(`SELECT count(*)::int AS n FROM rmm_checks WHERE enabled AND ${aliveOrGlobal("customer_id")}`),
      pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`),
    ]);
    const perCustomer = await pool.query(
      `SELECT c.id, c.name,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = c.id AND a.status <> 'revoked') AS agents,
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged')) AS open_alerts,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = c.id AND a.status <> 'revoked' AND a.general_device_id IS NULL) AS unlinked,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = c.id AND a.status <> 'revoked'
                 AND (COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at) < now() - interval '30 minutes' OR a.last_seen_at IS NULL)) AS offline
         FROM customers c WHERE c.deleted_at IS NULL AND EXISTS (SELECT 1 FROM rmm_agents a WHERE a.customer_id = c.id) ORDER BY c.name`
    );
    // Gruppen nacheinander, aber aus dem 60-s-Cache — der Schnappschuss wird je Gruppe höchstens
    // einmal pro Minute geladen.
    const groupCounts = [];
    for (const g of groups.rows) {
      groupCounts.push({ id: g.id, name: g.name, customer_id: g.customer_id, count: (await monitor.groupMembers(pool, g, null)).length });
    }
    res.json({
      agents: agents.rows[0],
      alerts: Object.fromEntries(alerts.rows.map((r) => [r.severity, r.n])),
      groups: groupCounts,
      checks: checksRes.rows[0].n,
      matrix: matrix.rows[0],
      customers: perCustomer.rows,
    });
  });
}

module.exports = { register };
