// Kundenkreis-Entscheidungen, Paket A4: Offboarding verlangt Übergabe oder Löschen der Regeln, verwaiste
// Regeln sind markiert.
//   Offboarding: zeigt alle Alarm- und Automatik-Regeln, für die das Konto verantwortlich ist; „Abschließen“ erst,
//                wenn jede übergeben oder gelöscht ist (der Server prüft selbst); Übergabe an ein beschränktes Konto
//                nur, wenn die Regel ganz in dessen Kreis liegt; Übergabe und Löschen stehen im Protokoll.
//   Regellisten: verwaist = Verantwortlicher gesetzt, Konto nicht mehr im Verzeichnis (läuft nicht); Firmenregeln
//                (ohne Verantwortlichen) nicht; settings aus = keine Aussage; Unbeschränkte können „übernehmen“.
// Ohne Datenbank (Pool-Double mit Speicher für die Regeln).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope, SYSTEM } = require("@emha/stack-core/stack-scope");
const { createOwnerScopes } = require("./lib/owner-scope");
const offboarding = require("./offboarding-routes");
const notificationRoutes = require("./rmm/notification-routes");
const automationRoutes = require("./rmm/automation-routes");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
const scopes = createScope({
  app: "doku", isAdmin: () => false, username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA), enforce: () => mode, onDeny: () => {},
});
const TECH = kit.ACCOUNTS.nurA.username; // beschränkt auf Kunde A (lokal 1)
const ALLE = kit.ACCOUNTS.unbeschraenkt.username;
const DIR = [
  { uid: "u-alice", username: "alice", name: "Alice Ausscheid", email: "alice@firma.test", active: false, superuser: false },
  { uid: "u-tech", username: TECH, name: "Tina Technik", email: "tech@firma.test", active: true, superuser: false },
  { uid: "u-alle", username: ALLE, name: "Alex Alle", email: "alex@firma.test", active: true, superuser: false },
  { uid: "u-off", username: "inaktiv", name: "", email: "inaktiv@firma.test", active: false, superuser: false },
];
const quiet = { warn() {}, error() {}, log() {} };
const sessionOf = (dir = DIR) => createOwnerScopes({ scopes, fetchUsers: async () => dir, mode: () => mode, log: quiet }).session();

function res() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.set = () => r;
  return r;
}
function fakeApp() {
  const handlers = {};
  const wrap = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || SYSTEM }), ...rest);
  return { handlers, app: new Proxy({}, { get: (_t, m) => (p, h) => { handlers[`${String(m).toUpperCase()} ${p}`] = wrap(h); } }) };
}

// --- Offboarding ----------------------------------------------------------------------------------------
// Regeln im Speicher; das Double wertet die Verantwortlichen-Abfrage mit denselben Parametern aus wie das SQL.
function store() {
  const notif = [
    { id: 1, name: "Kritisch A", enabled: true, customer_id: 1, customer: "Kunde A", responsible_by: "alice@firma.test", responsible_uid: "u-alice", created_by: "alice@firma.test" },
    { id: 2, name: "Global", enabled: true, customer_id: null, customer: "alle Kunden", responsible_by: "alice@firma.test", responsible_uid: "u-alice", created_by: "x@firma.test" },
    { id: 3, name: "Kunde B", enabled: true, customer_id: 2, customer: "Kunde B", responsible_by: "alice@firma.test", responsible_uid: "u-alice", created_by: "alice@firma.test" },
    { id: 4, name: "Firmenregel", enabled: true, customer_id: null, customer: "alle Kunden", responsible_by: null, responsible_uid: null, created_by: "" },
    { id: 5, name: "Fremde", enabled: true, customer_id: 1, customer: "Kunde A", responsible_by: "alex@firma.test", responsible_uid: "u-alle", created_by: "alex@firma.test" },
  ];
  const auto = [
    { id: 11, name: "Dienst starten", enabled: true, customer_id: 1, customer: "Kunde A", hold_id: null, responsible_by: "alice@firma.test", responsible_uid: "u-alice", created_by: "alice@firma.test" },
    // Altregel ohne Verantwortlichen: gilt über created_by (wie die Kreisprüfung im Takt).
    { id: 12, name: "Altregel", enabled: false, customer_id: 1, customer: "Kunde A", hold_id: null, responsible_by: null, responsible_uid: null, created_by: "alice@firma.test" },
  ];
  return { notif, auto };
}
function setupOff({ session = () => sessionOf(), directory = DIR, admin = true, beforeWrite = null } = {}) {
  const st = store();
  const audits = [];
  const writes = [];
  const locks = [];
  let snapshot = null;
  // Wie MINE im SQL: Uid ODER gespeicherter Name (responsible_by, sonst created_by).
  const isMine = (r, uid, keys) => (r.responsible_uid && r.responsible_uid === uid) || keys.includes(String(r.responsible_by || r.created_by || "").toLowerCase());
  const mine = (rows, uid, keys) => rows.filter((r) => isMine(r, uid, keys));
  // Schreiben nur, wenn Id, Kunde und Verantwortung noch stimmen (der Wächter im SQL).
  const guarded = (rows, ids, cids, uid, keys) => rows.filter((r) => ids.some((id, i) => id === r.id && (cids[i] ?? null) === (r.customer_id ?? null)) && isMine(r, uid, keys));
  const query = async (sql, p = []) => {
    if (/^BEGIN/.test(sql)) { snapshot = JSON.parse(JSON.stringify(st)); if (beforeWrite) beforeWrite(st); return { rows: [] }; }
    if (/^ROLLBACK/.test(sql)) { Object.assign(st, snapshot); writes.push(["rollback"]); return { rows: [] }; }
    if (/^COMMIT/.test(sql)) return { rows: [] };
    if (/pg_advisory_xact_lock/.test(sql)) { locks.push(p[0]); return { rows: [] }; }
    if (/FROM rmm_notification_rules r LEFT JOIN customers c[\s\S]*responsible_uid/.test(sql)) return { rows: mine(st.notif, p[0], p[1]) };
    if (/FROM rmm_automation_rules r LEFT JOIN customers c[\s\S]*responsible_uid/.test(sql)) return { rows: mine(st.auto, p[0], p[1]) };
    if (/UPDATE rmm_notification_rules r SET responsible_by/.test(sql)) {
      const hit = guarded(st.notif, p[0], p[3], p[4], p[5]);
      writes.push(["notif-transfer", p, hit.length]);
      for (const r of hit) { r.responsible_by = p[1]; r.responsible_uid = p[2]; }
      return { rows: [], rowCount: hit.length };
    }
    if (/UPDATE rmm_automation_rules r SET responsible_by/.test(sql)) {
      const hit = guarded(st.auto, p[0], p[3], p[4], p[5]);
      writes.push(["auto-transfer", p, hit.length]);
      for (const r of hit) { r.responsible_by = p[1]; r.responsible_uid = p[2]; r.enabled = false; r.hold_id = null; }
      return { rows: [], rowCount: hit.length };
    }
    if (/DELETE FROM rmm_notification_rules r USING/.test(sql)) {
      const hit = guarded(st.notif, p[0], p[1], p[2], p[3]);
      writes.push(["notif-delete", p, hit.length]);
      st.notif = st.notif.filter((x) => !hit.includes(x));
      return { rows: [], rowCount: hit.length };
    }
    if (/DELETE FROM rmm_automation_rules r USING/.test(sql)) {
      const hit = guarded(st.auto, p[0], p[1], p[2], p[3]);
      writes.push(["auto-delete", p, hit.length]);
      st.auto = st.auto.filter((x) => !hit.includes(x));
      return { rows: [], rowCount: hit.length };
    }
    if (/action = 'offboarding-complete'/.test(sql)) {
      const done = audits.filter((a) => a.action === "offboarding-complete" && a.detail.toLowerCase().includes(p[0]));
      return { rows: done.slice(-1).map((a) => ({ created_at: new Date(), actor: a.actor })) };
    }
    if (/count[(][*][)]/.test(sql)) return { rows: [{ n: 0 }] };
    return { rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const { app, handlers } = fakeApp();
  offboarding.register(app, {
    pool, isAdminReq: () => admin, logAudit: async (_db, a) => { audits.push(a); }, currentUser: () => "chef@firma.test",
    mesh: {}, meshUsers: { usersFor: async () => [], LIVE_SQL: "TRUE" }, fetchUsers: async () => directory, fetchExternal: async () => null,
    ownerSession: session,
  });
  return { h: handlers, st, audits, writes, locks };
}
const ALICE = { user: "alice", email: "alice@firma.test" };

test("Offboarding zeigt alle Regeln in Verantwortung des Kontos (Alarm und Automatik, auch Altregeln über created_by), keine fremden, keine Firmenregeln", async () => {
  const { h } = setupOff();
  const r = res();
  await h["GET /api/offboarding/person"]({ query: ALICE }, r);
  assert.equal(r.code, 200);
  const list = r.body.responsible.map((x) => `${x.kind}:${x.id}`).sort();
  assert.deepEqual(list, ["alert:1", "alert:2", "alert:3", "automation:11", "automation:12"]);
  const global = r.body.responsible.find((x) => x.kind === "alert" && x.id === 2);
  assert.equal(global.name, "Global");
  assert.equal(global.customer, "alle Kunden");
  assert.equal(r.body.responsible.find((x) => x.id === 11).kindLabel, "Automatik");
  assert.equal(r.body.responsible.find((x) => x.id === 1).kindLabel, "Alarmregel");
  assert.equal(r.body.completed, null);
});

test("Abschließen: gesperrt, solange eine Regel offen ist (409 mit Liste); frei, wenn keine mehr da ist; im Protokoll", async () => {
  const { h, st, audits } = setupOff();
  const blocked = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, blocked);
  assert.equal(blocked.code, 409);
  assert.equal(blocked.body.open.length, 5);
  assert.match(blocked.body.error, /5 Regel/);
  assert.equal(audits.filter((a) => a.action === "offboarding-complete").length, 0);
  st.notif = st.notif.filter((x) => x.responsible_by !== "alice@firma.test");
  st.auto = [];
  const ok = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, ok);
  assert.equal(ok.code, 200);
  assert.equal(audits.filter((a) => a.action === "offboarding-complete").length, 1);
  assert.match(audits.find((a) => a.action === "offboarding-complete").detail, /keine Regel mehr/);
});

test("Übergabe an ein unbeschränktes Konto: alle auf einmal; danach ist Abschließen frei; Protokoll je Regel", async () => {
  const { h, st, audits, writes } = setupOff();
  const r = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true, to: ALLE } }, r);
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { transferred: 5, deleted: 0, disabled: 1 }, "die eingeschaltete Automatik wird ausgeschaltet");
  assert.ok(st.notif.filter((x) => [1, 2, 3].includes(x.id)).every((x) => x.responsible_uid === "u-alle" && x.responsible_by === ALLE), "Verantwortlicher = Anmeldename, nicht die Mail");
  assert.ok(st.auto.every((x) => x.enabled === false), "Automatik nach der Übergabe aus (Recht des Ziels wird erst beim Einschalten geprüft)");
  assert.ok(st.auto.every((x) => x.responsible_uid === "u-alle"), "Altregel bekommt jetzt einen Verantwortlichen");
  assert.deepEqual(writes.map((w) => w[0]).sort(), ["auto-transfer", "notif-transfer"]);
  const logged = audits.filter((a) => a.action === "responsible-transferred");
  assert.equal(logged.length, 5);
  assert.match(logged[0].detail, new RegExp(ALLE));
  assert.ok(logged.some((a) => /ausgeschaltet/.test(a.detail)), "Protokoll nennt das Ausschalten");
  assert.ok(logged.some((a) => a.entityType === "rmm_automation_rules") && logged.some((a) => a.entityType === "rmm_notification_rules"));
  const done = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, done);
  assert.equal(done.code, 200);
});

test("Übergabe einzeln: nur die gewählten Regeln; unbekannte Auswahl wird abgelehnt; ohne Ziel 400", async () => {
  const { h, st } = setupOff();
  const one = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", items: [{ kind: "alert", id: 1 }, { kind: "automation", id: 11 }], to: "alex@firma.test" } }, one);
  assert.equal(one.code, 200);
  assert.deepEqual(one.body, { transferred: 2, deleted: 0, disabled: 1 });
  assert.equal(st.notif.find((x) => x.id === 2).responsible_uid, "u-alice", "Rest bleibt offen");
  const foreign = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", items: [{ kind: "alert", id: 5 }], to: ALLE } }, foreign);
  assert.equal(foreign.code, 400, "Regel von jemand anderem");
  const noTarget = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true } }, noTarget);
  assert.equal(noTarget.code, 400);
});

test("Übergabe an ein beschränktes Konto: nur, wenn die Regel ganz in dessen Kreis liegt — sonst alles abgelehnt, nichts geschrieben", async () => {
  mode = "on";
  {
    const { h, writes, st } = setupOff();
    const inside = res();
    await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", items: [{ kind: "alert", id: 1 }, { kind: "automation", id: 11 }], to: TECH } }, inside);
    assert.equal(inside.code, 200, "Kunde A liegt im Kreis");
    assert.equal(st.notif.find((x) => x.id === 1).responsible_uid, "u-tech");
    assert.equal(writes.length, 2);
  }
  for (const [items, why] of [
    [[{ kind: "alert", id: 3 }], "Kunde B liegt außerhalb"],
    [[{ kind: "alert", id: 2 }], "Regel für alle Kunden verlangt ein unbeschränktes Konto"],
    [[{ kind: "alert", id: 1 }, { kind: "alert", id: 3 }], "ein Treffer außerhalb lehnt alles ab"],
  ]) {
    const { h, writes } = setupOff();
    const r = res();
    await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", items, to: TECH } }, r);
    assert.equal(r.code, 400, why);
    assert.match(r.body.error, /Kreis/);
    assert.equal(writes.length, 0, why);
    assert.ok(r.body.outside.length >= 1);
  }
  // all: enthält Kunde B und die globale Regel ⇒ abgelehnt.
  const { h, writes } = setupOff();
  const all = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true, to: TECH } }, all);
  assert.equal(all.code, 400);
  assert.equal(writes.length, 0);
  // off: kein Kreis, also kein Hindernis.
  mode = "off";
  const off = setupOff();
  const r2 = res();
  await off.h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true, to: TECH } }, r2);
  assert.equal(r2.code, 200);
  mode = "on";
});

test("Übergabeziel: unbekannt, inaktiv, derselbe Mensch oder settings aus ⇒ abgelehnt; settings aus meldet 503 (nicht prüfbar)", async () => {
  const { h, writes } = setupOff();
  for (const [to, code, re] of [["gibt-es-nicht", 400, /nicht gefunden/], ["inaktiv@firma.test", 400, /deaktiviert/], ["alice", 400, /selbst/]]) {
    const r = res();
    await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true, to } }, r);
    assert.equal(r.code, code, to);
    assert.match(r.body.error, re, to);
  }
  assert.equal(writes.length, 0);
  const noDir = setupOff({ session: () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session() });
  const r = res();
  await noDir.h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true, to: ALLE } }, r);
  assert.equal(r.code, 503);
  assert.match(r.body.error, /nicht prüfbar/);
  assert.equal(noDir.writes.length, 0);
});

test("Löschen: einzeln oder alle, beide Regelarten, im Protokoll; danach Abschließen frei", async () => {
  const { h, st, audits, writes } = setupOff();
  const some = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "delete", items: [{ kind: "alert", id: 3 }, { kind: "automation", id: 12 }] } }, some);
  assert.equal(some.code, 200);
  assert.deepEqual(some.body, { transferred: 0, deleted: 2, disabled: 0 });
  assert.ok(!st.notif.some((x) => x.id === 3) && !st.auto.some((x) => x.id === 12));
  assert.deepEqual(writes.map((w) => w[0]).sort(), ["auto-delete", "notif-delete"]);
  assert.equal(audits.filter((a) => a.action === "responsible-deleted").length, 2);
  const rest = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "delete", all: true } }, rest);
  assert.equal(rest.body.deleted, 3);
  const done = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, done);
  assert.equal(done.code, 200);
});

test("Offboarding-Wege nur für Admins (403, nichts geschrieben); ungültige Aktion 400", async () => {
  const { h, writes } = setupOff({ admin: false });
  for (const [m, b] of [["responsible", { ...ALICE, action: "delete", all: true }], ["complete", ALICE]]) {
    const r = res();
    await h[`POST /api/offboarding/${m}`]({ body: b, method: "POST", path: "/x" }, r);
    assert.equal(r.code, 403);
  }
  assert.equal(writes.length, 0);
  const ok = setupOff();
  const bad = res();
  await ok.h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "weg" } }, bad);
  assert.equal(bad.code, 400);
});

// --- Nachbesserung nach dem Review ------------------------------------------------------------------------

test("Review Nr. 2: Person nicht im Verzeichnis: Regeln über den gespeicherten Namen gefunden, Abschließen abgelehnt (nicht prüfbar), kein Protokolleintrag", async () => {
  // Konto schon gelöscht: Uid unbekannt, die Regeln tragen aber noch den Namen (responsible_uid gesetzt!).
  const gone = DIR.filter((d) => d.username !== "alice");
  const { h, audits } = setupOff({ directory: gone });
  const list = res();
  await h["GET /api/offboarding/person"]({ query: ALICE }, list);
  assert.deepEqual(list.body.responsible.map((x) => x.id).sort(), [1, 11, 12, 2, 3], "Regeln über responsible_by gefunden, trotz gesetzter Uid");
  assert.equal(list.body.responsible_check, "unknown-account");
  const blocked = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, blocked);
  assert.equal(blocked.code, 503);
  assert.match(blocked.body.error, /nicht prüfbar|nicht im Verzeichnis/);
  assert.equal(audits.filter((a) => a.action === "offboarding-complete").length, 0, "kein \"keine Regel mehr\"");
  // Selbst wenn keine Regel gefunden würde: Abschließen bleibt gesperrt, solange die Person nicht aufgelöst ist.
  const { h: h2, st, audits: a2 } = setupOff({ directory: gone });
  st.notif = []; st.auto = [];
  const still = res();
  await h2["POST /api/offboarding/complete"]({ body: ALICE }, still);
  assert.equal(still.code, 503);
  assert.equal(a2.length, 0);
});

test("Review Nr. 2: settings nicht erreichbar: Abschließen 503 \"nicht prüfbar\", Übersicht meldet unavailable", async () => {
  const { h, audits, st } = setupOff({ directory: null });
  st.notif = []; st.auto = [];
  const list = res();
  await h["GET /api/offboarding/person"]({ query: { ...ALICE } }, list);
  assert.equal(list.body.responsible_check, "unavailable");
  const r = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, r);
  assert.equal(r.code, 503);
  assert.match(r.body.error, /nicht prüfbar/);
  assert.equal(audits.filter((a) => a.action === "offboarding-complete").length, 0);
});

test("Review Nr. 5: hat sich eine Regel zwischen Liste und Schreiben geändert (anderer Kunde), wird nichts übergeben oder gelöscht (409, zurückgerollt)", async () => {
  for (const action of ["transfer", "delete"]) {
    const { h, st, writes, audits } = setupOff({ beforeWrite: (s) => { s.notif.find((x) => x.id === 1).customer_id = 2; } });
    const r = res();
    await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action, all: true, to: ALLE } }, r);
    assert.equal(r.code, 409, action);
    assert.match(r.body.error, /inzwischen geändert/);
    assert.ok(writes.some((w) => w[0] === "rollback"), "zurückgerollt");
    assert.equal(st.notif.length, 5, "nichts gelöscht");
    assert.ok(st.notif.filter((x) => [1, 2, 3].includes(x.id)).every((x) => x.responsible_uid === "u-alice"), "nichts übergeben");
    assert.equal(audits.filter((a) => /^responsible-/.test(a.action)).length, 0, "kein Protokoll für Ungeschehenes");
  }
  // Übernimmt ein anderer die Regel dazwischen, gilt dasselbe.
  const { h, st } = setupOff({ beforeWrite: (s) => { const x = s.notif.find((n) => n.id === 2); x.responsible_uid = "u-alle"; x.responsible_by = "alex@firma.test"; } });
  const r = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "delete", items: [{ kind: "alert", id: 2 }] } }, r);
  assert.equal(r.code, 409);
  assert.ok(st.notif.some((x) => x.id === 2), "fremd gewordene Regel bleibt");
});

test("Review Nr. 5: Übergabe, Löschen und Abschluss laufen unter einer Sperre je Person", async () => {
  const { h, locks } = setupOff();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", all: true, to: ALLE } }, res());
  await h["POST /api/offboarding/complete"]({ body: ALICE }, res());
  assert.equal(locks.length, 2);
  assert.ok(locks.every((k) => k === "offboarding:alice"));
});

test("Review Nr. 6: Übergabe schaltet eingeschaltete Automatik aus, Alarmregeln bleiben; Verantwortlicher ist der Anmeldename", async () => {
  const { h, st } = setupOff();
  const r = res();
  await h["POST /api/offboarding/responsible"]({ body: { ...ALICE, action: "transfer", items: [{ kind: "automation", id: 11 }, { kind: "alert", id: 1 }], to: "alex@firma.test" } }, r);
  assert.equal(r.code, 200);
  assert.equal(r.body.disabled, 1);
  assert.equal(st.auto.find((x) => x.id === 11).enabled, false);
  assert.equal(st.auto.find((x) => x.id === 11).responsible_by, ALLE, "Name statt Mail");
  assert.equal(st.notif.find((x) => x.id === 1).enabled, true);
});

test("Review Nr. 7: \"zuletzt abgeschlossen\" sucht über die Kennung, nicht über den Anzeigenamen", async () => {
  const { h, st } = setupOff();
  st.notif = []; st.auto = [];
  const done = res();
  await h["POST /api/offboarding/complete"]({ body: ALICE }, done);
  assert.equal(done.code, 200);
  const again = res();
  await h["GET /api/offboarding/person"]({ query: ALICE }, again);
  assert.ok(again.body.completed, "Abschluss der Person gefunden");
  // Eine zweite Person mit gleichem Anzeigenamen sieht den Abschluss nicht.
  const twin = DIR.concat([{ uid: "u-alice2", username: "alice2", name: "Alice Ausscheid", email: "alice2@firma.test", active: true, superuser: false }]);
  const sameNamePool = setupOff({ directory: twin });
  sameNamePool.st.notif = []; sameNamePool.st.auto = [];
  await sameNamePool.h["POST /api/offboarding/complete"]({ body: ALICE }, res());
  const other = res();
  await sameNamePool.h["GET /api/offboarding/person"]({ query: { user: "alice2", email: "alice2@firma.test" } }, other);
  assert.equal(other.body.completed, null, "gleicher Anzeigename, andere Kennung");
});

// --- Regellisten: verwaist markieren, übernehmen ----------------------------------------------------------
const rights = () => true;
function pool(handler) {
  const calls = [];
  const query = async (sql, p) => { calls.push({ sql, p }); return (await handler(sql, p)) || { rows: [] }; };
  return { calls, query, connect: async () => ({ query, release() {} }) };
}
const NOTIF_ROWS = [
  { id: 1, name: "Regel von Alice (Konto weg)", enabled: true, customer_id: null, customer_name: null, channel: "email", recipients: "x@firma.test", min_severity: "error", quiet_except_critical: true, repeat_minutes: 0, notify_resolved: true, created_by: "weg@firma.test", responsible_by: "weg@firma.test", responsible_uid: "u-weg" },
  { id: 2, name: "Regel von Tina", enabled: true, customer_id: null, customer_name: null, channel: "email", recipients: "x@firma.test", min_severity: "error", quiet_except_critical: true, repeat_minutes: 0, notify_resolved: true, created_by: "tech@firma.test", responsible_by: "tech@firma.test", responsible_uid: "u-tech" },
  { id: 3, name: "Firmenregel", enabled: true, customer_id: null, customer_name: null, channel: "email", recipients: "x@firma.test", min_severity: "error", quiet_except_critical: true, repeat_minutes: 0, notify_resolved: true, created_by: "", responsible_by: null, responsible_uid: null },
];
function setupNotif({ session = () => sessionOf(), rows = NOTIF_ROWS, scope } = {}) {
  const { app, handlers } = fakeApp();
  const audits = [];
  const p = pool((sql, args) => {
    if (/FROM rmm_notification_rules r LEFT JOIN customers c/.test(sql)) return { rows };
    if (/SELECT \* FROM rmm_notification_rules WHERE id = \$1/.test(sql)) return { rows: rows.filter((r) => r.id === args[0]) };
    return null;
  });
  notificationRoutes.register(app, {
    pool: p, requirePermission: rights, logAudit: async (_d, a) => { audits.push(a); }, currentUser: () => "chef@firma.test", env: {},
    ownerSession: session,
  });
  const call = (key, req, r) => handlers[key](scope ? { ...req, scope } : req, r);
  return { call, p, audits };
}
const restrictedScope = { all: false, sql: () => "FALSE", sqlOrGlobal: () => "FALSE", has: () => false, require() { throw new Error("verweigert"); } };

test("Alarmregeln: verwaist (Verantwortlicher gesetzt, Konto weg) markiert; Firmenregel und vorhandene Konten nicht; Unbeschränkte dürfen übernehmen", async () => {
  mode = "on";
  const { call } = setupNotif();
  const r = res();
  await call("GET /api/rmm/notification-rules", {}, r);
  assert.deepEqual(r.body.items.map((x) => [x.id, x.orphan]), [[1, "gone"], [2, null], [3, null]]);
  assert.equal(r.body.can_adopt, true);
  const lim = setupNotif({ scope: restrictedScope });
  const r2 = res();
  await lim.call("GET /api/rmm/notification-rules", {}, r2);
  assert.equal(r2.body.can_adopt, false, "Beschränkte sehen die Marke, aber keinen Knopf");
  assert.equal(r2.body.items[0].orphan, "gone");
});

test("Alarmregeln: settings nicht erreichbar ⇒ keine Aussage (nichts verwaist); off und log markieren nichts", async () => {
  mode = "on";
  const noDir = setupNotif({ session: () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session() });
  const r = res();
  await noDir.call("GET /api/rmm/notification-rules", {}, r);
  assert.ok(r.body.items.every((x) => x.orphan === null));
  for (const m of ["off", "log"]) {
    mode = m;
    const x = setupNotif();
    const rr = res();
    await x.call("GET /api/rmm/notification-rules", {}, rr);
    assert.ok(rr.body.items.every((i) => i.orphan === null), m);
  }
  mode = "on";
});

test("Übernehmen (Alarmregel): setzt den Übernehmenden als Verantwortlichen, nur bei verwaister Regel, nur Unbeschränkte, im Protokoll", async () => {
  mode = "on";
  const { call, p, audits } = setupNotif();
  const ok = res();
  await call("POST /api/rmm/notification-rules/:id/adopt", { params: { id: "1" }, get: () => "u-chef" }, ok);
  assert.equal(ok.code, 200, JSON.stringify(ok.body));
  const upd = p.calls.find((c) => /UPDATE rmm_notification_rules SET responsible_by/.test(c.sql));
  assert.ok(upd, "Verantwortlicher geschrieben");
  assert.deepEqual([upd.p[1], upd.p[2]], ["chef@firma.test", "u-chef"]);
  assert.equal(audits[0].action, "responsible-adopted");
  const fine = res();
  await call("POST /api/rmm/notification-rules/:id/adopt", { params: { id: "2" }, get: () => "" }, fine);
  assert.equal(fine.code, 409, "Verantwortlicher existiert noch");
  const company = res();
  await call("POST /api/rmm/notification-rules/:id/adopt", { params: { id: "3" }, get: () => "" }, company);
  assert.equal(company.code, 409, "Firmenregel ist nicht verwaist");
  const lim = setupNotif({ scope: restrictedScope });
  await assert.rejects(() => lim.call("POST /api/rmm/notification-rules/:id/adopt", { params: { id: "1" }, get: () => "" }, res()), /./, "Beschränkte: abgelehnt");
  assert.equal(lim.p.calls.filter((c) => /^\s*UPDATE/.test(c.sql)).length, 0);
  const noDir = setupNotif({ session: () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session() });
  const un = res();
  await noDir.call("POST /api/rmm/notification-rules/:id/adopt", { params: { id: "1" }, get: () => "" }, un);
  assert.equal(un.code, 503, "settings aus: nicht prüfbar");
});

test("Automatik-Regeln: verwaist markiert, Übernehmen wie bei den Alarmregeln", async () => {
  mode = "on";
  const base = { enabled: false, customer_id: null, customer_name: null, trigger: { event: "alert.opened" }, conditions: [], actions: [], secret_args: null, cooldown_minutes: 5, max_per_hour: 5, runs_24h: 0, failed_24h: 0, skipped_24h: 0, hold_id: null, created_by: "x" };
  const rows = [
    { ...base, id: 21, name: "weg", responsible_by: "weg@firma.test", responsible_uid: "u-weg" },
    { ...base, id: 22, name: "da", responsible_by: "tech@firma.test", responsible_uid: "u-tech" },
    { ...base, id: 23, name: "firma", responsible_by: null, responsible_uid: null },
  ];
  const { app, handlers } = fakeApp();
  const audits = [];
  const p = pool((sql, args) => {
    if (/FROM rmm_automation_rules r\s+LEFT JOIN customers c ON c.id = r.customer_id\s+LEFT JOIN rmm_holds h[\s\S]*LEFT JOIN LATERAL/.test(sql)) return { rows };
    if (/FROM rmm_automation_rules r LEFT JOIN customers c ON c.id = r.customer_id\s+LEFT JOIN rmm_holds h/.test(sql)) return { rows: rows.filter((r) => r.id === args[0]) };
    return null;
  });
  automationRoutes.register(app, {
    pool: p, requirePermission: rights, hasPermission: () => true, logAudit: async (_d, a) => { audits.push(a); }, currentUser: () => "chef@firma.test",
    ownerSession: () => sessionOf(),
  });
  const withScope = (req) => ({ ...req, scope: SYSTEM });
  const list = res();
  await handlers["GET /api/rmm/automation/rules"](withScope({ query: {} }), list);
  assert.deepEqual(list.body.items.map((x) => [x.id, x.orphan]), [[21, "gone"], [22, null], [23, null]]);
  assert.equal(list.body.can_adopt, true);
  const ok = res();
  await handlers["POST /api/rmm/automation/rules/:id/adopt"](withScope({ params: { id: "21" }, get: () => "u-chef", body: {} }), ok);
  assert.equal(ok.code, 200, JSON.stringify(ok.body));
  const upd = p.calls.find((c) => /UPDATE rmm_automation_rules SET responsible_by/.test(c.sql));
  assert.ok(upd);
  assert.deepEqual([upd.p[1], upd.p[2]], ["chef@firma.test", "u-chef"]);
  assert.equal(audits.at(-1).action, "automation-rule-adopted");
  const fine = res();
  await handlers["POST /api/rmm/automation/rules/:id/adopt"](withScope({ params: { id: "22" }, get: () => "", body: {} }), fine);
  assert.equal(fine.code, 409);
});

// --- Verdrahtung, Oberfläche ---------------------------------------------------------------------------------
const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("Verdrahtung: Offboarding, Alarm- und Automatik-Routen bekommen die Sitzung; Oberfläche zeigt Wort und Knöpfe", () => {
  assert.match(read("routes/record-types.js"), /ownerSession/);
  const engines = read("rmm/engines.js");
  assert.match(engines, /notification-routes"\)\.register\(app, \{[^}]*ownerSession/);
  assert.match(engines, /automation-routes"\)\.register\(app, \{[^}]*ownerSession/);
  assert.match(read("public/rmm-notify-ui.js"), /verwaist, läuft nicht/);
  assert.match(read("public/rmm-notify-ui.js"), /data-adopt/);
  assert.match(read("public/rmm-automation-rules-ui.js"), /verwaist, läuft nicht/);
  assert.match(read("public/rmm-automation-rules-ui.js"), /data-am-adopt/);
  const ob = read("public/offboarding-ui.js");
  assert.match(ob, /offboarding\/responsible/);
  assert.match(ob, /offboarding\/complete/);
});
