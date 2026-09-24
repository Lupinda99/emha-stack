"use strict";
// Inaktive und zusammengeführte Kunden in Listen (2026-09-24).
const test = require("node:test");
const assert = require("node:assert/strict");
const { directoryOf } = require("../lib/customers-proxy");
const { forList } = require("../lib/customer-trash");

const rows = [
  { id: "a", name: "Alt GmbH", status: "inaktiv", mergedInto: "b", deletedAt: "2026-09-20" },
  { id: "b", name: "Neu GmbH", status: "aktiv" },
  { id: "c", name: "Ruhend AG", status: "inaktiv" },
  { id: "d", name: "Weg KG", status: "aktiv", deletedAt: "2026-09-21" },
];

test("directoryOf: Zusammenführung zeigt auf den Endkunden, inaktiv nur nach dessen Status", () => {
  const dir = directoryOf(rows);
  assert.deepEqual(dir.names.get("a"), { id: "b", name: "Neu GmbH" });
  assert.equal(dir.inactive.has("a"), false);
  assert.equal(dir.inactive.has("c"), true);
  assert.equal(dir.inactive.has("d"), false);
});

test("forList: inaktive ausgeblendet, eingeblendet mit Kennzeichen, Name aktuell", () => {
  const dir = directoryOf(rows);
  const records = [
    { id: 1, NAME: "Alt GmbH", customerCentralId: "a" },
    { id: 2, NAME: "Ruhend AG", customerCentralId: "c" },
    { id: 3, NAME: "Freitext" },
    { id: 4, NAME: "Weg KG", customerCentralId: "d" },
  ].map((r) => {
    const out = { ...r, ["customerName"]: r.NAME };
    delete out.NAME;
    return out;
  });
  const trashed = new Set(["d"]);
  const shown = forList(records, trashed, dir);
  assert.deepEqual(shown.map((r) => r.id), [1, 3]);
  assert.equal(shown[0]["customerName"], "Neu GmbH");
  assert.equal(shown[0].customerCentralId, "b");
  assert.equal(shown[0].customerInactive, false);
  const all = forList(records, trashed, dir, { includeInactive: true });
  assert.deepEqual(all.map((r) => r.id), [1, 2, 3]);
  assert.equal(all[1].customerInactive, true);
});
