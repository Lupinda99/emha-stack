"use strict";
// Gerätetabelle: Spalte „Alter" und Filter „Älter als 5 Jahre" (Paket rl-suche-bericht) — reiner
// Teil von public/device-table-ui.js. Die Zeilen tragen ageYears/older5, die Oberfläche rechnet sie
// mit public/device-age.js aus dem Anschaffungsdatum.
const { test } = require("node:test");
const assert = require("node:assert/strict");
globalThis.stackIcon = require("./test/stack-icon-stub.js"); // der Zeichensatz ist im Browser global
const T = require("./public/device-table-ui.js");

const row = (o) => ({ name: "X", health: { st: "st-ok", sign: "✓", word: "In Ordnung" }, agentId: 1, ...o });

test("Spalte Alter: wählbar, nicht in der Vorgabe, sortierbar, Zahlenspalte", () => {
  const c = T.COLUMNS.find((x) => x.key === "alter");
  assert.ok(c, "Spalte vorhanden");
  assert.equal(c.label, "Alter");
  assert.equal(c.def, false);
  assert.equal(c.sort, true);
  assert.equal(c.num, true);
  assert.ok(T.columnsFor("customer").some((x) => x.key === "alter"));
  assert.ok(T.columnsFor("global").some((x) => x.key === "alter"));
  assert.ok(!T.defaultColumns("customer").includes("alter"));
  assert.deepEqual(T.normalizeColumns({ customer: ["alter", "ip"] }, "customer"), ["ip", "alter"]);
});

test("Sortierung nach Alter: ohne Datum immer hinten, auch absteigend", () => {
  const rows = [row({ key: "a", name: "A", ageYears: 2.5 }), row({ key: "b", name: "B", ageYears: null }), row({ key: "c", name: "C", ageYears: 7.1 }), row({ key: "d", name: "D" })];
  assert.deepEqual(T.sortRows(rows, "alter", "asc").map((r) => r.key), ["a", "c", "b", "d"]);
  assert.deepEqual(T.sortRows(rows, "alter", "desc").map((r) => r.key), ["c", "a", "b", "d"]);
  assert.deepEqual(T.parseSort("-alter"), { key: "alter", dir: "desc" });
  assert.equal(T.sortParam({ key: "alter", dir: "asc" }), "alter");
});

test("CSV: Alter mit Komma und eine Nachkommastelle, leer ohne Datum", () => {
  assert.equal(T.cellText(row({ ageYears: 4.25 }), "alter"), "4,3");
  assert.equal(T.cellText(row({ ageYears: 0 }), "alter"), "0,0");
  assert.equal(T.cellText(row({ ageYears: null }), "alter"), "");
  assert.equal(T.cellText(row({}), "alter"), "");
  const csv = T.toCsv([row({ name: "PC-1", ageYears: 6.04 })], ["alter"]);
  assert.equal(csv, "Name;Alter\r\nPC-1;6,0");
});

test("Filter älter als 5 Jahre: nur Zeilen mit older5, ohne Schalter alle", () => {
  const rows = [row({ key: "a", older5: true }), row({ key: "b", older5: false }), row({ key: "c" }), row({ key: "d", older5: true })];
  assert.deepEqual(T.filterOld(rows, true).map((r) => r.key), ["a", "d"]);
  assert.equal(T.filterOld(rows, false).length, 4);
  assert.equal(T.filterOld(rows, undefined).length, 4);
});

test("Treffer-Hinweis: Text nur für bekannte Gründe", () => {
  assert.equal(T.matchHint("MAC"), "Treffer: MAC");
  assert.equal(T.matchHint("Benutzer"), "Treffer: Benutzer");
  assert.equal(T.matchHint("Tag"), "Treffer: Tag");
  assert.equal(T.matchHint("Seriennummer"), "Treffer: Seriennummer");
  assert.equal(T.matchHint("Hostname"), "Treffer: Hostname");
  assert.equal(T.matchHint(null), "");
  assert.equal(T.matchHint("<script>"), "");
});
