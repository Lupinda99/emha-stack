"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { lookupFor, trashedCustomerGuard } = require("./trashed-customer-guard");

test("lookupFor: ID-Routen der Kundendaten werden geprüft, andere nicht", () => {
  assert.ok(lookupFor("GET", "/api/racks/12"));
  assert.ok(lookupFor("PATCH", "/api/access-credentials/40"));
  assert.ok(lookupFor("GET", "/api/customers/3/geraete-alle"));
  assert.equal(lookupFor("GET", "/api/customers"), null);
  assert.equal(lookupFor("GET", "/api/trash/5"), null, "Papierkorb-Einträge haben ihre eigene Prüfung");
  assert.equal(lookupFor("GET", "/api/racks/abc"), null);
});

test("lookupFor: Löschen und Wiederherstellen eines Papierkorb-Kunden bleiben erlaubt", () => {
  assert.equal(lookupFor("DELETE", "/api/customers/3"), null);
  assert.equal(lookupFor("POST", "/api/customers/3/restore"), null);
  assert.ok(lookupFor("POST", "/api/customers/3/uebernehmen"));
});

function run(trashed, path) {
  const pool = { query: async () => ({ rows: trashed == null ? [] : [{ trashed }] }) };
  return new Promise((resolve) => {
    const res = { status(code) { return { json: (b) => resolve({ code, b }) }; } };
    trashedCustomerGuard(() => pool)({ method: "GET", path }, res, (err) => resolve({ next: true, err }));
  });
}

test("Middleware: Kunde im Papierkorb → 404, lebender Kunde oder unbekannte ID → weiter", async () => {
  assert.equal((await run(true, "/api/racks/1")).code, 404);
  assert.equal((await run(false, "/api/racks/1")).next, true);
  assert.equal((await run(null, "/api/racks/1")).next, true, "unbekannte ID beantwortet die Route selbst");
  assert.equal((await run(true, "/api/health")).next, true);
});
