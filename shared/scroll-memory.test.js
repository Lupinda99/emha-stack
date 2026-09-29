// Regeln der Scrollposition (shared/scroll-memory.js) — übernommen aus doku/scroll-memory.test.js,
// seit 2026-09-29 für alle Apps.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { viewKey, scrollPlan, isRoute } = require("./scroll-memory.js");

test("viewKey: Kunde + Reiter, sonst zwei Segmente, Hash-Abfrage zählt nicht", () => {
  assert.equal(viewKey("#/kunden/1/geraete/5"), viewKey("#/kunden/1/geraete/7?filter=agent"));
  assert.notEqual(viewKey("#/kunden/1/geraete/5"), viewKey("#/kunden/2/geraete/5"));
  assert.notEqual(viewKey("#/kunden/1"), viewKey("#/kunden/1/geraete"));
  assert.equal(viewKey("#/kunden/1/it-doku?tab=netzwerk"), viewKey("#/kunden/1/it-doku?tab=zugaenge"));
  assert.equal(viewKey("#/rmm/gruppen/3"), viewKey("#/rmm/gruppen"));
  assert.notEqual(viewKey("#/rmm/gruppen"), viewKey("#/rmm/jobs"));
  assert.equal(viewKey("#/runs?status=offen"), viewKey("#/runs?status=erledigt"));
  assert.notEqual(viewKey("#/runs"), viewKey("#/runs/5"));
});

test("scrollPlan: Zurück stellt her, dieselbe Ansicht hält, sonst oben", () => {
  assert.deepEqual(scrollPlan({ prevHash: "#/kunden/1", nextHash: "#/kunden/1/geraete/5", savedY: 840, currentY: 0 }), { mode: "restore", y: 840 });
  assert.deepEqual(scrollPlan({ prevHash: "#/kunden/1/geraete/5", nextHash: "#/kunden/1/geraete/7", savedY: null, currentY: 612 }), { mode: "keep", y: 612 });
  assert.deepEqual(scrollPlan({ prevHash: "#/kunden/1/geraete/5", nextHash: "#/kunden/1/it-doku", savedY: null, currentY: 612 }), { mode: "top", y: 0 });
  assert.deepEqual(scrollPlan({ prevHash: null, nextHash: "#/kunden/1", savedY: undefined, currentY: 0 }), { mode: "top", y: 0 });
  assert.equal(scrollPlan({ prevHash: "#/a", nextHash: "#/b", savedY: -3, currentY: 0 }).mode, "top");
});

test("isRoute: Anker und Dialog-Hashes steuern die Position nicht", () => {
  for (const h of ["", "#", "#/kunden/1", "#/rmm/gruppen/3", "#kunden/1"]) assert.equal(isRoute(h), true, h);
  for (const h of ["#probleme=alle", "#bereich=doku", "#abschnitt-2"]) assert.equal(isRoute(h), false, h);
});
