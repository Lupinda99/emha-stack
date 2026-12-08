// Eskalationskette an Alarmregeln (RMM-Abgleich Nr. 24): Stufe 1 sofort, jede weitere Stufe X Minuten
// nach der vorherigen, solange der Alarm offen und NICHT bestätigt ist. Je Stufe feste Empfänger oder
// „wer gerade Dienst hat“ aus einem Bereitschaftsplan (lib/oncall.js), Kanal E-Mail oder SMS.
//
// Läuft im Takt der Alarm-Benachrichtigungen (lib/alert-notifier.js run) unter derselben
// Advisory-Sperre. Die Kette kommt ZUSÄTZLICH zur normalen Zustellung der Regel (Neu, Eskaliert,
// Erinnerung, Behoben) — Regeln ohne Stufen arbeiten unverändert.
//
// Höchstens einmal je (Alarm, Regel, Stufe): vor dem Versand wird die Stufe in rmm_escalation_fires
// beansprucht (UNIQUE, ON CONFLICT DO NOTHING). Das übersteht einen Neustart und schützt auch dann
// vor Doppelversand, wenn zwei Instanzen gleichzeitig takten. Bricht der Prozess zwischen
// Beanspruchen und Versand ab, bleibt die Stufe auf „sending“ stehen und gilt als ausgelöst
// (lieber eine Stufe zu wenig als eine SMS doppelt). Eine fehlgeschlagene Zustellung wird bis zu
// dreimal versucht; übersprungen (SMS-Tagesdeckel, kein Gateway) ist endgültig.
//
// Pausiert (nicht verworfen) wird die Kette bei: Wartungsfenster (wie die normale Zustellung,
// mutedByMaintenance), Notaus (beide Stufen, am Kunden/Standort/Gerät des Alarms), Agent-Eingang
// gestört und Standort offline (für die Einzelalarme des stillen Standorts; der Sammelalarm selbst
// eskaliert). Ruhezeiten der Regel gelten für die Kette nicht — wer erreichbar ist, sagt der Plan.
// Bestätigen oder Auflösen beendet die Kette; nach dem Auflösen bekommt jede Stufe, die wirklich
// zugestellt wurde, einmal die Entwarnung (wenn die Regel „Melden, wenn behoben“ hat).
"use strict";
const oncall = require("./oncall");
const oncallScope = require("./oncall-scope");
const sms = require("./sms");

const STAGE_LOG_KINDS = new Set(["stage", "stage-resolved"]);

function isFresh(rule, alert) {
  const since = new Date(rule.created_at);
  return new Date(alert.opened_at) >= since || (alert.escalated_at && new Date(alert.escalated_at) >= since);
}

// Ergebnis von intake-guard.guardFor() für den Alarm → Grund zum Anhalten oder null.
function intakeHoldReason(guard, alert) {
  if (!guard || !guard.hold) return null;
  if (guard.hold === "gap") return "Agent-Eingang gestört";
  if (guard.hold === "site" && alert.kind !== "site") return "Standort offline";
  return null;
}

const CHANNEL_LABEL = { email: "E-Mail", sms: "SMS" };
function fixedLabel(stage) {
  return stage.channel === "sms" ? stage.recipients.split(/,\s*/).map(sms.maskPhone).join(", ") : stage.recipients;
}

async function loadChain(db, ruleIds, now) {
  const stages = (await db.query(
    `SELECT * FROM rmm_notification_stages WHERE rule_id = ANY($1::int[]) ORDER BY rule_id, stage_no`, [ruleIds])).rows;
  const byRule = new Map();
  for (const s of stages) {
    if (!byRule.has(s.rule_id)) byRule.set(s.rule_id, []);
    byRule.get(s.rule_id).push(s);
  }
  const planIds = [...new Set(stages.map((s) => s.plan_id).filter(Boolean))];
  const plans = await loadPlans(db, planIds, now);
  return { byRule, plans };
}

// Pläne samt Schichten und Ausnahmen (ohne die seit über einem Tag vorbei sind); Map id → plan.
async function loadPlans(db, planIds, now = new Date()) {
  const plans = new Map();
  if (!planIds.length) return plans;
  for (const p of (await db.query(`SELECT * FROM rmm_oncall_plans WHERE id = ANY($1::int[])`, [planIds])).rows) {
    plans.set(p.id, { ...p, shifts: [], overrides: [] });
  }
  for (const s of (await db.query(`SELECT * FROM rmm_oncall_shifts WHERE plan_id = ANY($1::int[]) ORDER BY plan_id, position, id`, [planIds])).rows) {
    if (plans.has(s.plan_id)) plans.get(s.plan_id).shifts.push(s);
  }
  for (const o of (await db.query(
    `SELECT * FROM rmm_oncall_overrides WHERE plan_id = ANY($1::int[]) AND ends_at > $2::timestamptz - interval '1 day' ORDER BY plan_id, starts_at, id`,
    [planIds, new Date(now).toISOString()])).rows) {
    if (plans.has(o.plan_id)) plans.get(o.plan_id).overrides.push(o);
  }
  return plans;
}

// rules: aktive Regeln; alerts: wie in alert-notifier.run (offen, bestätigt, kürzlich behoben; ohne Demo).
// deps: { notifier (attempt, logDelivery, messageFor, ruleMatches, mutedByMaintenance), stackMail, env, baseUrl,
//         now, holdFor(alert) → Grund|null, haltState(db, scope) → { all, scripts }, logAudit,
//         allowPair(rule, alert) → bool (optional: Anleger hat den Kunden heute im Kreis, lib/owner-scope.js),
//         owners (optional: Sitzung aus lib/owner-scope.js — beschränkte Konten im Bereitschaftsplan zählen als
//         nicht verfügbar, lib/oncall-scope.js) }
async function runChain(db, rules, alerts, deps) {
  const { notifier, now = new Date() } = deps;
  if (!rules.length || !alerts.length) return { sent: 0, failed: 0, held: 0 };
  const { byRule, plans } = await loadChain(db, rules.map((r) => r.id), now);
  const chainRules = rules.filter((r) => byRule.has(r.id));
  if (!chainRules.length) return { sent: 0, failed: 0, held: 0 };
  const fireRows = (await db.query(
    `SELECT id, alert_id, rule_id, stage_no, kind, status, attempts, channel, recipients, created_at, updated_at FROM rmm_escalation_fires
      WHERE alert_id = ANY($1::int[]) AND rule_id = ANY($2::int[])`,
    [alerts.map((a) => a.id), chainRules.map((r) => r.id)])).rows;
  // Wieder geöffneter Alarm (rmm-monitor: dieselbe ID, opened_at neu): Auslösungen aus der Zeit davor
  // gehören zum alten Vorfall. Sie werden entfernt, sonst eskalierte der Alarm nie wieder.
  const openedAt = new Map(alerts.filter((a) => a.status === "open").map((a) => [a.id, new Date(a.opened_at).getTime()]));
  const stale = fireRows.filter((f) => f.created_at && openedAt.has(f.alert_id) && new Date(f.created_at).getTime() < openedAt.get(f.alert_id));
  if (stale.length) {
    await db.query(`DELETE FROM rmm_escalation_fires WHERE id = ANY($1::bigint[])`, [stale.map((f) => f.id)]);
  }
  const staleIds = new Set(stale.map((f) => f.id));
  const firesFor = new Map();
  for (const f of fireRows) {
    if (staleIds.has(f.id)) continue;
    const k = `${f.rule_id}:${f.alert_id}`;
    if (!firesFor.has(k)) firesFor.set(k, []);
    firesFor.get(k).push(f);
  }
  const haltCache = new Map();
  const halted = async (alert) => {
    if (haltCache.has(alert.id)) return haltCache.get(alert.id);
    const haltState = deps.haltState || require("./command-guard").haltState;
    const h = await haltState(db, { customer_id: alert.customer_id, location_id: alert.location_id || alert.device_location_id || null, general_device_id: alert.general_device_id || null });
    const v = h && (h.all || h.scripts) ? (h.all ? "Notaus" : "Notaus (Skripte und Automatik)") : null;
    haltCache.set(alert.id, v);
    return v;
  };

  let sent = 0, failed = 0, held = 0;
  for (const rule of chainRules) {
    const stages = byRule.get(rule.id);
    for (const alert of alerts) {
      // Regel eines Anlegers ohne diesen Kunden im Kreis: keine Stufe (die Zustellung selbst steht
      // schon als übersprungen im Protokoll).
      if (deps.allowPair && !(await deps.allowPair(rule, alert))) continue;
      const fires = firesFor.get(`${rule.id}:${alert.id}`) || [];
      if (alert.status === "resolved") {
        if (!rule.notify_resolved) continue;
        // Je zugestellter Stufe genau eine Entwarnung. Scheitert der Versand, wird er wie eine Stufe bis zu
        // MAX_STAGE_ATTEMPTS-mal wiederholt (Review 2026-12-04, B-N1) — sonst bliebe die Bereitschaft nach
        // einer kurzen Störung des Versands ohne Entwarnung. Zugestellt oder übersprungen ist endgültig.
        const resolved = new Map(fires.filter((f) => f.kind === "resolved").map((f) => [Number(f.stage_no), f]));
        for (const f of fires.filter((x) => x.kind === "stage" && x.status === "sent" && x.recipients)) {
          const prev = resolved.get(Number(f.stage_no));
          if (prev && !(prev.status === "failed" && Number(prev.attempts) < oncall.MAX_STAGE_ATTEMPTS)) continue;
          const r = await sendResolved(db, rule, alert, f, deps, prev ? prev.id : null);
          if (r === "sent") sent++; else if (r === "failed") failed++;
        }
        continue;
      }
      // Bestätigt beendet die Kette (Alarm bleibt offen, aber jemand kümmert sich).
      if (alert.status !== "open") continue;
      if (!notifier.ruleMatches(rule, alert) || !isFresh(rule, alert)) continue;
      const due = oncall.nextDueStage(stages, alert, fires.filter((f) => f.kind === "stage"), now);
      if (!due) continue;
      // Erst prüfen, wenn wirklich etwas fällig ist (der Notaus kostet eine Abfrage).
      const why = notifier.mutedByMaintenance(alert) ? "Wartungsfenster" : (deps.holdFor && deps.holdFor(alert)) || await halted(alert);
      if (why) { held++; continue; }
      const r = await fireStage(db, rule, alert, due, plans, deps);
      if (r === "sent") sent++; else if (r === "failed") failed++; else if (r === "held") held++;
    }
  }
  return { sent, failed, held };
}

async function claim(db, rule, alert, stageNo, kind, retryId) {
  if (retryId) {
    return (await db.query(
      `UPDATE rmm_escalation_fires SET status = 'sending', attempts = attempts + 1, updated_at = now()
        WHERE id = $1 AND status = 'failed' RETURNING id, attempts`, [retryId])).rows[0] || null;
  }
  return (await db.query(
    `INSERT INTO rmm_escalation_fires (alert_id, rule_id, stage_no, kind, status, attempts) VALUES ($1, $2, $3, $4, 'sending', 1)
     ON CONFLICT (alert_id, rule_id, stage_no, kind) DO NOTHING RETURNING id, attempts`,
    [alert.id, rule.id, stageNo, kind])).rows[0] || null;
}

async function finishFire(db, id, { status, channel, recipients, label, detail }) {
  await db.query(
    `UPDATE rmm_escalation_fires SET status = $2, channel = $3, recipients = $4, target_label = $5, detail = $6, updated_at = now() WHERE id = $1`,
    [id, status, channel, recipients, String(label || "").slice(0, 500), String(detail || "").slice(0, 300)]);
}

function alertRef(alert) {
  return { id: alert.id, customerId: alert.customer_id, customer: alert.customer_name, device: alert.device_name, title: alert.title, severity: alert.severity, status: alert.status };
}

async function audit(db, deps, alert, detail, result = "ok") {
  if (!deps.logAudit) return;
  await deps.logAudit(db, {
    customerId: alert.customer_id, entityType: "rmm_alerts", entityName: alert.device_name || "", action: "alert-escalation-stage",
    detail, actor: "system", result, deviceId: Number.isInteger(alert.general_device_id) ? alert.general_device_id : undefined,
  }).catch((err) => console.error("Audit Eskalationsstufe:", err.message));
}

async function fireStage(db, rule, alert, due, plans, deps) {
  const { notifier } = deps;
  const stage = due.stage;
  const no = Number(stage.stage_no);
  // Beschränkte Konten im Plan (A3): Kundenkreis vor dem Beanspruchen klären. Nicht ermittelbar (settings aus) →
  // Stufe höchstens HOLD_MAX_MS nach ihrer Fälligkeit zurückstellen (der nächste Takt prüft neu). Danach nie
  // Stille: nur der Rückfall-Empfänger bekommt die Stufe (sonst „unbesetzt“, die nächste Stufe folgt), mit Vermerk.
  let scoped = null, degraded = false;
  const now = deps.now || new Date();
  if (stage.target === "oncall" && deps.owners && plans.get(stage.plan_id)) {
    scoped = await oncallScope.excludeFor(deps.owners, plans.get(stage.plan_id));
    if (scoped.unknown) {
      const waited = due.dueAt != null ? now.getTime() - due.dueAt : Infinity;
      if (waited < oncallScope.HOLD_MAX_MS) {
        console.warn(`Eskalation: Stufe ${no} der Regel ${rule.id} für Alarm ${alert.id} zurückgestellt — Kundenkreis der Bereitschaft nicht ermittelbar (settings nicht erreichbar).`);
        return "held";
      }
      degraded = true;
      console.warn(`Eskalation: Stufe ${no} der Regel ${rule.id} für Alarm ${alert.id} — Kundenkreis weiter nicht ermittelbar, Rückfall-Empfänger statt Plan.`);
      scoped = await oncallScope.excludeFor(deps.owners, plans.get(stage.plan_id), { degraded: true });
    }
  }
  const c = await claim(db, rule, alert, no, "stage", due.retry ? due.fireId : null);
  if (!c) return null;
  const ref = `${alert.title} (Alarm #${alert.id})`;
  const chan = CHANNEL_LABEL[stage.channel] || stage.channel;

  let recipients, label, skippedText = "";
  if (stage.target === "oncall") {
    const plan = plans.get(stage.plan_id);
    const who = plan ? oncall.recipientsFor(plan, stage.channel, now, { exclude: scoped && scoped.exclude }) : { nobody: true };
    const skippedRestricted = [], skippedUnknown = [];
    for (const x of who.skipped || []) {
      const n = x.name || x.email || x.phone;
      if (!n) continue;
      (scoped && scoped.keys.has(oncall.personKey(x)) ? skippedRestricted : skippedUnknown).push(n);
    }
    skippedText = (skippedRestricted.length ? ` — ${oncallScope.SUFFIX}: ${skippedRestricted.join(", ")}` : "")
      + (degraded ? ` — ${oncallScope.UNKNOWN_SUFFIX} (Einstellungen nicht erreichbar), nur Rückfall-Empfänger${skippedUnknown.length ? `; nicht alarmiert: ${skippedUnknown.join(", ")}` : ""}` : "");
    if (skippedRestricted.length && scoped) {
      await oncallScope.noticeRestricted(db, plan, scoped.entries, { stackMail: deps.stackMail, now: deps.now || new Date(), baseUrl: deps.baseUrl })
        .catch((err) => console.error("Bereitschaft (beschränkte Konten):", err.message));
    }
    if (who.nobody) {
      const planName = plan ? plan.name : `#${stage.plan_id}`;
      const detail = `Plan „${planName}“: niemand im Dienst mit ${stage.channel === "sms" ? "Rufnummer" : "E-Mail-Adresse"} und kein passender Rückfall-Empfänger${skippedText}`;
      await finishFire(db, c.id, { status: "unstaffed", channel: stage.channel, recipients: "", label: planName, detail });
      if (plan) {
        await db.query(`UPDATE rmm_oncall_plans SET last_unstaffed_at = now(), last_unstaffed_detail = $2 WHERE id = $1`,
          [plan.id, `Stufe ${no} der Regel „${rule.name}“, Alarm #${alert.id}`.slice(0, 300)]);
      }
      await notifier.logDelivery(db, rule.id, alert.id, "stage", { ok: false, skipped: true, detail: `Stufe ${no}: ${detail}`.slice(0, 300) });
      await audit(db, deps, alert, `${ref} — Stufe ${no} der Regel „${rule.name}“ nicht zugestellt: ${detail}`, "error");
      return "unstaffed";
    }
    recipients = who.recipients.join(", ");
    label = `${plan.name}: ${who.label}${who.fallback ? " (Rückfall-Empfänger)" : ""}${skippedText}`;
  } else {
    recipients = stage.recipients;
    label = fixedLabel(stage);
  }

  const msg = notifier.messageFor("stage", alert, deps.baseUrl);
  msg.title = msg.title.replace(/^\[Eskalation/, `[Eskalation Stufe ${no}`);
  msg.text = `Eskalationsstufe ${no} — bisher hat niemand den Alarm bestätigt.\n${msg.text}`;
  msg.dedupe = `rmm-${alert.id}-${rule.id}-stage-${no}-${c.attempts}`;
  msg.alert = alertRef(alert);
  msg.customerCentral = alert.customer_central_id || null; // Kundenkreis (P7), nicht im Webhook-Inhalt
  const pseudo = { id: rule.id, name: rule.name, channel: stage.channel, recipients, customer_id: rule.customer_id };
  const r = await notifier.attempt(db, pseudo, () => ({}), msg, { stackMail: deps.stackMail, env: deps.env, fetchImpl: deps.fetchImpl });
  // Teilerfolg (eine von mehreren Nummern gescheitert) gilt als zugestellt: ein neuer Versuch ginge
  // wieder an alle und brächte den schon Erreichten dieselbe SMS doppelt.
  if (!r.ok && r.partial) r.ok = true;
  const status = r.ok ? "sent" : r.skipped ? "skipped" : "failed";
  await finishFire(db, c.id, { status, channel: stage.channel, recipients, label, detail: `${r.detail}${skippedText}` });
  await notifier.logDelivery(db, rule.id, alert.id, "stage", { ok: r.ok, skipped: r.skipped, channel: stage.channel, detail: `Stufe ${no} → ${label}: ${r.detail}`.slice(0, 300) });
  const word = r.ok ? "zugestellt" : r.skipped ? `übersprungen (${r.detail})` : `fehlgeschlagen (${r.detail}), Versuch ${c.attempts} von ${oncall.MAX_STAGE_ATTEMPTS}`;
  await audit(db, deps, alert, `${ref} — Stufe ${no} der Regel „${rule.name}“ an ${label} per ${chan}: ${word}`, r.ok || r.skipped ? "ok" : "error");
  return status;
}

// retryId: Zeile einer gescheiterten Entwarnung, die noch einmal versucht wird (claim zählt den Versuch).
async function sendResolved(db, rule, alert, fire, deps, retryId = null) {
  const { notifier } = deps;
  const c = await claim(db, rule, alert, Number(fire.stage_no), "resolved", retryId);
  if (!c) return null;
  const msg = notifier.messageFor("resolved", alert, deps.baseUrl);
  // Ein neuer Versuch bekommt einen eigenen Schlüssel, sonst gälte er dem Versand als Dublette des gescheiterten.
  msg.dedupe = `rmm-${alert.id}-${rule.id}-stage-${fire.stage_no}-resolved${c.attempts > 1 ? `-${c.attempts}` : ""}`;
  msg.alert = alertRef(alert);
  msg.customerCentral = alert.customer_central_id || null; // Kundenkreis (P7), nicht im Webhook-Inhalt
  const pseudo = { id: rule.id, name: rule.name, channel: fire.channel, recipients: fire.recipients, customer_id: rule.customer_id };
  const r = await notifier.attempt(db, pseudo, () => ({}), msg, { stackMail: deps.stackMail, env: deps.env, fetchImpl: deps.fetchImpl });
  // Teilerfolg gilt wie bei der Stufe als zugestellt: ein neuer Versuch ginge wieder an alle.
  if (!r.ok && r.partial) r.ok = true;
  const status = r.ok ? "sent" : r.skipped ? "skipped" : "failed";
  await finishFire(db, c.id, { status, channel: fire.channel, recipients: fire.recipients, label: "", detail: r.detail });
  await notifier.logDelivery(db, rule.id, alert.id, "stage-resolved", { ok: r.ok, skipped: r.skipped, channel: fire.channel, detail: `Entwarnung an Stufe ${fire.stage_no}: ${r.detail}`.slice(0, 300) });
  return status;
}

module.exports = { runChain, loadPlans, intakeHoldReason, isFresh, STAGE_LOG_KINDS };
