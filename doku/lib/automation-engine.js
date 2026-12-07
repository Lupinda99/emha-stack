// Automatik „Ereignis → Bedingung → Aktionen“ — die Engine (Paket P5 automation, Migration 075).
//
// Hängt sich an die Ereignisse von doku (lib/doku-events.js subscribe, in-process, kein Polling) und
// führt passende Regeln aus. Ein LAUF entsteht je Regel und Ereignis höchstens einmal
// (UNIQUE rule_id, event_ref); seine Aktionen laufen nacheinander, je Aktion ein Schritt in `steps`.
// Eine Befehls-Aktion (Skript, Dienst, Wecken) wartet, bis ihr Befehl fertig ist — das Ende meldet
// agent-api.js (onCommandFinished), was der Hook verpasst, holt tick() jede Minute nach (wie
// job-engine.js). Ein Job (run_job) wartet ebenso auf das Ende seines Laufs.
//
// Vor dem Lauf, in dieser Reihenfolge (ein Grund → Lauf „skipped" mit Grund, ohne Aktionen):
//   Idempotenz (dasselbe Ereignis zweimal) → gar keine Zeile
//   Deckel max_per_hour je Regel, Abstand cooldown_minutes je Gerät und Regel (Schleifenschutz:
//   Neustart-/offline-/online-Regeln mit Skript oder Job mindestens 24 h, automation-rules.loopRisk)
//   Kunde im Papierkorb, Gerät in Wartung (außer „auch in Wartung"), Notaus (agent_commands) und
//   Notaus-Stufe „Skripte und Automatik" (automation_commands) — beide nur für Regeln mit einer
//   Geräte-Aktion; reine Ticket-/Benachrichtigungsregeln laufen im Notaus weiter (Entscheidung
//   2026-10-05) —, Vorfall-Modus am Gerät
// Regeln in der Bedenkzeit (hold_id, lib/rmm-hold.js kind 'automation_rule') laufen gar nicht; ein
// schon laufender Lauf führt keine weitere Aktion einer gehaltenen Fassung aus.
// Agent ohne verknüpftes Doku-Gerät: Befehle (Skript, Dienst, Job, Wecken) gehen über den Agenten,
// Tag und Wartung brauchen das Gerät und scheitern mit verständlichem Grund.
//
// Höchstens einmal je Schritt (Review rl-w1, Befund 4): vor jeder Handlung steht der Schritt auf
// „sending". Findet der nächste Takt ihn so (Prozess mittendrin beendet), sieht er nach: einen Befehl
// über seinen Schlüssel (rmm_commands.automation_step, Migration 078, eindeutig je Lauf), Tag und Ticket
// (tickets fasst dieselbe externe ID zusammen) werden wiederholt, alles andere nicht (Grund im Schritt).
// Ticket-Anlage mit Wiederholung: ein vorübergehender Fehler (Netz, 5xx, 429) lässt den Schritt mit
// retryAt warten (Abstand wie die Ticket-Outbox, alert-tickets.backoffMs), tick() versucht erneut.
// Je Schritt: Demo-Kunden (lib/demo-customers.js) — nichts nach außen (Befehle, Ticket, Benachrichtigung,
// Webhook) → Schritt „skipped"; Geräterichtlinie und Feature-Flags des Befehls prüft
// command-queue.enqueue → Schritt „failed" mit Grund.
//
// Schleifenschutz: alles, was ein Schritt tut, läuft in doku-events.asAutomation(); Ereignisse daraus
// tragen source „automation" und lösen hier nichts aus. Dazu Abstand und Deckel.
//
// Sicherheit: Skripte nur als Bibliotheksversion mit SHA (nie Freitext), kundeneigene Skripte/Jobs/
// Benachrichtigungsregeln nur beim selben Kunden (SQL), Webhook-Adressen über lib/ssrf.js
// (alert-notifier.guardedPost: https, einmal aufgelöst, private Ziele gesperrt), geheime Parameter
// verschlüsselt (AAD rmm_automation_rules/secret_args/Kunde wie die Jobs), Ereignisdaten ohne
// Geheimnisse. Audit: jeder Lauf-Start (ohne Geheimnisse).
"use strict";

const R = require("./automation-rules");
const { RULE_SCOPE_UNKNOWN } = require("./owner-scope");

const LOCK_TICK = 7781;
const LOCK_RULE = 7782;  // pg_advisory_xact_lock(LOCK_RULE, rule_id): Deckel/Abstand atomar je Regel
const LOCK_RUN = 7783;   // pg_try_advisory_lock(LOCK_RUN, run_id): ein Lauf wird nie doppelt weitergeschaltet
const FINAL_COMMAND = new Set(["success", "failed", "warning", "expired", "cancelled"]);
const RUN_TIMEOUT_HOURS = 24;
const DRY_RUN_LIMIT = 100;
const TICKET_MAX_ATTEMPTS = 8; // 30 s, 1, 2, 4, 8, 16, 32, 60 min — rund zwei Stunden
// Nach einem Abbruch mitten in der Handlung gefahrlos zu wiederholen (Befehle findet ihr Schlüssel wieder).
const RETRY_SAFE = new Set(["add_tag", "remove_tag", "create_ticket"]);

// Abhängigkeiten — im Dienst aus den echten Modulen, in Tests ersetzbar (configure).
const deps = {};
const lazy = {
  commandQueue: () => require("../rmm/command-queue"),
  jobEngine: () => require("../rmm/job-engine"),
  commandGuard: () => require("./command-guard"),
  incidents: () => require("./incidents"),
  demoCustomers: () => require("./demo-customers"),
  maintenance: () => require("./maintenance"),
  policyStore: () => require("../rmm/policy-store"),
  alertTickets: () => require("./alert-tickets"),
  notifier: () => require("./alert-notifier"),
  sms: () => require("./sms"),
  dokuEvents: () => require("./doku-events"),
  crypto: () => require("../crypto-fields"),
  network: () => require("../network-routes"),
  stackMail: () => require("@emha/stack-core/stack-mail"),
  openNotifySecret: () => require("../rmm/notification-routes").openSecret,
};
function dep(name) {
  if (deps[name] !== undefined && deps[name] !== null) return deps[name];
  return lazy[name] ? lazy[name]() : null;
}
// pool, logAudit, groupMembers, baseUrl und jede der lazy-Abhängigkeiten.
function configure(d = {}) {
  Object.assign(deps, d);
}
function reset() {
  for (const k of Object.keys(deps)) delete deps[k];
}
const pool = () => deps.pool;
const audit = async (db, entry) => {
  if (!deps.logAudit) return;
  try { await deps.logAudit(db, entry); } catch (err) { console.warn("Automatik: Audit nicht geschrieben:", err.message); }
};
const baseUrl = () => String(deps.baseUrl || process.env.PUBLIC_BASE_URL || `https://doku.${process.env.DOMAIN || "localhost"}`).replace(/\/+$/, "");

// --- Geheimnisse (wie job-engine.seal/open) ---------------------------------------------------------
const aadFor = (customerId) => dep("crypto").fieldAad("rmm_automation_rules", "secret_args", customerId ?? null);
function sealSecrets(customerId, perKey) {
  const clean = {};
  for (const [k, v] of Object.entries(perKey || {})) if (v && typeof v === "object" && Object.keys(v).length) clean[k] = v;
  return Object.keys(clean).length ? dep("crypto").encryptField(JSON.stringify(clean), aadFor(customerId)) : "";
}
function openSecrets(rule) {
  if (!rule || !rule.secret_args) return {};
  try {
    const parsed = JSON.parse(dep("crypto").decryptField(rule.secret_args, aadFor(rule.customer_id)));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// --- Ereignis → Kontext ----------------------------------------------------------------------------
// Stabile Kennung je Ereignis: Alarme über ihre ID (dasselbe Ereignis zweimal gemeldet → ein Lauf),
// sonst die Ereignis-ID.
function eventRefOf(ev) {
  const alarmId = ev && ev.data && Number.isInteger(Number(ev.data.alarmId)) && Number(ev.data.alarmId) > 0 ? Number(ev.data.alarmId) : null;
  if (alarmId && /^alarm\.|^backup\./.test(ev.type)) return `${ev.type}:alarm:${alarmId}`;
  return `${ev.type}:${String((ev && ev.eventId) || "").slice(0, 80) || Date.now()}`;
}

// Kunde, Gerät und Agent eines Ereignisses (lokale IDs). Ein Agent ohne Gerät reicht für Befehle.
async function resolveIds(db, ev) {
  const customerId = Number.isInteger(ev.customerId) ? ev.customerId : null;
  let deviceId = Number.isInteger(ev.deviceId) ? ev.deviceId : null;
  let agentId = Number.isInteger(ev.agentId) ? ev.agentId : null;
  const alarmId = ev.data && Number.isInteger(Number(ev.data.alarmId)) ? Number(ev.data.alarmId) : null;
  if (!deviceId && alarmId && customerId) {
    const a = (await db.query(`SELECT general_device_id FROM rmm_alerts WHERE id = $1 AND customer_id = $2`, [alarmId, customerId])).rows[0];
    if (a && a.general_device_id) deviceId = a.general_device_id;
  }
  if (agentId && !deviceId) {
    const a = (await db.query(`SELECT general_device_id FROM rmm_agents WHERE id = $1 AND customer_id = $2`, [agentId, customerId])).rows[0];
    if (a && a.general_device_id) deviceId = a.general_device_id;
  }
  if (deviceId && !agentId) {
    const a = (await db.query(
      `SELECT id FROM rmm_agents WHERE general_device_id = $1 AND customer_id = $2 AND status <> 'revoked'
        ORDER BY (status = 'active') DESC, id DESC LIMIT 1`, [deviceId, customerId])).rows[0];
    if (a) agentId = a.id;
  }
  return { customerId, deviceId, agentId, alarmId };
}

// Alles, was Bedingungen und Aktionen brauchen. Kundenbindung: jede Abfrage mit customer_id.
async function buildContext(db, ev, ids) {
  const ctx = { event: { type: ev.type, data: ev.data || {} }, ids, customer: null, device: null, agent: null, alert: null, groupIds: null };
  if (!ids.customerId) return ctx;
  const c = (await db.query(`SELECT id, name, central_id, deleted_at FROM customers WHERE id = $1`, [ids.customerId])).rows[0];
  if (!c) return ctx;
  ctx.customer = { id: c.id, name: c.name, centralId: c.central_id || null, deleted: !!c.deleted_at };
  if (ids.alarmId) {
    const a = (await db.query(
      `SELECT al.id, al.title, al.severity, al.kind, ck.type AS check_type, ck.params AS check_params
         FROM rmm_alerts al LEFT JOIN rmm_checks ck ON ck.id = al.check_id
        WHERE al.id = $1 AND al.customer_id = $2`, [ids.alarmId, ids.customerId])).rows[0];
    if (a) {
      const params = a.check_params && typeof a.check_params === "object" ? a.check_params : {};
      ctx.alert = { id: a.id, title: a.title, severity: a.severity, kind: a.kind || "", checkType: a.check_type || "", service: typeof params.service === "string" ? params.service : "" };
    }
  }
  if (ids.agentId) {
    ctx.agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1 AND customer_id = $2`, [ids.agentId, ids.customerId])).rows[0] || null;
  }
  if (ids.deviceId) {
    const d = (await db.query(
      `SELECT gd.id, gd.name, gd.os, gd.location_id, gd.ip_adresse, gd.mac_adresse, l.name AS location_name
         FROM general_devices gd LEFT JOIN locations l ON l.id = gd.location_id
        WHERE gd.id = $1 AND gd.customer_id = $2`, [ids.deviceId, ids.customerId])).rows[0];
    if (d) {
      const tags = (await db.query(
        `SELECT t.name FROM tag_assignments ta JOIN tags t ON t.id = ta.tag_id
          WHERE ta.entity_type = 'general_device' AND ta.entity_id = $1 AND t.customer_id = $2 ORDER BY lower(t.name)`, [d.id, ids.customerId])).rows.map((r) => r.name);
      const agent = ctx.agent;
      ctx.device = {
        id: d.id, name: d.name, os: (agent && agent.os) || d.os || "", locationId: d.location_id, locationName: d.location_name || "",
        ip: d.ip_adresse || "", mac: d.mac_adresse || "", tags,
        role: dep("policyStore").roleOf(agent ? agent : { os: d.os }),
      };
    }
  }
  return ctx;
}

// Gerätegruppen, in denen das Gerät steckt — nur die, die eine Bedingung nennt (Gruppen sind teuer).
async function groupIdsFor(db, ctx, conditions) {
  const out = new Set();
  if (!ctx.device || !deps.groupMembers) return out;
  const wanted = new Set();
  for (const c of conditions || []) {
    if (c && c.field === "device.group") for (const v of String(c.value).split(/[,;]/)) if (Number(v) > 0) wanted.add(Number(v));
  }
  if (!wanted.size) return out;
  const groups = (await db.query(
    `SELECT * FROM rmm_device_groups WHERE id = ANY($1::int[]) AND (customer_id IS NULL OR customer_id = $2)`,
    [[...wanted], ctx.customer.id])).rows;
  for (const g of groups) {
    const members = await deps.groupMembers(db, g, ctx.customer.id);
    if ((members || []).some((m) => m && Number(m.id) === Number(ctx.device.id))) out.add(g.id);
  }
  return out;
}

// --- Ereignis annehmen ----------------------------------------------------------------------------
// Für den Trockenlauf: was zuletzt kam, mit den Kennungen von damals. Wirft nie.
async function recordSeen(db, ev, ref, ids) {
  try {
    const data = JSON.stringify(ev.data || {}).length <= 4096 ? ev.data || {} : {};
    await db.query(
      `INSERT INTO rmm_automation_events (event_type, event_ref, customer_id, general_device_id, agent_id, data)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [ev.type, ref, ids.customerId, ids.deviceId, ids.agentId, JSON.stringify(data)]);
  } catch (err) {
    console.warn("Automatik: Ereignis nicht gemerkt:", err.message);
  }
}

async function handleEvent(ev) {
  const db = pool();
  if (!db || !ev) return { ignored: "aus" };
  if (ev.source === "automation") return { ignored: "automation" };
  if (!R.EVENT_TYPES.includes(ev.type)) return { ignored: "type" };
  const ids = await resolveIds(db, ev);
  const ref = eventRefOf(ev);
  await recordSeen(db, ev, ref, ids);
  if (!ids.customerId) return { rules: 0 };
  const rules = (await db.query(
    `SELECT r.* FROM rmm_automation_rules r
      WHERE r.enabled AND r.hold_id IS NULL AND r.trigger->>'event' = $1 AND (r.customer_id IS NULL OR r.customer_id = $2)
      ORDER BY r.id`, [ev.type, ids.customerId])).rows;
  if (!rules.length) return { rules: 0 };
  const ctx = await buildContext(db, ev, ids);
  if (!ctx.customer) return { rules: rules.length, started: 0 };
  const out = { rules: rules.length, matched: 0, started: 0, skipped: 0, duplicate: 0 };
  // Anleger-Prüfung (Review W4 doku Nr. 1, lib/owner-scope.js): eine Regel wirkt nur, wenn ihr Anleger
  // den Kunden heute im Kreis hat — sonst steht der Lauf als übersprungen im Automatik-Verlauf.
  // Eine Sitzung je Ereignis: Verzeichnis und Kreis je Anleger höchstens einmal.
  const owners = typeof deps.ownerSession === "function" ? deps.ownerSession() : null;
  for (const rule of rules) {
    try {
      ctx.groupIds = R.needsGroups(rule.conditions) ? await groupIdsFor(db, ctx, rule.conditions) : null;
      if (!R.matches(rule, ctx)) continue;
      out.matched++;
      const owner = owners ? await owners.allowsRule(rule, ctx.customer.id) : { ok: true };
      if (!owner.ok) console.warn(`Automatik: Regel ${rule.id} ${owner.reason}`);
      // Kreis nur nicht ermittelbar (Nachzug 2, N1): ein Ereignis wird nicht nachgeholt — der Lauf steht
      // sichtbar als fehlgeschlagen mit Grund im Verlauf, nie still übersprungen.
      const preset = owner.ok ? null : owner.retry
        ? { status: "failed", reason: `${owner.reason} Lauf nicht ausgeführt.` }
        : owner.reason;
      const r = await startRun(db, rule, ev, ref, ctx, preset);
      if (r.duplicate) out.duplicate++;
      else if (r.skipped || r.failed) out.skipped++;
      else out.started++;
    } catch (err) {
      console.error(`Automatik: Regel ${rule.id} gescheitert:`, err.message);
    }
  }
  return out;
}

// Grund, warum ein Lauf gar nicht erst startet (oder null). Reihenfolge siehe Kopf.
async function guardReason(db, rule, ctx) {
  if (ctx.customer && ctx.customer.deleted) return "Kunde liegt im Papierkorb.";
  if (!rule.run_in_maintenance && (ctx.device || ctx.agent)) {
    const m = dep("maintenance");
    // Agent ohne Doku-Gerät: Fenster des Kunden oder seines Standorts gelten trotzdem (Gerät = keins).
    const r = ctx.device
      ? (await db.query(`SELECT ${m.DEVICE_IN_MAINTENANCE_SQL("gd")} AS m FROM general_devices gd WHERE gd.id = $1`, [ctx.device.id])).rows[0]
      : (await db.query(`SELECT ${m.DEVICE_IN_MAINTENANCE_SQL("gd")} AS m FROM (SELECT NULL::int AS id, $1::int AS customer_id, $2::int AS location_id) gd`,
        [ctx.customer ? ctx.customer.id : null, ctx.agent.location_id || null])).rows[0];
    if (r && r.m) return "Gerät steht in einem Wartungsfenster.";
  }
  const scope = {
    customer_id: ctx.customer ? ctx.customer.id : null,
    location_id: ctx.device ? ctx.device.locationId : ctx.agent ? ctx.agent.location_id : null,
    general_device_id: ctx.device ? ctx.device.id : null,
  };
  // Notaus hält nur Regeln mit Geräte-Aktion an; reine Ticket-/Benachrichtigungsregeln laufen weiter.
  const halt = R.hasDeviceAction(rule.actions) ? await dep("commandGuard").haltState(db, scope) : { all: false, scripts: false };
  if (halt.all) return "Notaus: Befehlsauslieferung angehalten (Regel mit Geräte-Aktion).";
  if (halt.scripts) return "Notaus-Stufe „Skripte und Automatik“ ist aktiv (Funktionsschalter automation_commands) — Regel mit Geräte-Aktion.";
  if (ctx.device && (await dep("incidents").automationPausedFor(db, ctx.device.id))) return "Gerät im Vorfall-Modus: Automatik angehalten.";
  return null;
}

// Läufe, die etwas ausgeführt haben können: nicht übersprungen und nicht nur wegen eines nicht
// ermittelbaren Kreises fehlgeschlagen (Nachprüfung N-1: so ein Lauf hat nichts getan und darf nach
// der Rückkehr von settings weder den Stundendeckel füllen noch Abstand/Schleifenschutz auslösen).
// $n = RULE_SCOPE_UNKNOWN.
const ran = (n) => `status <> 'skipped' AND NOT (status = 'failed' AND starts_with(reason, $${n}::text))`;

// preset: Grund, der schon vor dem Lauf feststeht (Kundenkreis des Anlegers) → Lauf übersprungen;
// { status: "failed", reason } → Lauf gleich als fehlgeschlagen gebucht (Kreis nicht ermittelbar).
async function startRun(db, rule, ev, ref, ctx, preset = null) {
  const presetFailed = preset && typeof preset === "object" && preset.status === "failed";
  const presetReason = presetFailed ? preset.reason : preset;
  const deviceId = ctx.device ? ctx.device.id : ctx.ids.deviceId || null;
  const agentId = ctx.agent ? ctx.agent.id : null;
  const client = await db.connect();
  let run = null;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [LOCK_RULE, rule.id]);
    const dup = (await client.query(`SELECT id FROM rmm_automation_runs WHERE rule_id = $1 AND event_ref = $2`, [rule.id, ref])).rows[0];
    if (dup) {
      await client.query("COMMIT");
      return { duplicate: true, id: dup.id };
    }
    let reason = presetReason || null;
    const perHour = (await client.query(
      `SELECT count(*)::int AS n FROM rmm_automation_runs WHERE rule_id = $1 AND ${ran(2)} AND started_at > now() - interval '1 hour'`,
      [rule.id, RULE_SCOPE_UNKNOWN])).rows[0].n;
    if (perHour >= rule.max_per_hour) reason = `Deckel erreicht: höchstens ${rule.max_per_hour} Läufe je Stunde.`;
    if (!reason && (agentId || deviceId)) {
      // Schleifenschutz (Befund 7): auch eine ältere Regel, die vor der Prüfung gespeichert wurde, hält die 24 h ein.
      const loop = R.loopRisk(rule) && rule.cooldown_minutes < R.LOOP_COOLDOWN_MINUTES;
      const minutes = loop ? R.LOOP_COOLDOWN_MINUTES : rule.cooldown_minutes;
      const recent = (await client.query(
        `SELECT 1 FROM rmm_automation_runs
          WHERE rule_id = $1 AND ${ran(5)} AND started_at > now() - ($4 || ' minutes')::interval
            AND (($2::int IS NOT NULL AND agent_id = $2) OR ($3::int IS NOT NULL AND general_device_id = $3)) LIMIT 1`,
        [rule.id, agentId, deviceId, String(minutes), RULE_SCOPE_UNKNOWN])).rows[0];
      if (recent) {
        reason = loop
          ? "Schleifenschutz: Regel auf Neustart/offline/online mit Skript oder Job läuft je Gerät höchstens alle 24 Stunden (sie könnte den Neustart selbst auslösen)."
          : `Abstand: die Regel lief vor weniger als ${rule.cooldown_minutes} Minuten für dieses Gerät.`;
      }
    }
    if (!reason) reason = await guardReason(client, rule, ctx);
    const steps = (rule.actions || []).map((a) => ({
      key: a.key, kind: a.kind, label: R.actionLabel(a), onlyIf: a.onlyIf || "always", status: reason ? "skipped" : "pending",
    }));
    run = (await client.query(
      `INSERT INTO rmm_automation_runs (rule_id, rule_name, customer_id, general_device_id, agent_id, event_type, event_ref, status, steps, reason, finished_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, CASE WHEN $8 IN ('skipped', 'failed') THEN now() END)
       ON CONFLICT (rule_id, event_ref) DO NOTHING RETURNING *`,
      [rule.id, rule.name, ctx.customer.id, deviceId, agentId, ev.type, ref,
       reason ? (presetFailed && reason === presetReason ? "failed" : "skipped") : "queued", JSON.stringify(steps), reason || ""])).rows[0] || null;
    if (run && !reason) await client.query(`UPDATE rmm_automation_rules SET last_run_at = now() WHERE id = $1`, [rule.id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (!run) return { duplicate: true };
  if (run.status === "skipped") return { skipped: true, reason: run.reason, id: run.id };
  if (run.status === "failed") return { failed: true, reason: run.reason, id: run.id };
  await audit(db, {
    customerId: ctx.customer.id, entityType: "rmm_automation_rules", entityName: rule.name, action: "automation-run-started",
    deviceId: deviceId || undefined, actor: "system",
    detail: `Lauf #${run.id}: ${R.triggerLabel(ev.type)} → ${R.describeActions(rule.actions)}${ctx.device ? ` (${ctx.device.name})` : ""}`.slice(0, 1000),
  });
  await advance(run.id);
  return { started: true, id: run.id };
}

// --- Lauf weiterschalten ----------------------------------------------------------------------------
async function withRunLock(runId, fn) {
  const db = pool();
  const client = await db.connect();
  try {
    const got = (await client.query("SELECT pg_try_advisory_lock($1, $2) AS ok", [LOCK_RUN, Number(runId)])).rows[0].ok;
    if (!got) return { busy: true };
    try {
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock($1, $2)", [LOCK_RUN, Number(runId)]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

// Endstand eines Laufs aus seinen Schritten (rein). Ein Fehlschlag gilt nur als behoben, wenn direkt
// danach ein zweiter Versuch derselben Art („nur wenn die vorige fehlschlug") GELANG. Ein Ticket oder
// eine Benachrichtigung nach dem Fehler ist Eskalation, keine Behebung — der Lauf bleibt „failed".
function runOutcome(steps) {
  const list = Array.isArray(steps) ? steps : [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].status !== "failed") continue;
    const next = list[i + 1];
    const handled = next && next.onlyIf === "previous_failed" && next.kind === list[i].kind && next.status === "success";
    if (!handled) return { status: "failed", reason: `${list[i].label || list[i].kind}: ${list[i].error || "fehlgeschlagen"}`.slice(0, 500) };
  }
  return { status: "success", reason: "" };
}

// Soll Schritt i laufen? (rein) → null oder Grund für „skipped".
function onlyIfRefusal(steps, i) {
  const st = steps[i];
  const when = st.onlyIf || "always";
  if (when === "always") return null;
  const prev = steps[i - 1];
  const prevStatus = prev ? prev.status : null;
  if (when === "previous_failed" && prevStatus !== "failed") return "nicht nötig — die vorige Aktion ist nicht fehlgeschlagen";
  if (when === "previous_success" && prevStatus !== "success") return "nicht ausgeführt — die vorige Aktion war nicht erfolgreich";
  return null;
}

async function saveSteps(db, runId, steps, status = "running") {
  await db.query(`UPDATE rmm_automation_runs SET steps = $2::jsonb, status = $3 WHERE id = $1`, [runId, JSON.stringify(steps), status]);
}

// Stand eines wartenden Schritts nachsehen (Befehl/Joblauf). Liefert {status, error} oder null (wartet noch).
async function pollWaiting(db, run, st) {
  if (st.commandId) {
    const c = (await db.query(`SELECT status, exit_code FROM rmm_commands WHERE id = $1`, [st.commandId])).rows[0];
    if (!c) return { status: "failed", error: "Befehl nicht mehr vorhanden." };
    if (!FINAL_COMMAND.has(c.status)) return null;
    if (c.status === "success" || c.status === "warning") return { status: "success", error: c.status === "warning" ? "mit Warnung beendet" : undefined };
    const words = { failed: "fehlgeschlagen", expired: "nicht rechtzeitig ausgeführt (abgelaufen)", cancelled: "abgebrochen" };
    return { status: "failed", error: `Befehl ${words[c.status] || c.status}${c.exit_code != null && Number(c.exit_code) !== 0 ? ` (Exit-Code ${c.exit_code})` : ""}` };
  }
  if (st.jobRunId) {
    const j = (await db.query(
      `SELECT r.finished_at, r.cancelled_at, t.status AS target_status, t.detail
         FROM rmm_job_runs r LEFT JOIN rmm_job_run_targets t ON t.run_id = r.id AND t.agent_id = $2
        WHERE r.id = $1`, [st.jobRunId, run.agent_id])).rows[0];
    if (!j) return { status: "failed", error: "Joblauf nicht mehr vorhanden." };
    if (!j.finished_at) return null;
    if (j.target_status === "success" || j.target_status === "warning") return { status: "success" };
    return { status: "failed", error: `Job: ${j.target_status || (j.cancelled_at ? "abgebrochen" : "fehlgeschlagen")}${j.detail ? ` — ${j.detail}` : ""}`.slice(0, 300) };
  }
  return { status: "failed", error: "Schritt ohne Befehl." };
}

async function loadRunContext(db, run) {
  const ev = { type: run.event_type, data: {} };
  const seen = (await db.query(
    `SELECT data FROM rmm_automation_events WHERE event_ref = $1 AND event_type = $2 ORDER BY id DESC LIMIT 1`, [run.event_ref, run.event_type])).rows[0];
  if (seen && seen.data) ev.data = seen.data;
  const m = /:alarm:(\d+)$/.exec(run.event_ref);
  const ids = { customerId: run.customer_id, deviceId: run.general_device_id, agentId: run.agent_id, alarmId: m ? Number(m[1]) : null };
  return buildContext(db, ev, ids);
}

async function advance(runId) {
  const db = pool();
  if (!db) return { off: true };
  return withRunLock(runId, async () => {
    const run = (await db.query(`SELECT * FROM rmm_automation_runs WHERE id = $1`, [runId])).rows[0];
    if (!run || (run.status !== "queued" && run.status !== "running")) return { done: true };
    const rule = (await db.query(`SELECT * FROM rmm_automation_rules WHERE id = $1`, [run.rule_id])).rows[0];
    const steps = Array.isArray(run.steps) ? run.steps : [];
    if (!rule) {
      await finish(db, run.id, steps.map((s) => (s.status === "pending" ? { ...s, status: "skipped", error: "Regel gelöscht" } : s)), { status: "failed", reason: "Die Regel wurde gelöscht." });
      return { done: true };
    }
    const ctx = await loadRunContext(db, run);
    ctx.demo = ctx.customer ? (await dep("demoCustomers").among(db, [ctx.customer.id])).has(ctx.customer.id) : false;
    const secrets = openSecrets(rule);
    // Eine Aktion ausführen. Vorher steht der Schritt auf „sending" (gespeichert): stirbt der Prozess
    // mittendrin, sieht der nächste Takt nach (recoverSending), statt blind zu wiederholen.
    const perform = async (st, action) => {
      if (!action) return { status: "failed", error: "Die Aktion wurde aus der Regel entfernt." };
      if (rule.hold_id) return { status: "skipped", error: "Die Regel wurde geändert und wartet in der Bedenkzeit — diese Aktion lief nicht." };
      st.status = "sending";
      st.at = new Date().toISOString();
      await saveSteps(db, run.id, steps);
      return dep("dokuEvents").asAutomation(() => execute(db, { action, run, rule, ctx, secret: secrets[st.key] || null, step: st }));
    };
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      const action = (rule.actions || []).find((a) => a.key === st.key) || null;
      let out;
      if (st.status === "running" && st.retryAt) {
        // Wiederholung mit Abstand (Ticket): erst wenn fällig.
        if (Date.parse(st.retryAt) > Date.now()) return { waiting: true };
        out = await perform(st, action);
      } else if (st.status === "running") {
        out = await pollWaiting(db, run, st);
        if (!out) { await saveSteps(db, run.id, steps); return { waiting: true }; }
      } else if (st.status === "sending") {
        const rec = await recoverSending(db, run, st, action);
        out = rec.redo ? await perform(st, action) : rec;
      } else if (st.status === "pending") {
        const why = onlyIfRefusal(steps, i);
        out = why ? { status: "skipped", error: why } : await perform(st, action);
      } else {
        continue;
      }
      Object.assign(st, out);
      if (!out.error) delete st.error;
      if (!out.retryAt) delete st.retryAt;
      st.at = new Date().toISOString();
      if (st.status === "running") { await saveSteps(db, run.id, steps); return { waiting: true }; }
      await saveSteps(db, run.id, steps);
      if (st.status === "failed" && rule.stop_on_error) {
        for (let k = i + 1; k < steps.length; k++) if (steps[k].status === "pending") { steps[k].status = "skipped"; steps[k].error = "abgebrochen nach Fehler"; }
        break;
      }
    }
    await finish(db, run.id, steps, runOutcome(steps));
    return { done: true };
  });
}

// Ein Schritt stand beim Abbruch auf „sending" — war die Handlung schon geschehen?
//   Befehl (Skript, Dienst, Wecken): am Schlüssel des Schritts wiederfinden (Migration 078, eindeutig je
//     Lauf) → weiter warten; gibt es keinen, kam das Einreihen nie an → neu ausführen.
//   Tag setzen/entfernen, Ticket (dieselbe externe ID landet im offenen Ticket): gefahrlos wiederholen.
//   Job, Wartung, Benachrichtigung, Webhook: nicht feststellbar → höchstens einmal, Schritt „failed".
// Liefert { redo: true } oder das Ergebnis des Schritts.
async function recoverSending(db, run, st, action) {
  if (!action) return { status: "failed", error: "Die Aktion wurde aus der Regel entfernt." };
  if (R.commandTypeOf(action)) {
    const c = (await db.query(`SELECT id FROM rmm_commands WHERE automation_run_id = $1 AND automation_step = $2`, [run.id, st.key])).rows[0];
    return c ? { status: "running", commandId: c.id } : { redo: true };
  }
  if (RETRY_SAFE.has(action.kind)) return { redo: true };
  return { status: "failed", error: "Unterbrochen (Dienst neu gestartet) — ob die Aktion schon ausgeführt wurde, ist unklar; sie wird nicht wiederholt, damit nichts doppelt passiert." };
}

async function finish(db, runId, steps, outcome) {
  await db.query(
    `UPDATE rmm_automation_runs SET steps = $2::jsonb, status = $3, reason = $4, finished_at = now() WHERE id = $1 AND status IN ('queued', 'running')`,
    [runId, JSON.stringify(steps), outcome.status, outcome.reason || ""]);
}

// --- Aktionen ------------------------------------------------------------------------------------
const clip = (s, n = 300) => String(s == null ? "" : s).slice(0, n);
const createdBy = (rule) => clip(`Automatik: ${rule.name}`, 150);
// Gerät der Doku, sonst Agent ohne Gerät (Geräteseite agent-<id>), sonst die Konfiguration.
const deviceUrl = (ctx) => (ctx.device ? `${baseUrl()}/#/kunden/${ctx.customer.id}/geraete/${ctx.device.id}`
  : ctx.agent ? `${baseUrl()}/#/kunden/${ctx.customer.id}/geraete/agent-${ctx.agent.id}` : `${baseUrl()}/#/rmm/konfiguration`);
const deviceName = (ctx) => (ctx.device ? ctx.device.name : ctx.agent ? ctx.agent.hostname || `Agent ${ctx.agent.id}` : "");
const berlinClock = (d) => d.toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
// Abstand der Ticket-Wiederholung: derselbe wie die Ticket-Outbox (alert-tickets.backoffMs).
function ticketBackoffMs(alertTickets, attempts) {
  if (alertTickets && typeof alertTickets.backoffMs === "function") return alertTickets.backoffMs(attempts);
  return Math.min(30000 * Math.pow(2, Math.max(0, attempts - 1)), 60 * 60 * 1000);
}

async function enqueueCommand(db, { rule, run, ctx, agent, type, params, secrets = null, scriptVersionId = null, detail, stepKey = null }) {
  const out = await dep("commandQueue").enqueue(db, {
    agent, type, params, secrets, createdBy: createdBy(rule), source: "automation",
    scriptVersionId, logAudit: deps.logAudit || null, automationRunId: run.id, automationStep: stepKey,
    auditDetail: clip(`${detail} (Automatik „${rule.name}", Lauf #${run.id})`, 500),
  });
  if (out.error) return { status: "failed", error: clip(out.error) };
  return { status: "running", commandId: out.id, ...(out.held ? { note: "Bedenkzeit" } : {}) };
}

// step: der Schritt aus rmm_automation_runs.steps (Schlüssel für den Befehl, Versuche der Ticket-Anlage).
async function execute(db, { action, run, rule, ctx, secret, step = null }) {
  const def = R.ACTION_KINDS[action.kind];
  if (!def) return { status: "failed", error: "Unbekannte Aktion." };
  // Agent ohne verknüpftes Doku-Gerät (Review rl-w1, Befund 6): Befehle gehen über den Agenten; Tag und
  // Wartung hängen am Geräteeintrag der Doku.
  if (def.device && !ctx.device && !ctx.agent) return { status: "failed", error: "Das Ereignis nennt weder Gerät noch Agent." };
  if (def.dokuDevice && !ctx.device) {
    return { status: "failed", error: `„${def.label}“ braucht ein Gerät in der Doku — der Agent ${deviceName(ctx)} ist mit keinem verknüpft (Kunde › Geräte, Filter „Agent ohne Gerät“: zuordnen).` };
  }
  if (def.external && ctx.demo) return { status: "skipped", error: "Demo-Kunde: nichts nach außen." };
  const p = action.params || {};
  const stepKey = step && step.key ? step.key : action.key || null;
  try {
    switch (action.kind) {
      case "run_script": {
        if (!ctx.agent) return { status: "failed", error: "Das Gerät hat keinen Agenten." };
        const v = (await db.query(
          `SELECT v.id, v.sha256, s.customer_id, s.archived_at FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
          [p.scriptVersionId])).rows[0];
        if (!v || v.archived_at) return { status: "failed", error: "Skriptversion nicht gefunden oder archiviert." };
        if (v.customer_id && v.customer_id !== run.customer_id) return { status: "failed", error: "Kundeneigenes Skript passt nicht zum Kunden des Geräts." };
        const args = p.args && typeof p.args === "object" && Object.keys(p.args).length ? { args: p.args } : {};
        return await enqueueCommand(db, {
          rule, run, ctx, agent: ctx.agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256, ...args },
          secrets: secret && Object.keys(secret).length ? secret : null, scriptVersionId: v.id, detail: "RUN_SCRIPT", stepKey,
        });
      }
      case "restart_service": {
        if (!ctx.agent) return { status: "failed", error: "Das Gerät hat keinen Agenten." };
        const service = String(p.service || (ctx.alert && ctx.alert.service) || "").trim();
        if (!service) return { status: "failed", error: "Kein Dienstname (weder in der Aktion noch im Check des Alarms)." };
        const type = R.commandTypeOf(action);
        return await enqueueCommand(db, { rule, run, ctx, agent: ctx.agent, type, params: { service }, detail: `${type} ${service}`, stepKey });
      }
      case "wake": {
        const net = dep("network");
        const dev = ctx.device || {};
        const mac = net.normMac((ctx.agent && ctx.agent.mac_address) || String(dev.mac || "").split(/[\s,;]+/)[0] || "");
        if (!mac) return { status: "failed", error: "Für dieses Gerät ist keine MAC-Adresse bekannt." };
        const relay = await net.pickRelay(db, {
          customer_id: run.customer_id, id: ctx.agent ? ctx.agent.id : 0, location_id: dev.locationId || (ctx.agent && ctx.agent.location_id) || null,
          ip_address: (ctx.agent && ctx.agent.ip_address) || dev.ip || "",
        });
        if (!relay) return { status: "failed", error: "Kein Agent am Standort kann das Gerät gerade wecken." };
        const relayAgent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1 AND customer_id = $2`, [relay.id, run.customer_id])).rows[0];
        if (!relayAgent) return { status: "failed", error: "Weckender Agent nicht gefunden." };
        return await enqueueCommand(db, { rule, run, ctx, agent: relayAgent, type: "WAKE_ON_LAN", params: { mac }, detail: `Wake-on-LAN für ${deviceName(ctx)} (${mac}) über ${relayAgent.hostname}`, stepKey });
      }
      case "run_job": {
        if (!ctx.agent) return { status: "failed", error: "Das Gerät hat keinen Agenten." };
        const job = (await db.query(
          `SELECT * FROM rmm_jobs WHERE id = $1 AND (customer_id IS NULL OR customer_id = $2) AND hold_id IS NULL`, [p.jobId, run.customer_id])).rows[0];
        if (!job) return { status: "failed", error: "Job nicht gefunden, in der Bedenkzeit oder bei einem anderen Kunden." };
        // Ausgeschaltet (von Hand, Bedenkzeit-Abbruch, Offboarding/Owner-Guard) heißt: läuft nicht —
        // wie Zeitplan und Onboarding (job-engine.js tick/onAgentEnrolled; Audit C2).
        if (!job.enabled) return { status: "skipped", error: "Der Job ist ausgeschaltet." };
        const out = await dep("jobEngine").startRun(db, job, { trigger: "automation", startedBy: createdBy(rule), logAudit: deps.logAudit || null, agentIds: [ctx.agent.id] });
        if (out.error) return { status: "failed", error: clip(out.error) };
        if (!out.targets) return { status: "failed", error: "Der Job erreicht dieses Gerät nicht.", jobRunId: out.run.id };
        return { status: "running", jobRunId: out.run.id };
      }
      case "create_ticket": {
        const at = dep("alertTickets");
        if (!at.enabled()) return { status: "failed", error: "Die Ticket-Anbindung ist nicht eingerichtet." };
        const what = ctx.alert ? ctx.alert.title : R.triggerLabel(run.event_type);
        const title = clip(p.title || `${rule.name}: ${what}`, 160);
        const pseudo = {
          id: null, kind: "", customer_id: run.customer_id, customer_central_id: ctx.customer.centralId,
          general_device_id: ctx.device ? ctx.device.id : null, device_name: deviceName(ctx),
          title, severity: p.severity || "warning",
          detail: clip(`Automatik „${rule.name}" (Lauf #${run.id}) nach „${R.triggerLabel(run.event_type)}"${ctx.alert ? `: ${ctx.alert.title}` : ""}.`, 1000),
          ticket_external_id: `automation:${rule.id}:${ctx.device ? `device:${ctx.device.id}` : ctx.agent ? `agent:${ctx.agent.id}` : `customer:${run.customer_id}`}`,
        };
        const out = await at.report(db, pseudo, "firing");
        if (out.ok) return { status: "success", ticket: out.ticket && out.ticket.label ? clip(out.ticket.label, 40) : undefined };
        // Vorübergehender Fehler (Netz, Zeitüberschreitung, 5xx, 429): der Schritt wartet, tick() versucht
        // es mit wachsendem Abstand erneut (wie die Ticket-Outbox). Dieselbe externe ID landet in tickets im
        // selben offenen Ticket, eine Wiederholung nach unklarem Ausgang legt also keins doppelt an.
        const attempts = (step && Number(step.attempts) > 0 ? Number(step.attempts) : 0) + 1;
        const why = out.error || "Ticket nicht angelegt.";
        if (out.retry && attempts < TICKET_MAX_ATTEMPTS) {
          const next = new Date(Date.now() + ticketBackoffMs(at, attempts));
          return { status: "running", retryAt: next.toISOString(), attempts, error: clip(`${why} — neuer Versuch um ${berlinClock(next)} Uhr (Versuch ${attempts} von ${TICKET_MAX_ATTEMPTS})`) };
        }
        return { status: "failed", attempts, error: clip(`${why}${attempts > 1 ? ` (nach ${attempts} Versuchen)` : ""}`) };
      }
      case "notify": {
        let target;
        let targetSecret = {};
        if (p.ruleId) {
          target = (await db.query(
            `SELECT * FROM rmm_notification_rules WHERE id = $1 AND (customer_id IS NULL OR customer_id = $2)`, [p.ruleId, run.customer_id])).rows[0];
          if (!target) return { status: "failed", error: "Benachrichtigungsregel nicht gefunden oder bei einem anderen Kunden." };
          if (!target.enabled) return { status: "skipped", error: "Die Benachrichtigungsregel ist ausgeschaltet." };
          if (target.channel !== "email" && target.channel !== "sms" && !require("./central-channels").settingsChannelOf(target)) targetSecret = dep("openNotifySecret")(target) || {};
        } else {
          target = { id: null, channel: p.channel, recipients: p.recipients || "" };
          targetSecret = secret || {};
        }
        if (target.channel === "sms") {
          // SMS-Regel (Review rl-w1): keine Adresse, aber Gateway-Prüfung und Tagesdeckel wie beim Alarmversand.
          const why = await dep("sms").skipReason(db, target);
          if (why) return { status: "skipped", error: clip(why) };
        } else if (target.channel !== "email" && !require("./central-channels").settingsChannelOf(target) && !targetSecret.url) return { status: "failed", error: "Zieladresse fehlt." };
        const device = deviceName(ctx);
        const what = ctx.alert ? ctx.alert.title : R.triggerLabel(run.event_type);
        const msg = {
          title: clip(`Automatik „${rule.name}“: ${what}${device ? ` — ${device}` : ""}`, 250),
          text: [`${R.triggerLabel(run.event_type)} bei ${ctx.customer.name}${device ? `, Gerät ${device}` : ""}.`, `Öffnen: ${deviceUrl(ctx)}`].join("\n"),
          url: deviceUrl(ctx), severity: (ctx.alert && ctx.alert.severity) || "warning", kind: "opened",
          dedupe: `automation-${run.id}-${action.key}`,
          // Kundenkreis (P7, lib/notify-audience.js): Gruppen über settings nur an Konten mit diesem Kunden.
          customerCentral: ctx.customer.centralId,
          alert: { id: ctx.alert ? ctx.alert.id : null, customerId: run.customer_id, customer: ctx.customer.name, device, title: what, severity: (ctx.alert && ctx.alert.severity) || "warning", status: "open" },
        };
        const detail = await dep("notifier").sendTo(target, targetSecret, msg, { stackMail: dep("stackMail") });
        // Eine SMS zählt im Protokoll der Regel — sonst liefe ihr Tagesdeckel (sms.sentToday) an der Automatik vorbei.
        if (target.channel === "sms" && target.id) {
          await db.query(`INSERT INTO rmm_notification_log (rule_id, alert_id, kind, ok, detail, skipped) VALUES ($1, NULL, 'automation', true, $2, false)`,
            [target.id, clip(`Automatik „${rule.name}“, Lauf #${run.id}: ${detail}`, 300)]);
        }
        return { status: "success", detail: clip(detail, 120) };
      }
      case "webhook": {
        if (!secret || !secret.url) return { status: "failed", error: "Zieladresse fehlt." };
        const headers = { "Content-Type": "application/json" };
        if (secret.token) headers.Authorization = `Bearer ${secret.token}`;
        const payload = {
          event: { type: run.event_type, ref: run.event_ref, data: ctx.event.data || {} },
          device: ctx.device ? { id: ctx.device.id, name: ctx.device.name, role: ctx.device.role, location: ctx.device.locationName || null, url: deviceUrl(ctx) }
            : ctx.agent ? { id: null, agentId: ctx.agent.id, name: deviceName(ctx), role: null, location: null, url: deviceUrl(ctx) } : null,
          customer: { id: ctx.customer.id, name: ctx.customer.name },
          rule: { id: rule.id, name: rule.name }, run: run.id, at: new Date().toISOString(),
        };
        await dep("notifier").guardedPost(secret.url, payload, headers);
        return { status: "success" };
      }
      case "add_tag": case "remove_tag": {
        const tag = clip(p.tag, 60).trim();
        if (!tag) return { status: "failed", error: "Tag fehlt." };
        if (action.kind === "add_tag") {
          const t = (await db.query(
            `INSERT INTO tags (customer_id, name, created_by) VALUES ($1, $2, $3)
             ON CONFLICT (customer_id, lower(name)) DO UPDATE SET name = tags.name RETURNING id`, [run.customer_id, tag, createdBy(rule)])).rows[0];
          await db.query(
            `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by) VALUES ($1, 'general_device', $2, $3)
             ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`, [t.id, ctx.device.id, createdBy(rule)]);
        } else {
          await db.query(
            `DELETE FROM tag_assignments a USING tags t
              WHERE t.id = a.tag_id AND t.customer_id = $1 AND lower(t.name) = lower($2) AND a.entity_type = 'general_device' AND a.entity_id = $3`,
            [run.customer_id, tag, ctx.device.id]);
        }
        await audit(db, {
          customerId: run.customer_id, entityType: "general_devices", entityName: ctx.device.name, action: action.kind === "add_tag" ? "tag-added" : "tag-removed",
          deviceId: ctx.device.id, actor: createdBy(rule), detail: `Tag „${tag}" (Automatik, Lauf #${run.id})`,
        });
        return { status: "success" };
      }
      case "set_maintenance": {
        // Über die vorhandene Prüfung (lib/maintenance.js validateWindow), Zeile wie POST /api/rmm/maintenance.
        const m = dep("maintenance");
        const v = m.validateWindow({ scope: "device", deviceId: ctx.device.id, hours: Number(p.minutes) / 60, reason: p.reason || `Automatik „${rule.name}"` });
        if (v.error) return { status: "failed", error: v.error };
        const w = v.value;
        const row = (await db.query(
          `INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, reason, created_by)
           VALUES ('device', $1, $2, $3, $4, $5, $6) RETURNING id`,
          [run.customer_id, ctx.device.id, w.startsAt, w.endsAt, w.reason, createdBy(rule)])).rows[0];
        await audit(db, {
          customerId: run.customer_id, entityType: "rmm_maintenance", entityName: ctx.device.name, action: "maintenance-started",
          deviceId: ctx.device.id, actor: createdBy(rule),
          detail: `Wartung (${m.SCOPE_LABELS.device}) bis ${w.endsAt.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}${w.reason ? ` — ${w.reason}` : ""}`,
        });
        return { status: "success", maintenanceId: row.id };
      }
      default:
        return { status: "failed", error: "Unbekannte Aktion." };
    }
  } catch (err) {
    // Fehlertexte ohne interne Einzelheiten nach außen; Adressen nennt guardedPost nicht.
    return { status: "failed", error: clip((err && err.message) || err) };
  }
}

// --- Befehlsende, Minutentakt --------------------------------------------------------------------
async function onCommandFinished(command) {
  if (!command || !command.automation_run_id || !FINAL_COMMAND.has(command.status)) return null;
  return advance(command.automation_run_id);
}

async function tick() {
  const db = pool();
  if (!db) return null;
  const client = await db.connect();
  try {
    const got = (await client.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_TICK])).rows[0].ok;
    if (!got) return null;
    try {
      // Hängende Läufe über 24 h: aufgeben (der Befehl ist längst verfallen oder der Job hängt).
      const timedOut = (await db.query(
        `UPDATE rmm_automation_runs SET status = 'failed', finished_at = now(), reason = $1
          WHERE status IN ('queued', 'running') AND started_at < now() - ($2 || ' hours')::interval RETURNING id`,
        ["Zeitüberschreitung: der Lauf kam in 24 Stunden nicht zu Ende.", String(RUN_TIMEOUT_HOURS)])).rows.length;
      // Offene Läufe weiterschalten (Hook verpasst, Neustart des Prozesses, Befehl verfallen).
      const open = (await db.query(
        `SELECT id FROM rmm_automation_runs WHERE status IN ('queued', 'running') AND started_at < now() - interval '30 seconds'
          ORDER BY started_at LIMIT 200`)).rows;
      let advanced = 0;
      for (const r of open) {
        try {
          const out = await advance(r.id);
          if (out && out.done) advanced++;
        } catch (err) {
          console.error(`Automatik: Lauf ${r.id} nicht weitergeschaltet:`, err.message);
        }
      }
      return { timedOut, advanced, open: open.length };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_TICK]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

// --- Trockenlauf ---------------------------------------------------------------------------------
// rule: geprüfte Regel (validateRule().value oder DB-Zeile mit trigger/conditions/customer_id).
// Prüft die letzten Ereignisse dieser Art (mit dem HEUTIGEN Stand der Geräte) — ohne Aktionen.
async function dryRun(db, rule, { limit = DRY_RUN_LIMIT } = {}) {
  const event = rule.trigger && rule.trigger.event;
  const customerId = rule.customerId !== undefined ? rule.customerId : rule.customer_id;
  const rows = (await db.query(
    `SELECT e.*, c.name AS customer_name, gd.name AS device_name
       FROM rmm_automation_events e
       JOIN customers c ON c.id = e.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = e.general_device_id
      WHERE e.event_type = $1 AND ($2::int IS NULL OR e.customer_id = $2)
      ORDER BY e.at DESC, e.id DESC LIMIT $3`, [event, customerId || null, Math.min(Math.max(1, limit), DRY_RUN_LIMIT)])).rows;
  const items = [];
  for (const r of rows) {
    const ids = { customerId: r.customer_id, deviceId: r.general_device_id, agentId: r.agent_id, alarmId: /:alarm:(\d+)$/.test(r.event_ref) ? Number(/:alarm:(\d+)$/.exec(r.event_ref)[1]) : null };
    const ctx = await buildContext(db, { type: r.event_type, data: r.data || {} }, ids);
    ctx.groupIds = R.needsGroups(rule.conditions) ? await groupIdsFor(db, ctx, rule.conditions) : null;
    const matched = R.matches(rule, ctx);
    const miss = matched ? null : R.firstMiss(rule, ctx);
    items.push({
      at: r.at, customer: r.customer_name, customerId: r.customer_id, device: r.device_name || null, deviceId: r.general_device_id,
      title: (ctx.alert && ctx.alert.title) || (r.data && (r.data.alarm || r.data.device || r.data.name)) || "",
      matched, why: miss ? R.describeCondition(miss) : "",
    });
  }
  return { total: items.length, matched: items.filter((i) => i.matched).length, items };
}

// Im Dienst: an die Ereignisse hängen. Liefert die Abmeldung.
function attach(events = dep("dokuEvents")) {
  return events.subscribe((ev) => handleEvent(ev).catch((err) => console.error("Automatik:", err.message)));
}

module.exports = {
  configure, reset, attach, handleEvent, advance, onCommandFinished, tick, dryRun, sealSecrets, openSecrets, execute,
  eventRefOf, runOutcome, onlyIfRefusal, resolveIds, buildContext, guardReason, LOCK_TICK, LOCK_RULE, LOCK_RUN,
};
