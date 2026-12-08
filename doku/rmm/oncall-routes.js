// Bereitschaftspläne (RMM › Benachrichtigungen): wer wann Dienst hat, für die Eskalationsstufen der
// Alarmregeln (lib/oncall.js, lib/escalation.js). Rechte wie die Alarmregeln: lesen mit rmm.view,
// ändern mit rmm.notifications.edit.
//
//   GET    /api/rmm/oncall-plans              Pläne mit Schichten, Ausnahmen, „jetzt im Dienst“, Warnungen;
//                                             Adressen und Rufnummern nur für Konten, die Pläne pflegen dürfen
//   GET    /api/rmm/oncall-plans/:id/preview  Besetzung jetzt und in den nächsten 7 Tagen
//   POST   /api/rmm/oncall-plans              anlegen
//   PUT    /api/rmm/oncall-plans/:id          ändern (Schichten und Ausnahmen werden ersetzt)
//   DELETE /api/rmm/oncall-plans/:id          löschen — nicht, solange eine Regel-Stufe ihn nutzt
"use strict";
const oncall = require("../lib/oncall");
const { loadPlans } = require("../lib/escalation");
const { scopeOf, unrestricted, requireUnrestricted } = require("../lib/rmm-scope");

const PREVIEW_DAYS = 7;
const RECENT_UNSTAFFED_MS = 7 * 24 * 3600 * 1000;

function intId(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Warnungen am Plan: in den nächsten 7 Tagen Zeiten ohne Dienst und ohne Rückfall, oder zuletzt
// war bei einer fälligen Stufe niemand erreichbar.
function planWarnings(plan, segments, now) {
  const out = [];
  const gaps = segments.filter((s) => s.nobody);
  if (gaps.length) out.push({ kind: "gap", from: gaps[0].from, to: gaps[0].to, count: gaps.length });
  if (plan.last_unstaffed_at && now.getTime() - new Date(plan.last_unstaffed_at).getTime() < RECENT_UNSTAFFED_MS) {
    out.push({ kind: "unstaffed", at: new Date(plan.last_unstaffed_at).toISOString(), detail: plan.last_unstaffed_detail || "" });
  }
  return out;
}

// contacts: Adressen und Rufnummern der Bereitschaft sind privat und gehen nur an Konten, die den Plan
// pflegen dürfen (Review 2026-12-04, B-N3). Ohne contacts bleiben Namen und Zeiten; ob ein Rückfall
// hinterlegt ist, sagt has_fallback.
function publicPlan(p, { usedBy = [], now = new Date(), segments = null, contacts = false } = {}) {
  const seg = segments || oncall.preview(p, now, PREVIEW_DAYS);
  const duty = oncall.onDutyAt(p, now);
  const contact = (v) => (contacts ? v : null);
  return {
    id: p.id, name: p.name, fallback_name: p.fallback_name, fallback_email: contact(p.fallback_email), fallback_phone: contact(p.fallback_phone),
    has_fallback: Boolean(p.fallback_email || p.fallback_phone),
    shifts: p.shifts.map((s) => ({
      name: s.person_name, email: contact(s.email), phone: contact(s.phone), weekdays: (s.weekdays || []).map(Number),
      start: oncall.formatTime(s.start_minute), end: oncall.formatTime(s.end_minute),
    })),
    overrides: p.overrides.map((o) => ({
      name: o.person_name, email: contact(o.email), phone: contact(o.phone), replaces_name: o.replaces_name, note: o.note,
      starts_at: new Date(o.starts_at).toISOString(), ends_at: new Date(o.ends_at).toISOString(),
      from: oncall.dateToBerlinLocal(o.starts_at), to: oncall.dateToBerlinLocal(o.ends_at),
    })),
    on_duty_now: { names: duty.people.map((x) => x.name), fallback: duty.fallback, nobody: duty.nobody },
    warnings: planWarnings(p, seg, now),
    used_by: usedBy,
    created_by: p.created_by, updated_at: p.updated_at,
  };
}

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, clock = () => new Date() }) {
  // Wer Pläne pflegen darf: das Recht und ein unbeschränkter Kundenkreis (wie save und DELETE unten).
  // Nur diese Konten bekommen die Kontaktdaten und in der Oberfläche die Knöpfe zum Ändern.
  const mayManage = (req) => typeof hasPermission === "function" && hasPermission(req, "rmm.notifications.edit")
    && unrestricted(scopeOf(req), "bereitschaft-pflegen");

  // sc: Kundenkreis — „verwendet von" nennt nur Regeln sichtbarer Kunden und globale Regeln. Beim
  // Löschen (nur Unbeschränkte) zählen alle, damit kein Plan unter einer fremden Regel verschwindet.
  async function usage(ids, sc) {
    if (!ids.length) return new Map();
    const { rows } = await pool.query(
      `SELECT DISTINCT s.plan_id, r.id, r.name FROM rmm_notification_stages s JOIN rmm_notification_rules r ON r.id = s.rule_id
        WHERE s.plan_id = ANY($1::int[]) AND ${sc.sqlOrGlobal("r.customer_id")} ORDER BY r.name`, [ids]);
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.plan_id)) m.set(r.plan_id, []);
      m.get(r.plan_id).push({ id: r.id, name: r.name });
    }
    return m;
  }

  app.get("/api/rmm/oncall-plans", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const now = clock();
    const ids = (await pool.query(`SELECT id FROM rmm_oncall_plans ORDER BY lower(name)`)).rows.map((r) => r.id);
    const plans = await loadPlans(pool, ids, now);
    const used = await usage(ids, scopeOf(req));
    const contacts = mayManage(req);
    res.json({
      can_edit: contacts,
      items: ids.filter((id) => plans.has(id)).map((id) => publicPlan(plans.get(id), { usedBy: used.get(id) || [], now, contacts })),
    });
  });

  app.get("/api/rmm/oncall-plans/:id/preview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const now = clock();
    const plan = id ? (await loadPlans(pool, [id], now)).get(id) : null;
    if (!plan) return res.status(404).json({ error: "Plan nicht gefunden." });
    const segments = oncall.preview(plan, now, PREVIEW_DAYS);
    const duty = oncall.onDutyAt(plan, now);
    res.json({ now: now.toISOString(), on_duty_now: { names: duty.people.map((x) => x.name), fallback: duty.fallback, nobody: duty.nobody }, segments, warnings: planWarnings(plan, segments, now) });
  });

  async function save(req, res, existing) {
    // Bereitschaftspläne gelten für alle Kunden (Personal des Betreibers): ändern nur Unbeschränkte.
    requireUnrestricted(scopeOf(req));
    const c = oncall.cleanPlan(req.body, { now: clock() });
    if (c.error) return res.status(400).json({ error: c.error });
    const v = c.value;
    const client = await pool.connect();
    let id;
    try {
      await client.query("BEGIN");
      if (existing) {
        await client.query(
          `UPDATE rmm_oncall_plans SET name = $2, fallback_name = $3, fallback_email = $4, fallback_phone = $5, updated_at = now() WHERE id = $1`,
          [existing.id, v.name, v.fallback_name, v.fallback_email, v.fallback_phone]);
        id = existing.id;
        await client.query(`DELETE FROM rmm_oncall_shifts WHERE plan_id = $1`, [id]);
        await client.query(`DELETE FROM rmm_oncall_overrides WHERE plan_id = $1`, [id]);
      } else {
        id = (await client.query(
          `INSERT INTO rmm_oncall_plans (name, fallback_name, fallback_email, fallback_phone, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [v.name, v.fallback_name, v.fallback_email, v.fallback_phone, currentUser(req)])).rows[0].id;
      }
      for (const [i, s] of v.shifts.entries()) {
        await client.query(
          `INSERT INTO rmm_oncall_shifts (plan_id, position, person_name, email, phone, weekdays, start_minute, end_minute)
           VALUES ($1, $2, $3, $4, $5, $6::smallint[], $7, $8)`,
          [id, i, s.person_name, s.email, s.phone, s.weekdays, s.start_minute, s.end_minute]);
      }
      for (const o of v.overrides) {
        await client.query(
          `INSERT INTO rmm_oncall_overrides (plan_id, person_name, email, phone, replaces_name, starts_at, ends_at, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, o.person_name, o.email, o.phone, o.replaces_name, o.starts_at.toISOString(), o.ends_at.toISOString(), o.note]);
      }
      await logAudit(client, {
        entityType: "rmm_oncall_plans", entityName: v.name, action: existing ? "update" : "create", actor: currentUser(req),
        detail: `${v.shifts.length} Schicht(en), ${v.overrides.length} Ausnahme(n), Rückfall-Empfänger: ${v.fallback_email || v.fallback_phone ? "ja" : "keiner"}`,
      }, { emit: false });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err.code === "23505") return res.status(400).json({ error: "Ein Plan mit diesem Namen existiert schon." });
      throw err;
    } finally {
      client.release();
    }
    res.status(existing ? 200 : 201).json({ id });
  }

  const load = async (raw) => {
    const id = intId(raw);
    return id ? (await pool.query(`SELECT * FROM rmm_oncall_plans WHERE id = $1`, [id])).rows[0] || null : null;
  };

  app.post("/api/rmm/oncall-plans", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    await save(req, res, null);
  });

  app.put("/api/rmm/oncall-plans/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    const existing = await load(req.params.id);
    if (!existing) return res.status(404).json({ error: "Plan nicht gefunden." });
    await save(req, res, existing);
  });

  app.delete("/api/rmm/oncall-plans/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    const existing = await load(req.params.id);
    if (!existing) return res.status(404).json({ error: "Plan nicht gefunden." });
    requireUnrestricted(scopeOf(req));
    const used = (await usage([existing.id], scopeOf(req))).get(existing.id) || [];
    if (used.length) {
      return res.status(409).json({ error: `Der Plan wird noch in Eskalationsstufen verwendet: ${used.map((r) => `„${r.name}“`).join(", ")}. Erst dort ersetzen.` });
    }
    try {
      await pool.query(`DELETE FROM rmm_oncall_plans WHERE id = $1`, [existing.id]);
    } catch (err) {
      // Zwischen Prüfung und Löschen hat jemand eine Stufe angelegt (FK RESTRICT).
      if (err.code === "23503") return res.status(409).json({ error: "Der Plan wird inzwischen in einer Eskalationsstufe verwendet." });
      throw err;
    }
    await logAudit(pool, { entityType: "rmm_oncall_plans", entityName: existing.name, action: "delete", actor: currentUser(req) });
    res.json({ ok: true });
  });
}

module.exports = { register, publicPlan, planWarnings };
