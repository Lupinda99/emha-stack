"use strict";
require("@emha/stack-core/service-auth-testkit").install("lookup"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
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

test("trashedIds(): Kundenstamm weg oder ohne Secret -> nichts ausblenden", () => require("@emha/stack-core/service-auth-testkit").without("lookup", async () => {
  const down = createCustomersProxy({ app: "lookup", secret: "s", fetchImpl: async () => { throw new Error("x"); }, log: quiet });
  assert.equal((await down.trashedIds()).size, 0);
  const none = createCustomersProxy({ app: "lookup", secret: "", fetchImpl: async () => { throw new Error("nie"); }, log: quiet });
  assert.equal((await none.trashedIds()).size, 0);
}));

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

test("Zusammengeführte Kunden sind kein Papierkorb; Ziel im Papierkorb nimmt die Quelle mit", () => {
  const { trashedIdsOf } = require("../lib/customers-proxy");
  const ids = trashedIdsOf([
    { id: "A", deletedAt: 5, mergedInto: "B" },
    { id: "B" },
    { id: "C", deletedAt: 5, mergedInto: "D" },
    { id: "D", deletedAt: 9 },
    { id: "E", deletedAt: 5 },
  ]);
  assert.deepEqual([...ids].sort(), ["C", "D", "E"]);
});

test("trashedIds(): Fehlschlag behält den letzten bekannten Stand, abgelaufen = alter Stand sofort", async () => {
  let t = 0;
  let fail = false;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (fail) throw new Error("down");
    return { ok: true, json: async () => ({ customers: [{ id: "c1", name: "X", deletedAt: 1 }] }) };
  };
  const proxy = createCustomersProxy({ app: "t", secret: "s", fetchImpl, now: () => t, log: quiet });
  assert.equal((await proxy.trashedIds()).has("c1"), true);
  fail = true;
  t = 61000;
  assert.equal((await proxy.trashedIds()).has("c1"), true);
  await new Promise((r) => setImmediate(r));
  assert.equal((await proxy.trashedIds()).has("c1"), true);
  assert.equal(calls, 2, "nach dem Fehlschlag kein weiterer Abruf innerhalb cacheMs");
});
