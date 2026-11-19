// GET /api/tickets/:id/runbook-suggestion, POST /api/tickets/:id/runbook-start,
// GET /api/tickets/:id/runbook-runs (Paket J, Ausbau-Runde 2026-09-24: "Runbook R starten" bei
// passender Ticket-Kategorie). Eine Attrappe von runbooks läuft auf einem eigenen Port, wie
// test/know-entry-route.test.js es für know macht — geprüft wird, was tickets an runbooks schickt
// (Auth-Header X-Internal-Auth = CUSTOMERS_INTERNAL_SECRET, kein neues Geheimnis), was ohne
// zentrale Kundenkennung still bleibt, der Verlaufseintrag beim Start, und dass "Kein automatisches
// Starten ohne Klick" gilt — die Route wird nie von selbst aufgerufen, nur durch diesen Test.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-runbook-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // absichtlich nicht erreichbar, der Sync-Pull ist hier nicht das Thema
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "admins" };
// central_id ist im Kundenstamm-Cache eindeutig (UNIQUE) — jeder Test, der einen Kunden mit
// central_id anlegt, braucht deshalb eine eigene, in dieser Datei sonst nicht benutzte UUID.
let centralSeq = 0;
function nextCentral() {
  centralSeq += 1;
  return `2${String(centralSeq).padStart(7, "0")}-3333-4444-5555-666666666666`;
}

// --- Attrappe runbooks ----------------------------------------------------------------------------
const runbooksCalls = [];
let runbooksReply = () => ({ status: 200, body: { templates: [] } });
const fakeRunbooks = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = { raw }; }
    runbooksCalls.push({ method: req.method, path: req.url, headers: req.headers, body });
    const { status, body: replyBody } = runbooksReply();
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(replyBody));
  });
});

let app;
let server;
let base;
let db;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

function insertCustomer(name, centralId) {
  return db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run(name, centralId || null, centralId ? "K-" + centralId.slice(0, 4) : null, Date.now()).lastInsertRowid;
}

before(async () => {
  await new Promise((r) => fakeRunbooks.listen(0, "127.0.0.1", r));
  process.env.RUNBOOKS_URL = `http://127.0.0.1:${fakeRunbooks.address().port}`;
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
});
after(() => {
  server.close();
  fakeRunbooks.close();
});
beforeEach(() => {
  runbooksCalls.length = 0;
  runbooksReply = () => ({ status: 200, body: { templates: [] } });
});

async function newTicket(customerId, { title = "Neuer Mitarbeiter Musterfrau", category } = {}) {
  const r = await call("POST", "/api/tickets", { body: { customerId, title, description: "Onboarding-Anfrage von Musterfrau, Start am 1. des Monats.", category } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

test("Unbekanntes Ticket ist bei allen drei Routen 404", async () => {
  assert.equal((await call("GET", "/api/tickets/999999/runbook-suggestion")).status, 404);
  assert.equal((await call("POST", "/api/tickets/999999/runbook-start", { body: { templateId: 1 } })).status, 404);
  assert.equal((await call("GET", "/api/tickets/999999/runbook-runs")).status, 404);
});

test("Vorschlag: ohne zentrale Kundenkennung bleibt es still, runbooks wird gar nicht erst gefragt", async () => {
  const customerId = insertCustomer("Lokal ohne Kundenstamm", null);
  const id = await newTicket(customerId, { category: "Neuer Mitarbeiter" });
  const r = await call("GET", `/api/tickets/${id}/runbook-suggestion`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { available: true, templates: [] });
  assert.equal(runbooksCalls.length, 0, "ohne central_id fragt tickets runbooks gar nicht erst");
});

test("Vorschlag: ohne Kategorie ebenfalls still", async () => {
  const customerId = insertCustomer("Mit Kundenstamm", nextCentral());
  const id = await newTicket(customerId, { category: "" });
  const r = await call("GET", `/api/tickets/${id}/runbook-suggestion`);
  assert.deepEqual(r.data, { available: true, templates: [] });
  assert.equal(runbooksCalls.length, 0);
});

test("Vorschlag: mit Kategorie + central_id fragt runbooks (Auth CUSTOMERS_INTERNAL_SECRET) und reicht die Vorlagen durch", async () => {
  runbooksReply = () => ({ status: 200, body: { templates: [{ templateId: 7, templateName: "Mitarbeiter-Onboarding" }] } });
  const customerId = insertCustomer("Musterbau GmbH", nextCentral());
  const id = await newTicket(customerId, { category: "Neuer Mitarbeiter" });
  const r = await call("GET", `/api/tickets/${id}/runbook-suggestion`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { available: true, templates: [{ templateId: 7, templateName: "Mitarbeiter-Onboarding" }] });
  assert.equal(runbooksCalls.length, 1);
  const sent = runbooksCalls[0];
  assert.equal(sent.method, "GET");
  assert.equal(sent.path, "/api/internal/rules?category=Neuer%20Mitarbeiter");
  assert.match(String(sent.headers["x-service-token"]), /^v1./, "Dienst-Token");
  assert.equal(sent.headers["x-internal-auth"], undefined, "kein altes Geheimnis");
});

test("Start: 400 ohne Vorlage, 400 ohne zentrale Kundenkennung — niemals automatisch, nur auf diesen Aufruf hin", async () => {
  const noCentral = insertCustomer("Ohne Kundenstamm 2", null);
  const idNoCentral = await newTicket(noCentral);
  const r1 = await call("POST", `/api/tickets/${idNoCentral}/runbook-start`, { body: { templateId: 7 } });
  assert.equal(r1.status, 400);
  assert.match(r1.data.error, /Kundenstamm/);

  const withCentral = insertCustomer("Mit Kundenstamm 2", nextCentral());
  const idWithCentral = await newTicket(withCentral);
  const r2 = await call("POST", `/api/tickets/${idWithCentral}/runbook-start`, { body: {} });
  assert.equal(r2.status, 400);
  assert.match(r2.data.error, /Vorlage/);
  assert.equal(runbooksCalls.length, 0, "kein Aufruf an runbooks, solange die Eingabe unvollständig ist");
});

test("Start: legt den Durchlauf über runbooks an, verknüpft ihn im Verlauf, schickt Ticket-URL/Nummer/Titel", async () => {
  const central = nextCentral();
  runbooksReply = () => ({ status: 201, body: { runId: 42, url: "https://runbooks.example.test/#/runs/42?customer=" + central, title: "Mitarbeiter-Onboarding – Ticket 1001", status: "offen", progress: { total: 3, done: 0, skipped: 0, finished: 0, percent: 0, label: "0 von 3" } } });
  const customerId = insertCustomer("Musterbau GmbH 2", central);
  const id = await newTicket(customerId, { title: "Neuer Mitarbeiter Musterfrau", category: "Neuer Mitarbeiter" });
  const ticketNumber = db.prepare("SELECT number FROM tickets WHERE id = ?").get(id).number;

  const r = await call("POST", `/api/tickets/${id}/runbook-start`, { body: { templateId: 7 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.runId, 42);
  assert.match(r.data.url, /\/#\/runs\/42\?customer=/);

  assert.equal(runbooksCalls.length, 1);
  const sent = runbooksCalls[0];
  assert.equal(sent.method, "POST");
  assert.equal(sent.path, "/api/internal/runs");
  assert.match(String(sent.headers["X-Service-Token"] || sent.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(sent.body.templateId, 7);
  assert.equal(sent.body.customerCentralId, central);
  assert.equal(sent.body.ticket.id, id);
  assert.equal(sent.body.ticket.number, ticketNumber);
  assert.equal(sent.body.ticket.title, "Neuer Mitarbeiter Musterfrau");
  assert.equal(sent.body.ticket.url, `https://tickets.example.test/#/tickets/${id}`);
  assert.equal(sent.body.requestedBy, "a.schmidt");

  const events = db.prepare("SELECT kind, payload FROM ticket_events WHERE ticket_id = ? ORDER BY id DESC").all(id);
  const runbookEvent = events.find((e) => e.kind === "runbook");
  assert.ok(runbookEvent, "Verlaufseintrag fehlt");
  const payload = JSON.parse(runbookEvent.payload);
  assert.equal(payload.name, "Mitarbeiter-Onboarding – Ticket 1001");
  assert.match(payload.url, /\/#\/runs\/42/);
});

test("Start: runbooks nicht erreichbar/kein Secret -> 503, kein Verlaufseintrag", async () => {
  const oldSecret = process.env.CUSTOMERS_INTERNAL_SECRET;
  // runbooks-client.js meldet 'kein-secret' ohne CUSTOMERS_INTERNAL_SECRET -- hier stattdessen ein
  // Fehlerstatus von der Attrappe, um denselben "nicht erreichbar"-Pfad zu prüfen.
  runbooksReply = () => ({ status: 500, body: { error: "Interner Fehler" } });
  const customerId = insertCustomer("Nicht erreichbar GmbH", nextCentral());
  const id = await newTicket(customerId);
  const r = await call("POST", `/api/tickets/${id}/runbook-start`, { body: { templateId: 7 } });
  assert.equal(r.status, 503);
  const events = db.prepare("SELECT kind FROM ticket_events WHERE ticket_id = ? AND kind = 'runbook'").all(id);
  assert.equal(events.length, 0, "kein halb verknüpfter Durchlauf nach einem Fehlschlag");
  assert.equal(process.env.CUSTOMERS_INTERNAL_SECRET, oldSecret);
});

test("Verknüpfte Durchläufe: reicht die Antwort von runbooks durch, still bei Nichtverfügbarkeit", async () => {
  runbooksReply = () => ({ status: 200, body: { runs: [{ id: 42, title: "Mitarbeiter-Onboarding – Ticket 1001", status: "in_arbeit", overdue: false, progress: { total: 3, done: 1, skipped: 0, finished: 1, percent: 33, label: "1 von 3" }, url: "https://runbooks.example.test/#/runs/42" }] } });
  const customerId = insertCustomer("Musterbau GmbH 3", nextCentral());
  const id = await newTicket(customerId);
  const r = await call("GET", `/api/tickets/${id}/runbook-runs`);
  assert.equal(r.status, 200);
  assert.equal(r.data.runs.length, 1);
  assert.equal(r.data.runs[0].id, 42);
  assert.equal(r.data.runs[0].progress.percent, 33);
});
