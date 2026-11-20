// Kunden-Starter (doku, Task 5): interne Routen POST /api/internal/customers/:id/contacts und
// PUT /api/internal/customers/:id/groups (Allowlist nur doku) sowie PUT /api/internal/customers/:id.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-internal-");
const { createApp } = require("../server");
const { matchRoute } = require("../lib/caller-auth");

const as = (app, actor) => ({ ...require("@emha/stack-core/service-auth-testkit").headers(app, "customers"), ...(actor ? { "X-Actor": actor } : {}) });

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp({ log: { warn: () => {} } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const newCustomer = async (name) => (await call("POST", "/api/customers", { body: { name }, headers: AUTH })).data.customer;

test("Allowlist: Kontakte anlegen und Gruppen setzen nur doku", () => {
  assert.deepEqual(matchRoute("POST", "/customers/abc/contacts").apps, ["doku"]);
  assert.deepEqual(matchRoute("PUT", "/customers/abc/groups").apps, ["doku"]);
});

test("internal contacts create forces portal none", async () => {
  const c = await newCustomer("Starter Kontakte GmbH");
  const r = await call("POST", `/api/internal/customers/${c.id}/contacts`, {
    headers: as("doku", "m.muster"),
    body: { contacts: [
      { name: "Eva Beispiel", email: "eva@example.com", role: "Geschäftsführung", phone: "0731 1", mobile: "0170 1", portalAccess: "all" },
      { name: "Ohne Mail" },
    ] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.contacts.length, 2);
  assert.deepEqual(Object.keys(r.data.contacts[0]).sort(), ["email", "id", "name"]);
  assert.equal(r.data.contacts[0].email, "eva@example.com");
  const list = (await call("GET", `/api/customers/${c.id}/contacts`, { headers: AUTH })).data.contacts;
  assert.equal(list.length, 2);
  for (const k of list) assert.equal(k.portalAccess, "none", "Portalzugang bleibt aus");
});

test("internal contacts rejects invalid input atomically and unknown customer", async () => {
  const c = await newCustomer("Starter Fehler GmbH");
  const bad = await call("POST", `/api/internal/customers/${c.id}/contacts`, {
    headers: as("doku"), body: { contacts: [{ name: "Gut" }, { name: "Schlecht", email: "kein-mail" }] },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /2/, "nennt die Zeile");
  assert.equal((await call("GET", `/api/customers/${c.id}/contacts`, { headers: AUTH })).data.contacts.length, 0, "nichts gespeichert");
  assert.equal((await call("POST", `/api/internal/customers/${c.id}/contacts`, { headers: as("doku"), body: {} })).status, 400);
  assert.equal((await call("POST", "/api/internal/customers/gibt-es-nicht/contacts", { headers: as("doku"), body: { contacts: [{ name: "X" }] } })).status, 404);
});

test("internal contacts rejects non-doku caller", async () => {
  const c = await newCustomer("Starter Fremd GmbH");
  for (const app of ["tickets", "status", "settings"]) {
    const r = await call("POST", `/api/internal/customers/${c.id}/contacts`, { headers: as(app), body: { contacts: [{ name: "X" }] } });
    assert.equal(r.status, 403, app);
    const g = await call("PUT", `/api/internal/customers/${c.id}/groups`, { headers: as(app), body: { groupIds: [] } });
    assert.equal(g.status, 403, app);
  }
  assert.equal((await call("POST", `/api/internal/customers/${c.id}/contacts`, { headers: {}, body: { contacts: [{ name: "X" }] } })).status, 401);
});

test("internal groups set by doku", async () => {
  const c = await newCustomer("Starter Gruppen GmbH");
  const g = (await call("POST", "/api/groups", { headers: AUTH, body: { name: "Wartung Starter", color: "blau" } })).data.group;
  const r = await call("PUT", `/api/internal/customers/${c.id}/groups`, { headers: as("doku", "m.muster"), body: { groupIds: [g.id] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.changed, true);
  assert.deepEqual(r.data.groups.map((x) => x.id), [g.id]);
  const again = await call("PUT", `/api/internal/customers/${c.id}/groups`, { headers: as("doku"), body: { groupIds: [g.id] } });
  assert.equal(again.data.changed, false);
  assert.equal((await call("PUT", `/api/internal/customers/${c.id}/groups`, { headers: as("doku"), body: { groupIds: ["nope"] } })).status, 400);
  assert.equal((await call("PUT", `/api/internal/customers/${c.id}/groups`, { headers: as("doku"), body: { groupIds: "x" } })).status, 400);
  assert.equal((await call("PUT", "/api/internal/customers/gibt-es-nicht/groups", { headers: as("doku"), body: { groupIds: [] } })).status, 404);
  const cleared = await call("PUT", `/api/internal/customers/${c.id}/groups`, { headers: as("doku"), body: { groupIds: [] } });
  assert.deepEqual(cleared.data.groups, []);
});

test("internal put fills fields for takeover", async () => {
  const c = await newCustomer("Starter Übernahme GmbH");
  const r = await call("PUT", `/api/internal/customers/${c.id}`, {
    headers: as("doku", "m.muster"), body: { phone: "0731 123", website: "https://example.com", industry: "Handwerk" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const got = (await call("GET", `/api/internal/customers/${c.id}`, { headers: as("doku") })).data.customer;
  assert.equal(got.phone, "0731 123");
  assert.equal(got.industry, "Handwerk");
  assert.equal(got.name, "Starter Übernahme GmbH", "Name bleibt (Teil-Update)");
  // Portal-Felder bleiben intern gesperrt (rejectInternalPortalChange)
  assert.equal((await call("PUT", `/api/internal/customers/${c.id}`, { headers: as("doku"), body: { portalEnabled: 1 } })).status, 400);
});
