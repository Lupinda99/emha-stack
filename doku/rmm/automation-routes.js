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
//
// Bedenkzeit (lib/rmm-hold.js, kind 'automation_rule', Migration 078): eine Regel mit Geräte-Aktion
// läuft später ohne Menschen — deshalb wartet ihr Anlegen, Einschalten und jede Änderung an Auslöser,
// Bedingungen, Aktionen oder Kunde, wenn ein betroffener Kunde die Bedenkzeit an hat (Muster wie Checks
// und Jobs: geschrieben wird gleich MIT hold_id, kein Moment ohne Bedenkzeit). Eine Regel für alle
// Kunden betrifft jeden Kunden — sie wartet, sobald irgendein Kunde die Bedenkzeit an hat (der strengere
// Weg). Ein Abbruch schaltet die Regel aus.
// Neustart-Schleife (Review rl-w1, Befund 7): ein Job mit Neustart-Schritt auf „Neustart erkannt“,
// „offline“ oder „online“ wird abgelehnt; für Skripte gilt die 24-h-Sperrfrist (automation-rules.loopRisk).
// Geheimnisse (Webhook-/Kanaladresse, geheime Skriptparameter) gehen nie zurück an die Oberfläche —
// nur, DASS etwas gespeichert ist (storedSecrets) und der Host.
"use strict";
const nodeCrypto = require("crypto");
const commandState = require("./command-state");
const jobEngine = require("./job-engine");
const R = require("../lib/automation-rules");
const engine = require("../lib/automation-engine");
const ssrf = require("../lib/ssrf");
const rmmHold = require("../lib/rmm-hold");
const commandGuard = require("../lib/command-guard");
const { scopeOf, allows, unrestricted, requireUnrestricted } = require("../lib/rmm-scope");
const ruleOrphans = require("../lib/rule-orphans");
const { responsibleOf } = require("../lib/owner-scope");

// Kundenkreis: Regeln für alle Kunden lesen Beschränkte mit, ändern nur Unbeschränkte (die Regel ist
// sichtbar, darum keine 404, sondern ein klares Nein).
const GLOBAL_RULE_LOCKED = "Eine Regel für alle Kunden ändert nur ein Konto ohne Kundenbeschränkung.";

// JSON mit sortierten Schlüsseln — für „hat sich am Riskanten etwas geändert?“.
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v === undefined ? null : v);
}

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, ownerSession = () => null }) {
  const session = () => { try { return ownerSession() || null; } catch { return null; } };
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
  // „Job starten“ verlangt zusätzlich das Recht JEDES Job-Schritts — wie der Lauf von Hand
  // (jobs-routes.js POST …/run); sonst ließe eine Regel einen fremden PowerShell-Job laufen (Audit C1).
  const missingActionPerm = async (req, actions) => {
    for (let i = 0; i < (actions || []).length; i++) {
      const a = actions[i];
      const perm = permOf(a);
      if (perm && !hasPermission(req, perm)) return `Aktion ${i + 1}: für „${(R.ACTION_KINDS[a.kind] || {}).label || a.kind}“ fehlt das Recht (${perm}).`;
      if (a.kind === "run_job" && a.params && a.params.jobId) {
        const job = (await pool.query(`SELECT steps FROM rmm_jobs WHERE id = $1`, [a.params.jobId])).rows[0];
        for (const s of (job && Array.isArray(job.steps) ? job.steps : [])) {
          const def = commandState.commandDef(s && s.type);
          if (!def || !hasPermission(req, def.permission)) return `Aktion ${i + 1}: für den Job-Schritt „${def ? def.label : (s && s.type)}“ fehlt das Recht${def ? ` (${def.permission})` : ""}.`;
        }
      }
    }
    return null;
  };

  // Kundenkreis (Review W4 doku Nr. 6): Job und Benachrichtigungsregel einer Aktion nur im Kreis des
  // Aufrufers (global oder eigener Kunde). Ein fremder gilt wie ein unbekannter — gleiche 404, gleicher
  // Text — und das VOR missingActionPerm, das sonst Schritte und Rechte des fremden Jobs nennen würde.
  const missingRef = async (req, actions) => {
    const sc = scopeOf(req);
    for (let i = 0; i < (actions || []).length; i++) {
      const a = actions[i];
      const p = (a && a.params) || {};
      if (a.kind === "run_job" && p.jobId
        && !(await pool.query(`SELECT 1 FROM rmm_jobs WHERE id = $1 AND ${sc.sqlOrGlobal("customer_id")}`, [p.jobId])).rowCount) {
        return `Aktion ${i + 1}: Job nicht gefunden.`;
      }
      if (a.kind === "notify" && p.ruleId
        && !(await pool.query(`SELECT 1 FROM rmm_notification_rules WHERE id = $1 AND ${sc.sqlOrGlobal("customer_id")}`, [p.ruleId])).rowCount) {
        return `Aktion ${i + 1}: Benachrichtigungsregel nicht gefunden.`;
      }
      // Nachzug 2 (Review Nr. 5): Skriptversion samt Skript nur im Kreis oder global — derselbe Text wie
      // prepareSteps für eine unbekannte Version, und vor prepareSteps (Parameter, „kundeneigenes Skript“).
      if (a.kind === "run_script" && p.scriptVersionId != null
        && !(await pool.query(`SELECT 1 FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id
                                 WHERE v.id = $1 AND ${sc.sqlOrGlobal("s.customer_id")}`, [p.scriptVersionId])).rowCount) {
        return `Aktion ${i + 1}: Skriptversion nicht gefunden.`;
      }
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
    const sc = scopeOf(req);
    if (existing && !existing.customer_id && !unrestricted(sc, "global-aendern")) return { status: 403, error: GLOBAL_RULE_LOCKED };
    if (!allows(sc, rule.customerId)) return { status: 404, error: "Kunde nicht gefunden." };
    const unlimited = hasPermission(req, "rmm.mass.unlimited");
    if (!rule.customerId && !unlimited) return { status: 403, error: "Regeln für alle Kunden darf nur anlegen, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat — sonst bitte einen Kunden wählen." };
    if (existing && !existing.customer_id && !unlimited) return { status: 403, error: "Eine Regel für alle Kunden ändert nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat." };
    if (rule.customerId) {
      const c = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [rule.customerId]);
      if (!c.rowCount) return { status: 404, error: "Kunde nicht gefunden." };
    }
    const secrets = { ...rule.secrets };
    const foreign = await missingRef(req, rule.actions);
    if (foreign) return { status: 404, error: foreign };
    const missing = await missingActionPerm(req, rule.actions);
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
    const loop = await loopError(rule);
    if (loop) return { error: loop };
    return { ...rule, secrets };
  }

  // Neustart-Schleife: ein Job, der neu startet, auf einen Auslöser, den ein Neustart erzeugt → ablehnen.
  // Auch beim Einschalten einer älteren Regel (der Job kann sich seitdem geändert haben).
  async function loopError(rule) {
    const event = rule.trigger && rule.trigger.event;
    if (!R.LOOP_TRIGGERS.includes(event)) return null;
    const cooldown = rule.cooldownMinutes !== undefined ? rule.cooldownMinutes : rule.cooldown_minutes;
    if (R.loopRisk(rule) && cooldown < R.LOOP_COOLDOWN_MINUTES) {
      return `Schleifenschutz: „${R.triggerLabel(event)}“ mit Skript oder Job braucht einen Abstand je Gerät von mindestens ${R.LOOP_COOLDOWN_MINUTES} Minuten (24 Stunden).`;
    }
    const actions = rule.actions || [];
    for (let i = 0; i < actions.length; i++) {
      if (actions[i].kind !== "run_job") continue;
      const job = (await pool.query(`SELECT name, steps FROM rmm_jobs WHERE id = $1`, [actions[i].params.jobId])).rows[0];
      if (job && (Array.isArray(job.steps) ? job.steps : []).some((s) => s && commandGuard.isPowerCommand(s.type, s.params || {}))) {
        return `Aktion ${i + 1}: Neustart-Schleife — der Job „${job.name}“ startet das Gerät neu, und „${R.triggerLabel(event)}“ löste die Regel danach wieder aus. Einen anderen Auslöser oder einen Job ohne Neustart wählen.`;
      }
    }
    return null;
  }

  // --- Bedenkzeit ------------------------------------------------------------------------------------
  // Braucht diese Fassung die Bedenkzeit? Nur eingeschaltete Regeln mit Geräte-Aktion, nur wenn ein
  // betroffener Kunde sie an hat (Regel für alle Kunden: irgendein Kunde).
  async function ruleRisk(customerId, actions, enabled) {
    if (!enabled || !R.hasDeviceAction(actions)) return null;
    const ids = customerId ? [customerId] : (await pool.query(`SELECT customer_id FROM rmm_hold_settings WHERE enabled`)).rows.map((r) => r.customer_id);
    return (await rmmHold.enabledCustomers(pool, ids)).size ? { riskClass: "automation-rule" } : null;
  }
  // write(holdId) schreibt die Regel gleich MIT hold_id und liefert die Zeile.
  async function holdRule(req, rule, write) {
    let result;
    const { hold } = await rmmHold.createHold(pool, {
      kind: "automation_rule", customerId: rule.customerId !== undefined ? rule.customerId : rule.customer_id, riskClass: "automation-rule",
      requestedBy: currentUser(req), summary: `Automatik-Regel „${rule.name}“ (${R.describeActions(rule.actions)})`.slice(0, 500),
      detail: { trigger: rule.trigger && rule.trigger.event },
    }, { logAudit, attach: async (h) => { result = await write(h.id); } });
    return { result, hold };
  }
  // Änderung am Riskanten: Auslöser, Bedingungen, Aktionen (samt geheimer Werte), Kunde oder Einschalten.
  function riskyChange(existing, r) {
    const before = { c: existing.customer_id || null, t: existing.trigger, k: existing.conditions, a: existing.actions, s: engine.openSecrets(existing) };
    const after = { c: r.customerId || null, t: r.trigger, k: r.conditions, a: r.actions, s: r.secrets };
    return stable(before) !== stable(after) || (!existing.enabled && r.enabled);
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
    const halt = await commandGuard.haltState(pool, { customer_id: null, location_id: null, general_device_id: null });
    if (halt.all) return "Notaus ist aktiv: Regeln mit Geräte-Aktion laufen nicht (jeder Lauf wird mit Grund übersprungen); reine Ticket- und Benachrichtigungsregeln laufen weiter.";
    if (halt.scripts) return "Die Notaus-Stufe „Skripte und Automatik“ ist aktiv (Funktionsschalter automation_commands): Regeln mit Geräte-Aktion laufen nicht, jeder Lauf wird mit Grund übersprungen; reine Ticket- und Benachrichtigungsregeln laufen weiter.";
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
              l.id AS last_id, l.status AS last_status, l.started_at AS last_started_at, h.hold_until
         FROM rmm_automation_rules r
         LEFT JOIN customers c ON c.id = r.customer_id
         LEFT JOIN rmm_holds h ON h.id = r.hold_id AND h.status = 'waiting'
         LEFT JOIN LATERAL (SELECT id, status, started_at FROM rmm_automation_runs WHERE rule_id = r.id ORDER BY started_at DESC LIMIT 1) l ON true
        WHERE (r.customer_id IS NULL OR c.deleted_at IS NULL)
          AND ($1::int IS NULL OR r.customer_id IS NULL OR r.customer_id = $1) AND ${scopeOf(req).sqlOrGlobal("r.customer_id")}
        ORDER BY lower(r.name), r.id`, [customerId]);
    // Verwaist (A4): Verantwortlicher gesetzt, Konto nicht mehr im Verzeichnis — die Regel läuft dann nicht.
    const orphans = await ruleOrphans.orphansOf(rows, session());
    res.json({
      can_adopt: unrestricted(scopeOf(req), "regel-uebernehmen"),
      items: rows.map((r) => ({ ...publicRule(r), orphan: orphans.get(r.id) })), flagHint: await flagHint(),
    });
  });

  // sc: Kundenkreis — Regel eines fremden Kunden ist „nicht gefunden", globale Regeln bleiben lesbar.
  async function loadRule(id, sc) {
    return id ? (await pool.query(
      `SELECT r.*, c.name AS customer_name, h.hold_until FROM rmm_automation_rules r LEFT JOIN customers c ON c.id = r.customer_id
         LEFT JOIN rmm_holds h ON h.id = r.hold_id AND h.status = 'waiting'
        WHERE r.id = $1 AND (r.customer_id IS NULL OR c.deleted_at IS NULL) AND ${sc.sqlOrGlobal("r.customer_id")}`, [id])).rows[0] || null : null;
  }

  app.get("/api/rmm/automation/rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const row = await loadRule(intId(req.params.id), scopeOf(req));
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
    const row = await loadRule(intId(req.params.id), scopeOf(req));
    if (!row) return res.status(404).json({ error: "Regel nicht gefunden." });
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const { rows } = await pool.query(
      `SELECT x.id, x.event_type, x.started_at, x.finished_at, x.status, x.steps, x.reason, x.customer_id, x.general_device_id, x.agent_id,
              gd.name AS device_name, c.name AS customer_name, count(*) OVER ()::int AS total
         FROM rmm_automation_runs x
         LEFT JOIN general_devices gd ON gd.id = x.general_device_id
         LEFT JOIN customers c ON c.id = x.customer_id
        WHERE x.rule_id = $1 AND (x.customer_id IS NULL OR c.deleted_at IS NULL) AND ${scopeOf(req).sql("x.customer_id")}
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
    // Verantwortlicher (Nachzug 2, N2/N3): wer anlegt, ändert oder schaltet — danach prüft der Takt den Kreis.
    const resp = responsibleOf(req, currentUser);
    const insert = async (holdId) => (await pool.query(
      `INSERT INTO rmm_automation_rules (customer_id, name, description, enabled, trigger, conditions, actions, secret_args,
                                         cooldown_minutes, max_per_hour, stop_on_error, run_in_maintenance, created_by, updated_by, hold_id,
                                         responsible_by, responsible_uid)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $13, $14, $15, $16) RETURNING *`,
      [r.customerId, r.name, r.description, r.enabled, JSON.stringify(r.trigger), JSON.stringify(r.conditions), JSON.stringify(r.actions),
       engine.sealSecrets(r.customerId, r.secrets), r.cooldownMinutes, r.maxPerHour, r.stopOnError, r.runInMaintenance, actor, holdId,
       resp.name, resp.uid])).rows[0];
    const risk = await ruleRisk(r.customerId, r.actions, r.enabled);
    const held = risk ? await holdRule(req, r, insert) : null;
    const row = held ? held.result : await insert(null);
    await auditRule(req, "automation-rule-created", row, `${describe(r)}${held ? " · in der Bedenkzeit" : ""}`);
    if (held) return res.status(202).json({ id: row.id, ...rmmHold.heldResponse(held.hold) });
    res.status(201).json({ id: row.id });
  });

  app.put("/api/rmm/automation/rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id), scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    const r = await readRule(req, existing);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    // Bedenkzeit nur, wenn sich am Riskanten etwas ändert (Auslöser, Bedingungen, Aktionen, Kunde,
    // Einschalten). Name, Abstand, Deckel halten nicht. Eine noch wartende Bedenkzeit gilt der alten
    // Fassung: mit Audit abbrechen (die Zeile wird unten ohnehin neu geschrieben).
    const changed = r.enabled && riskyChange(existing, r);
    const risk = changed ? await ruleRisk(r.customerId, r.actions, true) : null;
    if (existing.hold_id && (risk || changed || !r.enabled)) {
      await rmmHold.cancelHold(pool, existing.hold_id, { user: currentUser(req), reason: "durch eine neuere Änderung ersetzt", logAudit });
    }
    const resp = responsibleOf(req, currentUser);
    const keepHold = existing.hold_id && !(risk || changed || !r.enabled) ? existing.hold_id : null;
    // Kundenwechsel: geheime Werte hängen per AAD am Kunden — neu versiegelt mit dem neuen Kunden.
    const update = async (holdId) => (await pool.query(
      `UPDATE rmm_automation_rules SET customer_id = $2, name = $3, description = $4, enabled = $5, trigger = $6::jsonb, conditions = $7::jsonb,
              actions = $8::jsonb, secret_args = $9, cooldown_minutes = $10, max_per_hour = $11, stop_on_error = $12, run_in_maintenance = $13,
              updated_by = $14, updated_at = now(), responsible_by = $16, responsible_uid = $17,
              hold_id = (SELECT id FROM rmm_holds WHERE id = $15::int AND status = 'waiting')
        WHERE id = $1 RETURNING *`,
      [existing.id, r.customerId, r.name, r.description, r.enabled, JSON.stringify(r.trigger), JSON.stringify(r.conditions), JSON.stringify(r.actions),
       engine.sealSecrets(r.customerId, r.secrets), r.cooldownMinutes, r.maxPerHour, r.stopOnError, r.runInMaintenance, currentUser(req), holdId,
       resp.name, resp.uid])).rows[0];
    const held = risk ? await holdRule(req, r, update) : null;
    const row = held ? held.result : await update(keepHold);
    await auditRule(req, "automation-rule-updated", row, `${describe(r)}${held ? " · in der Bedenkzeit" : ""}`);
    if (held) return res.status(202).json({ ok: true, ...rmmHold.heldResponse(held.hold) });
    res.json({ ok: true });
  });

  // Nur Ein/Aus (Schalter in der Liste) — dieselben Rechte wie Ändern.
  app.post("/api/rmm/automation/rules/:id/enabled", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id), scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!existing.customer_id && !unrestricted(scopeOf(req), "global-aendern")) return res.status(403).json({ error: GLOBAL_RULE_LOCKED });
    if (!existing.customer_id && !hasPermission(req, "rmm.mass.unlimited")) return res.status(403).json({ error: "Eine Regel für alle Kunden ändert nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat." });
    if (typeof (req.body || {}).enabled !== "boolean") return res.status(400).json({ error: "enabled fehlt." });
    // Einschalten setzt die Aktionen in Gang — dieselbe Rechteprüfung wie Ändern (Review rl-w1). Ausschalten geht immer.
    const turningOn = req.body.enabled && !existing.enabled;
    if (turningOn) {
      const foreign = await missingRef(req, existing.actions);
      if (foreign) return res.status(404).json({ error: foreign });
      const missing = await missingActionPerm(req, existing.actions);
      if (missing) return res.status(403).json({ error: missing });
      // Ablehnend vor dem Speichern: eine ältere Regel oder ein inzwischen geänderter Job darf keine Schleife ergeben.
      const loop = await loopError(existing);
      if (loop) return res.status(400).json({ error: loop });
    }
    // Ausschalten bricht eine wartende Bedenkzeit ab (mit Audit) — sie gälte sonst einer Regel, die aus ist.
    if (!req.body.enabled && existing.hold_id) {
      await rmmHold.cancelHold(pool, existing.hold_id, { user: currentUser(req), reason: "Regel ausgeschaltet", logAudit });
    }
    const resp = responsibleOf(req, currentUser);
    const write = async (holdId) => (await pool.query(
      `UPDATE rmm_automation_rules SET enabled = $2, updated_by = $3, updated_at = now(), responsible_by = $5, responsible_uid = $6,
              hold_id = CASE WHEN $4::int IS NOT NULL THEN $4::int WHEN $2 THEN hold_id ELSE NULL END
        WHERE id = $1 RETURNING *`,
      [existing.id, req.body.enabled, currentUser(req), holdId, resp.name, resp.uid])).rows[0];
    const risk = turningOn ? await ruleRisk(existing.customer_id, existing.actions, true) : null;
    const held = risk ? await holdRule(req, existing, write) : null;
    const row = held ? held.result : await write(null);
    await auditRule(req, req.body.enabled ? "automation-rule-enabled" : "automation-rule-disabled", row,
      req.body.enabled ? `eingeschaltet${held ? " · in der Bedenkzeit" : ""}` : "ausgeschaltet");
    if (held) return res.status(202).json({ ok: true, enabled: row.enabled, ...rmmHold.heldResponse(held.hold) });
    res.json({ ok: true, enabled: row.enabled });
  });

  // Verwaiste Regel übernehmen (A4): der Übernehmende wird Verantwortlicher. Nur Unbeschränkte, nur solange die Regel
  // verwaist ist; eine eingeschaltete Regel verlangt dieselben Rechte wie das Einschalten (er verantwortet ihre Aktionen).
  app.post("/api/rmm/automation/rules/:id/adopt", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id), scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    requireUnrestricted(scopeOf(req), "regel-uebernehmen");
    if (!existing.customer_id && !hasPermission(req, "rmm.mass.unlimited")) return res.status(403).json({ error: "Eine Regel für alle Kunden übernimmt nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat." });
    const gate = await ruleOrphans.adoptGate(session(), existing);
    if (gate) return res.status(gate.status).json({ error: gate.error });
    if (existing.enabled) {
      const foreign = await missingRef(req, existing.actions);
      if (foreign) return res.status(404).json({ error: foreign });
      const missing = await missingActionPerm(req, existing.actions);
      if (missing) return res.status(403).json({ error: missing });
    }
    const resp = responsibleOf(req, currentUser);
    await pool.query(
      `UPDATE rmm_automation_rules SET responsible_by = $2, responsible_uid = $3, updated_by = $4, updated_at = now() WHERE id = $1`,
      [existing.id, resp.name, resp.uid, currentUser(req)]);
    await auditRule(req, "automation-rule-adopted", existing, `Verwaiste Regel übernommen (vorher verantwortlich: ${existing.responsible_by || "?"})`);
    res.json({ ok: true });
  });

  app.delete("/api/rmm/automation/rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.automation.edit")) return;
    const existing = await loadRule(intId(req.params.id), scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!existing.customer_id && !unrestricted(scopeOf(req), "global-aendern")) return res.status(403).json({ error: GLOBAL_RULE_LOCKED });
    if (!existing.customer_id && !hasPermission(req, "rmm.mass.unlimited")) return res.status(403).json({ error: "Eine Regel für alle Kunden löscht nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat." });
    if (existing.hold_id) await rmmHold.cancelHold(pool, existing.hold_id, { user: currentUser(req), reason: "Regel gelöscht", logAudit });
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
    // Kundenkreis: der Trockenlauf liest Ereignisse aller Kunden, wenn kein Kunde gesetzt ist.
    if (!allows(scopeOf(req), v.value.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    res.json(await engine.dryRun(pool, v.value));
  });
}

module.exports = { register };
