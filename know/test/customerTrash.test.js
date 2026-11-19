require("@emha/stack-core/service-auth-testkit").install("know"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { TRASH_MESSAGE, trashFilterClause, isTrashedRow, withoutTrashed } = require("../lib/customerTrash");
const { createCustomersProxy } = require("../lib/customersProxy");

// Papierkorb des Kundenstamms in know (Variante B): reine Logik ohne Postgres/Netz.

test("ohne Kunden im Papierkorb filtert die Klausel nichts (TRUE, keine Parameter)", () => {
  assert.deepEqual(trashFilterClause(new Set(), 3), { sql: "TRUE", params: [] });
  assert.deepEqual(trashFilterClause(null, 3), { sql: "TRUE", params: [] });
});

test("Klausel lässt Einträge ohne central_id durch und schließt Papierkorb-Kunden aus", () => {
  const c = trashFilterClause(new Set(["c1", "c2"]), 4);
  assert.equal(c.sql, "(customer_central_id IS NULL OR NOT (customer_central_id = ANY($4::text[])))");
  assert.deepEqual(c.params, [["c1", "c2"]]);
  const aliased = trashFilterClause(new Set(["c1"]), 1, "e.customer_central_id");
  assert.match(aliased.sql, /^\(e\.customer_central_id IS NULL OR NOT \(e\.customer_central_id = ANY\(\$1::text\[\]\)\)\)$/);
});

test("isTrashedRow/withoutTrashed: nur verknüpfte Einträge gelöschter Kunden fallen weg", () => {
  const trashed = new Set(["c1"]);
  const rows = [
    { id: 1, customer_central_id: "c1" },
    { id: 2, customer_central_id: "c2" },
    { id: 3, customer_central_id: null, customer: "Freitext GmbH" },
  ];
  assert.equal(isTrashedRow(rows[0], trashed), true);
  assert.equal(isTrashedRow(rows[2], trashed), false);
  assert.deepEqual(withoutTrashed(rows, trashed).map((r) => r.id), [2, 3]);
  assert.equal(withoutTrashed(rows, new Set()), rows);
  assert.equal(TRASH_MESSAGE, "Kunde im Papierkorb");
});

function fakeFetch(customers, { ok = true } = {}) {
  let calls = 0;
  const impl = async () => {
    calls++;
    if (ok === "throw") throw new Error("ECONNREFUSED");
    return { ok, status: ok ? 200 : 503, json: async () => ({ version: 1, customers, contacts: [] }) };
  };
  impl.calls = () => calls;
  return impl;
}

test("trashedIds(): gelöschte (auch endgültig gelöschte) Kunden, nicht zusammengeführte", async () => {
  const fetchImpl = fakeFetch([
    { id: "c1", name: "Aktiv" },
    { id: "c2", name: "Papierkorb", deletedAt: 1 },
    { id: "c3", name: "Purged", deletedAt: 1, purgedAt: 2 },
    { id: "c4", name: "Verschmolzen", mergedInto: "c1" },
  ]);
  const proxy = createCustomersProxy({ secret: "s", fetchImpl });
  assert.deepEqual([...(await proxy.trashedIds(1000))].sort(), ["c2", "c3"]);
  // list() und trashedIds() teilen denselben Abruf/Cache.
  const list = await proxy.list(1001);
  assert.deepEqual(list.customers.map((c) => c.id), ["c1"]);
  assert.equal(fetchImpl.calls(), 1);
});

test("trashedIds(): Kundenstamm nicht erreichbar oder kein Secret -> leere Menge (nichts ausblenden)", async () => {
  const down = createCustomersProxy({ secret: "s", fetchImpl: fakeFetch([], { ok: "throw" }) });
  assert.equal((await down.trashedIds()).size, 0);
  const http503 = createCustomersProxy({ secret: "s", fetchImpl: fakeFetch([], { ok: false }) });
  assert.equal((await http503.trashedIds()).size, 0);
  const noSecret = createCustomersProxy({ fetchImpl: fakeFetch([{ id: "x", name: "x", deletedAt: 1 }]) });
  await require("@emha/stack-core/service-auth-testkit").without("know", async () => assert.equal((await noSecret.trashedIds()).size, 0));
});

test("trashedIds(): nach Ablauf des Caches neu abgefragt (Wiederherstellen wird sichtbar)", async () => {
  let rows = [{ id: "c2", name: "P", deletedAt: 1 }];
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ customers: rows }) };
  };
  const proxy = createCustomersProxy({ secret: "s", fetchImpl, cacheMs: 60000 });
  assert.equal((await proxy.trashedIds(0)).has("c2"), true);
  rows = [{ id: "c2", name: "P" }];
  assert.equal((await proxy.trashedIds(30000)).has("c2"), true); // noch Cache
  // Abgelaufen: sofort der alte Stand, die Erneuerung läuft im Hintergrund.
  assert.equal((await proxy.trashedIds(61000)).has("c2"), true);
  await new Promise((r) => setImmediate(r));
  assert.equal((await proxy.trashedIds(61001)).has("c2"), false);
  assert.equal(calls, 2);
});

test("trashedIds(): ein Fehlschlag wird gemerkt, kein erneuter Abruf innerhalb von cacheMs", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error("ECONNREFUSED");
  };
  const proxy = createCustomersProxy({ secret: "s", fetchImpl, cacheMs: 60000 });
  assert.equal((await proxy.trashedIds(0)).size, 0);
  assert.equal((await proxy.trashedIds(30000)).size, 0);
  assert.equal(calls, 1);
  await proxy.trashedIds(61000);
  assert.equal(calls, 2);
});

test("Zusammengeführte Kunden sind kein Papierkorb; Ziel im Papierkorb nimmt die Quelle mit", async () => {
  const { trashedIdsOf } = require("../lib/customersProxy");
  const ids = trashedIdsOf([
    { id: "A", deletedAt: 5, mergedInto: "B" }, // Quelle einer Zusammenführung -> Daten gehören B
    { id: "B" },
    { id: "C", deletedAt: 5, mergedInto: "D" },
    { id: "D", deletedAt: 9 }, // Ziel liegt im Papierkorb -> C auch
    { id: "E", deletedAt: 5 },
    { id: "F", deletedAt: 5, mergedInto: "unbekannt" },
  ]);
  assert.deepEqual([...ids].sort(), ["C", "D", "E"]);
});

test("trashedIds(): Fehlschlag behält den letzten bekannten Stand", async () => {
  let fail = false;
  const fetchImpl = async () => {
    if (fail) throw new Error("down");
    return { ok: true, status: 200, json: async () => ({ customers: [{ id: "c1", name: "X", deletedAt: 1 }] }) };
  };
  const proxy = createCustomersProxy({ secret: "s", fetchImpl, cacheMs: 60000 });
  assert.equal((await proxy.trashedIds(0)).has("c1"), true);
  fail = true;
  assert.equal((await proxy.trashedIds(61000)).has("c1"), true);
  await new Promise((r) => setImmediate(r));
  assert.equal((await proxy.trashedIds(62000)).has("c1"), true, "nach dem Fehlschlag weiter der bekannte Stand");
});

test("gleichzeitige Aufrufe teilen einen Abruf", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const fetchImpl = async () => {
    calls++;
    await gate;
    return { ok: true, status: 200, json: async () => ({ customers: [{ id: "c1", name: "X" }] }) };
  };
  const proxy = createCustomersProxy({ secret: "s", fetchImpl });
  const all = Promise.all([proxy.trashedIds(0), proxy.list(0), proxy.trashedIds(0)]);
  release();
  await all;
  assert.equal(calls, 1);
});
