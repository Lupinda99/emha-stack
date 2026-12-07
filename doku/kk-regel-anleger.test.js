// Nachzug Welle 4 (Review doku Nr. 1, Auftrag A2): Alarm- und Automatik-Regeln wirken für einen
// Kunden nur, solange ihr Anleger (created_by) ihn HEUTE im Kreis hat. off: nichts; log: nur
// melden; on: überspringen und protokollieren. Anleger leer oder nicht im Verzeichnis: Firmenregel,
// läuft weiter. Superuser/Unbeschränkte unverändert. settings bei on aus: überspringen. Ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const { createOwnerScopes } = require("./lib/owner-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
let settingsDown = false;
const reports = [];
const stub = kit.permissionsStub(CA, { extra: { chefin: { mode: "beschraenkt", customers: [], locations: {} } } });
const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: async (n, u) => { if (settingsDown) throw new Error("settings aus"); return stub(n, u); },
  enforce: () => mode,
  onDeny: (req, info) => reports.push(info),
});
const DIR = [
  { uid: "u-chefin", username: "chefin", email: "chefin@example.test", active: true, superuser: true },
  { uid: "u-tech", username: kit.ACCOUNTS.nurA.username, email: "tech@example.test", active: true, superuser: false },
  { uid: "u-alle", username: kit.ACCOUNTS.unbeschraenkt.username, email: "alle@example.test", active: true, superuser: false },
];
let fetches = 0;
const owners = createOwnerScopes({ scopes, fetchUsers: async () => { fetches++; return DIR; }, mode: () => mode });

// --- Alarm-Benachrichtigungen ------------------------------------------------------------------------
async function notifyRun(rules, alerts) {
  const notifier = require("./lib/alert-notifier");
  const log = [];
  const mails = [];
  const client = {
    query: async (sql, p) => {
      if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ ok: true }] };
      if (/FROM rmm_notification_rules WHERE enabled/.test(sql)) return { rows: rules };
      if (/FROM rmm_alerts al JOIN customers c/.test(sql)) return { rows: alerts };
      if (/INSERT INTO rmm_notification_log/.test(sql)) { log.push({ rule: p[0], alert: p[1], ok: p[3], detail: p[4], skipped: p[5] }); return { rows: [] }; }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const stackMail = { sendMail: async (m) => { mails.push(m); return { ok: true }; }, notify: async () => ({ ok: true, sent: 1 }) };
  const out = await notifier.run({ connect: async () => client }, {
    openSecret: () => ({}), stackMail, baseUrl: "", ownerSession: () => owners.session(),
  });
  return { out, log, mails };
}
const alertOf = (id, customerId) => ({
  id, customer_id: customerId, customer_name: `K${customerId}`, customer_central_id: null, device_name: "PC", title: "Platte voll",
  severity: "error", status: "open", opened_at: new Date().toISOString(), in_maintenance: false,
});
const ruleOf = (id, createdBy) => ({
  id, name: `R${id}`, enabled: true, customer_id: null, min_severity: "warning", channel: "email", recipients: `r${id}@example.test`,
  created_at: "2020-01-01T00:00:00Z", created_by: createdBy, repeat_minutes: 0, notify_resolved: false,
});

test("Alarmregel: Anleger ohne den Kunden im Kreis → übersprungen und protokolliert; im Kreis, Superuser, Unbeschränkte, Firmenregeln → gesendet", async () => {
  mode = "on";
  settingsDown = false;
  fetches = 0;
  const rules = [ruleOf(1, "tech@example.test"), ruleOf(2, "chefin@example.test"), ruleOf(3, ""), ruleOf(4, "weg@example.test"), ruleOf(5, kit.ACCOUNTS.unbeschraenkt.username)];
  const { log, mails } = await notifyRun(rules, [alertOf(10, 1), alertOf(20, 2)]);
  const entry = (r, a) => log.find((l) => l.rule === r && l.alert === a);
  assert.equal(entry(1, 10).ok, true, "Kunde im Kreis");
  assert.equal(entry(1, 20).ok, false);
  assert.equal(entry(1, 20).skipped, true, "übersprungen, Protokoll für Unbeschränkte");
  assert.match(entry(1, 20).detail, /Kundenkreis/);
  for (const r of [2, 3, 4, 5]) for (const a of [10, 20]) assert.equal(entry(r, a).ok, true, `Regel ${r} Alarm ${a}`);
  assert.ok(!mails.some((m) => [].concat(m.to).includes("r1@example.test") && /K2/.test(m.subject || m.title || JSON.stringify(m))), "keine Mail über Kunde 2 an Regel 1");
  assert.equal(fetches, 1, "Verzeichnis einmal je Durchlauf");
});

// Nachzug 2 (N1): settings aus ist kein endgültiges „übersprungen" mehr — nichts im Protokoll, nichts
// gesendet, der nächste Takt prüft neu (kk-ausfall.test.js).
test("Alarmregel: settings bei on aus → nichts gesendet, nichts endgültig gebucht (nie „alle\"); log meldet nur; off unverändert", async () => {
  settingsDown = true;
  mode = "on";
  let r = await notifyRun([ruleOf(1, "tech@example.test")], [alertOf(10, 1)]);
  assert.deepEqual(r.log, []);
  assert.equal(r.mails.length, 0);
  settingsDown = false;

  mode = "log";
  reports.length = 0;
  r = await notifyRun([ruleOf(1, "tech@example.test")], [alertOf(20, 2)]);
  assert.equal(r.log[0].ok, true, "log sperrt nicht");
  assert.ok(reports.some((x) => x.enforced === false), "… meldet aber");

  mode = "off";
  fetches = 0;
  r = await notifyRun([ruleOf(1, "tech@example.test")], [alertOf(20, 2)]);
  assert.equal(r.log[0].ok, true);
  assert.equal(fetches, 0, "off: kein Abruf");
  mode = "on";
});

// --- Automatik-Regeln -------------------------------------------------------------------------------
async function automationEvent(rules, customerId) {
  const engine = require("./lib/automation-engine");
  const runs = [];
  const db = {
    query: async (sql, p) => {
      if (/FROM rmm_automation_rules r/.test(sql)) return { rows: rules };
      if (/FROM customers WHERE id = \$1/.test(sql)) return { rows: [{ id: customerId, name: `K${customerId}`, central_id: null, deleted_at: null }] };
      if (/count\(\*\)::int AS n FROM rmm_automation_runs/.test(sql)) return { rows: [{ n: 0 }] };
      if (/INSERT INTO rmm_automation_runs/.test(sql)) {
        const run = { id: runs.length + 1, rule_id: p[0], status: p[7], reason: p[9] };
        runs.push(run);
        return { rows: [run] };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  db.connect = async () => db;
  engine.configure({ pool: db, ownerSession: () => owners.session(), logAudit: null });
  try {
    const out = await engine.handleEvent({ type: "alarm.raised", customerId, eventId: `e-${Math.random()}`, data: {} });
    return { out, runs };
  } finally {
    engine.reset();
  }
}
const autoRule = (id, createdBy) => ({
  id, name: `A${id}`, enabled: true, customer_id: null, trigger: { event: "alarm.raised" }, conditions: [], actions: [],
  max_per_hour: 10, cooldown_minutes: 0, created_by: createdBy,
});

test("Automatik: Regel eines Anlegers ohne den Kunden im Kreis → Lauf „übersprungen (Kundenkreis)\" im Verlauf; sonst wie bisher", async () => {
  mode = "on";
  settingsDown = false;
  const rules = [autoRule(1, "tech@example.test"), autoRule(2, "chefin"), autoRule(3, ""), autoRule(4, "weg@example.test")];
  const b = await automationEvent(rules, 2);
  const run = (id) => b.runs.find((r) => r.rule_id === id);
  assert.equal(run(1).status, "skipped");
  assert.match(run(1).reason, /Kundenkreis/);
  for (const id of [2, 3, 4]) assert.equal(run(id).status, "queued", `Regel ${id}`);
  const a = await automationEvent([autoRule(1, "tech@example.test")], 1);
  assert.equal(a.runs[0].status, "queued", "Kunde im Kreis");

  settingsDown = true;
  const down = await automationEvent([autoRule(1, "tech@example.test")], 1);
  assert.equal(down.runs[0].status, "failed", "settings aus bei on: nie „alle\", sichtbar fehlgeschlagen (Nachzug 2, N1)");
  settingsDown = false;

  mode = "log";
  const lg = await automationEvent([autoRule(1, "tech@example.test")], 2);
  assert.equal(lg.runs[0].status, "queued", "log läuft weiter");
  mode = "off";
  const off = await automationEvent([autoRule(1, "tech@example.test")], 2);
  assert.equal(off.runs[0].status, "queued");
  mode = "on";
});

test("engines gibt Alarm-Takt und Automatik die Anleger-Prüfung mit", () => {
  const src = require("node:fs").readFileSync(require.resolve("./rmm/engines.js"), "utf8");
  assert.match(src, /alertNotifier\.run\(pool, \{[\s\S]{0,400}ownerSession/);
  assert.match(src, /automationEngine\.configure\(\{[\s\S]{0,300}ownerSession/);
});
