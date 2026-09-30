// Durchklick-Rest 2026-09-30 (w0d): Kachel „Offene Alarme“, Excel-Import als Drop-Zone, keine Konsolen-Exception bei 404.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const deep = require("../public/deep-link.js");

test("Kachel „Offene Alarme“ zeigt auf die Route /alarme, und die gibt es als Kunde › RMM › Alarme", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "central-customers.js"), "utf8");
  assert.match(src, /label: "Offene Alarme",\s+value: alerts,\s+url: deep\("\/alarme"\)/);
  assert.equal(deep.CUSTOMER_CONTEXT_ROUTES["/alarme"]("7"), "/kunden/7/alarme");
  assert.match(app, /parts\[0\] === "kunden" && parts\.length === 3 && parts\[2\] === "alarme"/);
});

test("Kundenkontext-Ziele „Dokumentation“/„Zugangsdaten“ sind echte Kontextrouten", () => {
  assert.equal(deep.CUSTOMER_CONTEXT_ROUTES["/kunde"]("7"), "/kunden/7");
  assert.equal(deep.CUSTOMER_CONTEXT_ROUTES["/zugangsdaten"]("7"), "/kunden/7/it-doku?tab=access-credentials");
});

test("Excel-Import (Einzel und Mappe) nutzt die zentrale Drop-Zone statt eines rohen Dateifelds", () => {
  assert.doesNotMatch(app, /<input type="file" id="excel-import-file" accept="\.xlsx">/);
  assert.doesNotMatch(app, /<input type="file" id="wb-import-file" accept="\.xlsx">/);
  assert.match(app, /xlsxDropZoneHtml\("excel-import-file"\)/);
  assert.match(app, /xlsxDropZoneHtml\("wb-import-file"\)/);
  assert.match(app, /class="drop-zone drop-zone-sm"/);
  assert.equal((app.match(/wireXlsxDropZone\(container\)/g) || []).length, 2);
});

test("404/403 einer Route werden angezeigt, ohne console.error", () => {
  const i = app.indexOf("const notice = accessOrMissingHtml(err) || (await noAppAccessHtml(err));");
  const j = app.indexOf('console.error("View konnte nicht geladen werden"');
  assert.ok(i !== -1 && j > i, "console.error steht erst nach dem 404/403-Zweig");
});
