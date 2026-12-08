// Routen der Bereitschaftspläne (rmm/oncall-routes.js) und der Stufen an Alarmregeln
// (rmm/notification-routes.js) ohne Postgres: Fake-App, Fake-Rechte, Pool-Double mit Transaktion.
// Rechte wie die Alarmregeln: lesen rmm.view, ändern rmm.notifications.edit.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
const oncallRoutes = require("./rmm/oncall-routes");
const notificationRoutes = require("./rmm/notification-routes");

const withScope = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || require("@emha/stack-core/stack-scope").SYSTEM }), ...rest); // Kundenkreis: unbeschränkt (ohne Riegel)
function fakeApp() {
  const handlers = {};
  return { handlers, app: new Proxy({}, { get: (_t, m) => (path, h) => { handlers[`${String(m).toUpperCase()} ${path}`] = withScope(h); } }) };
}
function res() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
function rights(list) {
  return (req, r, perm) => { if (list.includes(perm)) return true; r.status(403).json({ error: "Dafür fehlt das Recht." }); return false; };
}
function pool(handler) {
  const calls = [];
  const query = async (sql, p) => { calls.push({ sql, p }); return (await handler(sql, p)) || { rows: [] }; };
  return { calls, query, connect: async () => ({ query, release() {} }) };
}
const writes = (calls) => calls.filter((c) => /^\s*(INSERT|UPDATE|DELETE)/.test(c.sql));
const NOW = new Date("2026-12-07T10:00:00Z"); // Montag 11:00 Berlin

function setupPlans(perms, handler = () => null) {
  const { app, handlers } = fakeApp();
  const audits = [];
  const p = pool(handler);
  oncallRoutes.register(app, {
    pool: p, requirePermission: rights(perms), hasPermission: (_req, perm) => perms.includes(perm),
    logAudit: async (_db, a) => { audits.push(a); }, currentUser: () => "tester", clock: () => NOW,
  });
  return { h: handlers, p, audits };
}

const PLAN_BODY = {
  name: "Technik", fallbackName: "Zentrale", fallbackEmail: "zentrale@firma.test",
  shifts: [{ name: "Anna", email: "anna@firma.test", weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }],
  overrides: [{ name: "Carla", phone: "+491700000003", replacesName: "Anna", from: "2026-12-24T08:00", to: "2026-12-27T08:00" }],
};

test("Pläne: ändern nur mit rmm.notifications.edit — 403 ohne Schreibzugriff", async () => {
  for (const [method, path, req] of [
    ["POST", "/api/rmm/oncall-plans", { body: PLAN_BODY }],
    ["PUT", "/api/rmm/oncall-plans/:id", { params: { id: "3" }, body: PLAN_BODY }],
    ["DELETE", "/api/rmm/oncall-plans/:id", { params: { id: "3" } }],
  ]) {
    const { h, p } = setupPlans(["rmm.view"]);
    const r = res();
    await h[`${method} ${path}`](req, r);
    assert.equal(r.code, 403, `${method} ${path}`);
    assert.equal(writes(p.calls).length, 0);
  }
  const { h } = setupPlans([]);
  const r = res();
  await h["GET /api/rmm/oncall-plans"]({}, r);
  assert.equal(r.code, 403, "lesen braucht rmm.view");
});

test("Plan anlegen: Validierung lehnt ab, bevor etwas geschrieben wird; sonst Transaktion + Audit", async () => {
  {
    const { h, p } = setupPlans(["rmm.notifications.edit"]);
    const r = res();
    await h["POST /api/rmm/oncall-plans"]({ body: { ...PLAN_BODY, shifts: [{ ...PLAN_BODY.shifts[0], end: "17:99" }] } }, r);
    assert.equal(r.code, 400);
    assert.match(r.body.error, /HH:MM/);
    assert.equal(p.calls.length, 0);
  }
  const { h, p, audits } = setupPlans(["rmm.notifications.edit"], (sql) => (/INSERT INTO rmm_oncall_plans/.test(sql) ? { rows: [{ id: 9 }] } : null));
  const r = res();
  await h["POST /api/rmm/oncall-plans"]({ body: PLAN_BODY }, r);
  assert.equal(r.code, 201);
  assert.equal(r.body.id, 9);
  const sqls = p.calls.map((c) => c.sql.trim().split(/\s+/).slice(0, 3).join(" "));
  assert.equal(sqls[0], "BEGIN");
  assert.equal(sqls.at(-1), "COMMIT");
  const ov = p.calls.find((c) => /INSERT INTO rmm_oncall_overrides/.test(c.sql));
  assert.equal(ov.p[5], "2026-12-24T07:00:00.000Z", "Ortszeit Berlin → UTC");
  assert.equal(audits[0].action, "create");
  assert.equal(audits[0].entityType, "rmm_oncall_plans");
  assert.match(audits[0].detail, /1 Schicht\(en\), 1 Ausnahme\(n\), Rückfall-Empfänger: ja/);
});

test("Plan doppelt benannt → 400 und ROLLBACK", async () => {
  const { h, p } = setupPlans(["rmm.notifications.edit"], (sql) => {
    if (/INSERT INTO rmm_oncall_plans/.test(sql)) { const e = new Error("dup"); e.code = "23505"; throw e; }
    return null;
  });
  const r = res();
  await h["POST /api/rmm/oncall-plans"]({ body: PLAN_BODY }, r);
  assert.equal(r.code, 400);
  assert.match(r.body.error, /existiert schon/);
  assert.ok(p.calls.some((c) => c.sql === "ROLLBACK"));
});

test("Plan löschen: nicht, solange eine Stufe ihn nutzt (409); sonst gelöscht und im Audit", async () => {
  const row = { id: 3, name: "Technik" };
  {
    const { h, p } = setupPlans(["rmm.notifications.edit"], (sql) => {
      if (/SELECT \* FROM rmm_oncall_plans WHERE id/.test(sql)) return { rows: [row] };
      if (/FROM rmm_notification_stages s JOIN/.test(sql)) return { rows: [{ plan_id: 3, id: 1, name: "Kritisch" }] };
      return null;
    });
    const r = res();
    await h["DELETE /api/rmm/oncall-plans/:id"]({ params: { id: "3" } }, r);
    assert.equal(r.code, 409);
    assert.match(r.body.error, /„Kritisch“/);
    assert.equal(writes(p.calls).length, 0);
  }
  const { h, audits } = setupPlans(["rmm.notifications.edit"], (sql) => (/SELECT \* FROM rmm_oncall_plans WHERE id/.test(sql) ? { rows: [row] } : null));
  const r = res();
  await h["DELETE /api/rmm/oncall-plans/:id"]({ params: { id: "3" } }, r);
  assert.equal(r.code, 200);
  assert.deepEqual([audits[0].action, audits[0].entityName], ["delete", "Technik"]);
});

test("Planliste und Vorschau: jetzt im Dienst, Warnung bei Lücken ohne Rückfall", async () => {
  const plan = { id: 3, name: "Technik", fallback_name: "", fallback_email: "", fallback_phone: "", last_unstaffed_at: null, last_unstaffed_detail: "" };
  const shift = { plan_id: 3, person_name: "Anna", email: "anna@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5], start_minute: 480, end_minute: 1020 };
  const handler = (sql) => {
    if (/SELECT id FROM rmm_oncall_plans ORDER/.test(sql)) return { rows: [{ id: 3 }] };
    if (/FROM rmm_oncall_plans WHERE id = ANY/.test(sql)) return { rows: [plan] };
    if (/FROM rmm_oncall_shifts/.test(sql)) return { rows: [shift] };
    return null;
  };
  const { h } = setupPlans(["rmm.view", "rmm.notifications.edit"], handler);
  const r = res();
  await h["GET /api/rmm/oncall-plans"]({}, r);
  const item = r.body.items[0];
  assert.deepEqual(item.on_duty_now.names, ["Anna"]);
  assert.deepEqual(item.shifts[0], { restricted: false, uncertain: false, name: "Anna", email: "anna@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" });
  assert.equal(item.warnings[0].kind, "gap", "abends niemand und kein Rückfall");
  assert.equal(item.warnings[0].from, "2026-12-07T16:00:00.000Z");
  const p2 = res();
  await h["GET /api/rmm/oncall-plans/:id/preview"]({ params: { id: "3" } }, p2);
  assert.equal(p2.body.segments[0].names[0], "Anna");
  assert.equal(p2.body.segments.at(-1).to, "2026-12-14T10:00:00.000Z", "genau 7 Tage");
  const p404 = res();
  await h["GET /api/rmm/oncall-plans/:id/preview"]({ params: { id: "x" } }, p404);
  assert.equal(p404.code, 404);
});

// Review 2026-12-04, B-N3: private Rufnummern und Adressen der Bereitschaft gehen nur an Konten, die den
// Plan auch pflegen dürfen (rmm.notifications.edit und unbeschränkt). Alle anderen sehen Namen und Zeiten.
test("Planliste: Kontaktdaten nur für Unbeschränkte mit rmm.notifications.edit, sonst Namen und Zeiten", async () => {
  const plan = { id: 3, name: "Technik", fallback_name: "Zentrale", fallback_email: "zentrale@firma.test", fallback_phone: "+491700000009", last_unstaffed_at: null, last_unstaffed_detail: "" };
  const shift = { plan_id: 3, person_name: "Anna", email: "anna@firma.test", phone: "+491700000001", weekdays: [1, 2, 3, 4, 5], start_minute: 480, end_minute: 1020 };
  const override = { plan_id: 3, person_name: "Carla", email: "", phone: "+491700000003", replaces_name: "Anna", note: "", starts_at: "2026-12-24T07:00:00Z", ends_at: "2026-12-27T07:00:00Z" };
  const handler = (sql) => {
    if (/SELECT id FROM rmm_oncall_plans ORDER/.test(sql)) return { rows: [{ id: 3 }] };
    if (/FROM rmm_oncall_plans WHERE id = ANY/.test(sql)) return { rows: [plan] };
    if (/FROM rmm_oncall_shifts/.test(sql)) return { rows: [shift] };
    if (/FROM rmm_oncall_overrides/.test(sql)) return { rows: [override] };
    return null;
  };
  const list = async (perms, req = {}) => {
    const { h } = setupPlans(perms, handler);
    const r = res();
    await h["GET /api/rmm/oncall-plans"](req, r);
    assert.equal(r.code, 200);
    return r.body;
  };
  const restricted = { all: false, sql: () => "FALSE", sqlOrGlobal: () => "FALSE", require() { throw new Error("nicht erwartet"); } };

  const full = await list(["rmm.view", "rmm.notifications.edit"]);
  assert.equal(full.can_edit, true);
  assert.equal(full.items[0].fallback_email, "zentrale@firma.test");
  assert.equal(full.items[0].shifts[0].phone, "+491700000001");
  assert.equal(full.items[0].overrides[0].phone, "+491700000003");
  assert.equal(full.items[0].has_fallback, true);

  for (const [name, body] of [
    ["nur lesen", await list(["rmm.view"])],
    ["beschränkt trotz Schreibrecht", await list(["rmm.view", "rmm.notifications.edit"], { scope: restricted })],
  ]) {
    const item = body.items[0];
    assert.equal(body.can_edit, false, name);
    assert.ok(!/firma\.test|\+4917/.test(JSON.stringify(body)), `${name}: keine Adresse, keine Rufnummer in der Antwort`);
    assert.deepEqual(item.shifts[0], { restricted: false, uncertain: false, name: "Anna", email: null, phone: null, weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }, name);
    assert.equal(item.overrides[0].name, "Carla", name);
    assert.equal(item.overrides[0].phone, null, name);
    assert.equal(item.fallback_name, "Zentrale", name);
    assert.equal(item.has_fallback, true, `${name}: dass ein Rückfall hinterlegt ist, bleibt sichtbar`);
    assert.deepEqual(item.on_duty_now.names, ["Anna"], name);
  }
});

// --- Stufen an der Alarmregel (notification-routes.js) -------------------------------------------

function setupRules(perms, handler = () => null) {
  const { app, handlers } = fakeApp();
  const audits = [];
  const p = pool(handler);
  notificationRoutes.register(app, { pool: p, requirePermission: rights(perms), logAudit: async (_db, a) => { audits.push(a); }, currentUser: () => "tester", env: {} });
  return { h: handlers, p, audits };
}
const RULE_BODY = { name: "Kritisch", channel: "email", recipients: "team@firma.test", minSeverity: "critical" };

test("Regel mit Stufen: ohne Recht 403; ungültige Stufen 400 ohne Schreiben; Plan muss existieren", async () => {
  {
    const { h, p } = setupRules(["rmm.view"]);
    const r = res();
    await h["POST /api/rmm/notification-rules"]({ body: { ...RULE_BODY, stages: [] } }, r);
    assert.equal(r.code, 403);
    assert.equal(writes(p.calls).length, 0);
  }
  for (const [stages, re] of [
    [[{ target: "fixed", channel: "email", recipients: "" }], /Stufe 1: Empfänger fehlen/],
    [[{ target: "fixed", channel: "email", recipients: "a@firma.test" }, { target: "fixed", channel: "email", recipients: "b@firma.test", delayMinutes: 0 }], /Stufe 2: Wartezeit/],
    [Array.from({ length: 6 }, () => ({ target: "fixed", channel: "email", recipients: "a@firma.test", delayMinutes: 5 })), /Höchstens 5/],
  ]) {
    const { h, p } = setupRules(["rmm.notifications.edit"]);
    const r = res();
    await h["POST /api/rmm/notification-rules"]({ body: { ...RULE_BODY, stages } }, r);
    assert.equal(r.code, 400);
    assert.match(r.body.error, re);
    assert.equal(writes(p.calls).length, 0);
  }
  const { h, p } = setupRules(["rmm.notifications.edit"], (sql) => (/SELECT id FROM rmm_oncall_plans/.test(sql) ? { rows: [] } : null));
  const r = res();
  await h["POST /api/rmm/notification-rules"]({ body: { ...RULE_BODY, stages: [{ target: "oncall", channel: "sms", planId: 4 }] } }, r);
  assert.equal(r.code, 400);
  assert.match(r.body.error, /Bereitschaftsplan nicht gefunden/);
  assert.equal(writes(p.calls).length, 0);
});

test("Regel mit zwei Stufen speichern: in einer Transaktion ersetzt, Audit nennt die Stufen; ohne `stages` unverändert", async () => {
  const existing = { id: 1, name: "Kritisch", channel: "email", recipients: "team@firma.test", customer_id: null, target_secret: "", settings_channel_id: null };
  const handler = (sql) => {
    if (/FROM rmm_notification_rules WHERE id/.test(sql)) return { rows: [existing] };
    if (/SELECT id FROM rmm_oncall_plans/.test(sql)) return { rows: [{ id: 3 }] };
    return null;
  };
  const { h, p, audits } = setupRules(["rmm.notifications.edit"], handler);
  const r = res();
  await h["PUT /api/rmm/notification-rules/:id"]({ params: { id: "1" }, body: { ...RULE_BODY, stages: [
    { target: "oncall", channel: "sms", planId: 3 },
    { target: "fixed", channel: "email", recipients: "chef@firma.test", delayMinutes: 20 },
  ] } }, r);
  assert.equal(r.code, 200);
  const ins = p.calls.filter((c) => /INSERT INTO rmm_notification_stages/.test(c.sql));
  assert.deepEqual(ins.map((c) => c.p), [[1, 1, 0, "sms", "oncall", "", 3], [1, 2, 20, "email", "fixed", "chef@firma.test", null]]);
  assert.ok(p.calls.findIndex((c) => /DELETE FROM rmm_notification_stages/.test(c.sql)) < p.calls.findIndex((c) => /INSERT INTO rmm_notification_stages/.test(c.sql)));
  assert.equal(p.calls.at(-1).sql, "COMMIT");
  assert.match(audits[0].detail, /2 Eskalationsstufe\(n\): 1 sofort SMS Dienst · 2 nach 20 min E-Mail fest/);

  const again = setupRules(["rmm.notifications.edit"], handler);
  const r2 = res();
  await again.h["PUT /api/rmm/notification-rules/:id"]({ params: { id: "1" }, body: RULE_BODY }, r2);
  assert.equal(r2.code, 200);
  assert.equal(again.p.calls.filter((c) => /rmm_notification_stages/.test(c.sql)).length, 0, "ohne `stages`: Stufen bleiben");
});

test("Regelliste zeigt die Stufen mit Plannamen, feste Empfänger nur bei festen Stufen", async () => {
  const row = { id: 1, name: "Kritisch", enabled: true, customer_id: null, min_severity: "critical", channel: "email", recipients: "team@firma.test", target_secret: "", created_at: "2026-12-01T00:00:00Z" };
  const { h } = setupRules(["rmm.view"], (sql) => {
    if (/FROM rmm_notification_rules r/.test(sql)) return { rows: [row] };
    if (/FROM rmm_notification_stages s LEFT JOIN rmm_oncall_plans/.test(sql)) return { rows: [
      { rule_id: 1, stage_no: 1, delay_minutes: 0, channel: "sms", target: "oncall", recipients: "", plan_id: 3, plan_name: "Technik" },
      { rule_id: 1, stage_no: 2, delay_minutes: 15, channel: "email", target: "fixed", recipients: "chef@firma.test", plan_id: null, plan_name: null },
    ] };
    return null;
  });
  const r = res();
  await h["GET /api/rmm/notification-rules"]({}, r);
  assert.deepEqual(r.body.items[0].stages.map((s) => [s.stage_no, s.plan_name, s.recipients]), [[1, "Technik", ""], [2, "", "chef@firma.test"]]);
});
