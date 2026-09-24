"use strict";
// Inaktive und zusammengeführte Kunden in Listen (2026-09-24).
const test = require("node:test");
const assert = require("node:assert/strict");
const { directoryOf } = require("../../lib/customers");
const { hiddenIds, presentRow } = require("../../lib/customer-trash");

const rows = [
  { id: "a", name: "Alt GmbH", status: "inaktiv", mergedInto: "b", deletedAt: "2026-09-20" },
  { id: "b", name: "Neu GmbH", status: "aktiv" },
  { id: "c", name: "Ruhend AG", status: "inaktiv" },
];

test("hiddenIds: inaktive kommen zum Papierkorb dazu, außer ausdrücklich eingeblendet", () => {
  const dir = directoryOf(rows);
  const trashed = new Set(["x"]);
  assert.deepEqual([...hiddenIds(trashed, dir, false)].sort(), ["c", "x"]);
  assert.equal(hiddenIds(trashed, dir, true), trashed);
});

test("presentRow: aktueller Name und Endkunde, Kennzeichen inaktiv", () => {
  const dir = directoryOf(rows);
  const merged = presentRow({ id: 1, customer_central_id: "a", ["customer_name"]: "Alt GmbH" }, dir);
  assert.equal(merged["customer_name"], "Neu GmbH");
  assert.equal(merged.customer_central_id, "b");
  assert.equal(merged.customer_inactive, false);
  assert.equal(presentRow({ id: 2, customer_central_id: "c", ["customer_name"]: "x" }, dir).customer_inactive, true);
  const free = { id: 3, ["customer_name"]: "Freitext" };
  assert.equal(presentRow(free, dir), free);
});
