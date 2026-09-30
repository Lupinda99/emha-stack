// Durchklick-Rest 2026-09-30 (w0d): Kundenakte ohne Querscroll, Anlegen-Adresse #/kunden/neu, Portal-Aufrufe nur mit Recht.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

test("#/kunden/neu öffnet den Anlegedialog (Ziel von doku „Kunde anbinden“)", () => {
  const js = read("app.js");
  assert.match(js, /hashId === "neu"/);
  assert.match(js, /openCustomerDialog\(null\)/);
  assert.match(js, /can\("customers\.anlegen"\)/);
});

test("Kundenakte: einspaltiges Raster mit minmax(0,1fr), Kartentabelle ohne Mindestbreite", () => {
  const css = read("styles.css");
  assert.match(css, /@media \(max-width: 860px\) \{ \.detail-layout \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
  assert.match(css, /\.data-table\.is-cards \{ min-width: 0; \}/);
});

test("Portal-Aktivität wird nur mit dem Recht customers.portal abgerufen (kein 403 in der Konsole)", () => {
  const js = read("app.js");
  const calls = js.match(/\/activity`\)/g) || [];
  assert.equal(calls.length, 1, "genau ein Aufruf von /activity");
  const idx = js.indexOf("/activity`)");
  const guard = js.lastIndexOf('if (can("customers.portal"))', idx);
  assert.ok(guard !== -1 && idx - guard < 400, "der Aufruf steht direkt hinter der Rechteprüfung");
  assert.match(js, /can\("customers\.portal"\) && k\.portalAccess[\s\S]{0,900}activity\.csv/);
});

test("Kundenkontext-Menü führt zu den Doku-Kontextrouten des Kunden", () => {
  const api = fs.readFileSync(path.join(__dirname, "..", "console-api.js"), "utf8");
  assert.match(api, /"Dokumentation", `\$\{moduleUrl\("doku", env\)\}\/\?customer=\$\{id\}#\/kunde`/);
  assert.match(api, /"Zugangsdaten", `\$\{moduleUrl\("doku", env\)\}\/\?customer=\$\{id\}#\/zugangsdaten`/);
});
