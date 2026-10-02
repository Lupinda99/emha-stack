// Automatik „Ereignis → Bedingung → Aktionen“ — Routen (Paket P5 automation, Migration 075).
//
//   rmm.view             Regeln, Läufe, Vorlagen und Trockenlauf ansehen
//   rmm.automation.edit  anlegen, ändern, löschen
//   + das Recht jeder Aktion (Skript ausführen, Dienste steuern, Wecken, Jobs, Benachrichtigungen,
//     Alarme/Wartung, Doku schreiben) — die Regel läuft später ohne Menschen, die Prüfung beim
//     Anlegen ist die, die zählt (wie bei Jobs, jobs-routes.js).
//   + rmm.mass.unlimited für Regeln „alle Kunden" (customer_id NULL) — anlegen UND ändern.
//
// Kundenbindung: kundeneigene Skripte, Jobs und Benachrichtigungsregeln gehen nur in eine Regel
// DESSELBEN Kunden; eine Regel für alle Kunden darf nur Globales benutzen.
// Geheimnisse (Webhook-/Kanaladresse, geheime Skriptparameter) gehen nie zurück an die Oberfläche —
// nur, DASS etwas gespeichert ist (storedSecrets) und der Host.
"use strict";
const nodeCrypto = require("crypto");
const commandState = require("./command-state");
const jobEngine = require("./job-engine");
const R = require("./lib/automation-rules");
const engine = require("./lib/automation-engine");
const ssrf = require("./lib/ssrf");

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const newKey = () => nodeCrypto.randomBytes(6).toString("hex");
  const versionLookup = async (id) => (id ? (await pool.query(
    `SELECT v.*, s.language, s.archived_at, s.customer_id AS script_customer_id, s.name AS script_name FROM rmm_script_versions v
       JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`, [id])).rows[0] || null : null);

  // Recht, das eine Aktion beim Anlegen/Ändern/Einschalten verlangt (Befehle: das des Befehlstyps).
  const permOf = (a) => {
    const type = R.commandTypeOf(a);
    return type ? commandState.commandDef(type).permission : (R.ACTION_KINDS[a.kind] || {}).perm || null;
  };
  // Erste Aktion, deren Recht dem Nutzer fehlt → Fehlertext, sonst null.
  const missingActionPerm = (req, actions) => {
    for (let i = 0; i < (actions || []).length; i++) {
      const a = actions[i];
      const perm = permOf(a);
      if (perm && !hasPermission(req, perm)) return `Aktion ${i + 1}: für „${(R.ACTION_KINDS[a.kind] || {}).label || a.kind}" fehlt das Recht (${perm}).`;
    }
    return null;
  };

  // Regel aus dem Request prüfen (ablehnend, vor dem Persistieren). existing = gespeicherte Zeile beim Ändern.
  async function readRule(req, existing = null) {
    const oldSecrets = existing ? engine.openSecrets(existing) : {};
    const knownKeys = new Set(existing ? (existing.actions || []).map((a) => a.key) : []);
    const v = R.validateRule(req.body, { existingSecrets: oldSecrets, knownKeys, newKey, ssrf: { isBlockedHostname: ssrf.isBlockedHostname, isBlockedIp: ssrf.isBlockedIp } });
    if (v.error) return { error: v.error };
    const rule = v.value;
    const unlimited = hasPermission(req, "rmm.mass.unlimited");
    if (!rule.customerId && !unlimited) return { status: 403, error: "Regeln für alle Kunden darf nur anlegen, wer das Recht „Massen-Neustarts ohne Obergrenze“ (rmm.mass.unlimited) hat — sonst bitte einen Kunden wählen." };
    if (existing && !existing.customer_id && !unlimited) return { status: 403, error: "Eine Regel für alle Kunden ändert nur, wer das Recht rmm.mass.unlimited hat." };
    if (rule.customerId) {
      const c = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [rule.customerId]);
      if (!c.rowCount) return { status: 404, error: "Kunde nicht gefunden." };
    }
    const secrets = { ...rule.secrets };
    const missing = missingActionPerm(req, rule.actions);
    if (missing) return { status: 403, error: missing };
    for (let i = 0; i < rule.actions.length; i++) {
      const a = rule.actions[i];
      const n = `Aktion ${i + 1}`;
      if (a.kind === "run_script") {
        const raw = (Array.isArray(req.body.actions) ? req.body.actions[i] : null) || {};
        const rawArgs = raw.params && raw.params.args && typeof raw.params.args === "object" ? raw.params.args : {};
        // Dieselbe Prüfung wie Job-Schritte (job-engine.prepareSteps): Version samt SHA, Parameter,
        // geheime Werte getrennt; ein gespeicherter geheimer Wert gilt weiter, solange derselbe
        // Schlüssel dasselbe Skript ausführt.
        const oldAction = existing ? (existing.actions || []).find((x) => x.key === a.key && x.kind === "run_script") : null;
        const prepared = await jobEngine.prepareSteps(
          [{ key: oldAction ? a.key : undefined, type: "RUN_SCRIPT", scriptVersionId: a.params.scriptVersionId, args: rawArgs }],
          versionLookup, commandState,
          { existing: oldAction ? { steps: [{ key: a.key, type: "RUN_SCRIPT", params: { versionId: oldAction.params.scriptVersionId } }], secrets: oldSecrets } : null });
        if (prepared.error) return { error: `${n}: ${prepared.error.replace(/^Schritt 1: /, "")}` };
        const step = prepared.steps[0];
        const ver = await versionLookup(step.params.versionId);
        if (ver.archived_at) return { error: `${n}: das Skript ist archiviert.` };
        if (ver.script_customer_id && ver.script_customer_id !== rule.customerId) return { error: `${n}: ein kundeneigenes Skript geht nur in einer Regel desselben Kunden.` };
        // Nur die NICHT geheimen Werte stehen in der Regel; geheime liegen verschlüsselt je Schlüssel.
        a.params = { scriptVersionId: ver.id, sha256: ver.sha256, args: step.params.args || {} };
        const sec = prepared.secrets[step.key];
        if (sec && Object.keys(sec).length) secrets[a.key] = sec;
        else delete secrets[a.key];
      }
      if (a.kind === "run_job") {
        const job = (await pool.query(`SELECT id, customer_id FROM rmm_jobs WHERE id = $1`, [a.params.jobId])).rows[0];
        if (!job) return { status: 404, error: `${n}: Job nicht gefunden.` };
        if (job.customer_id && job.customer_id !== rule.customerId) return { error: `${n}: ein kundeneigener Job geht nur in einer Regel desselben Kunden.` };
      }
      if (a.kind === "notify" && a.params.ruleId) {
        const nr = (await pool.query(`SELECT id, customer_id FROM rmm_notification_rules WHERE id = $1`, [a.params.ruleId])).rows[0];
        if (!nr) return { status: 404, error: `${n}: Benachrichtigungsregel nicht gefunden.` };
        if (nr.customer_id && nr.customer_id !== rule.customerId) return { error: `${n}: eine kundeneigene Benachrichtigungsregel geht nur in einer Regel desselben Kunden.` };
      }
    }
    return { ...rule, secrets };
  }

  const auditRule = (req, action, row, detail) => logAudit(pool, {
    customerId: row.customer_id || undefined, entityType: "rmm_automation_rules", entityName: row.name, action,
    actor: currentUser(req), detail: String(detail || "").slice(0, 1000),
  });
  const describe = (r) => `${R.triggerLabel(r.trigger.event)}${r.conditions.length ? ` wenn ${r.conditions.map(R.describeCondition).join(" und ")}` : ""} → ${R.describeActions(r.actions)}`
    + ` · Abstand ${r.cooldownMinutes ?? r.cooldown_minutes} min, höchstens ${r.maxPerHour ?? r.max_per_hour}/h${(r.enabled ?? true) ? "" : " · aus"}`;

  // Was die Oberfläche über eine Regel sehen darf: ohne secret_args, mit den Namen gespeicherter Geheimnisse.
  function publicRule(row) {
    const stored = engine.openSecrets(row);
    const out = { ...row };
    delete out.secret_args;
    out.actions = (row.actions || []).map((a) => ({ ...a, storedSecrets: stored[a.key] ? Object.keys(stored[a.key]) : [] }));
    out.triggerLabel = R.triggerLabel(row.trigger && row.trigger.event);
    out.actionsText = R.describeActions(row.actions);
    return out;
  }

  // Notaus-Stufe global aus? (Hinweis in der Liste.)
  async function flagHint() {
    const halt = await require("./lib/command-guard").haltState(pool, { customer_id: null, location_id: null, general_device_id: null });
    if (halt.all) return "Notaus ist aktiv: Automatik-Regeln laufen nicht (jeder Lauf wird mit Grund übersprungen).";
    if (halt.scripts) return "Die Notaus-Stufe „Skripte und Automatik“ ist aktiv (Funktionsschalter automation_commands): Regeln laufen nicht, jeder Lauf wird mit Grund übersprungen.";
    return "";
  }

  app.get("/api/rmm/automation/meta", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const templates = [];
    for (const t of R.TEMPLATES) {
      const rule = JSON.parse(JSON.stringify(t.rule));
      let available = true;
      let hint = "";
      if (t.requires && t.requires.library) {
        const s = (await pool.query(
          `SELECT v.id AS version_id, v.parameters FROM rmm_scripts s
             JOIN LATERAL (SELECT * FROM rmm_script_versions WHERE script_id = s.id ORDER BY version DESC LIMIT 1) v ON true
            WHERE s.library_id = $1 AND s.archived_at IS NULL AND s.customer_id IS NULL ORDER BY s.id LIMIT 1`, [t.requires.library])).rows[0];
        if (s) {
          for (const a of rule.actions) if (a.kind === "run_script") a.params.scriptVersionId = s.version_id;
        } else {
          available = false;
          hint = `Erst das Bibliotheksskript „${t.requires.label}“ übernehmen (Skripte und Bibliothek › Bibliothek).`;
        }
      }
      templates.push({ id: t.id, title: t.title, available, hint, rule });
    }
    res.json({ ...R.publicMeta(), templates, flagHint: await flagHint() });
  });

  app.get("/api/rmm/automation/rules", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = intId(req.query.customerId);
    const { rows } = await pool.query(
      `SELECT r.*, c.name AS customer_name,
              (SELECT count(*)::int FROM rmm_automation_runs x WHERE x.rule_id = r.id AND x.started_at > now() - interval '24 hours' AND x.status <> 'skipped') AS runs_24h,
              (SELECT count(*)::int FROM rmm_automation_runs x WHERE x.rule_id = r.id AND x.started_at > now() - interval '24 hours' AND x.status = 'failed') AS failed_24h,
              (SELECT count(*)::int FROM rmm_automation_runs x WHERE x.rule_id = r.id AND x.started_at > now() - interval '24 hours' AND x.status = 'skipped') AS skipped_24h,
              l.id AS last_id, l.status AS last_status, l.started_at AS last_started_at
         FROM rmm_automation_rules r
         LEFT JOIN customers c ON c.id = r.customer_id
         LEFT JOIN LATERAL (SELECT id, status, started_at FROM rmm_automation_runs WHERE rule_id = r.id ORDER BY started_at DESC LIMIT 1) l ON true
        WHERE (r.customer_id IS NULL OR c.deleted_at IS NULL)
          AND ($1::int IS NULL OR r.customer_id IS NULL OR r.customer_id = $1)
        ORDER BY lower(r.name), r.id`, [customerId]);
    res.json({ items: rows.map(publicRule), flagHint: await flagHint() });
  });

  async function loadRule(id) {
    return id ? (await pool.query(
      `SELECT r.*, c.name AS customer_name FROM rmm_automation_rules r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.id = $1 AND (r.customer_id IS NULL OR c.deleted_at IS NULL)`, [id])).rows[0] || null : null;
  }

  app.get("/api/rmm/automation/rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const row = await loadRule(intId(req.params.id));
    if (!row) return res.status(404).json({ error: "Regel nicht gefunden." });
    const out = publicRule(row);
    // Skript-Aktionen mit Name und Parametern der Version (der Editor kennt sonst nur die neueste).
    for (const a of out.actions) {
      if (a.kind !== "run_script") continue;
      const v = await versionLookup(a.params.scriptVersionId);
      if (v) a.script = { name: v.script_name, version: v.version, parameters: v.parameters };
    }
    res.json(out);
  });

  app.get("/api/rmm/automation/rules/:id/runs", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const row = await loadRule(intId(req.params.id));
    if (!row) return res.status(404).json({ error: "Regel nicht gefunden." });
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const { rows } = await pool.query(
      `SELECT x.id, x.event_type, x.started_at, x.finished_at, x.status, x.steps, x.reason, x.customer_id, x.general_device_id, x.agent_id,
              gd.name AS device_name, c.name AS customer_name, count(*) OVER ()::int AS total
         FROM rmm_automation_runs x
         LEFT JOIN general_devices gd ON gd.id = x.general_device_id
         LEFT JOIN customers c ON c.id = x.customer_id
        WHERE x.rule_id = $1 AND (x.customer_id IS NULL OR c.deleted_at IS NULL)
        ORDER BY x.started_at DESC, x.id DESC LIMIT $2 OFFSET $3`, [row.id, limit, offset]);
    res.json({
      total: rows.length ? rows[0].total : 0,
      items: rows.map(({ total, ...r }) => ({ ...r, eventLabel: R.triggerLabel(r.event_type) })),
    });
  });

  app.post("/api/rmm/automation/rules", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const r = await readRule(req);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    const actor = currentUser(req);
    const row = (await pool.query(
      `INSERT INTO rmm_automation_rules (customer_id, name, description, enabled, trigger, conditions, actions, secret_args,
                                         cooldown_minutes, max_per_hour, stop_on_error, run_in_maintenance, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $13) RETURNING *`,
      [r.customerId, r.name, r.description, r.enabled, JSON.stringify(r.trigger), JSON.stringify(r.conditions), JSON.stringify(r.actions),
       engine.sealSecrets(r.customerId, r.secrets), r.cooldownMinutes, r.maxPerHour, r.stopOnError, r.runInMaintenance, actor])).rows[0];
    await auditRule(req, "automation-rule-created", row, describe(r));
    res.status(201).json({ id: row.id });
  });

  app.put("/api/rmm/automation/rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    const r = await readRule(req, existing);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    // Kundenwechsel: geheime Werte hängen per AAD am Kunden — neu versiegelt mit dem neuen Kunden.
    const row = (await pool.query(
      `UPDATE rmm_automation_rules SET customer_id = $2, name = $3, description = $4, enabled = $5, trigger = $6::jsonb, conditions = $7::jsonb,
              actions = $8::jsonb, secret_args = $9, cooldown_minutes = $10, max_per_hour = $11, stop_on_error = $12, run_in_maintenance = $13,
              updated_by = $14, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [existing.id, r.customerId, r.name, r.description, r.enabled, JSON.stringify(r.trigger), JSON.stringify(r.conditions), JSON.stringify(r.actions),
       engine.sealSecrets(r.customerId, r.secrets), r.cooldownMinutes, r.maxPerHour, r.stopOnError, r.runInMaintenance, currentUser(req)])).rows[0];
    await auditRule(req, "automation-rule-updated", row, describe(r));
    res.json({ ok: true });
  });

  // Nur Ein/Aus (Schalter in der Liste) — dieselben Rechte wie Ändern.
  app.post("/api/rmm/automation/rules/:id/enabled", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!existing.customer_id && !hasPermission(req, "rmm.mass.unlimited")) return res.status(403).json({ error: "Eine Regel für alle Kunden ändert nur, wer das Recht rmm.mass.unlimited hat." });
    if (typeof (req.body || {}).enabled !== "boolean") return res.status(400).json({ error: "enabled fehlt." });
    // Einschalten setzt die Aktionen in Gang — dieselbe Rechteprüfung wie Ändern (Review rl-w1). Ausschalten geht immer.
    if (req.body.enabled && !existing.enabled) {
      const missing = missingActionPerm(req, existing.actions);
      if (missing) return res.status(403).json({ error: missing });
    }
    const row = (await pool.query(
      `UPDATE rmm_automation_rules SET enabled = $2, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *`,
      [existing.id, req.body.enabled, currentUser(req)])).rows[0];
    await auditRule(req, req.body.enabled ? "automation-rule-enabled" : "automation-rule-disabled", row, req.body.enabled ? "eingeschaltet" : "ausgeschaltet");
    res.json({ ok: true, enabled: row.enabled });
  });

  app.delete("/api/rmm/automation/rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!existing.customer_id && !hasPermission(req, "rmm.mass.unlimited")) return res.status(403).json({ error: "Eine Regel für alle Kunden löscht nur, wer das Recht rmm.mass.unlimited hat." });
    await pool.query(`DELETE FROM rmm_automation_rules WHERE id = $1`, [existing.id]);
    await auditRule(req, "automation-rule-deleted", existing, `${R.triggerLabel(existing.trigger.event)} → ${R.describeActions(existing.actions)}`);
    res.json({ ok: true });
  });

  // Trockenlauf: Auslöser, Kunde und Bedingungen gegen die letzten 100 Ereignisse — keine Aktion.
  app.post("/api/rmm/automation/dry-run", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const b = req.body || {};
    const v = R.validateRule({ ...b, name: b.name || "Trockenlauf", actions: [{ kind: "create_ticket", params: {} }] }, { newKey });
    if (v.error) return res.status(400).json({ error: v.error });
    res.json(await engine.dryRun(pool, v.value));
  });
}

module.exports = { register };
