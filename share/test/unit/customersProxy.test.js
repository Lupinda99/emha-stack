require("@emha/stack-core/service-auth-testkit").install("share"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { createCustomersProxy } = require("../../lib/customersProxy");

// Kein echtes fetch/Netz hier -- fetchImpl wird injiziert (siehe createCustomersProxy), damit die
// Cache-/Fallback-Logik ohne laufenden Kundenstamm-Dienst testbar ist. Dieselben Tests wie
// know/test/customersProxy.test.js -- die Bibliothek ist unverändert übernommen (Ausbau-Runde
// 2026-09-24 "Rückverweise", Auftrag Punkt 3).

function fakeFetch(customers, { ok = true, status = 200 } = {}) {
  let calls = 0;
  const impl = async () => {
    calls++;
    return {
      ok,
      status,
      json: async () => ({ version: 1, customers, contacts: [] }),
    };
  };
  impl.calls = () => calls;
  return impl;
}

test("ohne CUSTOMERS_INTERNAL_SECRET liefert list() eine leere Liste und available:false, ohne fetch aufzurufen", () => require("@emha/stack-core/service-auth-testkit").without("share", async () => {
  const fetchImpl = fakeFetch([{ id: "c1", name: "ACME" }]);
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", secret: "", fetchImpl });
  const result = await proxy.list();
  assert.deepEqual(result, { customers: [], available: false });
  assert.equal(fetchImpl.calls(), 0);
}));

test("list() ruft den Kundenstamm auf, filtert gelöschte/zusammengeführte Kunden heraus und sortiert nach Namen", async () => {
  const fetchImpl = fakeFetch([
    { id: "c2", number: "K-1002", name: "Zahnarztpraxis" },
    { id: "c1", number: "K-1001", name: "ACME GmbH" },
    { id: "c3", number: "K-1003", name: "Gelöscht", deletedAt: 12345 },
    { id: "c4", number: "K-1004", name: "Verschmolzen", mergedInto: "c1" },
  ]);
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", secret: "geheim", fetchImpl });
  const result = await proxy.list();
  assert.equal(result.available, true);
  assert.deepEqual(result.customers, [
    { id: "c1", number: "K-1001", name: "ACME GmbH", active: true },
    { id: "c2", number: "K-1002", name: "Zahnarztpraxis", active: true },
  ]);
  assert.equal(fetchImpl.calls(), 1);
});

test("innerhalb von 60s liefert list() den Cache, ohne erneut zu fetchen", async () => {
  const fetchImpl = fakeFetch([{ id: "c1", number: "K-1001", name: "ACME GmbH" }]);
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", secret: "geheim", fetchImpl, cacheMs: 60000 });
  const t0 = 1_700_000_000_000;
  const first = await proxy.list(t0);
  const second = await proxy.list(t0 + 59_000);
  assert.deepEqual(first, second);
  assert.equal(fetchImpl.calls(), 1, "der zweite Aufruf innerhalb der 60s hätte nicht erneut fetchen dürfen");
});

test("nach Ablauf der 60s wird erneut gefetcht", async () => {
  const fetchImpl = fakeFetch([{ id: "c1", number: "K-1001", name: "ACME GmbH" }]);
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", secret: "geheim", fetchImpl, cacheMs: 60000 });
  const t0 = 1_700_000_000_000;
  await proxy.list(t0);
  await proxy.list(t0 + 60_001);
  assert.equal(fetchImpl.calls(), 2);
});

test("ein Fehler beim Fetch (z.B. 500) wird zu available:false und leerer Liste, statt zu werfen", async () => {
  const fetchImpl = fakeFetch([], { ok: false, status: 500 });
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", secret: "geheim", fetchImpl });
  const result = await proxy.list();
  assert.deepEqual(result, { customers: [], available: false });
});
