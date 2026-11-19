// Zentrales Protokoll (P12): GET /api/internal/audit-export liefert das Änderungsprotokoll
// (changes) an settings — Allowlist nur settings, Cursor, keine Kontaktwerte, Geheimnisfelder weg.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers"); // Dienst-Schlüssel (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");
const L = require("@emha/stack-core/audit-export");

setup("customers-auditexport-");
const { createApp } = require("../server");
const { getDb, logChange } = require("../lib/db");
const { matchRoute } = require("../lib/caller-auth");

let server;
let base;
const call = caller(() => base);
const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "customers"); // Dienst-Token (vf-w3b-auth)

before(async () => {
  const app = createApp({ appSecrets: new Map([["settings", "s-sec"], ["tickets", "t-sec"]]), log: { warn() {}, log() {}, error() {} } });
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  logChange(db, "kunde-1", { actor: "a.schmidt", app: "customers", summary: "Geändert: Ort", kind: "customer", diff: [{ field: "city", label: "Ort", from: "Ulm", to: "Neu-Ulm" }, { field: "portalToken", label: "Portal-Token", from: "a", to: "b" }] });
  logChange(db, "kunde-1", { actor: "b.keller", app: "customers", summary: "Kontakt Anna Muster geändert", kind: "contact", contactId: "kontakt-9", diff: [{ field: "email", label: "E-Mail", from: "a@x.example", to: "b@x.example" }] });
  logChange(db, "kunde-2", { actor: "a.schmidt", app: "doku", summary: "Angelegt" });
});
after(() => server && server.close());

test("Allowlist in caller-auth: nur settings", () => {
  assert.deepEqual(matchRoute("GET", "/audit-export").apps, ["settings"]);
});

test("settings bekommt die Normalform, fremder Dienst 403, falsches Geheimnis 401", async () => {
  const ok = await call("GET", "/api/internal/audit-export", { headers: SETTINGS });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.app, "customers");
  assert.equal(ok.data.entries.length, 3);
  const first = ok.data.entries[0];
  assert.equal(first.sourceId, "changes:1");
  assert.equal(first.customerCentralId, "kunde-1");
  assert.equal(first.actorRaw, "a.schmidt");
  assert.equal(first.entityType, "customer");
  assert.deepEqual(first.detail, { quelle: "customers", zusammenfassung: "Geändert: Ort", felder: ["Ort"] });
  assert.equal((await call("GET", "/api/internal/audit-export", { headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers") })).status, 403);
  assert.equal((await call("GET", "/api/internal/audit-export", { headers: { "X-Internal-Auth": "falsch", "X-Stack-Caller": "settings" } })).status, 401);
});

test("Kontaktzeile: keine Zusammenfassung (Name), keine Werte — nur geänderte Felder", async () => {
  const r = await call("GET", "/api/internal/audit-export", { headers: SETTINGS });
  const contact = r.data.entries.find((e) => e.entityType === "contact");
  assert.equal(contact.entityId, "kontakt-9");
  assert.deepEqual(contact.detail, { quelle: "customers", felder: ["E-Mail"] });
  assert.ok(!JSON.stringify(r.data).includes("Anna Muster"));
  assert.ok(!JSON.stringify(r.data).includes("b@x.example"));
});

test("Cursor und limit: zweite Seite nur mit Neuem", async () => {
  const p1 = await call("GET", "/api/internal/audit-export?limit=2", { headers: SETTINGS });
  assert.equal(p1.data.entries.length, 2);
  assert.equal(p1.data.hasMore, true);
  const p2 = await call("GET", `/api/internal/audit-export?limit=2&since=${p1.data.cursor}`, { headers: SETTINGS });
  assert.deepEqual(p2.data.entries.map((e) => e.sourceId), ["changes:3"]);
  assert.equal(p2.data.hasMore, false);
  assert.deepEqual(L.decodeCursor(p2.data.cursor), { changes: 3 });
  assert.equal((await call("GET", "/api/internal/audit-export?since=kaputt%25", { headers: SETTINGS })).status, 400);
});
