// purgedIdsOf (customers-sync.js): welche Kundenkennungen eine App ohne lokale Kundentabelle
// endgültig löschen muss (Audit E6, 2026-12-02). Reine Funktion, nur Node-Bordmittel.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { purgedIdsOf } = require(path.join(__dirname, "..", "customers-sync.js"));

test("purgedIdsOf: nur Kunden mit purgedAt, Papierkorb allein reicht nicht", () => {
  const rows = [
    { id: "a", name: "A", deletedAt: 1, purgedAt: 2 },
    { id: "b", name: "B", deletedAt: 1 },
    { id: "c", name: "C" },
  ];
  assert.deepEqual([...purgedIdsOf(rows)], ["a"]);
});

test("purgedIdsOf: zusammengeführte Quellen gehen mit dem endgültig gelöschten Ziel", () => {
  const rows = [
    { id: "src1", mergedInto: "mid", deletedAt: 1, purgedAt: 5 },
    { id: "mid", mergedInto: "end", deletedAt: 1, purgedAt: 5 },
    { id: "end", deletedAt: 1, purgedAt: 5 },
    // Quelle ohne eigenes purgedAt (Altbestand) hängt trotzdem am gelöschten Ziel
    { id: "src2", mergedInto: "end", deletedAt: 1 },
  ];
  assert.deepEqual([...purgedIdsOf(rows)].sort(), ["end", "mid", "src1", "src2"]);
});

test("purgedIdsOf: lebt das Ziel, bleibt die Quelle (auch mit eigenem purgedAt) unangetastet", () => {
  const rows = [
    { id: "src", mergedInto: "alive", deletedAt: 1, purgedAt: 3 },
    { id: "alive", name: "Lebt" },
  ];
  assert.equal(purgedIdsOf(rows).size, 0);
});

test("purgedIdsOf: Kette ins Leere oder im Kreis gilt nicht als gelöscht", () => {
  const rows = [
    { id: "dangling", mergedInto: "fehlt", purgedAt: 1 },
    { id: "x", mergedInto: "y", purgedAt: 1 },
    { id: "y", mergedInto: "x", purgedAt: 1 },
  ];
  assert.equal(purgedIdsOf(rows).size, 0);
});

test("purgedIdsOf: kaputte Eingaben ergeben eine leere Menge", () => {
  assert.equal(purgedIdsOf(null).size, 0);
  assert.equal(purgedIdsOf(undefined).size, 0);
  assert.equal(purgedIdsOf([null, {}, { id: "" }]).size, 0);
});

test("purgedIdsOf: Kennungen als Zeichenkette (Zahl-Kennung wird String)", () => {
  assert.deepEqual([...purgedIdsOf([{ id: 7, purgedAt: 1 }])], ["7"]);
});
