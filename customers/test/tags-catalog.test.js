// Neue Katalog-Tags legen nur Administratoren an (Nutzerentscheidung 2026-09-23). Normale Nutzer
// vergeben am Kunden nur Katalog-Tags und behalten Sondertags, die der Kunde schon trägt.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-tagcat-");
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);
const ADMIN = { ...AUTH, "X-Authentik-Username": "admin", "X-Authentik-Groups": "admins|tool-customers" };
const INTERNAL = { "X-Internal-Auth": "test", "X-Actor": "system", "X-Origin-App": "import" };

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function tagNames() {
  return (await call("GET", "/api/tags", { headers: USER })).data.tags.map((t) => t.name);
}

test("normaler Nutzer: unbekannter Tag wird abgelehnt, nichts gespeichert, Katalog unverändert", async () => {
  const c = (await call("POST", "/api/customers", { headers: USER, body: { name: "Tagtest GmbH" } })).data.customer;
  const r = await call("PUT", `/api/customers/${c.id}`, { headers: USER, body: { tags: ["Erfunden"] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Erfunden/);
  assert.ok(!(await tagNames()).includes("Erfunden"));
  const after = (await call("GET", `/api/customers/${c.id}`, { headers: USER })).data.customer;
  assert.deepEqual(after.tags, []);
});

test("normaler Nutzer: Katalog-Tag ist erlaubt, auch beim Anlegen", async () => {
  assert.equal((await call("POST", "/api/tags", { headers: ADMIN, body: { name: "Wartung" } })).status, 201);
  const r = await call("POST", "/api/customers", { headers: USER, body: { name: "Katalog AG", tags: ["wartung"] } });
  assert.equal(r.status, 201);
  const bad = await call("POST", "/api/customers", { headers: USER, body: { name: "Frei AG", tags: ["Neu"] } });
  assert.equal(bad.status, 400);
});

test("normaler Nutzer: vorhandener Sondertag bleibt beim Speichern erlaubt", async () => {
  const c = (await call("POST", "/api/internal/customers", { headers: INTERNAL, body: { name: "Altbestand KG", tags: ["Import-Sonder"] } })).data.customer;
  // Import legt den Tag über rememberTags auch im Katalog an; für den Test wieder entfernen.
  await call("DELETE", "/api/tags/Import-Sonder", { headers: ADMIN });
  const r = await call("PUT", `/api/customers/${c.id}`, { headers: USER, body: { tags: ["Import-Sonder", "Wartung"] } });
  assert.equal(r.status, 200);
});

test("Administrator: neuer Tag landet wie bisher im Katalog", async () => {
  const c = (await call("POST", "/api/customers", { headers: ADMIN, body: { name: "Admin GmbH" } })).data.customer;
  const r = await call("PUT", `/api/customers/${c.id}`, { headers: ADMIN, body: { tags: ["Frisch"] } });
  assert.equal(r.status, 200);
  assert.ok((await tagNames()).includes("Frisch"));
});
