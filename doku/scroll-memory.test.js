"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { viewKey, scrollPlan } = require("./public/scroll-memory");

test("viewKey: Kunde + Reiter, sonst zwei Segmente", () => {
  assert.equal(viewKey("#/kunden/1/geraete/5"), viewKey("#/kunden/1/geraete/7?filter=agent"));
  assert.notEqual(viewKey("#/kunden/1/geraete/5"), viewKey("#/kunden/2/geraete/5"));
  assert.notEqual(viewKey("#/kunden/1"), viewKey("#/kunden/1/geraete"));
  assert.equal(viewKey("#/kunden/1/it-doku?tab=netzwerk"), viewKey("#/kunden/1/it-doku?tab=zugaenge"));
  assert.equal(viewKey("#/rmm/gruppen/3"), viewKey("#/rmm/gruppen"));
  assert.notEqual(viewKey("#/rmm/gruppen"), viewKey("#/rmm/jobs"));
});

test("scrollPlan: Zurück stellt her, dieselbe Ansicht hält, sonst oben", () => {
  assert.deepEqual(scrollPlan({ prevHash: "#/kunden/1", nextHash: "#/kunden/1/geraete/5", savedY: 840, currentY: 0 }), { mode: "restore", y: 840 });
  assert.deepEqual(scrollPlan({ prevHash: "#/kunden/1/geraete/5", nextHash: "#/kunden/1/geraete/7", savedY: null, currentY: 612 }), { mode: "keep", y: 612 });
  assert.deepEqual(scrollPlan({ prevHash: "#/kunden/1/geraete/5", nextHash: "#/kunden/1/it-doku", savedY: null, currentY: 612 }), { mode: "top", y: 0 });
  assert.deepEqual(scrollPlan({ prevHash: null, nextHash: "#/kunden/1", savedY: undefined, currentY: 0 }), { mode: "top", y: 0 });
  assert.equal(scrollPlan({ prevHash: "#/a", nextHash: "#/b", savedY: -3, currentY: 0 }).mode, "top");
});
