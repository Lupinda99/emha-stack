"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cancelQueuedInstalls, brakeScope } = require("./patch-brake");

function fakeDb(queued) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/UPDATE rmm_commands/.test(sql)) return { rows: queued };
      if (/UPDATE rmm_device_patches/.test(sql)) return { rows: [] };
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: 2 }] };
      throw new Error("unerwartet: " + sql);
    },
  };
}

test("Notbremse: ein Weg für alle Ebenen, Bereich als Parameter", async () => {
  for (const [scope, id, expected] of [
    ["global", null, [null, null, null, null]],
    ["customer", 7, [7, null, null, null]],
    ["location", 3, [null, null, 3, null]],
    ["device", 12, [null, null, null, 12]],
  ]) {
    const db = fakeDb([{ id: "c1", agent_id: 5, params: { updateIds: ["ABC"] } }]);
    const out = await cancelQueuedInstalls(db, brakeScope(scope, id));
    assert.deepEqual(out, { cancelled: 1, running: 2 }, scope);
    assert.deepEqual(db.calls[0].params, expected, scope);
    assert.deepEqual(db.calls[2].params, expected, `${scope} (laufende)`);
    // das Update steht danach wieder aus
    assert.deepEqual(db.calls[1].params, [5, ["abc"]]);
  }
});
test("Notbremse: Platzhalter passen zu den Parametern", async () => {
  const db = fakeDb([]);
  await cancelQueuedInstalls(db, { customerId: 1 });
  for (const c of db.calls) {
    const max = Math.max(...[...c.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(max, c.params.length);
  }
});
