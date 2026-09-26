"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { lookupFor, trashedCustomerGuard, LOOKUPS, UUID_LOOKUPS, NOT_CUSTOMER_SCOPED } = require("./trashed-customer-guard");

// Alle Routendateien der App (ohne Tests und node_modules), rekursiv ab doku/.
function routeSources() {
  const root = path.join(__dirname, "..");
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "public" || e.name.startsWith(".")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js")) out.push(fs.readFileSync(p, "utf8"));
    }
  };
  walk(root);
  return out;
}

test("jede ID-Route /api/<segment>/:param ist geprüft oder bewusst ausgenommen", () => {
  const segments = new Set();
  for (const src of routeSources()) {
    for (const m of src.matchAll(/\.(?:get|post|put|patch|delete)\(\s*["'`]\/api\/([a-z0-9-]+)\/:[a-zA-Z]+/g)) segments.add(m[1]);
    // registerRecordType(): `/api/${urlSegment}/:id` — die Segmente stehen als urlSegment: "…" in server.js.
    for (const m of src.matchAll(/urlSegment:\s*"([a-z0-9-]+)"/g)) segments.add(m[1]);
  }
  assert.ok(segments.size > 20, `zu wenige Routen gefunden (${segments.size}) — Suchmuster kaputt?`);
  const missing = [...segments].filter((s) => !LOOKUPS[s] && !UUID_LOOKUPS[s] && !NOT_CUSTOMER_SCOPED[s]).sort();
  assert.deepEqual(missing, [], `ID-Routen ohne Papierkorb-Prüfung: ${missing.join(", ")}`);
});

test("lookupFor: die 2026-09-26 ergänzten Unterressourcen werden geprüft", () => {
  for (const p of [
    "/api/document-versions/7", "/api/document-links/7", "/api/alerts/5/history", "/api/connections/2", "/api/relations/2", "/api/tags/4", "/api/device-relations/4",
    "/api/enrollment-profiles/1/script", "/api/suggestions/8/decide", "/api/secret-rotation-flags/3/clear",
  ]) assert.ok(lookupFor("GET", p), p);
  const uuid = "0b4f6c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f";
  for (const p of [`/api/commands/${uuid}/cancel`, `/api/transfers/${uuid}/file`, `/api/terminal/${uuid}/output`]) {
    const hit = lookupFor("GET", p);
    assert.ok(hit && hit.id === uuid && /::uuid/.test(hit.sql), p);
  }
  assert.equal(lookupFor("GET", `/api/racks/${uuid}`), null, "numerische Tabellen nie mit einer UUID abfragen");
  assert.equal(lookupFor("GET", "/api/commands/12"), null, "UUID-Tabellen nie mit einer Zahl abfragen");
});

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
