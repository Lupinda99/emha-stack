// Rechte-Katalog 2026-09-26: neue Schlüssel (know, runbooks, emergency, status, lookup, go, share,
// pass) landen beim Update in den bestehenden Rollen — sonst verlöre jeder Nicht-Admin z. B. das
// Lesen in know. Dazu der Express-Baustein createGuard (erlaubt / verboten / gesperrt).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const { openDb } = require("../lib/db");
const R = require("../lib/roles");
const PERMS = require("@emha/stack-core/stack-perms");

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-catalog-"));
  return openDb(path.join(dir, "settings.sqlite"));
}
const perms = (db, name) => R.listRoles(db).find((r) => r.name === name).permissions;

test("frische Installation: nichts nachzutragen, alle Schlüssel gelten als eingeordnet", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  assert.deepEqual(R.syncCatalog(db), []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM catalog_keys").get().n, PERMS.ALL_KEYS.length);
  assert.ok(perms(db, "Azubi").includes("know.lesen"), "Vorlage enthält die neuen Rechte gleich");
  assert.ok(!perms(db, "Azubi").includes("know.loeschen"));
});

test("bestehende Installation: neue Rechte je Rolle nach Standard bzw. Vorlage einordnen, idempotent", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  // Stand vor diesem Paket nachstellen: keine catalog_keys, keine neuen Schlüssel in den Rollen.
  db.exec("DELETE FROM catalog_keys");
  const intro = new Set(R.INTRODUCED_2026_09_26);
  for (const r of R.listRoles(db)) {
    db.prepare("UPDATE roles SET permissions_json = ? WHERE id = ?").run(JSON.stringify(r.permissions.filter((k) => !intro.has(k))), r.id);
  }
  const custom = R.createRole(db, { name: "Eigene Rolle", description: "", permissions: ["tickets.anlegen"] }, "admin");
  assert.ok(!perms(db, "Standard – alle ohne Rolle").includes("know.lesen"));

  const added = R.syncCatalog(db);
  assert.deepEqual([...added].sort(), [...R.INTRODUCED_2026_09_26].sort());

  const std = perms(db, "Standard – alle ohne Rolle");
  for (const k of R.INTRODUCED_2026_09_26) {
    assert.equal(std.includes(k), PERMS.STANDARD_KEYS.includes(k), `Standard-Rolle: ${k}`);
  }
  // Eigene Rolle: nur lesende Standardrechte, schreibende schaltet der Admin selbst ein (N2).
  const eigene = R.getRole(db, custom.id).permissions;
  assert.ok(eigene.includes("tickets.anlegen"), "Bestehendes bleibt");
  for (const k of R.INTRODUCED_2026_09_26) {
    assert.equal(eigene.includes(k), PERMS.STANDARD_KEYS.includes(k) && PERMS.READ_KEYS.includes(k), `eigene Rolle: ${k}`);
  }
  assert.ok(eigene.includes("know.lesen") && eigene.includes("share.alle-sehen") && eigene.includes("go.statistiken"));
  assert.ok(!eigene.includes("know.schreiben") && !eigene.includes("status.quittieren") && !eigene.includes("status.monitore"));

  const azubi = perms(db, "Azubi");
  assert.ok(azubi.includes("know.schreiben") && azubi.includes("runbooks.ausfuehren"));
  assert.ok(!azubi.includes("know.loeschen") && !azubi.includes("emergency.freigeben") && !azubi.includes("runbooks.nachweis-zuruecksetzen"));
  assert.ok(!azubi.includes("share.loeschen") && !azubi.includes("pass.loeschen"), "Azubi löscht nichts (N1)");
  const lesend = perms(db, "Nur lesen");
  assert.ok(lesend.includes("know.lesen") && !lesend.includes("know.schreiben"));
  const tech = perms(db, "Techniker");
  assert.ok(tech.includes("status.quittieren") && tech.includes("status.monitore") && tech.includes("lookup.nach-status") && tech.includes("emergency.freigeben"));
  assert.ok(!std.includes("status.quittieren"), "Quittieren nur über Vorlage Techniker oder Admin (M2)");

  // Protokoll: je geänderter Rolle ein Eintrag mit der angewandten Regel.
  const logs = db.prepare("SELECT * FROM audit WHERE action = 'rolle.katalog-ergaenzt'").all();
  assert.ok(logs.length >= 4);
  const eigeneLog = logs.find((l) => l.target === "Rolle „Eigene Rolle“");
  assert.match(eigeneLog.after_json, /nur lesende Standardrechte/);

  assert.deepEqual(R.syncCatalog(db), [], "zweiter Lauf ändert nichts");
  assert.deepEqual(perms(db, "Azubi"), azubi);
});

// --- createGuard ---------------------------------------------------------------------------------
const state = { up: true, answers: {} };
let server;
before(async () => {
  server = http.createServer((req, res) => {
    if (!state.up) return req.socket.destroy();
    const user = new URL(req.url, "http://x").searchParams.get("user");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(state.answers[user] || { source: "standard", roles: [], permissions: PERMS.STANDARD_KEYS }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_URL = `http://127.0.0.1:${server.address().port}`;
  require("@emha/stack-core/service-auth-testkit").install("settings");
});
after(() => server.close());
beforeEach(() => {
  PERMS.clearCache();
  state.up = true;
  state.answers = {};
});

const guard = PERMS.createGuard({
  isAdmin: (req) => req.headers.groups === "admins",
  username: (req) => req.headers.user,
});
const RULES = [
  [/^GET$/, /^\/api\/open$/, []],
  [/^POST$/, /^\/api\/things$/, "know.schreiben"],
  [/^DELETE$/, /^\/api\/things\/[^/]+$/, ["know.schreiben", "know.loeschen"]],
];
function run(method, p, user = "b.keller", groups = "") {
  return new Promise((resolve, reject) => {
    const req = { method, path: p, baseUrl: "", headers: { user, groups } };
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body, req }); return this; } };
    guard.middleware(RULES)(req, res, (err) => (err ? reject(err) : resolve({ status: "weiter", req })));
  });
}

test("createGuard: erlaubt, verboten (403 mit Klartext), alle Schlüssel nötig", async () => {
  state.answers["b.keller"] = { source: "rollen", roles: ["X"], permissions: ["know.schreiben"] };
  assert.equal((await run("POST", "/api/things")).status, "weiter");
  const r = await run("DELETE", "/api/things/1");
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "know.loeschen");
  assert.match(r.body.error, /Eigene Einträge löschen/);
  assert.equal((await run("GET", "/api/other")).status, "weiter", "ohne Regel unberührt");
  assert.equal((await run("POST", "/api/internal/things")).status, "weiter", "/api/internal nie");
});

test("createGuard: gesperrt → 503; offene Regel und Admin ohne Abfrage", async () => {
  state.up = false;
  const r = await run("POST", "/api/things");
  assert.equal(r.status, 503);
  assert.equal(r.body.locked, true);
  assert.equal((await run("GET", "/api/open")).status, "weiter");
  assert.equal((await run("DELETE", "/api/things/1", "chef", "admins")).status, "weiter");
  const s = await guard.summary({ headers: { user: "b.keller", groups: "" } });
  assert.equal(s.permsLocked, true);
  assert.deepEqual(s.permissions, []);
});

test("Katalog: jede App mit lib/permissions.js hat Einträge, Labels ohne Dubletten", () => {
  for (const app of ["know", "runbooks", "emergency", "status", "lookup", "go", "share", "pass"]) {
    assert.ok(PERMS.keysOfApp(app).length >= 2, app);
    for (const k of PERMS.keysOfApp(app)) assert.ok(k.startsWith(`${app}.`), k);
  }
  assert.equal(PERMS.labelOf("emergency.freigeben"), "Notfallhandbücher freigeben");
});
