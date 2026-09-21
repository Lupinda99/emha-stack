// routes/internal.js — Kunden-Cockpit-Endpunkt für den zentralen Kundenstamm.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isAuthorized, buildSummary } = require("../../routes/internal");

test("isAuthorized: leeres CUSTOMERS_INTERNAL_SECRET in der Umgebung -> immer false", () => {
  assert.equal(isAuthorized("irgendwas", ""), false);
  assert.equal(isAuthorized("", ""), false);
  assert.equal(isAuthorized(undefined, ""), false);
});

test("isAuthorized: nur der exakte CUSTOMERS_INTERNAL_SECRET zählt (nicht go's eigenes INTERNAL_SECRET)", () => {
  assert.equal(isAuthorized("geheim", "geheim"), true);
  assert.equal(isAuthorized("falsch", "geheim"), false);
  assert.equal(isAuthorized(undefined, "geheim"), false);
  assert.equal(isAuthorized("geheim-aber-länger", "geheim"), false);
});

test("buildSummary: zwei Kacheln (Kampagnen, Links) mit Deep-Link auf die zentrale Kunden-ID", async () => {
  const calls = [];
  const fakeDb = {
    async query(sql, params) {
      calls.push([sql, params]);
      if (/FROM campaigns/.test(sql)) return { rows: [{ n: 3 }] };
      if (/FROM links/.test(sql)) return { rows: [{ n: 7 }] };
      throw new Error(`unerwartete Query: ${sql}`);
    },
  };
  const out = await buildSummary(fakeDb, "central-123", "https://go.example.test");
  assert.deepEqual(out, {
    items: [
      { label: "Kampagnen", value: 3, url: "https://go.example.test/app/#/campaigns?customer=central-123" },
      { label: "Links", value: 7, url: "https://go.example.test/app/#/links?customer=central-123" },
    ],
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0][1], ["central-123"]);
  assert.deepEqual(calls[1][1], ["central-123"]);
});

test("buildSummary: central_id ohne Kampagnen/Links liefert Nullen statt eines Fehlers", async () => {
  const fakeDb = { async query() { return { rows: [{ n: 0 }] }; } };
  const out = await buildSummary(fakeDb, "central-unbekannt", "https://go.example.test");
  assert.equal(out.items[0].value, 0);
  assert.equal(out.items[1].value, 0);
});
