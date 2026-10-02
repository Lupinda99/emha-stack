"use strict";
// Skripte nach Kategorie filtern und gruppieren (Paket rl-suche-bericht): reiner Teil von
// public/script-category.js für die Skriptbibliothek (#/rmm/skripte) und den Dialog „Skript ausführen".
const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("./public/script-category.js");

const list = [
  { id: 1, name: "Temp leeren", category: "Wartung", version: 2, language: "powershell", version_id: 11 },
  { id: 2, name: "Drucker neu starten", category: "Drucker", version: 1, language: "cmd", version_id: 12 },
  { id: 3, name: "Cache zurücksetzen", category: "Wartung", version: 1, language: "powershell", version_id: 13 },
  { id: 4, name: "Ohne Einordnung", category: "", version: 1, language: "powershell", version_id: 14 },
  { id: 5, name: "Noch ohne", version: 1, language: "powershell", version_id: 15 },
];
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

test("categoryOf: getrimmt, leer wird „Ohne Kategorie“", () => {
  assert.equal(C.categoryOf({ category: "  Wartung " }), "Wartung");
  assert.equal(C.categoryOf({ category: "" }), "Ohne Kategorie");
  assert.equal(C.categoryOf({}), "Ohne Kategorie");
  assert.equal(C.categoryOf(null), "Ohne Kategorie");
});

test("categories: eindeutig, alphabetisch, „Ohne Kategorie“ zuletzt", () => {
  assert.deepEqual(C.categories(list), ["Drucker", "Wartung", "Ohne Kategorie"]);
  assert.deepEqual(C.categories([]), []);
});

test("groupByCategory: Gruppen in der Reihenfolge von categories, Skripte nach Name", () => {
  const g = C.groupByCategory(list);
  assert.deepEqual(g.map(([c]) => c), ["Drucker", "Wartung", "Ohne Kategorie"]);
  assert.deepEqual(g[1][1].map((s) => s.name), ["Cache zurücksetzen", "Temp leeren"]);
  assert.deepEqual(g[2][1].map((s) => s.id), [5, 4], "„Noch ohne“ vor „Ohne Einordnung“");
});

test("filterByCategory: eine Kategorie oder alle", () => {
  assert.deepEqual(C.filterByCategory(list, "Wartung").map((s) => s.id), [1, 3]);
  assert.deepEqual(C.filterByCategory(list, "Ohne Kategorie").map((s) => s.id), [4, 5]);
  assert.equal(C.filterByCategory(list, "").length, 5);
  assert.equal(C.filterByCategory(list, "Gibt es nicht").length, 0);
});

test("categorySelectHtml: nur ab zwei Kategorien, „alle Kategorien“ vorn, Auswahl markiert", () => {
  assert.equal(C.categorySelectHtml([{ category: "A" }], "", esc), "", "eine Kategorie braucht keinen Filter");
  const html = C.categorySelectHtml(list, "Wartung", esc);
  assert.match(html, /<option value="">alle Kategorien<\/option>/);
  assert.match(html, /<option value="Wartung" selected>Wartung<\/option>/);
  assert.match(html, /<option value="Ohne Kategorie">Ohne Kategorie<\/option>/);
});

test("scriptOptionsHtml: gruppiert ohne Filter, flach mit Filter, Auswahl bleibt, Namen maskiert", () => {
  const label = (s) => `${s.name} (v${s.version})`;
  const all = C.scriptOptionsHtml(list, { selectedId: 3, category: "", label, esc });
  assert.match(all, /^<option value="">– wählen –<\/option><optgroup label="Drucker">/);
  assert.match(all, /<optgroup label="Wartung">/);
  assert.match(all, /<option value="3" selected>Cache zurücksetzen \(v1\)<\/option>/);
  const one = C.scriptOptionsHtml(list, { selectedId: 3, category: "Wartung", label, esc });
  assert.ok(!/optgroup/.test(one), "mit Filter flach");
  assert.ok(!/Drucker neu/.test(one));
  const evil = C.scriptOptionsHtml([{ id: 9, name: "<b>x</b>", category: "<i>", version: 1 }, { id: 8, name: "y", category: "Z", version: 1 }], { label: (s) => s.name, esc });
  assert.ok(!evil.includes("<b>") && !evil.includes("<i>"));
  // Eine einzige Kategorie: keine Gruppenköpfe nötig.
  assert.ok(!/optgroup/.test(C.scriptOptionsHtml([list[0], list[2]], { label, esc })));
});

test("selectedStays: die Auswahl bleibt nur, wenn das Skript in der gewählten Kategorie liegt", () => {
  assert.equal(C.selectedStays(list, 3, "Wartung"), true);
  assert.equal(C.selectedStays(list, 3, "Drucker"), false);
  assert.equal(C.selectedStays(list, 3, ""), true);
  assert.equal(C.selectedStays(list, null, "Wartung"), false);
});
