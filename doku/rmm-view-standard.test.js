// Paket H1 „Härtung klein“, Punkt 2: „RMM ansehen“ (rmm.view) ist kein Standardrecht mehr.
// Geprüft wird die Rechteberechnung von doku (permissions.resolvePermissions, wie server.js sie je
// Anfrage nutzt) mit den Antworten, die settings liefert:
//   - neue Installation: Standard-Rolle ohne rmm.view → Nutzer ohne Rolle bekommt 403 auf RMM-Routen,
//   - bestehende Installation: Standard-Rolle mit rmm.view (gespeichert) → unverändert Zugriff,
//   - Rolle „Test: ohne RMM“ bleibt ohne, rmm-*-Gruppen und Admins behalten Zugriff,
// dazu die Sperrseite der Oberfläche („Kein Zugriff“ mit Wort statt einer leeren Ansicht).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { resolvePermissions } = require("./permissions");
const PERMS = require("@emha/stack-core/stack-perms");

let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";

const fresh = { source: "standard", roles: [], permissions: new Set(PERMS.STANDARD_KEYS) };
const legacy = { source: "standard", roles: [], permissions: new Set([...PERMS.STANDARD_KEYS, "rmm.view"]) };
const roleWithout = { source: "rollen", roles: ["Test: ohne RMM"], permissions: new Set(PERMS.STANDARD_KEYS) };
const roleWith = { source: "rollen", roles: ["Techniker"], permissions: new Set([...PERMS.STANDARD_KEYS, "rmm.view", "rmm.command.inventory"]) };

test("Katalog: rmm.view ist kein Standardrecht mehr", () => {
  assert.ok(!PERMS.STANDARD_KEYS.includes("rmm.view"));
  assert.ok(PERMS.ALL_KEYS.includes("rmm.view"));
});

test("neue Installation: Nutzer ohne Rolle sieht kein RMM, behält aber Schreiben und Passwörter", () => {
  const set = resolvePermissions(["tool-doku"], fresh);
  assert.equal(set.has("rmm.view"), false);
  assert.equal(set.has("doku.write"), true);
});

test("bestehende Installation: gespeicherte Standard-Rolle mit rmm.view → unverändert Zugriff", () => {
  assert.equal(resolvePermissions(["tool-doku"], legacy).has("rmm.view"), true);
});

test("Rollen: „Test: ohne RMM“ bleibt ohne, eine Rolle mit rmm.view behält es", () => {
  assert.equal(resolvePermissions(["tool-doku"], roleWithout).has("rmm.view"), false);
  assert.equal(resolvePermissions(["tool-doku"], roleWith).has("rmm.view"), true);
});

test("rmm-*-Gruppen ohne Rolle behalten die Sicht auch mit neuer Standard-Rolle (keine Befehle ohne Sicht)", () => {
  const op = resolvePermissions(["tool-doku", "rmm-operator"], fresh);
  assert.equal(op.has("rmm.view"), true);
  assert.equal(op.has("rmm.command.inventory"), true);
  assert.equal(resolvePermissions(["rmm-admin"], fresh).has("rmm.view"), true);
});

test("Admins dürfen immer alles (Superuser-Bypass), gesperrter Rückfall ohne RMM", () => {
  assert.equal(resolvePermissions(["admins"], fresh).has("rmm.view"), true);
  const locked = resolvePermissions(["tool-doku"], { source: "gesperrt", roles: [], permissions: new Set(), reason: "nicht-erreichbar" });
  assert.equal(locked.has("rmm.view"), false);
  assert.equal(locked.has("doku.write"), false);
});

test("Entwicklung ohne Geheimnis (Rückfall mit reason): Gruppenlogik wie bisher", () => {
  assert.equal(resolvePermissions([], { source: "standard", roles: [], permissions: new Set(PERMS.STANDARD_KEYS), reason: "kein-secret" }).has("rmm.view"), true);
});

// --- Route: eine echte RMM-Route mit der Rechteberechnung von server.js ---------------------------
let server;
let base;
before(async () => {
  if (!express) return;
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  const rolePerms = { fresh, legacy, roleWithout, roleWith };
  // Wie server.js: rolePerms aus settings (hier je Kopfzeile gewählt), Gruppen aus Authentik.
  const requirePermission = (req, res, name) => {
    const groups = String(req.get("x-groups") || "tool-doku").split("|").filter(Boolean);
    if (resolvePermissions(groups, rolePerms[req.get("x-role")]).has(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht.", permission: name, permissionLabel: PERMS.labelOf(name) });
    return false;
  };
  require("./lib/rmm-health-routes").register(app, { pool: { query: async () => ({ rows: [] }) }, requirePermission });
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });

const get = async (headers) => {
  const r = await fetch(`${base}/api/rmm/tab-counts`, { headers });
  return { status: r.status, body: await r.json() };
};

test("Route: Nutzer ohne Rolle auf neuer Installation → 403 mit dem fehlenden Recht im Klartext", { skip: SKIP }, async () => {
  const r = await get({ "x-role": "fresh" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "rmm.view");
  assert.equal(r.body.permissionLabel, "RMM ansehen");
});

test("Route: bestehende Standard-Rolle und Rolle mit rmm.view → Zugriff; „Test: ohne RMM“ → 403", { skip: SKIP }, async () => {
  assert.equal((await get({ "x-role": "legacy" })).status, 200);
  assert.equal((await get({ "x-role": "roleWith" })).status, 200);
  assert.equal((await get({ "x-role": "roleWithout" })).status, 403);
  assert.equal((await get({ "x-role": "fresh", "x-groups": "admins" })).status, 200);
});

// --- Oberfläche: Sperrseite statt leerer Ansicht ------------------------------------------------------
test("Oberfläche: ohne rmm.view zeigt jede RMM-Ansicht „Kein Zugriff“ mit dem Recht als Wort", () => {
  const src = fs.readFileSync(path.join(__dirname, "public", "rmm-fleet-ui.js"), "utf8");
  const start = src.indexOf("const RMM_VIEW_RIGHT");
  const end = src.indexOf("// Zeichnet die Sperrseite.");
  assert.ok(start > 0 && end > start, "Sperrseite gefunden");
  const ctx = { escapeHtml: (s) => String(s), pageHeadHtml: require("./public/page-head.js").pageHeadHtml };
  vm.createContext(ctx);
  vm.runInContext(`${src.slice(start, end)}; this.out = rmmNoAccessHtml("Lagebild");`, ctx);
  assert.match(ctx.out, /<h2>Kein Zugriff<\/h2>/);
  assert.match(ctx.out, /„RMM ansehen“/);
  assert.doesNotMatch(ctx.out, /\(rmm\.view\)/, "Klartext statt Rechteschlüssel im Text (Durchklick 2026-12-07, Befund J)");
  assert.match(ctx.out, /class="empty-state" data-permission="rmm\.view"/, "Schlüssel bleibt maschinenlesbar");
  assert.match(ctx.out, /class="view-header page-head"/);
  assert.match(ctx.out, /<span aria-current="page">Lagebild<\/span>/, "Pfad mit der Ansicht");
  assert.match(ctx.out, /class="empty-state"/);
});

test("Oberfläche: kein Sperrseiten-Aufruf trägt einen Rechteschlüssel in Klammern im Text", () => {
  for (const f of ["rmm-fleet-ui.js", "rmm-overview-ui.js", "rmm-device-ui.js", "rmm-dashboard-ui.js", "rmm-signing-ui.js", "app-starter.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "public", f), "utf8");
    const hits = src.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l) && /(NoAccessHtml|rmmRenderDenied|RIGHT =|noRightHtml|Dafür fehlt dir das Recht|brauchen das Recht)/.test(l) && /\((rmm|doku|customers|tickets|settings|status|go)\.[a-z_.]+\)/.test(l));
    assert.deepEqual(hits, [], f);
  }
});
