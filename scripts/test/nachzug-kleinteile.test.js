"use strict";
// Design-Welle 2, Nachzug Punkt 10: Kleinteile in customers, emergency, settings und profile.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");

test("customers-Import: „Vorlage herunterladen“ steht mit Abstand unter den Import-Knöpfen", () => {
  const src = read("customers", "public", "app.js");
  assert.match(src, /<p class="mt-4"><a href="\/api\/import\/template\.csv" download>/);
});

test("emergency „aus Vorlage anlegen“: Fehler über stackDialog.fieldError, nicht angehängt und nicht als Meldung", () => {
  const src = read("emergency", "public", "app.js");
  const fn = src.slice(src.indexOf("async function fromTemplate("), src.indexOf("function alarmLevelCardHtml("));
  assert.match(fn, /stackDialog\.clearFieldError\(scope\)/);
  assert.match(fn, /stackDialog\.fieldError\(scope, err\.message\)/);
  assert.match(fn, /btn\.closest\("\.empty-state"\) \|\| panel/);
  assert.match(src, /fromTemplate\(b, panel, `\/api\/customers\/\$\{customer\.id\}\/scenarios\/from-template`/);
  assert.match(src, /fromTemplate\(b, panel, `\/api\/customers\/\$\{customer\.id\}\/alarm\/from-template`/);
  assert.doesNotMatch(src, /insertAdjacentHTML\("afterend", `<p class="field-error">/, "keine angehängte Fehlerzeile je Klick mehr");
});

// RA-01: currentRoute() in settings mit Attrappen ausführen.
function settingsCurrentRoute(hash, { visible, resolve }) {
  const src = read("settings", "public", "app.js");
  const body = src.slice(src.indexOf("function currentRoute() {"), src.indexOf("function renderNav(active)"));
  // eslint-disable-next-line no-new-func
  const make = new Function("visibleSections", "IDX", "location", body + "\nreturn currentRoute;");
  return make(() => visible, { resolve }, { hash })();
}

test("RA-01 settings: unbekannte oder verborgene Adresse → unknown, #main/#/ leer → kein Hinweis", () => {
  const a = { id: "allgemein" }, b = { id: "system" };
  const resolve = (h) => ({ section: h === "#/system" ? b : h === "#/allgemein" ? a : null, rest: [] });
  const opts = { visible: [a], resolve };
  assert.equal(settingsCurrentRoute("#/allgemein", opts).unknown, undefined);
  assert.deepEqual(settingsCurrentRoute("#/gibtsnicht", opts), { section: a, rest: [], unknown: true, hidden: false });
  assert.deepEqual(settingsCurrentRoute("#/system", opts), { section: a, rest: [], unknown: true, hidden: true });
  for (const h of ["", "#", "#/", "#main"]) assert.equal(settingsCurrentRoute(h, opts).unknown, false, h);
  const src = read("settings", "public", "app.js");
  assert.match(src, /window\.stackShell\.unknownRoute\(\{\s*home: activeRoute \? activeRoute\.canonical : "#\/" \+ section\.id,/);
  assert.match(src, /if \(activeRoute\) \{\s*(?:\/\/[^\n]*\s*)*history\.replaceState\(history\.state, "", activeRoute\.canonical\);\s*stampEntry\(\);/,
    "offener Bereich: Adresse zurück und Eintrag nummeriert, ohne Neuzeichnen (Ablauf prüft settings/test/nav-ui.test.js)");
});

test("RA-01 profile: unbekannter Reiter-Hash meldet die Shell, #main und # nicht", () => {
  const src = read("profile", "public", "app.js");
  const fn = src.slice(src.indexOf("function checkProfileHash(ev) {"), src.indexOf('window.addEventListener("hashchange", checkProfileHash);'));
  const calls = [];
  // eslint-disable-next-line no-new-func
  const check = new Function("location", "PROFILE_TABS", "activeTab", "window", fn + "\nreturn checkProfileHash;");
  const run = (hash, ev) => check({ hash }, ["kontakt", "sicherheit"], "sicherheit", { stackShell: { unknownRoute: (o) => calls.push(o) } })(ev);
  for (const h of ["", "#", "#main", "#kontakt", "#sicherheit"]) run(h, null);
  assert.equal(calls.length, 0);
  run("#sicherhiet", { type: "hashchange" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].home, "#sicherheit");
  assert.match(calls[0].message, /Diesen Reiter gibt es nicht\. Du bleibst im offenen Reiter\./);
  run("#alt", null);
  assert.match(calls[1].message, /ersten Reiter/);
  // Kaputte Prozent-Folge (abgeschnittener Link): kein URIError, sondern die Meldung „unbekannt“.
  assert.doesNotThrow(() => run("#%E0", null));
  assert.equal(calls.length, 3);
  assert.equal(calls[2].home, "#sicherheit");
});

test("Zeichenknopf-Stufen in tokens.css: .is-touch gibt 44 × 44 px, .is-outlined einen Rand (share-Dateizeilen)", () => {
  const css = read("shared", "tokens.css");
  assert.match(css, /\.btn-icon\.is-touch\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/);
  assert.match(css, /\.btn-icon\.is-outlined\s*\{[^}]*border-color:\s*var\(--control-border\)/);
});
