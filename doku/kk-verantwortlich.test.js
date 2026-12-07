// Nachzug 2, N2 + N3 (Review doku-Nachzug Nr. 2 und 3): Wer eine Alarm- oder Automatik-Regel anlegt
// ODER ändert (auch ein-/ausschalten), wird ihr Verantwortlicher (Name + Authentik-Uid). Die
// Kreisprüfung im Takt nimmt den Verantwortlichen, nachgeschlagen zuerst über die Uid. Uid gespeichert,
// aber nicht mehr im Verzeichnis: on überspringen (sichtbar), log melden. Nur Altregeln ohne
// Verantwortlichen fallen auf created_by zurück. Mehrdeutige Mail: nie Superuser, wie unbekannt MIT
// Verantwortlichem (strenger). Ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const { createOwnerScopes, responsibleOf } = require("./lib/owner-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
const LEER = { mode: "beschraenkt", customers: [], locations: {} };
// Unbekannte Namen gelten im Testkit als „alle" — die Dubletten-Konten und die rohe Mail deshalb ausdrücklich leer.
const stub = kit.permissionsStub(CA, { extra: { chefin: LEER, "dup-chef": LEER, "dup-tech": LEER, "dup@example.test": LEER } });
const scopes = createScope({
  app: "doku", isAdmin: () => false, username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: stub, enforce: () => mode, onDeny: () => {},
});
const DIR = [
  { uid: "u-chefin", username: "chefin", email: "chefin@example.test", active: true, superuser: true },
  { uid: "u-tech", username: kit.ACCOUNTS.nurA.username, email: "tech@example.test", active: true, superuser: false },
  // Zwei Konten mit derselben Mail (Authentik erzwingt keine Eindeutigkeit), eines davon Superuser.
  { uid: "u-dup1", username: "dup-chef", email: "dup@example.test", active: true, superuser: true },
  { uid: "u-dup2", username: "dup-tech", email: "Dup@example.test", active: true, superuser: false },
];
let fetches = 0;
const warns = [];
const owners = () => createOwnerScopes({ scopes, mode: () => mode, log: { warn: (m) => warns.push(String(m)) }, fetchUsers: async () => { fetches++; return DIR; } });
const quiet = async (fn) => { const w = console.warn; console.warn = (m) => warns.push(String(m)); try { return await fn(); } finally { console.warn = w; } };

test("Verantwortlicher statt Anleger: ein beschränkter Bearbeiter einer Superuser-Regel zählt", async () => {
  mode = "on";
  const s = owners().session();
  const rule = { created_by: "chefin@example.test", responsible_by: "tech@example.test", responsible_uid: "u-tech" };
  assert.equal((await s.allowsRule(rule, 1)).ok, true, "Kunde im Kreis des Verantwortlichen");
  const out = await s.allowsRule(rule, 2);
  assert.equal(out.ok, false, "Kunde außerhalb: übersprungen, obwohl der Anleger Superuser ist");
  assert.ok(!out.retry);
  // Uid zählt vor dem Namen: Name zeigt auf den Superuser, Uid auf den Beschränkten.
  const byUid = await s.allowsRule({ created_by: "", responsible_by: "chefin@example.test", responsible_uid: "u-tech" }, 2);
  assert.equal(byUid.ok, false);
  // Superuser als Verantwortlicher: unbeschränkt.
  assert.equal((await s.allowsRule({ created_by: "tech@example.test", responsible_by: "chefin@example.test", responsible_uid: "u-chefin" }, 2)).ok, true);
});

test("Gespeicherte Uid nicht mehr im Verzeichnis: on überspringen (sichtbar), log nur melden; off unverändert", async () => {
  mode = "on";
  const gone = { created_by: "weg@example.test", responsible_by: "weg@example.test", responsible_uid: "u-weg" };
  const on = await owners().session().allowsRule(gone, 1);
  assert.equal(on.ok, false);
  assert.ok(!on.retry, "endgültig, nicht wiederholen");
  assert.match(on.reason, /nicht mehr im Verzeichnis/);
  // Altregel OHNE Verantwortlichen, Anleger unbekannt: Firmenregel wie bisher.
  assert.equal((await owners().session().allowsRule({ created_by: "weg@example.test" }, 1)).ok, true);

  mode = "log";
  warns.length = 0;
  const lg = await quiet(() => owners().session().allowsRule(gone, 1));
  assert.equal(lg.ok, true, "log sperrt nicht");
  assert.ok(warns.some((w) => /nicht mehr im Verzeichnis/.test(w)), "… meldet aber");

  mode = "off";
  fetches = 0;
  assert.equal((await owners().session().allowsRule(gone, 1)).ok, true);
  assert.equal(fetches, 0);
  mode = "on";
});

test("Mehrdeutige Mail: nie Superuser, nie „irgendein“ Treffer — wie unbekannt mit Verantwortlichem", async () => {
  mode = "on";
  const s = owners().session();
  const legacy = await s.allowsRule({ created_by: "dup@example.test" }, 1);
  assert.equal(legacy.ok, false, "Altregel mit mehrdeutigem Anleger: strenger");
  assert.ok(!legacy.retry);
  const resp = await s.allowsRule({ created_by: "", responsible_by: "dup@example.test", responsible_uid: "" }, 1);
  assert.equal(resp.ok, false);
  assert.equal((await s.scopeOf("dup@example.test")).all, false, "Job-Besitzer mit mehrdeutiger Mail: kein Superuser");
});

test("responsibleOf: Name wie created_by (currentUser), Uid nur in gültiger Form", () => {
  const cu = () => "tech@example.test";
  const req = (uid) => ({ get: (h) => (h === "X-Authentik-Uid" ? uid : "") });
  assert.deepEqual(responsibleOf(req("u-tech"), cu), { name: "tech@example.test", uid: "u-tech" });
  assert.deepEqual(responsibleOf(req("böse uid; drop"), cu), { name: "tech@example.test", uid: null });
  assert.deepEqual(responsibleOf(req(""), cu), { name: "tech@example.test", uid: null });
});

// --- Schreibwege, Migration, Oberfläche -----------------------------------------------------------------
const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("Migration: nullable Spalten für Name und Uid des Verantwortlichen in beiden Regeltabellen", () => {
  const files = fs.readdirSync(path.join(__dirname, "migrations")).filter((f) => /^\d{12}_.*verantwortlich.*\.sql$/.test(f));
  assert.equal(files.length, 1, "genau eine Migration");
  const sql = read(`migrations/${files[0]}`);
  for (const table of ["rmm_notification_rules", "rmm_automation_rules"]) {
    for (const col of ["responsible_by", "responsible_uid"]) {
      assert.match(sql, new RegExp(`ALTER TABLE ${table}[\\s\\S]*?ADD COLUMN IF NOT EXISTS ${col} TEXT`), `${table}.${col}`);
    }
  }
  assert.doesNotMatch(sql, /NOT NULL|DEFAULT/, "abwärtskompatibel: nullable, ohne Vorgabe");
});

test("Anlegen, Ändern und Ein-/Ausschalten setzen den Verantwortlichen (beide Regelarten)", () => {
  const notif = read("rmm/notification-routes.js");
  assert.match(notif, /INSERT INTO rmm_notification_rules \([^)]*responsible_by, responsible_uid/);
  assert.match(notif, /UPDATE rmm_notification_rules SET[^`]*responsible_by\s*=\s*\$\d+, responsible_uid\s*=\s*\$\d+/);
  const auto = read("rmm/automation-routes.js");
  assert.match(auto, /INSERT INTO rmm_automation_rules \([^)]*responsible_by, responsible_uid/);
  const updates = auto.match(/UPDATE rmm_automation_rules SET[^`]*`/g) || [];
  const writes = updates.filter((u) => /updated_by/.test(u));
  assert.ok(writes.length >= 2, "Ändern und Schalter");
  for (const u of writes) assert.match(u, /responsible_by\s*=\s*\$\d+, responsible_uid\s*=\s*\$\d+/, u.slice(0, 80));
  for (const src of [notif, auto]) assert.match(src, /responsibleOf\(req/);
});

test("Takt prüft den Verantwortlichen (ganze Regel an allowsRule), Oberfläche zeigt ihn bei Abweichung", () => {
  assert.match(read("lib/alert-notifier.js"), /allowsRule\(rule, /);
  assert.match(read("lib/automation-engine.js"), /allowsRule\(rule, /);
  assert.match(read("rmm/notification-routes.js"), /responsible_by: r\.responsible_by/);
  for (const ui of ["public/rmm-notify-ui.js", "public/rmm-automation-rules-ui.js"]) {
    assert.match(read(ui), /verantwortlich: /, ui);
  }
});
