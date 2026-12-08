// Eskalationskette (lib/escalation.js) ohne Postgres: ein Speicher-Double für Stufen, Pläne und
// rmm_escalation_fires (mit derselben Eindeutigkeit wie die Migration), eingespeiste Uhr, falscher
// Mailversand. Geprüft: Bestätigen stoppt, jede Stufe einmal, Neustart mitten in der Kette, zwei
// Instanzen gleichzeitig, Wartung/Notaus/Eingangsstörung pausieren, niemand im Dienst, Entwarnung,
// SMS-Tagesdeckel.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const escalation = require("./lib/escalation");
const notifier = require("./lib/alert-notifier");

const T0 = Date.parse("2026-12-07T10:00:00Z"); // Montag 11:00 Berlin
const at = (min) => new Date(T0 + min * 60000);

function fakeDb({ stages, plans = [], shifts = [], overrides = [], smsToday = 0 }) {
  const fires = [];
  const log = [];
  const planRows = plans.map((p) => ({ last_unstaffed_at: null, ...p }));
  let nextId = 1;
  const db = {
    fires, log, plans: planRows,
    async query(sql, p = []) {
      if (/FROM rmm_notification_stages/.test(sql)) return { rows: stages.filter((s) => p[0].includes(s.rule_id)) };
      if (/FROM rmm_oncall_plans WHERE id = ANY/.test(sql)) return { rows: planRows.filter((x) => p[0].includes(x.id)) };
      if (/FROM rmm_oncall_shifts/.test(sql)) return { rows: shifts.filter((x) => p[0].includes(x.plan_id)) };
      if (/FROM rmm_oncall_overrides/.test(sql)) return { rows: overrides.filter((x) => p[0].includes(x.plan_id)) };
      if (/^\s*SELECT id, alert_id, rule_id, stage_no/.test(sql)) return { rows: fires.filter((f) => p[0].includes(f.alert_id) && p[1].includes(f.rule_id)).map((f) => ({ ...f })) };
      if (/INSERT INTO rmm_escalation_fires/.test(sql)) {
        const [alertId, ruleId, stageNo, kind] = p;
        if (fires.some((f) => f.alert_id === alertId && f.rule_id === ruleId && f.stage_no === stageNo && f.kind === kind)) return { rows: [] };
        const row = { id: nextId++, alert_id: alertId, rule_id: ruleId, stage_no: stageNo, kind, status: "sending", attempts: 1, channel: "", recipients: "" };
        fires.push(row);
        return { rows: [{ id: row.id, attempts: 1 }] };
      }
      if (/UPDATE rmm_escalation_fires SET status = 'sending'/.test(sql)) {
        const f = fires.find((x) => x.id === p[0] && x.status === "failed");
        if (!f) return { rows: [] };
        f.status = "sending"; f.attempts++;
        return { rows: [{ id: f.id, attempts: f.attempts }] };
      }
      if (/UPDATE rmm_escalation_fires SET status = \$2/.test(sql)) {
        const f = fires.find((x) => x.id === p[0]);
        Object.assign(f, { status: p[1], channel: p[2], recipients: p[3], target_label: p[4], detail: p[5] });
        return { rows: [] };
      }
      if (/UPDATE rmm_oncall_plans SET last_unstaffed_at/.test(sql)) {
        const pl = planRows.find((x) => x.id === p[0]);
        pl.last_unstaffed_at = new Date(); pl.last_unstaffed_detail = p[1];
        return { rows: [] };
      }
      if (/DELETE FROM rmm_escalation_fires WHERE id = ANY/.test(sql)) {
        for (const id of p[0]) { const i = fires.findIndex((f) => f.id === id); if (i >= 0) fires.splice(i, 1); }
        return { rows: [] };
      }
      if (/INSERT INTO rmm_notification_log/.test(sql)) { log.push({ rule_id: p[0], alert_id: p[1], kind: p[2], ok: p[3], detail: p[4] }); return { rows: [] }; }
      if (/count\(\*\)::int AS n FROM rmm_notification_log/.test(sql)) return { rows: [{ n: smsToday }] };
      throw new Error(`unerwartete Abfrage: ${sql.slice(0, 80)}`);
    },
  };
  return db;
}

const rule = (o = {}) => ({ id: 1, name: "Kritisch", enabled: true, customer_id: null, min_severity: "error", channel: "email", notify_resolved: true, created_at: "2026-12-01T00:00:00Z", ...o });
const alert = (o = {}) => ({ id: 7, customer_id: 33, customer_name: "Muster GmbH", device_name: "SRV-01", general_device_id: 5, title: "Dienst steht", severity: "critical", status: "open", opened_at: at(0).toISOString(), kind: "", ...o });
const STAGES = [
  { rule_id: 1, stage_no: 1, delay_minutes: 0, channel: "email", target: "fixed", recipients: "team@firma.test", plan_id: null },
  { rule_id: 1, stage_no: 2, delay_minutes: 15, channel: "email", target: "oncall", recipients: "", plan_id: 3 },
  { rule_id: 1, stage_no: 3, delay_minutes: 30, channel: "email", target: "fixed", recipients: "chef@firma.test", plan_id: null },
];
const PLAN = { id: 3, name: "Technik", fallback_name: "", fallback_email: "", fallback_phone: "" };
const SHIFTS = [{ plan_id: 3, person_name: "Anna", email: "anna@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5], start_minute: 480, end_minute: 1020 }];

function deps(now, extra = {}) {
  const mails = [];
  const audits = [];
  return {
    mails, audits,
    d: {
      notifier, now, baseUrl: "https://doku.example.test", env: {},
      stackMail: { sendMail: async (m) => { mails.push(m); return { ok: true }; }, notify: async () => ({ ok: true, sent: 1 }) },
      haltState: async () => ({ all: false, scripts: false }),
      logAudit: async (_db, a) => { audits.push(a); },
      ...extra,
    },
  };
}
const run = (db, rules, alerts, x) => escalation.runChain(db, rules, alerts, x.d);

test("Kette: Stufe 1 sofort, jede Stufe einmal, Stufe 2 an wer Dienst hat, Stufe 3 nach weiteren 30 min", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  let x = deps(at(0));
  await run(db, [rule()], [alert()], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["team@firma.test"]]);
  assert.match(x.mails[0].subject, /^\[Eskalation Stufe 1 · Kritisch\]/);
  assert.match(x.audits[0].detail, /\(Alarm #7\) — Stufe 1 der Regel „Kritisch“ an team@firma\.test per E-Mail: zugestellt/);
  x = deps(at(1));
  await run(db, [rule()], [alert()], x);
  assert.equal(x.mails.length, 0, "Stufe 1 nicht doppelt");
  x = deps(at(15));
  await run(db, [rule()], [alert()], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["anna@firma.test"]], "Montag 11:15 hat Anna Dienst");
  assert.match(x.audits[0].detail, /Technik: Anna/);
  x = deps(at(44));
  await run(db, [rule()], [alert()], x);
  assert.equal(x.mails.length, 0);
  x = deps(at(45));
  await run(db, [rule()], [alert()], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["chef@firma.test"]]);
  x = deps(at(600));
  await run(db, [rule()], [alert()], x);
  assert.equal(x.mails.length, 0, "nach der letzten Stufe ist Schluss");
  assert.deepEqual(db.log.map((l) => l.kind), ["stage", "stage", "stage"], "im Versandprotokoll (SMS-Tagesdeckel je Regel)");
});

test("Bestätigen beendet die Kette; eine Regel ohne Stufen bleibt außen vor", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  await run(db, [rule()], [alert()], deps(at(0)));
  const x = deps(at(20));
  await run(db, [rule(), rule({ id: 2, name: "ohne Stufen" })], [alert({ status: "acknowledged" })], x);
  assert.equal(x.mails.length, 0);
  assert.equal(db.fires.length, 1);
});

test("Neustart mitten in der Kette: nichts doppelt, die nächste Stufe kommt pünktlich", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  await run(db, [rule()], [alert()], deps(at(0)));
  await run(db, [rule()], [alert()], deps(at(15)));
  // „Neustart“: frische Module-Abhängigkeiten, nur der gespeicherte Stand bleibt. Ein Abbruch mitten
  // im Versand hinterlässt „sending“ — gilt als ausgelöst.
  db.fires.find((f) => f.stage_no === 2).status = "sending";
  delete require.cache[require.resolve("./lib/escalation")];
  const fresh = require("./lib/escalation");
  let x = deps(at(30));
  await fresh.runChain(db, [rule()], [alert()], x.d);
  assert.equal(x.mails.length, 0);
  x = deps(at(46));
  await fresh.runChain(db, [rule()], [alert()], x.d);
  assert.deepEqual(x.mails.map((m) => m.to), [["chef@firma.test"]]);
});

test("zwei Instanzen gleichzeitig: jede Stufe genau einmal versandt", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  const a = deps(at(0)), b = deps(at(0));
  await Promise.all([run(db, [rule()], [alert()], a), run(db, [rule()], [alert()], b)]);
  assert.equal(a.mails.length + b.mails.length, 1);
});

test("Wartungsfenster, Notaus und gestörter Agent-Eingang pausieren; danach geht es weiter", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  let x = deps(at(0));
  let r = await run(db, [rule()], [alert({ in_maintenance: true })], x);
  assert.equal(x.mails.length, 0);
  assert.equal(r.held, 1);
  // Kategorie „immer melden“ (Vorfall) läuft auch in der Wartung.
  x = deps(at(0));
  await run(db, [rule()], [alert({ id: 8, in_maintenance: true, kind: "incident" })], x);
  assert.equal(x.mails.length, 1);
  x = deps(at(1), { haltState: async () => ({ all: true, scripts: false }) });
  r = await run(db, [rule()], [alert()], x);
  assert.equal(x.mails.length, 0);
  x = deps(at(1), { haltState: async () => ({ all: false, scripts: true }) });
  await run(db, [rule()], [alert()], x);
  assert.equal(x.mails.length, 0, "auch die Notaus-Stufe „Skripte und Automatik“");
  x = deps(at(2), { holdFor: () => "Agent-Eingang gestört" });
  await run(db, [rule()], [alert()], x);
  assert.equal(x.mails.length, 0);
  x = deps(at(3));
  await run(db, [rule()], [alert()], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["team@firma.test"]], "nach dem Ende der Pause: Stufe 1");
});

test("Halt-Gründe aus dem Fehlalarm-Schutz: Eingangslücke für alle, stiller Standort nur für Einzelalarme", () => {
  assert.equal(escalation.intakeHoldReason({ hold: "gap" }, { kind: "" }), "Agent-Eingang gestört");
  assert.equal(escalation.intakeHoldReason({ hold: "site" }, { kind: "" }), "Standort offline");
  assert.equal(escalation.intakeHoldReason({ hold: "site" }, { kind: "site" }), null, "der Sammelalarm eskaliert");
  assert.equal(escalation.intakeHoldReason({ hold: "grace" }, { kind: "" }), null);
  assert.equal(escalation.intakeHoldReason(null, { kind: "" }), null);
});

test("niemand im Dienst und kein Rückfall: Stufe als unbesetzt vermerkt, Audit-Fehler, Warnung am Plan", async () => {
  const db = fakeDb({ stages: [{ ...STAGES[1], stage_no: 1, delay_minutes: 0 }], plans: [PLAN], shifts: SHIFTS });
  const x = deps(new Date("2026-12-12T10:00:00Z")); // Samstag
  await run(db, [rule()], [alert({ opened_at: "2026-12-12T10:00:00Z" })], x);
  assert.equal(x.mails.length, 0);
  assert.equal(db.fires[0].status, "unstaffed");
  assert.equal(x.audits[0].result, "error");
  assert.match(x.audits[0].detail, /niemand im Dienst/);
  assert.ok(db.plans[0].last_unstaffed_at, "Plan trägt die Warnung");
  const y = deps(new Date("2026-12-12T10:05:00Z"));
  await run(db, [rule()], [alert({ opened_at: "2026-12-12T10:00:00Z" })], y);
  assert.equal(y.audits.length, 0, "nicht jede Minute erneut");
  // Mit Rückfall-Empfänger geht es dorthin.
  const db2 = fakeDb({ stages: [{ ...STAGES[1], stage_no: 1, delay_minutes: 0 }], plans: [{ ...PLAN, fallback_name: "Zentrale", fallback_email: "zentrale@firma.test" }], shifts: SHIFTS });
  const z = deps(new Date("2026-12-12T10:00:00Z"));
  await run(db2, [rule()], [alert({ opened_at: "2026-12-12T10:00:00Z" })], z);
  assert.deepEqual(z.mails.map((m) => m.to), [["zentrale@firma.test"]]);
  assert.match(z.audits[0].detail, /Rückfall-Empfänger/);
});

test("Auflösen: Entwarnung genau einmal an jede zugestellte Stufe, nicht ohne „Melden, wenn behoben“", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  await run(db, [rule()], [alert()], deps(at(0)));
  await run(db, [rule()], [alert()], deps(at(15)));
  const off = deps(at(16));
  await run(db, [rule({ notify_resolved: false })], [alert({ status: "resolved" })], off);
  assert.equal(off.mails.length, 0);
  let x = deps(at(16));
  await run(db, [rule()], [alert({ status: "resolved" })], x);
  assert.deepEqual(x.mails.map((m) => m.to).sort(), [["anna@firma.test"], ["team@firma.test"]]);
  assert.ok(x.mails.every((m) => /^\[Behoben\]/.test(m.subject)));
  x = deps(at(17));
  await run(db, [rule()], [alert({ status: "resolved" })], x);
  assert.equal(x.mails.length, 0);
  x = deps(at(50));
  await run(db, [rule()], [alert({ status: "resolved" })], x);
  assert.equal(db.fires.filter((f) => f.kind === "stage").length, 2, "nach dem Auflösen keine weitere Stufe");
});

test("SMS-Stufe: Tagesdeckel der Regel gilt weiter (übersprungen, endgültig)", async () => {
  const smsStage = [{ rule_id: 1, stage_no: 1, delay_minutes: 0, channel: "sms", target: "fixed", recipients: "+491700000001", plan_id: null }];
  const db = fakeDb({ stages: smsStage, smsToday: 50 });
  const env = { SMS_GATEWAY_URL: "https://sms.example.test/send", SMS_DAILY_CAP: "50" };
  let x = deps(at(0), { env, fetchImpl: async () => { throw new Error("darf nicht senden"); } });
  await run(db, [rule()], [alert()], x);
  assert.equal(db.fires[0].status, "skipped");
  assert.match(db.fires[0].detail, /Tagesdeckel/);
  x = deps(at(5), { env });
  await run(db, [rule()], [alert()], x);
  assert.equal(db.fires.length, 1, "übersprungen ist endgültig");
});

test("fehlgeschlagene Zustellung: bis zu drei Versuche, dann weiter zur nächsten Stufe", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  const failing = (now) => deps(now, { stackMail: { sendMail: async () => ({ ok: false, reason: "Server weg" }) } });
  for (const m of [0, 1, 2, 3]) await run(db, [rule()], [alert()], failing(at(m)));
  const f = db.fires.find((x) => x.stage_no === 1);
  assert.equal(f.status, "failed");
  assert.equal(f.attempts, 3);
  const x = deps(at(15));
  await run(db, [rule()], [alert()], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["anna@firma.test"]]);
});

// --- Befunde aus dem Review vom 2026-12-04 --------------------------------------------------------

test("SMS-Stufe mit Teilerfolg: gilt als zugestellt, kein zweiter Versand an die schon Erreichten (H1)", async () => {
  const smsStage = [{ rule_id: 1, stage_no: 1, delay_minutes: 0, channel: "sms", target: "fixed", recipients: "+491700000001, +491700000002", plan_id: null }];
  const db = fakeDb({ stages: smsStage });
  const env = { SMS_GATEWAY_URL: "https://sms.example.test/send" };
  const sentTo = [];
  const fetchImpl = async (_u, init) => {
    const to = JSON.parse(init.body).to;
    sentTo.push(to);
    return to.endsWith("2") ? { ok: false, status: 500, text: async () => "kaputt" } : { ok: true, status: 200, text: async () => "" };
  };
  for (const m of [0, 1, 2, 3]) await run(db, [rule()], [alert()], deps(at(m), { env, fetchImpl }));
  assert.equal(db.fires.length, 1);
  assert.equal(db.fires[0].status, "sent");
  assert.match(db.fires[0].detail, /1 von 2 fehlgeschlagen/);
  assert.equal(sentTo.filter((n) => n.endsWith("1")).length, 1, "die erreichte Nummer bekommt die SMS genau einmal");
});

test("Entwarnung: fehlgeschlagene Zustellung wird wiederholt, höchstens drei Versuche, nach Erfolg nie wieder (B-N1)", async () => {
  const one = [STAGES[0]];
  const failing = (now, onTry = () => {}) => deps(now, { stackMail: { sendMail: async () => { onTry(); return { ok: false, reason: "Server weg" }; } } });
  const resolvedFire = (db) => db.fires.find((f) => f.kind === "resolved");

  const db = fakeDb({ stages: one });
  await run(db, [rule()], [alert()], deps(at(0)));
  await run(db, [rule()], [alert({ status: "resolved" })], failing(at(5)));
  assert.equal(resolvedFire(db).status, "failed");
  assert.equal(resolvedFire(db).attempts, 1);
  let x = deps(at(6));
  await run(db, [rule()], [alert({ status: "resolved" })], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["team@firma.test"]], "zweiter Versuch stellt zu");
  assert.equal(resolvedFire(db).status, "sent");
  assert.equal(resolvedFire(db).attempts, 2);
  x = deps(at(7));
  await run(db, [rule()], [alert({ status: "resolved" })], x);
  assert.equal(x.mails.length, 0, "nach Erfolg nie wieder");

  const db2 = fakeDb({ stages: one });
  await run(db2, [rule()], [alert()], deps(at(0)));
  let tries = 0;
  for (const m of [5, 6, 7, 8, 9]) await run(db2, [rule()], [alert({ status: "resolved" })], failing(at(m), () => { tries++; }));
  assert.equal(tries, 3, "dauerhaft gestört: nach drei Versuchen ist Schluss");
  assert.equal(resolvedFire(db2).attempts, 3);
  assert.equal(db2.fires.filter((f) => f.kind === "resolved").length, 1, "eine Zeile je Stufe, kein zweiter Eintrag");
});

test("Entwarnung per SMS mit Teilerfolg: gilt als zugestellt, kein zweiter Versand an die schon Erreichten (B-N1)", async () => {
  const smsStage = [{ rule_id: 1, stage_no: 1, delay_minutes: 0, channel: "sms", target: "fixed", recipients: "+491700000001, +491700000002", plan_id: null }];
  const db = fakeDb({ stages: smsStage });
  const env = { SMS_GATEWAY_URL: "https://sms.example.test/send" };
  const sentTo = [];
  const fetchImpl = (failSecond) => async (_u, init) => {
    const to = JSON.parse(init.body).to;
    sentTo.push(to);
    return failSecond && to.endsWith("2") ? { ok: false, status: 500, text: async () => "kaputt" } : { ok: true, status: 200, text: async () => "" };
  };
  await run(db, [rule()], [alert()], deps(at(0), { env, fetchImpl: fetchImpl(false) }));
  sentTo.length = 0;
  for (const m of [5, 6, 7]) await run(db, [rule()], [alert({ status: "resolved" })], deps(at(m), { env, fetchImpl: fetchImpl(true) }));
  assert.equal(db.fires.find((f) => f.kind === "resolved").status, "sent");
  assert.equal(sentTo.filter((n) => n.endsWith("1")).length, 1, "die erreichte Nummer bekommt die Entwarnung genau einmal");
});

test("wieder geöffneter Alarm (gleiche ID, opened_at neu): die Kette beginnt von vorn (M3)", async () => {
  const db = fakeDb({ stages: STAGES, plans: [PLAN], shifts: SHIFTS });
  db.fires.push({ id: 900, alert_id: 7, rule_id: 1, stage_no: 1, kind: "stage", status: "sent", attempts: 1, channel: "email", recipients: "team@firma.test", created_at: at(-600).toISOString(), updated_at: at(-600).toISOString() });
  const x = deps(at(0));
  await run(db, [rule()], [alert({ opened_at: at(0).toISOString() })], x);
  assert.deepEqual(x.mails.map((m) => m.to), [["team@firma.test"]], "Stufe 1 geht erneut raus");
  assert.ok(!db.fires.some((f) => f.id === 900), "Auslösung des alten Vorfalls entfernt");
});
