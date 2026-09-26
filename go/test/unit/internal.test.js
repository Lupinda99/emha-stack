// routes/internal.js — Kunden-Cockpit-Endpunkt für den zentralen Kundenstamm.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isAuthorized, buildSummary, buildAttention, buildSearch } = require("../../routes/internal");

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

test("buildAttention: fehlgeschlagene Sendungen + abgelaufene Links als info-Einträge", async () => {
  const fakeDb = {
    async query(sql) {
      if (/FROM mailing_recipients/.test(sql)) {
        return { rows: [{ id: 1, email: "a@example.test", mailing_id: 5, mailing_name: "Newsletter", customer_central_id: "c-1", customer_name: "Kunde A" }] };
      }
      if (/health_status/.test(sql)) return { rows: [] }; // Link-Gesundheit (G-6), eigener Test
      if (/FROM links/.test(sql)) {
        return { rows: [{ id: 9, title: "Aktion", short_code: "abc123", expires_at: new Date("2020-01-01T00:00:00Z"), customer_central_id: "c-2", customer_name: "Kunde B" }] };
      }
      throw new Error(`unerwartete Query: ${sql}`);
    },
  };
  const out = await buildAttention(fakeDb, "https://go.example.test");
  assert.equal(out.items.length, 2);
  assert.ok(out.items.every((i) => i.severity === "info" && i.module === "go"));
  assert.match(out.items[0].problem, /Versand an a@example.test fehlgeschlagen/);
  // Befund 18: URL trägt ?customer=<centralId>, sonst verliert die Shell beim Sprung den Kontext.
  assert.equal(out.items[0].object.url, "https://go.example.test/app/#/mailing/5?customer=c-1");
  assert.equal(out.items[0].customer.id, "c-1");
  assert.equal(out.items[0].ownerName, null);
  assert.match(out.items[1].problem, /Link abgelaufen seit/);
  assert.equal(out.items[1].object.url, "https://go.example.test/app/#/link/9?customer=c-2");
  assert.equal(out.items[1].customer.id, "c-2");
});

test("buildSearch: unter 2 Zeichen leer, sonst Kampagnen + Links sortiert nach Score", async () => {
  const fakeDb = {
    async query(sql) {
      if (/FROM campaigns/.test(sql)) return { rows: [{ id: 1, name: "Sommeraktion", customer_central_id: "c-1", customer_name: "Kunde A" }] };
      if (/FROM links/.test(sql)) return { rows: [{ id: 2, title: null, short_code: "sommer42", target_url: "https://example.test", customer_central_id: null, customer_name: null }] };
      throw new Error(`unerwartete Query: ${sql}`);
    },
  };
  const empty = await buildSearch(fakeDb, "s", 20, "https://go.example.test");
  assert.deepEqual(empty, { results: [] });

  const out = await buildSearch(fakeDb, "sommer", 20, "https://go.example.test");
  assert.equal(out.results.length, 2);
  const campaign = out.results.find((r) => r.type === "go-campaign");
  assert.equal(campaign.label, "Sommeraktion");
  assert.equal(campaign.url, "https://go.example.test/app/#/campaign/1?customer=c-1");
  const link = out.results.find((r) => r.type === "go-link");
  assert.equal(link.label, "sommer42");
  assert.equal(link.customer, null);
  // Kein customer_central_id -> keine Query angehängt (kein "?customer=null").
  assert.equal(link.url, "https://go.example.test/app/#/link/2");
});
