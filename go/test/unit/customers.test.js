// lib/customers.js — Proxy zum zentralen Kundenstamm (Kundenstamm-Integrationsauftrag, Variante B).
require("@emha/stack-core/service-auth-testkit").install("go"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { createCustomersProxy } = require("../../lib/customers");

test("ohne Dienst-Schlüssel: leere Liste, available:false, kein Netzwerkzugriff", () => require("@emha/stack-core/service-auth-testkit").without("go", async () => {
  let calls = 0;
  const proxy = createCustomersProxy({
    baseUrl: "http://customers:3000",
    secret: "",
    fetchImpl: async () => {
      calls++;
      return { ok: true, json: async () => ({ customers: [] }) };
    },
  });
  const r = await proxy.list();
  assert.deepEqual(r, { customers: [], available: false });
  assert.equal(calls, 0, "fetch darf ohne Secret gar nicht erst aufgerufen werden");
}));

test("filtert gelöschte/zusammengeführte Kunden heraus und sortiert nach Name", async () => {
  const data = {
    customers: [
      { id: "b", name: "Zahnarztpraxis Dr. Beispiel", number: "K-1002" },
      { id: "a", name: "Musterbau GmbH", number: "K-1001" },
      { id: "c", name: "Gelöscht GmbH", number: "K-1003", deletedAt: 1758000000000 },
      { id: "d", name: "Verschmolzen GmbH", number: "K-1004", mergedInto: "a" },
    ],
  };
  const proxy = createCustomersProxy({
    baseUrl: "http://customers:3000",
    secret: "geheim",
    fetchImpl: async () => ({ ok: true, json: async () => data }),
  });
  const r = await proxy.list();
  assert.equal(r.available, true);
  assert.deepEqual(r.customers.map((c) => c.name), ["Musterbau GmbH", "Zahnarztpraxis Dr. Beispiel"]);
  assert.deepEqual(r.customers[0], { id: "a", number: "K-1001", name: "Musterbau GmbH", active: true });
});

test("60s-Cache: ein zweiter Aufruf innerhalb des Fensters ruft fetch nicht erneut auf", async () => {
  let calls = 0;
  const proxy = createCustomersProxy({
    baseUrl: "http://customers:3000",
    secret: "geheim",
    fetchImpl: async () => {
      calls++;
      return { ok: true, json: async () => ({ customers: [{ id: "a", name: "Musterbau GmbH" }] }) };
    },
  });
  const first = await proxy.list();
  const second = await proxy.list();
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
});

test("Fehler beim Kundenstamm (Netz, Timeout, 5xx): leere Liste statt Absturz", async () => {
  const proxyNetErr = createCustomersProxy({
    baseUrl: "http://customers:3000",
    secret: "geheim",
    fetchImpl: async () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(await proxyNetErr.list(), { customers: [], available: false });

  const proxy5xx = createCustomersProxy({
    baseUrl: "http://customers:3000",
    secret: "geheim",
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  assert.deepEqual(await proxy5xx.list(), { customers: [], available: false });
});
