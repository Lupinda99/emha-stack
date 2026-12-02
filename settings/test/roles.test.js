"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Rollen (Rechtegruppen): Vorlagen, Kippschalter-Pflege, Zuordnung und die interne Auskunft.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-roles-");
const { createApp } = require("../server");
const { STANDARD_KEYS, ALL_KEYS } = require("@emha/stack-core/stack-perms");

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
});
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  server = await H.listen(createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() }, customersSecret: "kunden-test", permsReadSecret: "rechte-test" }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("Vorlagen sind beim ersten Start da, Nicht-Admins sehen nichts", async () => {
  const r = await call("GET", "/api/roles");
  assert.equal(r.status, 200);
  assert.ok(r.data.roles.some((x) => x.name === "Buchhaltung"));
  assert.ok(r.data.catalog.length >= 3);
  assert.equal((await call("GET", "/api/roles", { headers: H.USER })).status, 403);
});

test("ohne Rolle: Standardrechte; mit Rolle: genau deren Rechte", async () => {
  const std = await call("GET", "/api/internal/permissions?user=b.keller", { headers: H.INTERNAL });
  assert.equal(std.status, 200);
  assert.equal(std.data.source, "standard");
  assert.deepEqual(std.data.permissions, STANDARD_KEYS);

  const created = await call("POST", "/api/roles", { body: { name: "Nur Abrechnung", permissions: ["abrechnung.sehen", "preise.sehen"] } });
  assert.equal(created.status, 201);
  const set = await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [created.data.role.id] } });
  assert.equal(set.status, 200);
  assert.equal(set.data.effective.source, "rollen");

  const eff = await call("GET", "/api/internal/permissions?user=b.keller", { headers: H.INTERNAL });
  assert.deepEqual(eff.data.permissions, ["abrechnung.sehen", "preise.sehen"]);
  assert.deepEqual(eff.data.roles, ["Nur Abrechnung"]);
  // C18: Rollen hängen am exakten Benutzernamen — eine Groß/klein-Variante erbt sie nicht.
  const variant = await call("GET", "/api/internal/permissions?user=B.Keller", { headers: H.INTERNAL });
  assert.equal(variant.data.source, "standard", "Benutzername mit anderer Groß-/Kleinschreibung");
  assert.deepEqual(variant.data.roles, []);
});

test("Kippschalter speichern: unbekannte Rechte und doppelte Namen werden abgelehnt", async () => {
  assert.equal((await call("POST", "/api/roles", { body: { name: "Quatsch", permissions: ["gibt.es.nicht"] } })).status, 400);
  assert.equal((await call("POST", "/api/roles", { body: { name: "buchhaltung" } })).status, 409);
  const list = (await call("GET", "/api/roles")).data.roles;
  const r = list.find((x) => x.name === "Nur Abrechnung");
  const upd = await call("PUT", `/api/roles/${r.id}`, { body: { name: "Nur Abrechnung", permissions: ALL_KEYS.slice(0, 3) } });
  assert.equal(upd.status, 200);
  assert.deepEqual(upd.data.role.permissions, ALL_KEYS.slice(0, 3));
});

test("Rolle löschen: Nutzer fällt auf die Standardrechte zurück, Änderung steht im Protokoll", async () => {
  const r = (await call("GET", "/api/roles")).data.roles.find((x) => x.name === "Nur Abrechnung");
  assert.equal((await call("DELETE", `/api/roles/${r.id}`)).status, 204);
  const eff = await call("GET", "/api/internal/permissions?user=b.keller", { headers: H.INTERNAL });
  assert.equal(eff.data.source, "standard");
  const audit = await call("GET", "/api/audit?action=roles.");
  assert.ok(audit.data.entries.some((e) => e.action === "roles.delete"));
});

test("Standard-Rolle: gilt für alle ohne Rolle, bearbeitbar, nicht löschbar, nicht zuweisbar", async () => {
  const def = (await call("GET", "/api/roles")).data.roles.find((r) => r.isDefault);
  assert.ok(def, "Standard-Rolle angelegt");
  assert.equal((await call("DELETE", `/api/roles/${def.id}`)).status, 400);
  assert.equal((await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [def.id] } })).status, 400);
  assert.equal((await call("PUT", `/api/roles/${def.id}`, { body: { name: def.name, permissions: ["tickets.alle-sehen"] } })).status, 200);
  const eff = await call("GET", "/api/internal/permissions?user=niemand", { headers: H.INTERNAL });
  assert.equal(eff.data.source, "standard");
  assert.deepEqual(eff.data.permissions, ["tickets.alle-sehen"]);
});

test("interne Auskunft nur mit dem internen Geheimnis — customers mit seinem eigenen, nur lesend", async () => {
  assert.equal((await call("GET", "/api/internal/permissions?user=b.keller", { headers: H.ADMIN })).status, 403);
  const kunden = require("@emha/stack-core/service-auth-testkit").headers("customers", "settings"); // früher das Kundenstamm-Geheimnis
  assert.equal((await call("GET", "/api/internal/permissions?user=b.keller", { headers: { "X-Internal-Auth": "kunden-test" } })).status, 403, "altes Geheimnis allein öffnet nichts");
  assert.equal((await call("GET", "/api/internal/permissions?user=b.keller", { headers: kunden })).status, 200);
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: kunden })).status, 403, "sonst nichts");
});

test("PERMS_READ_SECRET (pass) öffnet nur die Rechte-Auskunft, nichts sonst", async () => {
  const rechte = require("@emha/stack-core/service-auth-testkit").headers("pass", "settings"); // früher PERMS_READ_SECRET
  const r = await call("GET", "/api/internal/permissions?user=b.keller", { headers: rechte });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.permissions));
  assert.equal((await call("POST", "/api/internal/permissions?user=b.keller", { headers: rechte })).status, 403, "nur lesend");
  assert.equal((await call("GET", "/api/internal/company/logo", { headers: rechte })).status, 403, "nicht einmal das Logo");
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: rechte })).status, 403);
});
