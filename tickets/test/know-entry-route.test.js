// POST /api/tickets/:id/know-entry ("Als Wissensartikel übernehmen", Mehr-Menü eines gelösten/
// geschlossenen Tickets, Ausbau-Playbook Paket B "know-aus-ticket"). Eine Attrappe von know läuft
// auf einem eigenen Port; geprüft wird der Statusschutz, der an know geschickte Ausschnitt (nie
// Zeitbuchungen/Anhänge, Kunde nur mit zentraler ID+Name), die Verknüpfung (Idempotenz über
// know_entry_id, Verlaufseintrag) und die Fehlerantwort, wenn know scheitert. Gleiche Bauart wie
// test/central-mail.test.js (fremde App als http.createServer-Attrappe) bzw. test/events.test.js
// (schlanker Aufbau, direkte DB-Inserts statt über die API).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-know-entry-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // absichtlich nicht erreichbar, der Sync-Pull ist hier nicht das Thema
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "admins" };
const CENTRAL = "11111111-2222-3333-4444-555555555555";

// --- Attrappe know -------------------------------------------------------------------------------
const knowCalls = [];
let knowReply = () => ({ status: 200, body: { entry: { id: 900, title: "Draht – Problem", url: "https://know.example.test/?entry=900" } } });
const fakeKnow = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = { raw }; }
    knowCalls.push({ method: req.method, path: req.url, headers: req.headers, body });
    const { status, body: replyBody } = knowReply();
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(replyBody));
  });
});

let app;
let server;
let base;
let db;
let knowPort;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  await app.settleFollowUps();
  return { status: res.status, data };
}

function insertCustomer(name, centralId) {
  return db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run(name, centralId || null, centralId ? "K-" + centralId.slice(0, 4) : null, Date.now()).lastInsertRowid;
}

before(async () => {
  await new Promise((r) => fakeKnow.listen(0, "127.0.0.1", r));
  knowPort = fakeKnow.address().port;
  process.env.KNOW_URL = `http://127.0.0.1:${knowPort}`;
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
});
after(() => {
  server.close();
  fakeKnow.close();
});
beforeEach(() => {
  knowCalls.length = 0;
  knowReply = () => ({ status: 200, body: { entry: { id: 900, title: "Draht – Problem", url: "https://know.example.test/?entry=900" } } });
});

async function newTicket(customerId, { title = "Drucker druckt nicht mehr" } = {}) {
  const r = await call("POST", "/api/tickets", { body: { customerId, title, description: "Der Drucker im OG zeigt einen Papierstau, der sich nicht beheben lässt." } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

test("Nur gelöste oder geschlossene Tickets lassen sich übernehmen", async () => {
  const customerId = insertCustomer("Frisch GmbH", null);
  const id = await newTicket(customerId);
  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /gelöste oder geschlossene/);
  assert.equal(knowCalls.length, 0, "know darf bei einem offenen Ticket gar nicht erst gefragt werden");
});

test("Happy Path mit Kunde: Beschreibung + Kommentar gehen an know, nie Zeitbuchungen -- Sichtbarkeit/Verknüpfung/Verlauf", async () => {
  const customerId = insertCustomer("Musterbau GmbH", CENTRAL);
  const id = await newTicket(customerId, { title: "3CX – Trunk registriert sich nicht" });
  await call("POST", `/api/tickets/${id}/comments`, { body: { body: "Neustart des Trunks hat das Problem behoben, danach wieder erreichbar.", internal: false } });
  // Eine Tätigkeit (Zeitbuchung) am selben Ticket -- darf im Payload an know NICHT auftauchen.
  await call("POST", `/api/tickets/${id}/time`, { body: { minutes: 30, workedOn: "2026-09-24", description: "Trunk neu gestartet" } });
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });

  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.entry, { id: 900, url: "https://know.example.test/?entry=900" });
  assert.equal(knowCalls.length, 1);

  const sent = knowCalls[0];
  assert.equal(sent.path, "/api/internal/entries/from-ticket");
  assert.match(String(sent.headers["X-Service-Token"] || sent.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(sent.headers["x-origin-app"], undefined, "kein alter Absendername");
  assert.equal(sent.body.title, "3CX – Trunk registriert sich nicht");
  assert.match(sent.body.description, /Papierstau|Trunk/); // aus newTicket()'s description
  assert.equal(sent.body.comments.length, 1, "genau der eine Kommentar, keine Zeitbuchung");
  assert.match(sent.body.comments[0].body, /Neustart des Trunks/);
  assert.deepEqual(sent.body.customer, { centralId: CENTRAL, name: "Musterbau GmbH" });
  assert.equal(sent.body.ticket.number, db.prepare("SELECT number FROM tickets WHERE id = ?").get(id).number);
  // Kein Feld für Anhänge/Zeitbuchungen im Payload überhaupt vorgesehen.
  assert.equal(sent.body.attachments, undefined);
  assert.equal(sent.body.timeEntries, undefined);

  const row = db.prepare("SELECT know_entry_id, know_entry_url FROM tickets WHERE id = ?").get(id);
  assert.equal(row.know_entry_id, 900);
  assert.equal(row.know_entry_url, "https://know.example.test/?entry=900");
  const events = db.prepare("SELECT kind, payload FROM ticket_events WHERE ticket_id = ? ORDER BY id DESC").all(id);
  const known = events.find((e) => e.kind === "know_entry");
  assert.ok(known, "Verlaufseintrag fehlt");
  assert.deepEqual(JSON.parse(known.payload), { entryId: 900, title: "Draht – Problem" });
});

test("Ohne central_id am Kunden schickt tickets kein customer-Feld", async () => {
  const customerId = insertCustomer("Lokal ohne Kundenstamm", null);
  const id = await newTicket(customerId);
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geschlossen" } });
  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(knowCalls[0].body.customer, null);
});

test("Zweiter Aufruf: tickets schickt die gemerkte Eintragsnummer, know gibt denselben zurück — kein neuer Verlaufseintrag", async () => {
  const customerId = insertCustomer("Wiederholung GmbH", null);
  const id = await newTicket(customerId);
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });
  const first = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(first.status, 200);
  const callsBefore = knowCalls.length;
  assert.equal(knowCalls[callsBefore - 1].body.existingEntryId, null);
  const second = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(second.status, 200);
  assert.deepEqual(second.data.entry, first.data.entry);
  assert.equal(knowCalls[knowCalls.length - 1].body.existingEntryId, 900);
  const events = db.prepare("SELECT kind FROM ticket_events WHERE ticket_id = ? AND kind = 'know_entry'").all(id);
  assert.equal(events.length, 1, "kein zweiter Verlaufseintrag");
});

test("In know gelöschter Artikel: neuer Eintrag wird verknüpft statt eines toten Links", async () => {
  const customerId = insertCustomer("Neu verknüpft GmbH", null);
  const id = await newTicket(customerId);
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });
  await call("POST", `/api/tickets/${id}/know-entry`);
  const prev = knowReply;
  knowReply = () => ({ status: 200, body: { entry: { id: 901, title: "Neu", url: "https://know.example.test/?entry=901" } } });
  try {
    const r = await call("POST", `/api/tickets/${id}/know-entry`);
    assert.equal(r.status, 200);
    assert.equal(r.data.entry.id, 901);
    assert.equal(db.prepare("SELECT know_entry_id FROM tickets WHERE id = ?").get(id).know_entry_id, 901);
  } finally {
    knowReply = prev;
  }
});

test("Scheitert know, bekommt der Nutzer eine verständliche Fehlermeldung statt eines stillen Fehlschlags", async () => {
  knowReply = () => ({ status: 500, body: { error: "Anlegen fehlgeschlagen" } });
  const customerId = insertCustomer("Fehlerfall GmbH", null);
  const id = await newTicket(customerId);
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });
  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 502);
  assert.ok(r.data.error);
  const row = db.prepare("SELECT know_entry_id FROM tickets WHERE id = ?").get(id);
  assert.equal(row.know_entry_id, null, "kein halb verknüpftes Ticket nach einem Fehlschlag");
});

test("Unbekanntes Ticket ist 404", async () => {
  const r = await call("POST", `/api/tickets/999999/know-entry`);
  assert.equal(r.status, 404);
});
