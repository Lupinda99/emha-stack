"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseBulkLocationTarget } = require("./bulk-location");

test("Standort zuweisen: leere/fehlende Auswahl wird abgelehnt, Entfernen nur ausdrücklich", () => {
  assert.ok(parseBulkLocationTarget({}).error);
  assert.ok(parseBulkLocationTarget({ location_id: "" }).error);
  assert.ok(parseBulkLocationTarget({ location_id: null }).error);
  assert.ok(parseBulkLocationTarget({ location_id: "abc" }).error);
  assert.deepEqual(parseBulkLocationTarget({ location_id: "7" }), { locationValue: "7" });
  assert.deepEqual(parseBulkLocationTarget({ location_id: 7 }), { locationValue: "7" });
  assert.deepEqual(parseBulkLocationTarget({ clear: true }), { clear: true });
  assert.deepEqual(parseBulkLocationTarget({ clear: true, location_id: "" }), { clear: true });
});
