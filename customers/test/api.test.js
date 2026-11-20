const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-api-");
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("/api/me und /api/meta liefern, was die Oberfläche braucht", async () => {
  const me = await call("GET", "/api/me");
  assert.equal(me.data.username, "a.schmidt");
  assert.equal(me.data.isAdmin, true);
  assert.equal((await call("GET", "/api/me", { headers: USER })).data.isAdmin, false);

  const meta = await call("GET", "/api/meta");
  assert.deepEqual(meta.data.statuses, ["aktiv", "inaktiv", "interessent"]);
  assert.equal(meta.data.numberPrefix, "K-");
  assert.ok(meta.data.apps.some((a) => a.slug === "tickets"));
});

let musterbau;
let praxis;

test("Kunde anlegen: 400 ohne Name, 201 mit, 409 doppelt", async () => {
  assert.equal((await call("POST", "/api/customers", { body: { name: "" } })).status, 400);
  const r = await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", city: "Ulm", tags: "Bau, Wartungsvertrag", email: "it@musterbau.example", website: "musterbau.example" } });
  assert.equal(r.status, 201);
  musterbau = r.data.customer;
  assert.equal(musterbau.website, "https://musterbau.example");
  assert.deepEqual(musterbau.tags, ["Bau", "Wartungsvertrag"]);
  assert.equal((await call("POST", "/api/customers", { body: { name: "musterbau gmbh" } })).status, 409);

  praxis = (await call("POST", "/api/customers", { body: { name: "Zahnarztpraxis Dr. Beispiel", city: "Augsburg", status: "interessent", tags: ["Gesundheitswesen"] } })).data.customer;
});

test("Kundenliste: Suche über Name, Ort und Kontakt, Filter über Status und Tag", async () => {
  await call("POST", `/api/customers/${musterbau.id}/contacts`, { body: { name: "Petra Musterfrau", email: "petra@musterbau.example", isPrimary: true } });

  const all = await call("GET", "/api/customers");
  assert.equal(all.data.total, 2);
  assert.equal(all.data.customers.length, 2);
  assert.equal(all.data.customers[0].primaryContact.name, "Petra Musterfrau");
  assert.equal(all.data.customers[0].contactCount, 1);

  assert.equal((await call("GET", "/api/customers?q=Augsburg")).data.customers.length, 1);
  assert.equal((await call("GET", "/api/customers?q=Petra")).data.customers[0].id, musterbau.id);
  assert.equal((await call("GET", "/api/customers?status=interessent")).data.customers[0].id, praxis.id);
  assert.equal((await call("GET", "/api/customers?tag=bau")).data.customers.length, 1);
  assert.equal((await call("GET", "/api/customers?q=gibtsnicht")).data.customers.length, 0);
});

test("Kundenakte liefert Stammdaten, Kontakte und Protokoll", async () => {
  const r = await call("GET", `/api/customers/${musterbau.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.name, "Musterbau GmbH");
  assert.equal(r.data.contacts.length, 1);
  assert.ok(r.data.changes.some((c) => /angelegt/.test(c.summary)));
  assert.equal((await call("GET", "/api/customers/gibtsnicht")).status, 404);
});

test("Kunde ändern schreibt das Protokoll mit den geänderten Feldern", async () => {
  const r = await call("PUT", `/api/customers/${musterbau.id}`, { body: { industry: "Handwerk", phone: "0731 1234560" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.industry, "Handwerk");
  assert.ok(r.data.customer.version > musterbau.version);
  const akte = await call("GET", `/api/customers/${musterbau.id}`);
  assert.ok(akte.data.changes.some((c) => c.summary.includes("Branche") && c.summary.includes("Telefon")));
  assert.equal(akte.data.changes[0].actor, "a.schmidt");
});

test("Ansprechpartner: nur ein Hauptkontakt, Entfernen blendet aus", async () => {
  const zweiter = await call("POST", `/api/customers/${musterbau.id}/contacts`, { body: { name: "Jonas Musterbauer", role: "Geschäftsführung", isPrimary: true } });
  assert.equal(zweiter.status, 201);
  let contacts = (await call("GET", `/api/customers/${musterbau.id}/contacts`)).data.contacts;
  assert.equal(contacts.filter((c) => c.isPrimary).length, 1);
  assert.equal(contacts[0].name, "Jonas Musterbauer");

  await call("PUT", `/api/contacts/${zweiter.data.contact.id}`, { body: { mobile: "0170 1234561" } });
  assert.equal((await call("DELETE", `/api/contacts/${zweiter.data.contact.id}`)).status, 200);
  contacts = (await call("GET", `/api/customers/${musterbau.id}/contacts`)).data.contacts;
  assert.equal(contacts.length, 1);
  assert.equal((await call("DELETE", `/api/contacts/${zweiter.data.contact.id}`)).status, 404);
});

test("Löschen ist nur für Administratoren und landet im Papierkorb", async () => {
  assert.equal((await call("DELETE", `/api/customers/${praxis.id}`, { headers: USER })).status, 403);
  const del = await call("DELETE", `/api/customers/${praxis.id}`);
  assert.equal(del.status, 200);
  assert.ok(del.data.customer.deletedAt > 0);
  assert.equal((await call("GET", "/api/customers")).data.customers.length, 1);
  assert.equal((await call("GET", "/api/customers")).data.trashCount, 1);
  const trash = await call("GET", "/api/trash");
  assert.equal(trash.data.customers[0].id, praxis.id);
  assert.equal((await call("DELETE", `/api/customers/${praxis.id}`)).status, 409);
});

test("Wiederherstellen holt den Kunden aus dem Papierkorb zurück", async () => {
  assert.equal((await call("POST", `/api/customers/${praxis.id}/restore`, { headers: USER })).status, 403);
  const r = await call("POST", `/api/customers/${praxis.id}/restore`);
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.deletedAt, null);
  assert.equal((await call("GET", "/api/customers")).data.customers.length, 2);
  assert.equal((await call("POST", `/api/customers/${praxis.id}/restore`)).status, 409);
});

test("Tags: Vorschlagsliste mit Zählern, anlegen, umbenennen, löschen", async () => {
  const list = await call("GET", "/api/tags");
  const bau = list.data.tags.find((t) => t.name === "Bau");
  assert.equal(bau.count, 1);
  assert.equal(bau.color, "grau");

  assert.equal((await call("POST", "/api/tags", { body: { name: "Schlüsselkunde", color: "rot" } })).status, 201);
  assert.equal((await call("POST", "/api/tags", { body: { name: "schlüsselkunde" } })).status, 409);
  assert.equal((await call("POST", "/api/tags", { body: { name: "a,b" } })).status, 400);

  assert.equal((await call("PUT", "/api/tags/Bau", { body: { name: "Bauwesen", color: "gelb" } })).status, 200);
  const akte = await call("GET", `/api/customers/${musterbau.id}`);
  assert.ok(akte.data.customer.tags.includes("Bauwesen"));
  assert.ok(!akte.data.customer.tags.includes("Bau"));

  assert.equal((await call("DELETE", "/api/tags/Bauwesen")).status, 200);
  const after = await call("GET", `/api/customers/${musterbau.id}`);
  assert.deepEqual(after.data.customer.tags, ["Wartungsvertrag"]);
  assert.equal((await call("DELETE", "/api/tags/Bauwesen")).status, 404);
});

test("Einstellungen: Nummernkreis-Präfix wirkt auf den nächsten Kunden", async () => {
  assert.equal((await call("GET", "/api/settings")).data.numberPrefix, "K-");
  assert.equal((await call("PUT", "/api/settings", { body: { numberPrefix: "zu langes praefix" } })).status, 400);
  assert.equal((await call("PUT", "/api/settings", { body: { numberPrefix: "KD-" } })).data.numberPrefix, "KD-");
  const neu = await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner", city: "Stuttgart" } });
  assert.match(neu.data.customer.number, /^KD-\d+$/);
  await call("PUT", "/api/settings", { body: { numberPrefix: "K-" } });
});

test("Änderungsprotokoll: global und je Kunde", async () => {
  const global = await call("GET", "/api/changes");
  assert.ok(global.data.changes.length > 3);
  assert.ok(global.data.changes.every((c) => typeof c.summary === "string"));
  const perCustomer = await call("GET", `/api/changes?customerId=${musterbau.id}`);
  assert.ok(perCustomer.data.changes.length > 0);
  assert.ok(perCustomer.data.changes.every((c) => c.customerId === musterbau.id));
});

let purgeTarget;

test("Endgültig löschen: Kunde anlegen und deaktivieren als Ausgangslage", async () => {
  purgeTarget = (await call("POST", "/api/customers", { body: { name: "Alte Firma GmbH", city: "Ulm", email: "kontakt@alte-firma.example" } })).data.customer;
  const del = await call("DELETE", `/api/customers/${purgeTarget.id}`);
  assert.equal(del.status, 200);
});

test("Endgültig löschen ist nur für Administratoren", async () => {
  assert.equal((await call("POST", `/api/customers/${purgeTarget.id}/purge`, { headers: USER })).status, 403);
});

test("Endgültig löschen leert PII-Felder, behält Name/Nummer, erhöht die Version, und Restore danach ist 409", async () => {
  const r = await call("POST", `/api/customers/${purgeTarget.id}/purge`);
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.name, "Alte Firma GmbH");
  assert.equal(r.data.customer.number, purgeTarget.number);
  assert.equal(r.data.customer.email, null);
  assert.ok(r.data.customer.purgedAt > 0);
  assert.ok(r.data.customer.version > purgeTarget.version);

  assert.equal((await call("POST", `/api/customers/${purgeTarget.id}/restore`)).status, 409);
  assert.equal((await call("POST", `/api/customers/${purgeTarget.id}/purge`)).status, 409);
});

test("Endgültig gelöscht: Stammdaten und Ansprechpartner lassen sich nicht wieder eintragen", async () => {
  const INTERNAL = { "X-Internal-Auth": "test", "X-Origin-App": "tickets" };
  assert.equal((await call("PUT", `/api/customers/${purgeTarget.id}`, { body: { email: "neu@alte-firma.example" } })).status, 404);
  assert.equal((await call("POST", `/api/customers/${purgeTarget.id}/contacts`, { body: { name: "Paul Privat" } })).status, 404);
  assert.equal((await call("PUT", `/api/internal/customers/${purgeTarget.id}`, { body: { city: "Ulm" }, headers: INTERNAL })).status, 404);
  assert.equal((await call("POST", `/api/internal/customers/${purgeTarget.id}/contacts`, { body: { name: "Paul Privat" }, headers: INTERNAL })).status, 403, "intern gibt es keinen Schreibpfad für Ansprechpartner");
  const after = (await call("GET", `/api/customers/${purgeTarget.id}`)).data;
  assert.equal(after.customer.email, null);
  assert.equal(after.customer.city, null);
  assert.equal(after.contacts.length, 0);
});

test("CSRF: ändernde Anfragen von fremder Seite werden abgelehnt, interne und gleiche Origin nicht", async () => {
  const csv = "Name;Ort\nFremdimport GmbH;Ulm\n";
  assert.equal((await call("POST", "/api/import", { body: csv, contentType: "text/plain", headers: { ...AUTH, "Sec-Fetch-Site": "same-site" } })).status, 403);
  assert.equal((await call("POST", "/api/import", { body: csv, contentType: "text/plain", headers: { ...AUTH, Origin: "https://kunde.sites.example" } })).status, 403);
  assert.equal((await call("GET", "/api/customers?q=Fremdimport")).data.customers.length, 0);
  assert.equal((await call("POST", "/api/import?dryRun=1", { body: csv, contentType: "text/plain", headers: { ...AUTH, "Sec-Fetch-Site": "same-origin" } })).status, 200);
  // Lesen bleibt erlaubt; Server-zu-Server-Aufrufe unter /api/internal/* sind ausgenommen.
  assert.equal((await call("GET", "/api/customers", { headers: { ...AUTH, "Sec-Fetch-Site": "cross-site" } })).status, 200);
  const internal = await call("POST", "/api/internal/customers/match", { body: { name: "Intern GmbH" }, headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers", { "Sec-Fetch-Site": "cross-site" }) });
  assert.equal(internal.status, 200);
});

test("Einstellungen: Papierkorb-Frist liegt zwischen 7 und 365 Tagen, Vorgabe 30", async () => {
  assert.equal((await call("GET", "/api/settings")).data.trashDays, 30);
  assert.equal((await call("PUT", "/api/settings", { body: { trashDays: 6 } })).status, 400);
  assert.equal((await call("PUT", "/api/settings", { body: { trashDays: 366 } })).status, 400);
  const r = await call("PUT", "/api/settings", { body: { trashDays: 60 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.trashDays, 60);
  assert.equal((await call("GET", "/api/settings")).data.trashDays, 60);
  await call("PUT", "/api/settings", { body: { trashDays: 30 } });
});

test("Die Oberfläche wird ausgeliefert, unbekannte API-Pfade ergeben 404 JSON", async () => {
  const page = await call("GET", "/", { raw: true });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-app="customers"/);
  assert.equal((await call("GET", "/api/gibtsnicht")).status, 404);
});
