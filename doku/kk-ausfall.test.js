// Nachzug 2, N1 (Review doku-Nachzug Nr. 1 und 4): fällt settings bei `on` aus, geht keine
// Alarm-Benachrichtigung endgültig verloren. „Kreis nicht ermittelbar" wird nie als `skipped` gebucht:
// nichts ins Zustellprotokoll, Warnzeile, im nächsten Takt erneut. Automatik: Lauf sichtbar als
// fehlgeschlagen mit Grund (ein Ereignis wird nicht nachgeholt). Das Verzeichnis ist prozessweit
// höchstens 60 s alt und überbrückt einen Ausfall mit der letzten guten Antwort. Ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const { createOwnerScopes } = require("./lib/owner-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let permsDown = false;
const stub = kit.permissionsStub(CA, { extra: { chefin: { mode: "beschraenkt", customers: [], locations: {} } } });
const scopes = createScope({
  app: "doku", isAdmin: () => false, username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: async (n, u) => { if (permsDown) throw new Error("settings aus"); return stub(n, u); },
  enforce: () => "on", onDeny: () => {},
});
const DIR = [
  { uid: "u-chefin", username: "chefin", email: "chefin@example.test", active: true, superuser: true },
  { uid: "u-tech", username: kit.ACCOUNTS.nurA.username, email: "tech@example.test", active: true, superuser: false },
];

// Uhr und Verzeichnis steuerbar; Warnungen gesammelt.
function harness() {
  const h = { t: 1_000_000, dirDown: false, fetches: 0, warns: [] };
  h.owners = createOwnerScopes({
    scopes, mode: () => "on", now: () => h.t, log: { warn: (m) => h.warns.push(String(m)) },
    fetchUsers: async () => { h.fetches++; if (h.dirDown) throw new Error("settings aus"); return DIR; },
  });
  return h;
}
const quiet = async (fn) => {
  const w = console.warn; console.warn = () => {};
  try { return await fn(); } finally { console.warn = w; }
};

test("Verzeichnis prozessweit: höchstens 60 s alt, nicht ein Abruf je Sitzung", async () => {
  const h = harness();
  await h.owners.session().scopeOf("chefin");
  await h.owners.session().scopeOf("chefin");
  await h.owners.session().allowsRule({ created_by: "tech@example.test" }, 1);
  assert.equal(h.fetches, 1, "drei Sitzungen, ein Abruf");
  h.t += 61_000;
  await h.owners.session().scopeOf("chefin");
  assert.equal(h.fetches, 2, "nach 60 s frisch");
});

test("settings-Ausfall: letzte gute Antwort gilt weiter (Superuser bleibt unbeschränkt), Alter im Log", async () => {
  const h = harness();
  await h.owners.session().scopeOf("chefin");
  h.dirDown = true;
  h.t += 120_000;
  const sc = await h.owners.session().scopeOf("chefin");
  assert.equal(sc.all, true, "Superuser-Merkmal aus der letzten guten Antwort");
  assert.ok(h.warns.some((w) => /letzte gute Antwort/.test(w) && /120 s/.test(w)), h.warns.join("\n"));
  // Kein Abruf-Sturm: innerhalb der nächsten 60 s kein neuer Versuch.
  const before = h.fetches;
  await h.owners.session().scopeOf("chefin");
  assert.equal(h.fetches, before);
});

test("Nie ein Verzeichnis gehabt: „nicht ermittelbar“ ist ein Wiederholen, kein endgültiges Überspringen", async () => {
  const h = harness();
  h.dirDown = true;
  const r = await h.owners.session().allowsRule({ created_by: "tech@example.test" }, 2);
  assert.equal(r.ok, false);
  assert.equal(r.retry, true);
  // Kreis selbst nicht ermittelbar (permissionsFor wirft): ebenso Wiederholen.
  const h2 = harness();
  permsDown = true;
  try {
    const r2 = await h2.owners.session().allowsRule({ created_by: "tech@example.test" }, 2);
    assert.equal(r2.retry, true);
  } finally { permsDown = false; }
  // Kunde außerhalb des Kreises bleibt ein endgültiges Überspringen.
  const r3 = await harness().owners.session().allowsRule({ created_by: "tech@example.test" }, 2);
  assert.equal(r3.ok, false);
  assert.ok(!r3.retry);
});

// --- Alarm-Takt ---------------------------------------------------------------------------------------
async function notifyRun(owners, rules, alerts) {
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
  await quiet(() => notifier.run({ connect: async () => client }, { openSecret: () => ({}), stackMail, baseUrl: "", ownerSession: () => owners.session() }));
  return { log, mails };
}
const alertOf = (id, customerId) => ({
  id, customer_id: customerId, customer_name: `K${customerId}`, customer_central_id: null, device_name: "PC", title: "Platte voll",
  severity: "error", status: "open", opened_at: new Date().toISOString(), in_maintenance: false,
});
const ruleOf = (id, createdBy) => ({
  id, name: `R${id}`, enabled: true, customer_id: null, min_severity: "warning", channel: "email", recipients: `r${id}@example.test`,
  created_at: "2020-01-01T00:00:00Z", created_by: createdBy, repeat_minutes: 0, notify_resolved: false,
});

test("Alarm-Takt: settings bei on aus → nichts im Protokoll; kommt settings zurück, geht der Alarm genau einmal raus", async () => {
  const h = harness();
  h.dirDown = true;
  const down = await notifyRun(h.owners, [ruleOf(1, "tech@example.test"), ruleOf(2, "chefin@example.test")], [alertOf(10, 1)]);
  assert.deepEqual(down.log, [], "kein endgültiges „übersprungen“");
  assert.equal(down.mails.length, 0);
  h.dirDown = false;
  h.t += 61_000;
  const up = await notifyRun(h.owners, [ruleOf(1, "tech@example.test"), ruleOf(2, "chefin@example.test")], [alertOf(10, 1)]);
  assert.deepEqual(up.log.map((l) => [l.rule, l.ok]), [[1, true], [2, true]]);

  // Kreis nicht ermittelbar (Verzeichnis da, Rechte-Abruf scheitert): ebenso nichts im Protokoll.
  permsDown = true;
  try {
    const h2 = harness();
    const r = await notifyRun(h2.owners, [ruleOf(1, "tech@example.test")], [alertOf(10, 1)]);
    assert.deepEqual(r.log, []);
  } finally { permsDown = false; }
});

// --- Automatik ----------------------------------------------------------------------------------------
test("Automatik: settings bei on aus → Lauf fehlgeschlagen mit klarem Grund (sichtbar, nicht still)", async () => {
  const engine = require("./lib/automation-engine");
  const runs = [];
  const db = {
    query: async (sql, p) => {
      if (/FROM rmm_automation_rules r/.test(sql)) return { rows: [{ id: 1, name: "A1", enabled: true, customer_id: null, trigger: { event: "alarm.raised" }, conditions: [], actions: [], max_per_hour: 10, cooldown_minutes: 0, created_by: "tech@example.test" }] };
      if (/FROM customers WHERE id = \$1/.test(sql)) return { rows: [{ id: 1, name: "K1", central_id: null, deleted_at: null }] };
      if (/count\(\*\)::int AS n FROM rmm_automation_runs/.test(sql)) return { rows: [{ n: 0 }] };
      if (/INSERT INTO rmm_automation_runs/.test(sql)) { const run = { id: 1, rule_id: p[0], status: p[7], reason: p[9] }; runs.push(run); return { rows: [run] }; }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  db.connect = async () => db;
  const h = harness();
  h.dirDown = true;
  engine.configure({ pool: db, ownerSession: () => h.owners.session(), logAudit: null });
  try {
    await quiet(() => engine.handleEvent({ type: "alarm.raised", customerId: 1, eventId: "e-1", data: {} }));
  } finally {
    engine.reset();
  }
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "failed");
  assert.match(runs[0].reason, /nicht ermittelbar/);
});

// Nachprüfung N-1: ein Lauf, der nur wegen des nicht ermittelbaren Kreises fehlschlug, hat nichts
// ausgeführt. Er darf weder den Stundendeckel füllen noch Abstand/Schleifenschutz auslösen — sonst
// bleibt dasselbe Gerät nach der Rückkehr von settings bis zu 24 h ausgesperrt.
test("Automatik: Ausfall-Läufe zählen nicht für Stundendeckel, Abstand und Schleifenschutz", async () => {
  const engine = require("./lib/automation-engine");
  const { RULE_SCOPE_UNKNOWN } = require("./lib/owner-scope");
  const counts = [];
  const db = {
    query: async (sql, p) => {
      if (/FROM rmm_automation_rules r/.test(sql)) return { rows: [{ id: 1, name: "A1", enabled: true, customer_id: null, trigger: { event: "alarm.raised" }, conditions: [], actions: [], max_per_hour: 10, cooldown_minutes: 0, created_by: "chefin" }] };
      if (/FROM customers WHERE id = \$1/.test(sql)) return { rows: [{ id: 1, name: "K1", central_id: null, deleted_at: null }] };
      if (/count\(\*\)::int AS n FROM rmm_automation_runs/.test(sql)) { counts.push({ sql, p }); return { rows: [{ n: 0 }] }; }
      if (/INSERT INTO rmm_automation_runs/.test(sql)) return { rows: [{ id: 1, rule_id: p[0], status: p[7], reason: p[9] }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  db.connect = async () => db;
  const h = harness();
  h.dirDown = true;
  engine.configure({ pool: db, ownerSession: () => h.owners.session(), logAudit: null });
  try {
    await quiet(() => engine.handleEvent({ type: "alarm.raised", customerId: 1, eventId: "e-2", data: {} }));
  } finally {
    engine.reset();
  }
  assert.equal(counts.length, 1, "Stundendeckel wurde gezählt");
  assert.match(counts[0].sql, /NOT \(status = 'failed' AND starts_with\(reason, \$\d+::text\)\)/);
  assert.ok(counts[0].p.includes(RULE_SCOPE_UNKNOWN), "Ausfall-Grund als Parameter");
  // Abstand/Schleifenschutz (braucht ein Gerät, hier statisch): dieselbe Ausnahme in beiden Zählungen.
  const src = require("fs").readFileSync(require("path").join(__dirname, "lib/automation-engine.js"), "utf8");
  assert.equal(src.split("${ran(").length - 1, 2, "beide Zählungen nutzen dieselbe Bedingung");
  assert.equal(/status <> 'skipped' AND started_at/.test(src), false, "keine Zählung mehr ohne die Ausnahme");
  assert.match(src, /const ran = \(n\) => `status <> 'skipped' AND NOT \(status = 'failed' AND starts_with\(reason, \$\$\{n\}::text\)\)`;/);
});
