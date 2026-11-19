// Paket H1 „Härtung klein“, Punkt 2 (agent-sicherheit.md §9.3 Nr. 3): „RMM ansehen“ (rmm.view) ist kein
// Standardrecht mehr. Neue Installationen und neue Rollen starten ohne — für vorhandene Nutzer ändert
// sich NICHTS: Rollen (auch „Standard – alle ohne Rolle“) speichern ihre Rechte ausdrücklich in
// settings.sqlite, keine Rolle erbt die Katalog-Vorgabe zur Laufzeit. Diese Tests stellen den
// Altbestand so nach, wie der Code vor H1 ihn angelegt hat, und prüfen jede Nutzergruppe einzeln.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { openDb } = require("../lib/db");
const R = require("../lib/roles");
const PERMS = require("@emha/stack-core/stack-perms");

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-rmmview-"));
  return openDb(path.join(dir, "settings.sqlite"));
}
const normalize = (keys) => PERMS.ALL_KEYS.filter((k) => new Set(keys).has(k));
const has = (db, user) => R.effectivePermissions(db, user).permissions.includes("rmm.view");
const roleId = (db, name) => R.listRoles(db).find((r) => r.name === name).id;
const snapshot = (db) => db.prepare("SELECT id, name, permissions_json, updated_at FROM roles ORDER BY id").all();

// Die Standardrechte, wie sie der Katalog vor H1 hatte (rmm.view war dabei).
const OLD_STANDARD = normalize([...PERMS.STANDARD_KEYS, "rmm.view"]);

test("Katalog: rmm.view bleibt ein Recht, ist aber kein Standardrecht mehr", () => {
  assert.ok(PERMS.ALL_KEYS.includes("rmm.view"));
  assert.ok(!PERMS.STANDARD_KEYS.includes("rmm.view"));
  const entry = PERMS.CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms)).find((p) => p.key === "rmm.view");
  assert.equal(entry.standard, false);
  assert.equal(entry.label, "RMM ansehen");
  assert.deepEqual(R.FORMER_STANDARD_KEYS, ["rmm.view"]);
});

test("frische Installation: „Standard – alle ohne Rolle“ ohne rmm.view, Nutzer ohne Rolle sieht kein RMM", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  const std = R.defaultRole(db);
  assert.ok(!std.permissions.includes("rmm.view"));
  assert.deepEqual(std.permissions, PERMS.STANDARD_KEYS);
  assert.equal(has(db, "neu.ohne.rolle"), false);
  assert.equal(R.effectivePermissions(db, "neu.ohne.rolle").source, "standard");
});

test("frische Installation: jede Rollenvorlage behält „RMM ansehen“ (Umfang wie vor H1)", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  for (const t of R.TEMPLATES) {
    const stored = R.getRole(db, roleId(db, t.name)).permissions;
    assert.ok(stored.includes("rmm.view"), `Vorlage ${t.name}`);
  }
  // Werkstatt bekam rmm.view bisher über die Standardrechte — jetzt ausdrücklich, Umfang gleich.
  const werkstatt = R.getRole(db, roleId(db, "Werkstatt")).permissions;
  const vorher = normalize([
    ...OLD_STANDARD.filter((k) => !["abrechnung.sehen", "abrechnung.export", "preise.sehen", "vertraege.verwalten", "know.exportieren", "angebote.bearbeiten"].includes(k)),
    "doku.secrets", "doku.secrets-edit",
  ]);
  assert.deepEqual(werkstatt, vorher);
});

test("neue Rolle startet ohne rmm.view", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  const v = R.validateRole({ name: "Neu", permissions: [] });
  const role = R.createRole(db, v.value, "admin");
  assert.ok(!role.permissions.includes("rmm.view"));
  R.setUserRoles(db, "neu.mit.rolle", [role.id]);
  assert.equal(has(db, "neu.mit.rolle"), false);
});

test("bestehende Installation: Nutzer ohne Rolle, mit Vorlage, mit eigener Rolle behalten RMM; „Test: ohne RMM“ bleibt ohne; nichts wird umgeschrieben", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  // Altbestand nachstellen (Code vor H1): Standard-Rolle aus den alten Standardrechten, Vorlagen mit
  // rmm.view, eine eigene Rolle mit RMM und die Testrolle, die RMM ausdrücklich ausschließt.
  db.prepare("UPDATE roles SET permissions_json = ? WHERE is_default = 1").run(JSON.stringify(OLD_STANDARD));
  const mit = R.createRole(db, { name: "Eigene mit RMM", description: "", permissions: ["tickets.anlegen", "rmm.view"] }, "admin");
  const ohne = R.createRole(db, { name: "Test: ohne RMM", description: "", permissions: OLD_STANDARD.filter((k) => k !== "rmm.view") }, "admin");
  R.setUserRoles(db, "e2e-techniker", [roleId(db, "Techniker")]);
  R.setUserRoles(db, "werkstatt.nutzer", [roleId(db, "Werkstatt")]);
  R.setUserRoles(db, "azubi.nutzer", [roleId(db, "Azubi")]);
  R.setUserRoles(db, "eigene.nutzer", [mit.id]);
  R.setUserRoles(db, "e2e-ohne-rmm", [ohne.id]);
  const before = snapshot(db);
  const effBefore = Object.fromEntries(["ohne.rolle", "e2e-techniker", "werkstatt.nutzer", "azubi.nutzer", "eigene.nutzer", "e2e-ohne-rmm"]
    .map((u) => [u, R.effectivePermissions(db, u)]));

  // Neustart mit dem neuen Code (Startschritt läuft erneut).
  R.ensureRolesSchema(db);

  assert.deepEqual(snapshot(db), before, "keine Rolle wird beim Start umgeschrieben");
  for (const [u, eff] of Object.entries(effBefore)) assert.deepEqual(R.effectivePermissions(db, u), eff, `unverändert: ${u}`);
  assert.equal(has(db, "ohne.rolle"), true, "ohne Rolle: Standard-Rolle der Installation hat rmm.view");
  assert.equal(has(db, "e2e-techniker"), true);
  assert.equal(has(db, "werkstatt.nutzer"), true);
  assert.equal(has(db, "azubi.nutzer"), true);
  assert.equal(has(db, "eigene.nutzer"), true);
  assert.equal(has(db, "e2e-ohne-rmm"), false, "„Test: ohne RMM“ schließt RMM ausdrücklich aus");
});

test("Altinstallation ohne Standard-Rolle (Vorlagen da, Standard-Rolle fehlt): die nachgeholte Standard-Rolle bekommt rmm.view", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  // Stand zwischen Vorlagen (Version 2) und Standard-Rolle (Version 3) nachstellen.
  db.prepare("DELETE FROM roles WHERE is_default = 1").run();
  db.prepare("DELETE FROM schema_version WHERE version = 3").run();
  R.ensureRolesSchema(db);
  const std = R.defaultRole(db);
  assert.ok(std, "Standard-Rolle nachgeholt");
  assert.deepEqual(std.permissions, OLD_STANDARD, "genau die Rechte von vor der Rollenverwaltung");
  assert.equal(has(db, "alt.ohne.rolle"), true);
});

test("Standardrechte im Rückfall ohne Geheimnis (nur Entwicklung/Test) enthalten kein rmm.view mehr", async () => {
  const saved = { ...process.env };
  for (const k of ["SETTINGS_INTERNAL_SECRET", "SETTINGS_PERMS_SECRET", "NODE_ENV", "STACK_ENV", "STACK_PERMS_STRICT"]) delete process.env[k];
  try {
    const a = await PERMS.permissionsFor("dev.nutzer");
    assert.equal(a.source, "standard");
    assert.equal(a.permissions.has("rmm.view"), false);
  } finally {
    Object.assign(process.env, saved);
  }
});

// Die interne Auskunft, die alle Apps fragen (GET /api/internal/permissions).
const H = require("./helper");
H.setup("settings-rmmview-route-");
const { createApp } = require("../server");
let server;
let base;
const call = H.caller(() => base);
before(async () => {
  server = await H.listen(createApp({ directory: H.fakeDirectory({ users: {} }), deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("GET /api/internal/permissions: Nutzer ohne Rolle bekommt auf einer neuen Installation kein rmm.view", async () => {
  const r = await call("GET", "/api/internal/permissions?user=neu.ohne.rolle", { headers: H.INTERNAL });
  assert.equal(r.status, 200);
  assert.equal(r.data.source, "standard");
  assert.ok(!r.data.permissions.includes("rmm.view"));
});
