"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { TRASH_MESSAGE, isTrashed, withoutTrashed } = require("../lib/customer-trash");
const { createCustomersProxy } = require("../lib/customers-proxy");
const { runRefreshPass } = require("../lib/watchlist-merge");

// Papierkorb des Kundenstamms in lookup (Variante B): Watchlist-Einträge mit customerCentralId.

const quiet = { warn() {} };

test("withoutTrashed: nur Einträge verknüpfter Papierkorb-Kunden fallen weg", () => {
  const trashed = new Set(["c1"]);
  const list = [
    { id: "a", customerCentralId: "c1" },
    { id: "b", customerCentralId: "c2" },
    { id: "c", customer: "Freitext", customerCentralId: null },
  ];
  assert.deepEqual(withoutTrashed(list, trashed).map((e) => e.id), ["b", "c"]);
  assert.equal(withoutTrashed(list, new Set()), list);
  assert.equal(isTrashed(list[0], trashed), true);
  assert.equal(isTrashed(list[2], trashed), false);
  assert.equal(TRASH_MESSAGE, "Kunde im Papierkorb");
});

test("trashedIds(): gelöschte Kunden, geteilter Cache mit list()", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({
        customers: [
          { id: "c1", name: "A" },
          { id: "c2", name: "B", deletedAt: 1 },
          { id: "c3", name: "C", mergedInto: "c1" },
        ],
      }),
    };
  };
  const proxy = createCustomersProxy({ app: "lookup", secret: "s", fetchImpl, log: quiet });
  assert.deepEqual([...(await proxy.trashedIds())], ["c2"]);
  assert.deepEqual((await proxy.list()).customers.map((c) => c.id), ["c1"]);
  assert.equal(calls, 1);
});

test("trashedIds(): Kundenstamm weg oder ohne Secret -> nichts ausblenden", async () => {
  const down = createCustomersProxy({ app: "lookup", secret: "s", fetchImpl: async () => { throw new Error("x"); }, log: quiet });
  assert.equal((await down.trashedIds()).size, 0);
  const none = createCustomersProxy({ app: "lookup", secret: "", fetchImpl: async () => { throw new Error("nie"); }, log: quiet });
  assert.equal((await none.trashedIds()).size, 0);
});

test("runRefreshPass mit skip: übersprungene Einträge bleiben unverändert in der Liste", async () => {
  let list = [{ id: "a", customerCentralId: "c1", n: 0 }, { id: "b", n: 0 }];
  const trashed = new Set(["c1"]);
  const result = await runRefreshPass({
    readList: () => list.map((e) => ({ ...e })),
    saveList: (next) => { list = next; },
    refreshEntry: async (e) => ({ ...e, n: e.n + 1 }),
    fields: ["n"],
    skip: (e) => isTrashed(e, trashed),
  });
  assert.equal(result.merged, 1);
  assert.deepEqual(list.map((e) => [e.id, e.n]), [["a", 0], ["b", 1]]);
});
