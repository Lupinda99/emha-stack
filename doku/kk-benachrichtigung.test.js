// Kundenkreis Welle 2, Paket P7 (Spec 4.5, 5.6): Benachrichtigungen und Jobs — ohne Datenbank.
// Empfänger-Auswahl: Gruppen über settings mit Kundenkennung (settings filtert), Sammelmails ohne
// Kennung (settings: nur Unbeschränkte), feste Adressen/Rufnummern/Kanäle unverändert. Jobziele: bei jedem Lauf mit dem
// heutigen Kreis des Besitzers geschnitten. Fernsteuerungs-Rechte außerhalb des Kreises zurück.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const audience = require("./lib/notify-audience");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
const reports = [];
const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA),
  enforce: () => mode,
  onDeny: (req, info) => reports.push(info),
});
const quietLog = { warn() {}, error() {}, log() {} };

// --- Empfänger-Auswahl --------------------------------------------------------------------------------
test("notify-audience: ein Kunde → dessen Kennung, mehrere/ohne zentrale Kennung → keine (settings: nur Unbeschränkte)", async () => {
  const centralOf = async (ids) => new Map(ids.filter((i) => i === 1).map((i) => [i, CA]));
  assert.equal(audience.forCustomer(CA), CA);
  assert.equal(audience.forCustomer(null), undefined);
  assert.equal(await audience.forCustomers([1, 1], centralOf), CA);
  assert.equal(await audience.forCustomers([1, 2], centralOf), undefined);
  assert.equal(await audience.forCustomers([2], centralOf), undefined, "Kunde ohne zentrale Kennung");
  assert.equal(await audience.forCustomers([1], async () => { throw new Error("db"); }), undefined);
  assert.equal(Object.hasOwn(audience, "NO_CUSTOMER"), false, "doku setzt noCustomer nirgends");
});

test("Alarm-Mail: Gruppen mit Kundenkennung, feste Adressen unverändert, Webhook-Inhalt ohne neue Felder", async () => {
  const notifier = require("./lib/alert-notifier");
  const calls = { notify: [], mail: [] };
  const stackMail = {
    notify: async (p) => { calls.notify.push(p); return { ok: true, sent: 1 }; },
    sendMail: async (p) => { calls.mail.push(p); return { ok: true }; },
  };
  const rule = { id: 1, name: "R", channel: "email", recipients: "tool-doku, it@example.test", customer_id: null };
  const msg = { kind: "opened", title: "T", text: "x", dedupe: "d", customerCentral: CA, alert: { id: 5, customerId: 1, customer: "A", title: "T" } };
  const prev = process.env.SCOPE_ENFORCE;
  try {
    process.env.SCOPE_ENFORCE = "on";
    await notifier.sendTo(rule, {}, msg, { stackMail });
    assert.equal(calls.notify[0].customerId, CA);
    assert.deepEqual(calls.notify[0].recipients, { groups: ["tool-doku"] });
    assert.deepEqual(calls.mail[0].to, ["it@example.test"], "feste Adresse bleibt");
    assert.equal(Object.hasOwn(msg.alert, "customerCentral"), false, "msg.alert geht unverändert an Webhooks");
    process.env.SCOPE_ENFORCE = "off";
    await notifier.sendTo(rule, {}, msg, { stackMail });
    assert.equal(calls.notify[1].customerId, CA, "Kennung immer (settings entscheidet nach seinem Schalter)");
    // Interne Meldung (kein Kunde): nie eine Kennung.
    process.env.SCOPE_ENFORCE = "on";
    await notifier.sendTo(rule, {}, { ...msg, customerCentral: null, alert: { id: null, customerId: null } }, { stackMail });
    assert.equal(calls.notify[2].customerId, undefined);
    assert.equal(calls.notify[2].noCustomer, undefined, "Eingangsstörung nennt Zahlen über alle Kunden: kein noCustomer");
  } finally {
    if (prev === undefined) delete process.env.SCOPE_ENFORCE; else process.env.SCOPE_ENFORCE = prev;
  }
});

test("Fristen-Digest: über mehrere Kunden ohne Kennung (nur Unbeschränkte), über einen Kunden mit dessen Kennung", async () => {
  const D = require("./lib/deadline-digest");
  const MONDAY_0630 = Date.UTC(2026, 8, 28, 4, 30);
  const collectDeps = {
    expiringAssets: async () => [{ kind: "asset", customerId: 2, customer: "B", typeName: "FW", title: "FW", field: "Ende", date: "2026-10-05" }],
    expiringLicenses: async () => [{ id: 1, produkt: "P", ablaufdatum: "2026-10-01", customer_id: 1, customer_name: "A" }],
    expiringCredentials: async () => [],
  };
  const run = async (deps = collectDeps) => {
    const calls = [];
    const j = D.createDigestJob({ collectDeps: deps, notify: async (p) => { calls.push(p); return { ok: true }; }, log: quietLog,
      centralOf: async (ids) => new Map(ids.map((i) => [i, i === 1 ? CA : null]).filter(([, c]) => c)) });
    await j.runOnce({ now: MONDAY_0630, force: true });
    return calls[0];
  };
  const multi = await run();
  assert.equal(Object.hasOwn(multi, "customerId"), false);
  assert.equal(Object.hasOwn(multi, "noCustomer"), false, "nennt Kunden: nie noCustomer");
  assert.equal((await run({ ...collectDeps, expiringAssets: async () => [] })).customerId, CA, "nur ein Kunde → dessen Kreis");
});

// --- Jobziele -----------------------------------------------------------------------------------------
test("Jobziele: bei jedem Lauf mit dem heutigen Kreis des Besitzers geschnitten; log lässt alles und meldet", async () => {
  const engine = require("./rmm/job-engine");
  const agents = [{ id: 11, customer_id: 1, hostname: "A-1" }, { id: 22, customer_id: 2, hostname: "B-1" }];
  const owners = { "chef": kit.ACCOUNTS.unbeschraenkt.username, "tech": kit.ACCOUNTS.nurA.username, "neu": kit.ACCOUNTS.leer.username };
  engine.onOwnerScope((name) => scopes.forUser(owners[name] || name, [], undefined));
  try {
    mode = "on";
    const ids = async (job) => (await engine.cutToOwnerScope(job, agents)).map((a) => a.id);
    assert.deepEqual(await ids({ owner: "tech" }), [11]);
    assert.deepEqual(await ids({ owner: "", created_by: "tech" }), [11], "ohne owner gilt created_by");
    assert.deepEqual(await ids({ owner: "neu" }), []);
    assert.deepEqual(await ids({ owner: "chef" }), [11, 22]);

    // startRun legt nur Ziele im Kreis an (Lauf mit Bedenkzeit: kein Befehl wird eingereicht).
    const inserted = [];
    const db = { query: async (sql, p) => {
      if (/FROM rmm_agents a JOIN customers c/.test(sql)) return { rows: agents };
      if (/INSERT INTO rmm_job_runs/.test(sql)) return { rows: [{ id: 99, steps: [] }] };
      // Abgeschnittene Ziele stehen seit dem Nachzug als „übersprungen (Kundenkreis)" im Lauf.
      if (/INSERT INTO rmm_job_run_targets/.test(sql) && !/'skipped'/.test(sql)) { inserted.push(p[1]); return { rows: [] }; }
      return { rows: [], rowCount: 0 };
    } };
    const out = await engine.startRun(db, { id: 1, name: "J", owner: "tech", customer_id: null, steps: [], target: { agentIds: [11, 22] } }, { holdId: 7 });
    assert.equal(out.targets, 1);
    assert.deepEqual(inserted, [11]);

    mode = "log";
    reports.length = 0;
    assert.deepEqual(await ids({ owner: "tech" }), [11, 22], "log sperrt nichts");
    assert.ok(reports.some((r) => r.enforced === false), "… meldet aber");
  } finally {
    mode = "on";
    engine.onOwnerScope(null);
  }
});

// --- Fernsteuerungs-Rechte ------------------------------------------------------------------------------
test("Aufräumlauf: Rechte auf Geräte außerhalb des heutigen Kreises werden entzogen, settings-Ausfall entzieht nichts", async () => {
  const mesh = require("./lib/mesh-users");
  const live = [
    { id: 1, mesh_user: "user//t-a", customer_id: 1, username: kit.ACCOUNTS.nurA.username, authentik_uid: "" },
    { id: 2, mesh_user: "user//t-a", customer_id: 2, username: kit.ACCOUNTS.nurA.username, authentik_uid: "" },
    { id: 3, mesh_user: "user//t-c", customer_id: 2, username: kit.ACCOUNTS.unbeschraenkt.username, authentik_uid: "" },
  ];
  const revoked = [];
  const db = { query: async (sql, p) => {
    // Kunden aller Agenten des Knotens (Review kke-fern, Befund 2): hier je Recht genau einer.
    if (/FROM rmm_remote_grants g\s+JOIN rmm_mesh_users u/.test(sql)) return { rows: live.map((r) => ({ ...r, customers: [r.customer_id] })) };
    if (/UPDATE rmm_remote_grants SET revoked_at = now\(\), revoked_by/.test(sql)) { revoked.push(...p[0]); return { rows: [] }; }
    return { rows: [{ n: 0 }], rowCount: 0 };
  } };
  mode = "on";
  await mesh.revokeOutsideScope(db, {}, (u, uid) => scopes.forUser(u, [], uid));
  assert.deepEqual(revoked, [2]);
  revoked.length = 0;
  const r = await mesh.revokeOutsideScope(db, {}, async () => { throw new Error("settings aus"); });
  assert.deepEqual(revoked, []);
  assert.equal(r.errors.length, 2);
  mode = "log";
  await mesh.revokeOutsideScope(db, {}, (u, uid) => scopes.forUser(u, [], uid));
  assert.deepEqual(revoked, [], "log entzieht nichts");
  mode = "on";
});
