// Ticket-Vorlagen und Checklisten: Vorlage pflegen (nur Administratoren), Ticket aus Vorlage
// (Tags und Checkliste werden übernommen), Punkte abhaken.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-tpl-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");

let server;
let base;
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };
const USER = { ...ADMIN, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

let customerId;
let tagId;
let templateId;
let ticketId;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  // /api/me trägt die Nutzer in users_seen ein — daher kommen die Klarnamen in Antworten.
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  tagId = (await call("POST", "/api/tags", { body: { name: "Onboarding", color: "gruen" } })).data.id;
});
after(() => server.close());

test("Vorlage anlegen: Pflichtfelder, nur Admin, 409 bei gleichem Namen", async () => {
  assert.equal((await call("POST", "/api/templates", { body: { title: "ohne Namen" } })).status, 400);
  assert.equal((await call("POST", "/api/templates", { body: { name: "X" } })).status, 400);
  assert.equal((await call("POST", "/api/templates", { body: { name: "X", title: "Y" }, headers: USER })).status, 403);
  const r = await call("POST", "/api/templates", {
    body: {
      name: "Neuer Mitarbeiter",
      title: "Arbeitsplatz für neue Kollegin einrichten",
      description: "Bitte Name, Abteilung und Starttermin ergänzen.",
      priority: "normal",
      category: "Änderung",
      tagIds: [tagId],
      checklist: ["Benutzerkonto anlegen", "Postfach einrichten", "Notebook vorbereiten", "Telefon zuweisen"],
    },
  });
  assert.equal(r.status, 201);
  templateId = r.data.id;
  assert.equal((await call("POST", "/api/templates", { body: { name: "Neuer Mitarbeiter", title: "Z" } })).status, 409);
});

test("Vorlage lesen: Tags aufgelöst, Checkliste als Liste", async () => {
  const t = (await call("GET", `/api/templates/${templateId}`)).data;
  assert.equal(t.name, "Neuer Mitarbeiter");
  assert.equal(t.checklist.length, 4);
  assert.deepEqual(t.tagIds, [tagId]);
  assert.deepEqual(t.tags.map((x) => x.name), ["Onboarding"]);
  const list = await call("GET", "/api/templates", { headers: USER });
  assert.equal(list.status, 200);
  assert.equal(list.data.templates.length, 1);
});

test("Vorlage prüft Grenzen: höchstens 50 Punkte, unbekannte Priorität abgelehnt", async () => {
  const many = await call("POST", "/api/templates", { body: { name: "Zu lang", title: "T", checklist: new Array(51).fill("Punkt") } });
  assert.equal(many.status, 400);
  assert.match(many.data.error, /50/);
  assert.equal((await call("POST", "/api/templates", { body: { name: "Falsch", title: "T", priority: "dringend" } })).status, 400);
});

test("Ticket aus Vorlage: Tags und Checkliste werden übernommen, Verlauf hält es fest", async () => {
  const r = await call("POST", "/api/tickets", {
    body: { customerId, title: "Arbeitsplatz für neue Kollegin einrichten", description: "Start am 1.10.", category: "Änderung", templateId },
  });
  assert.equal(r.status, 201);
  ticketId = r.data.id;
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.deepEqual(t.tags.map((x) => x.name), ["Onboarding"]);
  assert.equal(t.checklist.length, 4);
  assert.equal(t.checklistDone, 0);
  assert.equal(t.checklist[0].text, "Benutzerkonto anlegen");
  assert.equal(t.checklist[0].done, false);
  assert.ok(t.events.some((e) => e.kind === "template" && e.payload.name === "Neuer Mitarbeiter"));
});

test("Unbekannte Vorlage beim Anlegen: 404, kein halbes Ticket", async () => {
  const before = (await call("GET", "/api/tickets")).data.total;
  assert.equal((await call("POST", "/api/tickets", { body: { customerId, title: "X", templateId: 99999 } })).status, 404);
  assert.equal((await call("GET", "/api/tickets")).data.total, before);
});

test("Checkliste: Punkt hinzufügen, abhaken (mit Name), wieder öffnen, löschen", async () => {
  assert.equal((await call("POST", `/api/tickets/${ticketId}/checklist`, { body: { text: "" } })).status, 400);
  const added = await call("POST", `/api/tickets/${ticketId}/checklist`, { body: { text: "Einweisung terminieren" }, headers: USER });
  assert.equal(added.status, 201);
  assert.equal(added.data.checklist.length, 5);
  const item = added.data.checklist[0];

  const done = await call("PATCH", `/api/checklist/${item.id}`, { body: { done: true }, headers: USER });
  assert.equal(done.status, 200);
  assert.equal(done.data.checklist[0].done, true);
  assert.equal(done.data.checklist[0].doneBy, "b.keller");
  assert.equal(done.data.checklist[0].doneByName, "Ben Keller");
  assert.ok(done.data.checklist[0].doneAt > 0);
  assert.equal((await call("GET", `/api/tickets/${ticketId}`)).data.checklistDone, 1);

  const reopened = await call("PATCH", `/api/checklist/${item.id}`, { body: { done: false } });
  assert.equal(reopened.data.checklist[0].done, false);
  assert.equal(reopened.data.checklist[0].doneAt, null);

  assert.equal((await call("PATCH", `/api/checklist/${item.id}`, { body: {} })).status, 400);
  const renamed = await call("PATCH", `/api/checklist/${item.id}`, { body: { text: "Benutzerkonto und Gruppen anlegen" } });
  assert.equal(renamed.data.checklist[0].text, "Benutzerkonto und Gruppen anlegen");

  const deleted = await call("DELETE", `/api/checklist/${item.id}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.checklist.length, 4);
  assert.equal((await call("DELETE", `/api/checklist/${item.id}`)).status, 404);
});

test("Vorlage ändern und löschen; bereits angelegte Tickets bleiben unberührt", async () => {
  assert.equal((await call("PUT", `/api/templates/${templateId}`, { body: { name: "Onboarding", title: "Arbeitsplatz einrichten", checklist: ["Nur ein Punkt"] } })).status, 200);
  assert.equal((await call("GET", `/api/templates/${templateId}`)).data.checklist.length, 1);
  assert.equal((await call("GET", `/api/tickets/${ticketId}`)).data.checklist.length, 4);
  assert.equal((await call("DELETE", `/api/templates/${templateId}`, { headers: USER })).status, 403);
  assert.equal((await call("DELETE", `/api/templates/${templateId}`)).status, 200);
  assert.equal((await call("GET", `/api/templates/${templateId}`)).status, 404);
  assert.equal((await call("GET", `/api/tickets/${ticketId}`)).data.checklist.length, 4);
});
