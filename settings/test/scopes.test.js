// Kundenkreis (Spec „Rechte je Kunde" 2.1, Paket P0b): Auflösung nach den Regeln 1–6, Uid-Bindung
// (Entscheidung 5), Spiegel der Kundengruppen samt Ausfall, Gruppen-Empfänger, Rechte-Auskunft und
// Pflege-Routen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const H = require("./helper");

H.setup("settings-scopes-");
const { openDb, kvGet } = require("../lib/db");
const R = require("../lib/roles");
const S = require("../lib/scopes");
const notify = require("../lib/notify");
const { createApp } = require("../server");

const quiet = { warn() {}, log() {}, error() {} };

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-scopes-db-"));
  const db = openDb(path.join(dir, "settings.sqlite"));
  R.ensureRolesSchema(db);
  return db;
}

// Kundenstamm-Attrappe: Antwort von GET /api/internal/customers?since=0. state.down = nicht erreichbar.
function fakeCustomers(initial) {
  const state = { down: false, calls: 0, data: initial };
  return {
    state,
    async list() {
      state.calls++;
      if (state.down) return { status: 502, data: { error: "Kundenstamm nicht erreichbar." } };
      return { status: 200, data: state.data };
    },
  };
}
const cust = (id, groups = [], extra = {}) => ({ id, name: `Kunde ${id}`, number: id.toUpperCase(), groups: groups.map((g) => ({ id: g, name: g, color: "grau" })), ...extra });
const DATA = {
  customers: [cust("c1", ["g-nord"]), cust("c2", ["g-nord"]), cust("c3"), cust("c4", [], { deletedAt: "2026-12-01" }), cust("c5", ["g-nord"], { mergedInto: "c1" })],
  groups: [{ id: "g-nord", name: "Nord", color: "blau" }, { id: "g-leer", name: "Leer", color: "grau" }],
};
function service(db, client, clock = { t: 1_000_000 }) {
  return S.createScopes({ db, customersClient: client, now: () => clock.t, log: quiet });
}
const save = (db, type, subject, body, opts) => {
  const v = S.validateScope(body, { subjectType: type });
  assert.ok(v.value, JSON.stringify(v.errors));
  return S.saveSubject(db, type, subject, v.value, opts);
};
const role = (db, name) => R.createRole(db, { name, description: "", permissions: [] }, "test");

// --- Regeln ---------------------------------------------------------------------------------------
test("Regel 1: ohne Zeile „alle“ — auch ohne Rolle und mit Rollen ohne Kundenkreis", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  assert.deepEqual(await sc.scopeFor("niemand"), { mode: "alle", customers: [], locations: {} });
  const r = role(db, "Technik");
  R.setUserRoles(db, "t1", [r.id]);
  assert.equal((await sc.scopeFor("t1")).mode, "alle");
});

test("Regel 2: beschränkt mit leerer Liste sieht keinen Kunden; Rolle „alle“ entfernt die Zeile", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  const r = role(db, "Extern");
  R.setUserRoles(db, "ext", [r.id]);
  save(db, "role", r.id, { mode: "beschraenkt", customers: ["c1"] });
  save(db, "role", r.id, { mode: "beschraenkt", customers: [] });
  assert.deepEqual(await sc.scopeFor("ext"), { mode: "beschraenkt", customers: [], locations: {} });
  assert.equal(save(db, "role", r.id, { mode: "alle" }), null);
  assert.equal(S.getSubject(db, "role", r.id), null);
  assert.equal((await sc.scopeFor("ext")).mode, "alle");
});

test("Regel 3: Benutzerzeile übersteuert die Rollen, „rollen“ entfernt sie wieder", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  const r = role(db, "Extern");
  R.setUserRoles(db, "u1", [r.id]);
  save(db, "role", r.id, { mode: "beschraenkt", customers: ["c1"] });
  save(db, "user", "u1", { mode: "beschraenkt", customers: ["c3"] });
  assert.deepEqual((await sc.scopeFor("u1")).customers, ["c3"]);
  save(db, "user", "u1", { mode: "alle" });
  assert.equal((await sc.scopeFor("u1")).mode, "alle", "Benutzer „alle“ hebt die beschränkte Rolle auf");
  assert.equal(save(db, "user", "u1", { mode: "rollen" }), null);
  assert.deepEqual((await sc.scopeFor("u1")).customers, ["c1"]);
});

test("Regel 3: Vereinigung beschränkter Rollen; eine Rolle ohne Kundenkreis öffnet alles (openedBy)", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  const a = role(db, "A");
  const b = role(db, "B");
  const offen = role(db, "Offen");
  save(db, "role", a.id, { mode: "beschraenkt", customers: ["c1"] });
  save(db, "role", b.id, { mode: "beschraenkt", customers: ["c3", "c1"] });
  R.setUserRoles(db, "u2", [a.id, b.id]);
  assert.deepEqual(await sc.scopeFor("u2"), { mode: "beschraenkt", customers: ["c1", "c3"], locations: {} });

  R.setUserRoles(db, "u2", [a.id, b.id, offen.id]);
  assert.equal((await sc.scopeFor("u2")).mode, "alle");
  const d = await sc.describe("u2");
  assert.deepEqual(d.openedBy, ["Offen"]);
  assert.deepEqual(sc.openedForRole(a.id), ["u2"]);
});

test("Regel 3: ohne Rolle gilt der Kundenkreis der Standard-Rolle", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  const std = R.defaultRole(db);
  save(db, "role", std.id, { mode: "beschraenkt", customers: ["c2"] });
  assert.deepEqual((await sc.scopeFor("neu")).customers, ["c2"]);
  const d = await sc.describe("neu");
  assert.equal(d.source, "standard");
  // Mit einer eigenen Rolle ohne Kundenkreis gilt die Standard-Rolle nicht mehr.
  const r = role(db, "Technik");
  R.setUserRoles(db, "neu", [r.id]);
  assert.equal((await sc.scopeFor("neu")).mode, "alle");
});

test("Regel 3: Benutzername exakt — andere Schreibweise erbt keine Benutzerzeile", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "m.muster", { mode: "beschraenkt", customers: ["c1"] });
  assert.equal((await sc.scopeFor("M.Muster")).mode, "alle");
  assert.deepEqual((await sc.scopeFor("m.muster")).customers, ["c1"]);
});

// --- Entscheidung 5 -------------------------------------------------------------------------------
test("Uid: abweichende Uid ergibt „beschränkt, leer“, gleiche Uid und fehlende Angabe nicht", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "alt", { mode: "alle" }, { uid: "uid-1" });
  assert.equal((await sc.scopeFor("alt", { uid: "uid-1" })).mode, "alle");
  assert.deepEqual(await sc.scopeFor("alt"), { mode: "beschraenkt", customers: [], locations: {} }, "ohne Uid-Angabe: gebundene Zeile = leer (Review N2)");
  assert.deepEqual(await sc.scopeFor("alt", { uid: "uid-2" }), { mode: "beschraenkt", customers: [], locations: {} });
  assert.equal((await sc.describe("alt", { uid: "uid-2" })).source, "uid-abweichung");
  // Ohne gemerkte Uid (Verzeichnis lieferte keine) keine Prüfung.
  save(db, "user", "ohne", { mode: "beschraenkt", customers: ["c1"] }, { uid: null });
  assert.deepEqual((await sc.scopeFor("ohne", { uid: "x" })).customers, ["c1"]);
});

// --- Regel 6: Kundengruppen ------------------------------------------------------------------------
test("Regel 6: Gruppe wird expandiert; ein neues Mitglied ist nach dem nächsten Abgleich sichtbar", async () => {
  const db = tmpDb();
  const client = fakeCustomers(JSON.parse(JSON.stringify(DATA)));
  const clock = { t: 1_000_000 };
  const sc = service(db, client, clock);
  save(db, "user", "g1", { mode: "beschraenkt", groups: ["g-nord"], customers: ["c3"] });
  assert.deepEqual((await sc.scopeFor("g1")).customers, ["c3"], "noch nie abgeglichen: Gruppe zählt nichts, es wird nicht gewartet");
  await sc.mirror.idle();
  assert.deepEqual((await sc.scopeFor("g1")).customers, ["c1", "c2", "c3"], "c5 ist zusammengeführt und fällt weg");

  client.state.data.customers.push(cust("c9", ["g-nord"]));
  const calls = client.state.calls;
  assert.deepEqual((await sc.scopeFor("g1")).customers, ["c1", "c2", "c3"], "innerhalb von 60 s kein neuer Abruf");
  assert.equal(client.state.calls, calls);
  clock.t += 61_000;
  assert.deepEqual((await sc.scopeFor("g1")).customers, ["c1", "c2", "c3"], "veraltet: letzter Spiegel, Abgleich im Hintergrund (M4)");
  await sc.mirror.idle();
  assert.deepEqual((await sc.scopeFor("g1")).customers, ["c1", "c2", "c3", "c9"]);
});

test("Spiegel: ohne Gruppenziel kein Aufruf beim Kundenstamm", async () => {
  const db = tmpDb();
  const client = fakeCustomers(DATA);
  const sc = service(db, client);
  save(db, "user", "nur-kunden", { mode: "beschraenkt", customers: ["c1"] });
  await sc.scopeFor("nur-kunden");
  await sc.scopeFor("ohne-zeile");
  assert.equal(client.state.calls, 0);
});

test("Spiegel: Kundenstamm nicht erreichbar — letzte bekannte Zuordnung, auch nach Neustart; nie „alle“", async () => {
  const db = tmpDb();
  const client = fakeCustomers(JSON.parse(JSON.stringify(DATA)));
  const clock = { t: 1_000_000 };
  save(db, "user", "g2", { mode: "beschraenkt", groups: ["g-nord"] });

  // Nie abgeglichen und nicht erreichbar: Gruppe zählt nichts.
  client.state.down = true;
  const cold = service(db, client, clock);
  assert.deepEqual(await cold.scopeFor("g2"), { mode: "beschraenkt", customers: [], locations: {} });
  assert.ok((await cold.describe("g2")).mirror.error);

  // Erreichbar: Spiegel wird gefüllt und gespeichert.
  client.state.down = false;
  clock.t += 20_000;
  await cold.scopeFor("g2");
  await cold.mirror.idle();
  assert.deepEqual((await cold.scopeFor("g2")).customers, ["c1", "c2"]);
  assert.ok(kvGet(db, S.MIRROR_KEY, null), "Spiegel liegt in kv");

  // Ausfall danach: letzte bekannte Zuordnung bleibt, auch für einen neuen Prozess.
  client.state.down = true;
  clock.t += 120_000;
  assert.deepEqual((await cold.scopeFor("g2")).customers, ["c1", "c2"]);
  const restarted = service(db, client, clock);
  assert.deepEqual((await restarted.scopeFor("g2")).customers, ["c1", "c2"]);
});

test("Spiegel: nach einem Fehlschlag frühestens nach 15 s erneut gefragt", async () => {
  const db = tmpDb();
  const client = fakeCustomers(DATA);
  client.state.down = true;
  const clock = { t: 1_000_000 };
  const sc = service(db, client, clock);
  save(db, "user", "g3", { mode: "beschraenkt", groups: ["g-nord"] });
  await sc.scopeFor("g3");
  await sc.mirror.idle();
  await sc.scopeFor("g3");
  await sc.mirror.idle();
  assert.equal(client.state.calls, 1);
  clock.t += 16_000;
  await sc.scopeFor("g3");
  await sc.mirror.idle();
  assert.equal(client.state.calls, 2);
});

test("nicht auffindbare Kunden und Gruppen werden gemeldet", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "m1", { mode: "beschraenkt", customers: ["c1", "c-weg", "c5"], groups: ["g-weg"] });
  const d = await sc.describe("m1");
  assert.deepEqual(d.missing, { customers: ["c-weg", "c5"], groups: ["g-weg"] });
  assert.deepEqual(d.effective.customers, ["c-weg", "c1", "c5"], "direkte Ziele bleiben in der Antwort, die Apps finden sie nur nicht");
});

test("Standorte: Kunde nur teilweise sichtbar steht unter locations, ganz sichtbar nicht", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "s1", { mode: "beschraenkt", customers: ["c1"] });
  const ins = db.prepare("INSERT INTO scope_targets (subject_type, subject, target_type, customer_id, target_ref, created_at) VALUES ('user', 's1', 'location', ?, ?, 0)");
  ins.run("c2", "7");
  ins.run("c2", "3");
  ins.run("c1", "1");
  assert.deepEqual(await sc.scopeFor("s1"), { mode: "beschraenkt", customers: ["c1"], locations: { c2: ["3", "7"] } });
});

// --- Validierung und Speicher ---------------------------------------------------------------------
test("validateScope lehnt ab: falscher Modus, kaputte Kennungen, Standorte, „rollen“ an einer Rolle", () => {
  assert.ok(S.validateScope({ mode: "x" }, { subjectType: "user" }).errors.mode);
  assert.ok(S.validateScope({ mode: "rollen" }, { subjectType: "role" }).errors.mode);
  assert.ok(S.validateScope({ mode: "beschraenkt", customers: ["ok", "nicht ok"] }, { subjectType: "user" }).errors.customers);
  assert.ok(S.validateScope({ mode: "beschraenkt", groups: "g1" }, { subjectType: "user" }).errors.groups);
  assert.ok(S.validateScope({ mode: "beschraenkt", locations: [{ customerId: "c1", ref: "1" }] }, { subjectType: "user" }).errors.locations);
  const many = Array.from({ length: S.MAX_CUSTOMERS + 1 }, (_, i) => `c${i}`);
  assert.ok(S.validateScope({ mode: "beschraenkt", customers: many }, { subjectType: "user" }).errors.customers);
  const ok = S.validateScope({ mode: "alle", customers: ["c1"] }, { subjectType: "role" });
  assert.deepEqual(ok.value, { mode: "alle", customers: [], groups: [] }, "bei „alle“ werden Ziele verworfen");
  const dup = S.validateScope({ mode: "beschraenkt", customers: ["c1", "c1"] }, { subjectType: "user" });
  assert.deepEqual(dup.value.customers, ["c1"]);
});

test("Datenbank: Prüfungen der Migration greifen", () => {
  const db = tmpDb();
  assert.throws(() => db.prepare("INSERT INTO scope_subjects (subject_type, subject, mode, updated_at) VALUES ('user', 'x', 'irgendwas', 0)").run());
  db.prepare("INSERT INTO scope_subjects (subject_type, subject, mode, updated_at) VALUES ('user', 'x', 'beschraenkt', 0)").run();
  assert.throws(() => db.prepare("INSERT INTO scope_targets (subject_type, subject, target_type, customer_id, target_ref, created_at) VALUES ('user', 'x', 'group', 'c1', NULL, 0)").run());
  assert.throws(() => db.prepare("INSERT INTO scope_targets (subject_type, subject, target_type, customer_id, created_at) VALUES ('user', 'fehlt', 'customer', 'c1', 0)").run(), "Fremdschlüssel");
  const ins = db.prepare("INSERT INTO scope_targets (subject_type, subject, target_type, customer_id, created_at) VALUES ('user', 'x', 'customer', 'c1', 0)");
  ins.run();
  assert.throws(() => ins.run(), "doppelt");
  db.prepare("DELETE FROM scope_subjects WHERE subject = 'x'").run();
  assert.equal(db.prepare("SELECT count(*) AS n FROM scope_targets").get().n, 0, "Ziele fallen mit der Zeile weg");
  assert.equal(db.prepare("SELECT count(*) AS n FROM scope_subjects").get().n, 0);
});

// --- Benachrichtigungen ---------------------------------------------------------------------------
test("Gruppen-Empfänger: mit Kundenkennung nur Mitglieder mit diesem Kunden; einzeln Genannte und Superuser bleiben", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "ext", { mode: "beschraenkt", customers: ["c1"] });
  save(db, "user", "chef", { mode: "beschraenkt", customers: [] });
  save(db, "user", "direkt", { mode: "beschraenkt", customers: [] });
  const users = {};
  for (const u of ["ext", "intern", "chef", "direkt"]) users[u] = { username: u, name: u, email: `${u}@example.test`, isActive: true, isSuperuser: u === "chef" };
  const directory = H.fakeDirectory({ users, groups: { technik: ["ext", "intern", "chef", "direkt"] } });
  const base = { app: "doku", event: "tickets.new_unassigned", actor: null, users: ["direkt"], groups: ["technik"], subject: "s", text: "t", dedupeKey: null, inappOnly: false };
  const allowed = (cid) => (username) => S.allowsCustomer(sc, username, cid, { isSuperuser: (u) => directory.isSuperuser(u) });

  const forC2 = await notify.plan(db, { ...base, customerId: "c2" }, { directory, groupMemberAllowed: allowed("c2") });
  assert.deepEqual(forC2.inappTargets.sort(), ["chef", "direkt", "intern"]);
  assert.ok(forC2.skipped.some((s) => s.username === "ext" && s.reason === "kundenkreis"));

  const forC1 = await notify.plan(db, { ...base, customerId: "c1" }, { directory, groupMemberAllowed: allowed("c1") });
  assert.ok(forC1.inappTargets.includes("ext"));

  const none = await notify.plan(db, { ...base, customerId: null }, { directory });
  assert.equal(none.inappTargets.length, 4, "ohne Kundenkennung keine Filterung");
});

// --- Über die App ---------------------------------------------------------------------------------
const ACCOUNTS = {
  "a.schmidt": { username: "a.schmidt", uid: "uid-anna", superuser: true },
  "b.keller": { username: "b.keller", uid: "uid-ben", superuser: false },
};
const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna", email: "a@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben", email: "b@example.test", isActive: true },
  },
});
const usersDirectory = { async findByUsername(name) { return ACCOUNTS[name] || null; } };
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  server = await H.listen(createApp({ directory, usersDirectory, customersClient: fakeCustomers(DATA), deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("GET /api/internal/permissions liefert immer scope; mit Zeile und Uid wie gespeichert", async () => {
  const r = await call("GET", "/api/internal/permissions?user=b.keller", { headers: H.INTERNAL });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.scope, { mode: "alle", customers: [], locations: {} });
  assert.ok(Array.isArray(r.data.permissions));

  const put = await call("PUT", "/api/roles/user/b.keller/scope", { body: { mode: "beschraenkt", customers: ["c3"], groups: ["g-nord"] } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.deepEqual(put.data.scope.effective.customers, ["c1", "c2", "c3"]);
  assert.equal(put.data.scope.source, "benutzer");

  const same = await call("GET", "/api/internal/permissions?user=b.keller&uid=uid-ben", { headers: H.INTERNAL });
  assert.deepEqual(same.data.scope, { mode: "beschraenkt", customers: ["c1", "c2", "c3"], locations: {} });
  const other = await call("GET", "/api/internal/permissions?user=b.keller&uid=uid-neu", { headers: H.INTERNAL });
  assert.deepEqual(other.data.scope, { mode: "beschraenkt", customers: [], locations: {} });

  const log = await call("GET", "/api/audit?limit=20");
  assert.equal(log.status, 200);
  assert.ok(JSON.stringify(log.data.entries).includes("scope.user"), "Änderung steht im Protokoll");
  await call("PUT", "/api/roles/user/b.keller/scope", { body: { mode: "rollen" } });
});

test("Kundenkreis pflegen nur als Admin; unbekannte Konten und kaputte Eingaben abgelehnt", async () => {
  assert.equal((await call("PUT", "/api/roles/user/b.keller/scope", { headers: H.USER, body: { mode: "alle" } })).status, 403);
  assert.equal((await call("GET", "/api/roles/scopes", { headers: H.USER })).status, 403);
  assert.equal((await call("PUT", "/api/roles/user/B.Keller/scope", { body: { mode: "alle" } })).status, 404);
  const bad = await call("PUT", "/api/roles/user/b.keller/scope", { body: { mode: "beschraenkt", customers: ["<x>"] } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields.customers);
  assert.equal((await call("PUT", "/api/roles/999999/scope", { body: { mode: "alle" } })).status, 404);
});

test("Rollen-Kreis über die Oberfläche: Speichern, Übersicht, Warnung, Löschen der Rolle räumt auf", async () => {
  const a = await call("POST", "/api/roles", { body: { name: "Extern Nord", permissions: [] } });
  const o = await call("POST", "/api/roles", { body: { name: "Offen", permissions: [] } });
  const ida = a.data.role.id;
  await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [ida, o.data.role.id] } });
  const put = await call("PUT", `/api/roles/${ida}/scope`, { body: { mode: "beschraenkt", groups: ["g-nord"], customers: ["c-weg"] } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.deepEqual(put.data.scope.openedFor, ["b.keller"]);
  assert.deepEqual(put.data.scope.missing, { customers: ["c-weg"], groups: [] });

  const all = await call("GET", "/api/roles/scopes");
  assert.equal(all.status, 200);
  assert.equal(all.data.roles[String(ida)].mode, "beschraenkt");
  assert.ok(all.data.customers.some((c) => c.id === "c1"));
  assert.ok(!all.data.customers.some((c) => c.id === "c5"), "zusammengeführte Kunden nicht wählbar");
  assert.ok(all.data.groups.some((g) => g.id === "g-nord"));

  const desc = await call("GET", "/api/roles/user/b.keller/scope");
  assert.equal(desc.data.scope.effective.mode, "alle");
  assert.deepEqual(desc.data.scope.openedBy, ["Offen"]);

  const perm = await call("GET", "/api/internal/permissions?user=b.keller", { headers: H.INTERNAL });
  assert.equal(perm.data.scope.mode, "alle");

  assert.equal((await call("DELETE", `/api/roles/${ida}`)).status, 204);
  const after = await call("GET", "/api/roles/scopes");
  assert.equal(after.data.roles[String(ida)], undefined);
});

// --- Nach dem Sicherheits-Review 2026-12-07 ---------------------------------------------------------
test("M1: Umbenennung — Zeile wird über die Uid gefunden; neues Konto mit altem Namen erbt nichts; Rollen hängen am Namen", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "max", { mode: "beschraenkt", customers: ["c1"] }, { uid: "uid-max" });
  assert.deepEqual((await sc.scopeFor("max.m", { uid: "uid-max" })).customers, ["c1"], "umbenannt: Kreis bleibt");
  const d = await sc.describe("max.m", { uid: "uid-max" });
  assert.equal(d.source, "umbenannt");
  assert.equal(d.renamedFrom, "max");
  assert.deepEqual(d.own.customers, ["c1"]);
  assert.deepEqual(await sc.scopeFor("max", { uid: "uid-neu" }), { mode: "beschraenkt", customers: [], locations: {} });
  // Danach unter dem neuen Namen gespeichert: die Zeile unter dem angefragten Namen gewinnt.
  save(db, "user", "max.m", { mode: "beschraenkt", customers: ["c2"] }, { uid: "uid-max" });
  assert.deepEqual((await sc.scopeFor("max.m", { uid: "uid-max" })).customers, ["c2"]);
  // Rollen-Kreis ohne eigene Zeile: hängt am Namen, nach Umbenennung gilt die Standard-Rolle (dokumentiert).
  const r = role(db, "Nur Nord");
  save(db, "role", r.id, { mode: "beschraenkt", customers: ["c3"] });
  R.setUserRoles(db, "eva", [r.id]);
  assert.deepEqual((await sc.scopeFor("eva", { uid: "uid-eva" })).customers, ["c3"]);
  assert.equal((await sc.scopeFor("eva.k", { uid: "uid-eva" })).mode, "alle", "bekannte Grenze: Rollen folgen der Umbenennung nicht");
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'scope_subjects_uid'").get(), "Index aus neuer Migration");
});

test("M4: Rechte-Auskunft wartet nie auf einen hängenden Kundenstamm", async () => {
  const db = tmpDb();
  let release;
  const client = { calls: 0, list() { this.calls++; return new Promise((r) => { release = () => r({ status: 200, data: DATA }); }); } };
  const sc = service(db, client);
  save(db, "user", "g5", { mode: "beschraenkt", groups: ["g-nord"], customers: ["c3"] });
  const t = Date.now();
  const got = await Promise.race([sc.scopeFor("g5"), new Promise((r) => setTimeout(() => r("hängt"), 200))]);
  assert.notEqual(got, "hängt");
  assert.ok(Date.now() - t < 150);
  assert.deepEqual(got.customers, ["c3"]);
  assert.equal(client.calls, 1, "Auffrischung im Hintergrund angestoßen");
  release();
  await sc.mirror.idle();
  assert.deepEqual((await sc.scopeFor("g5")).customers, ["c1", "c2", "c3"]);
});

test("N1: Spiegel älter als 24 h — Kundengruppen zählen nicht mehr, Warnung in Log und Oberfläche", async () => {
  const db = tmpDb();
  const client = fakeCustomers(DATA);
  const clock = { t: 1_000_000 };
  const warnings = [];
  const sc = S.createScopes({ db, customersClient: client, now: () => clock.t, log: { warn: (t) => warnings.push(t) } });
  save(db, "user", "g6", { mode: "beschraenkt", groups: ["g-nord"], customers: ["c3"] });
  await sc.mirror.refresh();
  assert.deepEqual((await sc.scopeFor("g6")).customers, ["c1", "c2", "c3"]);
  client.state.down = true;
  clock.t += 23 * 3600 * 1000;
  assert.deepEqual((await sc.scopeFor("g6")).customers, ["c1", "c2", "c3"], "bis 24 h die letzte Zuordnung");
  clock.t += 2 * 3600 * 1000;
  await sc.mirror.idle();
  assert.deepEqual((await sc.scopeFor("g6")).customers, ["c3"], "danach nur einzeln zugewiesene");
  assert.ok(warnings.some((w) => /älter als 24 h/.test(w)));
  const d = await sc.describe("g6");
  assert.equal(d.mirror.expired, true);
  assert.deepEqual(d.effective.customers, ["c3"]);
});

test("N2: ohne Uid zählt eine Zeile mit gespeicherter Uid als „beschränkt, leer“ — auch im Benachrichtigungsfilter", async () => {
  const db = tmpDb();
  const sc = service(db, fakeCustomers(DATA));
  save(db, "user", "alle-gebunden", { mode: "alle" }, { uid: "uid-a" });
  assert.equal((await sc.scopeFor("alle-gebunden")).mode, "beschraenkt");
  assert.equal((await sc.scopeFor("alle-gebunden", { uid: "uid-a" })).mode, "alle");
  assert.equal(await S.allowsCustomer(sc, "alle-gebunden", "c1"), false);
  assert.equal(await S.allowsCustomer(sc, "alle-gebunden", "c1", { uid: "uid-a" }), true);
  // Admin-Ansicht ohne Uid (Verzeichnis weg): zeigt die gespeicherte Einstellung, nicht den Rückfall.
  assert.equal((await sc.describe("alle-gebunden")).source, "benutzer");
});

test("N3: Fehler in der Rechte-Auskunft → 503 statt hängender Anfrage", async () => {
  const broken = { scopeFor: async () => { throw new Error("db kaputt"); }, mirror: { fresh: async () => ({}) , snapshot: () => ({}) } };
  const err = console.error;
  console.error = () => {};
  const srv = await H.listen(createApp({ directory, usersDirectory, scopes: broken, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  try {
    const r = await H.caller(() => `http://127.0.0.1:${srv.address().port}`)("GET", "/api/internal/permissions?user=b.keller", { headers: H.INTERNAL });
    assert.equal(r.status, 503);
  } finally {
    console.error = err;
    srv.close();
  }
});

test("N4: Empfängerfilter folgt SCOPE_ENFORCE (off = kein Filter) und reicht die Uid des Mitglieds durch", async () => {
  const members = {
    ext: { username: "ext", uid: "uid-ext", name: "Ext", email: "ext@example.test", isActive: true },
    leer: { username: "leer", uid: "uid-leer", name: "Leer", email: "leer@example.test", isActive: true },
  };
  const dir = H.fakeDirectory({ users: { ...members, "a.schmidt": { username: "a.schmidt", name: "Anna", email: "a@example.test", isActive: true, isSuperuser: true } }, groups: { "tool-tickets": ["ext", "leer"] } });
  const accounts = { async findByUsername(name) { return members[name] ? { username: name, uid: members[name].uid, superuser: false } : null; } };
  const srv = await H.listen(createApp({ directory: dir, usersDirectory: accounts, customersClient: fakeCustomers(DATA), deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  const c = H.caller(() => `http://127.0.0.1:${srv.address().port}`);
  const prev = process.env.SCOPE_ENFORCE;
  try {
    assert.equal((await c("PUT", "/api/roles/user/ext/scope", { body: { mode: "beschraenkt", customers: ["c1"] } })).status, 200);
    assert.equal((await c("PUT", "/api/roles/user/leer/scope", { body: { mode: "beschraenkt", customers: [] } })).status, 200);
    const body = { app: "tickets", event: "tickets.customer_reply", subject: "s", text: "t", customerId: "c1", recipients: { groups: ["tool-tickets"] } };
    process.env.SCOPE_ENFORCE = "off";
    const off = await c("POST", "/api/internal/notify", { headers: H.INTERNAL, body });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    const filtered = (d) => d.skipped.filter((x) => x.reason === "kundenkreis").map((x) => x.username).sort();
    assert.deepEqual(filtered(off.data), [], "off: kein Filter");
    process.env.SCOPE_ENFORCE = "on";
    const on = await c("POST", "/api/internal/notify", { headers: H.INTERNAL, body: { ...body, subject: "s2" } });
    assert.deepEqual(filtered(on.data), ["leer"], "on: ext bleibt (Uid durchgereicht, sonst wäre die gebundene Zeile leer)");
  } finally {
    if (prev === undefined) delete process.env.SCOPE_ENFORCE; else process.env.SCOPE_ENFORCE = prev;
    await c("PUT", "/api/roles/user/ext/scope", { body: { mode: "rollen" } });
    await c("PUT", "/api/roles/user/leer/scope", { body: { mode: "rollen" } });
    srv.close();
  }
});

test("Welle 2 (Spec 4.5): ohne Kundenkennung bekommen Beschränkte Gruppenmeldungen nur mit noCustomer: true", async () => {
  const members = {
    ext: { username: "ext", uid: "uid-ext", name: "Ext", email: "ext@example.test", isActive: true },
    offen: { username: "offen", uid: "uid-offen", name: "Offen", email: "offen@example.test", isActive: true },
    chef: { username: "chef", uid: "uid-chef", name: "Chef", email: "chef@example.test", isActive: true, isSuperuser: true },
    direkt: { username: "direkt", uid: "uid-direkt", name: "Direkt", email: "direkt@example.test", isActive: true },
  };
  const dir = H.fakeDirectory({ users: { ...members, "a.schmidt": { username: "a.schmidt", name: "Anna", email: "a@example.test", isActive: true, isSuperuser: true } }, groups: { "tool-tickets": ["ext", "offen", "chef", "direkt"] } });
  const accounts = { async findByUsername(name) { return members[name] ? { username: name, uid: members[name].uid, superuser: !!members[name].isSuperuser } : null; } };
  const srv = await H.listen(createApp({ directory: dir, usersDirectory: accounts, customersClient: fakeCustomers(DATA), deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  const c = H.caller(() => `http://127.0.0.1:${srv.address().port}`);
  const prev = process.env.SCOPE_ENFORCE;
  const filtered = (d) => d.skipped.filter((x) => x.reason === "kundenkreis").map((x) => x.username).sort();
  let n = 0;
  const send = (extra) => c("POST", "/api/internal/notify", { headers: H.INTERNAL, body: { app: "tickets", event: "tickets.customer_reply", subject: `s${++n}`, text: "t", recipients: { users: ["direkt"], groups: ["tool-tickets"] }, ...extra } });
  try {
    for (const u of ["ext", "chef", "direkt"]) assert.equal((await c("PUT", `/api/roles/user/${u}/scope`, { body: { mode: "beschraenkt", customers: ["c1"] } })).status, 200);
    process.env.SCOPE_ENFORCE = "on";
    const plain = await send({});
    assert.equal(plain.status, 200, JSON.stringify(plain.data));
    assert.deepEqual(filtered(plain.data), ["ext"], "ohne Kennung: Beschränkte raus; unbeschränkt, Superuser und einzeln Genannte bleiben");
    assert.deepEqual(filtered((await send({ noCustomer: true })).data), [], "noCustomer: true = Inhalt nennt keinen Kunden");
    assert.deepEqual(filtered((await send({ noCustomer: "ja" })).data), ["ext"], "nur true zählt");
    assert.deepEqual(filtered((await send({ noCustomer: true, customerName: "Kunde c2" })).data), ["ext"], "mit Kundennamen nie");
    assert.deepEqual(filtered((await send({ customerId: "c1" })).data), [], "mit eigener Kennung bleibt ext");
    // Probebetrieb: rechnen und melden, aber niemanden wegfiltern (Review Welle 4).
    process.env.SCOPE_ENFORCE = "log";
    const warned = [];
    const warn = console.warn;
    console.warn = (msg) => warned.push(String(msg));
    try {
      assert.deepEqual(filtered((await send({})).data), [], "log filtert nicht");
      assert.deepEqual(filtered((await send({ customerId: "c2" })).data), [], "log filtert auch mit fremder Kennung nicht");
    } finally {
      console.warn = warn;
    }
    const lines = warned.filter((m) => m.includes("stack-scope[settings]: würde verweigern (log-notify)"));
    assert.ok(lines.some((m) => /user=ext ohne-kunde$/.test(m)), `Meldung ohne Kunde fehlt: ${warned.join(" | ")}`);
    assert.ok(lines.some((m) => /user=ext kunde=c2$/.test(m)), `Meldung mit fremdem Kunden fehlt: ${warned.join(" | ")}`);
    assert.ok(!lines.some((m) => /user=(offen|chef|direkt)\b/.test(m)), "Unbeschränkte, Superuser und einzeln Genannte werden nicht gemeldet");
    process.env.SCOPE_ENFORCE = "off";
    assert.deepEqual(filtered((await send({})).data), [], "off: unverändert");
  } finally {
    if (prev === undefined) delete process.env.SCOPE_ENFORCE; else process.env.SCOPE_ENFORCE = prev;
    for (const u of ["ext", "chef", "direkt"]) await c("PUT", `/api/roles/user/${u}/scope`, { body: { mode: "rollen" } });
    srv.close();
  }
});

test("N8: Vorschau — wer sieht nach Löschen der Rolle bzw. neuen Rollen alle Kunden", async () => {
  const r = await call("POST", "/api/roles", { body: { name: "Nur C1", permissions: [] } });
  const id = r.data.role.id;
  try {
    await call("PUT", `/api/roles/${id}/scope`, { body: { mode: "beschraenkt", customers: ["c1"] } });
    await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [id] } });
    const del = await call("GET", `/api/roles/${id}/scope-impact`);
    assert.equal(del.status, 200);
    assert.deepEqual(del.data, { widened: ["b.keller"], count: 1 });
    assert.deepEqual((await call("GET", "/api/roles/user/b.keller/scope-impact?roleIds=")).data.widened, ["b.keller"]);
    assert.deepEqual((await call("GET", `/api/roles/user/b.keller/scope-impact?roleIds=${id}`)).data.widened, []);
    assert.equal((await call("GET", `/api/roles/${id}/scope-impact`, { headers: H.USER })).status, 403);
  } finally {
    await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [] } });
    await call("DELETE", `/api/roles/${id}`);
  }
});
