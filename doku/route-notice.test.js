// „Kein Zugriff auf …“ (app.js, accessOrMissingHtml): der Titel nennt die Ansicht, der Text das fehlende Recht.
// Nur fs/path: läuft auch im CI-Schritt ohne node_modules. Die Funktionen werden aus dem Quelltext von app.js
// herausgeschnitten und einzeln ausgeführt (app.js selbst ist ein Browser-Skript).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const app = require("./test/app-source").appSource();
const cut = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const escapeHtml = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const code = `${cut("const ROUTE_AREA_NAMES", "// Kein Zugriff auf die App selbst")}
  return { routeAreaName, accessOrMissingHtml };`;
const fns = new Function("escapeHtml", "routeNoticeHtml", "window", "askAdminHtml", `${code}`);
const build = (hash) => fns(escapeHtml, (status, title, intro, next, action, permission) => JSON.stringify({ status, title, intro, permission }), { location: { hash } }, () => "");

test("Ansicht aus der Adresse: RMM-Seiten, Kundenreiter, sonst allgemein", () => {
  const n = (hash) => build(hash).routeAreaName(hash);
  assert.equal(n("#/rmm/alarme"), "die Alarme");
  assert.equal(n("#/rmm/konfiguration"), "die RMM-Einstellungen");
  assert.equal(n("#/rmm"), "das RMM-Lagebild");
  assert.equal(n("#/rmm/patching?status=open"), "Patching");
  assert.equal(n("#/rmm/unbekannt"), "diese RMM-Ansicht");
  assert.equal(n("#/kunden/33/rmm"), "die RMM-Seite dieses Kunden");
  assert.equal(n("#/kunden/33/alarme"), "die Alarme des Kunden");
  assert.equal(n("#/kunden/33/aktivitaeten?kind=changes"), "die Aktivitäten des Kunden");
  assert.equal(n("#/kunden/33/it-doku"), "diese Ansicht");
  assert.equal(n(""), "diese Ansicht");
});

test("403: Titel „Kein Zugriff auf …“, Text nennt das fehlende Recht (mit Klartext und Schlüssel)", () => {
  const page = (hash, err) => JSON.parse(build(hash).accessOrMissingHtml(err));
  const p = page("#/rmm/alarme", { status: 403, data: { permission: "rmm.view", permissionLabel: "RMM ansehen" } });
  assert.deepEqual([p.status, p.title], [403, "Kein Zugriff auf die Alarme"]);
  assert.equal(p.intro, "Dafür fehlt dir das Recht „RMM ansehen“.");
  assert.equal(p.permission, "rmm.view", "Schlüssel bleibt maschinenlesbar (data-permission)");
  // Ohne Angabe der Antwort (älterer Server, andere 403): allgemeiner Satz, Titel trotzdem mit Ansicht.
  const q = page("#/kunden/33/rmm", { status: 403, data: {} });
  assert.equal(q.title, "Kein Zugriff auf die RMM-Seite dieses Kunden");
  assert.equal(q.intro, "Für diese Ansicht fehlt dir das Recht.");
  // Nur der Schlüssel, wenn es keinen Klartext gibt; Sonderzeichen werden maskiert.
  assert.equal(page("#/rmm", { status: 403, data: { permission: "x.<b>" } }).intro, "Dafür fehlt dir das Recht „x.&lt;b&gt;“.");
  // 404 bleibt unberührt.
  assert.equal(page("#/kunden/99", { status: 404, message: "Kunde nicht gefunden." }).title, "Nicht gefunden");
});

test("Dokumentation: jeder Abschnitt ist ein Reiter mit eigener Adresse, der gewählte Standort steht darin", () => {
  // Reiter sind Links (customer-tabs-ui.js); ein Menüpunkt wechselt über die Adresse, nicht am Router vorbei.
  assert.match(app, /const tab = window\.dokuNav\.itDokuTab\(query\.get\("tab"\)\);\s+return dispatchRoute\(withCustomerTabs\(parts\[1\], tab\.key, renderItDoku\(parts\[1\], tab\.section,/);
  const open = app.slice(app.indexOf("function openItDokuTab("), app.indexOf("function openItDokuTab(") + 400);
  assert.match(open, /if \(window\.location\.hash === hash\) route\(\);\s+else window\.location\.hash = hash;/, "gleiche Adresse löst keinen Wechsel aus: neu zeichnen");
  const i = app.indexOf('getElementById("itdoku-location-select")?.addEventListener("change"');
  assert.ok(i > 0);
  const fn = app.slice(i, app.indexOf("});", i));
  assert.ok(fn.includes("location=${itDokuActiveLocationId}"), "der Standort steht in der Adresse");
  assert.ok(fn.includes("window.location.hash.startsWith(`#/kunden/${customerId}/it-doku`)"), "nur auf der Seite selbst");
});

test("Server: die 403 von requirePermission nennt das Recht (permission, permissionLabel)", () => {
  const src = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  const i = src.indexOf("function requirePermission(req, res, name)");
  const fn = src.slice(i, src.indexOf("\n}\n", i));
  assert.ok(fn.includes('res.status(403).json({ error: "Dafür fehlt das Recht.", permission: name, permissionLabel: stackPerms.labelOf(name) })'));
});
