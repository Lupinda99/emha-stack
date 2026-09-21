const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-merge-");
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);

async function makeCustomer(body) {
  const r = await call("POST", "/api/customers", { body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.customer;
}

let ziel;
let quelle;

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
  ziel = await makeCustomer({ name: "Musterbau GmbH", city: "Ulm", tags: ["Bau"], notes: "Stammkunde seit 2019." });
  quelle = await makeCustomer({ name: "Musterbau Gesellschaft mbH", email: "it@musterbau.example", phone: "0731 1234560", industry: "Handwerk", tags: ["Wartungsvertrag", "bau"], notes: "Doppelt angelegt über die Notfallkarte." });
  await call("POST", `/api/customers/${quelle.id}/contacts`, { body: { name: "Petra Musterfrau", email: "petra@musterbau.example", isPrimary: true } });
  await call("POST", `/api/customers/${ziel.id}/contacts`, { body: { name: "Jonas Musterbauer", isPrimary: true } });
});
after(() => server.close());

test("Merge nur für Administratoren", async () => {
  assert.equal((await call("POST", `/api/customers/${quelle.id}/merge`, { body: { targetId: ziel.id }, headers: USER })).status, 403);
  assert.equal((await call("POST", `/api/customers/${quelle.id}/merge-preview`, { body: { targetId: ziel.id }, headers: USER })).status, 403);
});

test("Vorschau nennt genau das, was passieren wird", async () => {
  const r = await call("POST", `/api/customers/${quelle.id}/merge-preview`, { body: { targetId: ziel.id } });
  assert.equal(r.status, 200);
  const p = r.data.preview;
  assert.equal(p.contactsMoved, 1);
  assert.deepEqual(p.tagsAdded, ["Wartungsvertrag"]);
  assert.equal(p.notesAppended, true);
  assert.deepEqual(p.fieldsAdopted.map((f) => f.field).sort(), ["email", "industry", "phone"]);
  assert.equal(p.target.id, ziel.id);
});

test("Vorschau lehnt Unsinn ab", async () => {
  assert.match((await call("POST", `/api/customers/${quelle.id}/merge-preview`, { body: { targetId: quelle.id } })).data.error, /derselbe Kunde/);
  assert.match((await call("POST", `/api/customers/${quelle.id}/merge-preview`, { body: { targetId: "gibtsnicht" } })).data.error, /Ziel nicht gefunden/);
  assert.match((await call("POST", "/api/customers/gibtsnicht/merge-preview", { body: { targetId: ziel.id } })).data.error, /Quelle nicht gefunden/);
});

test("Merge: Ziel behält Nummer, bekommt Kontakte, Tags, Notizen und leere Felder", async () => {
  const before = (await call("GET", "/api/internal/customers?since=0")).data.version;
  const r = await call("POST", `/api/customers/${quelle.id}/merge`, { body: { targetId: ziel.id } });
  assert.equal(r.status, 200);
  const merged = r.data.customer;
  assert.equal(merged.id, ziel.id);
  assert.equal(merged.number, ziel.number);
  assert.equal(merged.email, "it@musterbau.example");
  assert.equal(merged.industry, "Handwerk");
  assert.deepEqual(merged.tags, ["Bau", "Wartungsvertrag"]);
  assert.match(merged.notes, /Stammkunde seit 2019/);
  assert.match(merged.notes, /Doppelt angelegt/);
  assert.ok(merged.version > before);

  const akte = await call("GET", `/api/customers/${ziel.id}`);
  assert.equal(akte.data.contacts.length, 2);
  assert.equal(akte.data.contacts.filter((c) => c.isPrimary).length, 1, "nur ein Hauptkontakt");
  assert.equal(akte.data.contacts.find((c) => c.isPrimary).name, "Jonas Musterbauer");
  assert.equal(akte.data.mergedFrom.length, 1);
  assert.ok(akte.data.changes.some((c) => /zusammengeführt/.test(c.summary)));
});

test("Quelle bleibt als Tombstone mit merged_into im Pull stehen", async () => {
  const pull = await call("GET", "/api/internal/customers?since=0");
  const tomb = pull.data.customers.find((c) => c.id === quelle.id);
  assert.equal(tomb.mergedInto, ziel.id);
  assert.ok(tomb.deletedAt > 0);
  assert.equal((await call("GET", "/api/customers")).data.customers.length, 1);
  assert.equal((await call("GET", "/api/trash")).data.customers.length, 0, "zusammengeführte Kunden liegen nicht im Papierkorb");
});

test("Ein zweiter Merge derselben Quelle wird abgelehnt", async () => {
  const r = await call("POST", `/api/customers/${quelle.id}/merge`, { body: { targetId: ziel.id } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /bereits zusammengeführt/);
});

test("Der Name der Quelle ist danach wieder frei", async () => {
  const r = await call("POST", "/api/customers", { body: { name: "Musterbau Gesellschaft mbH" } });
  assert.equal(r.status, 201);
  assert.notEqual(r.data.customer.id, quelle.id);
});
