// Assistent: propose-then-confirm mit gemocktem Modell — es geht nie ein Aufruf ins Netz.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-assistant-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const assistant = require("../lib/assistant");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let app;
let server;
let base;
let customerId;
let ticketId;
let lastRequest = null;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

// Das „Modell": liefert genau den Text, den der Test gerade vorgibt.
let reply = "";
function mockModel() {
  return async (request) => {
    lastRequest = request;
    return typeof reply === "function" ? reply(request) : reply;
  };
}

before(async () => {
  app = createApp();
  app.setAssistantModel(mockModel());
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht" } })).data.id;
});
after(() => server.close());

test("Ohne ANTHROPIC_API_KEY antwortet der Assistent mit 503 und einer Meldung", async () => {
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Leg ein Ticket an" } });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /ANTHROPIC_API_KEY/);
});

test("parseModelJson: Codezaun, Vorrede und abgeschnittene Ausgabe", () => {
  assert.deepEqual(assistant.parseModelJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(assistant.parseModelJson('Klar! {"a":2} Viel Erfolg'), { a: 2 });
  assert.equal(assistant.parseModelJson('{"a":'), null);
  assert.equal(assistant.parseModelJson("[1,2,3]"), null);
});

test("Der Kontext nennt nur Kennungen und Namen, keine Beschreibungen oder Melderdaten", () => {
  const db = require("../lib/db").getDb();
  const ctx = assistant.buildContext(db);
  assert.ok(ctx.customerIds.includes(customerId));
  assert.ok(ctx.ticketIds.includes(ticketId));
  const text = assistant.contextText(ctx);
  assert.match(text, /customerId=/);
  assert.match(text, /ticketId=/);
  assert.ok(!text.includes("reporter"), "Melderdaten gehören nicht in den Kontext");
});

test("Vorschlag „Ticket anlegen“: Pfad und Rumpf kommen aus der Aktionstabelle, nicht aus dem Modell", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({
    understood: true, action: "create_ticket", description: "Neues Ticket für Musterbau GmbH anlegen",
    // Das Modell versucht, einen eigenen Pfad unterzuschieben — er darf nirgends ankommen.
    api: { method: "DELETE", path: "/api/customers/1" },
    params: { customerId, title: "Bildschirm bleibt schwarz", priority: "hoch", boesartig: "wird verworfen" },
  });
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Neues Ticket für Musterbau: Bildschirm bleibt schwarz, hohe Priorität" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.understood, true);
  assert.deepEqual(r.data.api, { method: "POST", path: "/api/tickets" });
  assert.deepEqual(r.data.params, { customerId, title: "Bildschirm bleibt schwarz", priority: "hoch" });
  assert.equal(r.data.description, "Neues Ticket für Musterbau GmbH anlegen");
});

test("Vorschlag „Status setzen“: die Kennung steht im Pfad, nicht im Rumpf", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: true, action: "set_status", description: "Ticket auf gelöst setzen", params: { ticketId, status: "geloest" } });
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Setz T-1001 auf gelöst" } });
  assert.deepEqual(r.data.api, { method: "PATCH", path: `/api/tickets/${ticketId}` });
  assert.deepEqual(r.data.params, { status: "geloest" });
});

test("Vorschlag „Zeit erfassen“: Minuten werden geprüft", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: true, action: "log_time", description: "30 Minuten erfassen", params: { ticketId, minutes: 30, description: "Fernwartung" } });
  const ok = await call("POST", "/api/assistant/interpret", { body: { message: "Buch 30 Minuten auf T-1001" } });
  assert.deepEqual(ok.data.api, { method: "POST", path: `/api/tickets/${ticketId}/time` });
  assert.deepEqual(ok.data.params, { minutes: 30, description: "Fernwartung" });

  reply = JSON.stringify({ understood: true, action: "log_time", description: "Zu viel", params: { ticketId, minutes: 5000 } });
  const tooMuch = await call("POST", "/api/assistant/interpret", { body: { message: "Buch 5000 Minuten" } });
  assert.equal(tooMuch.data.understood, false);
  assert.match(tooMuch.data.message, /ungültige/);
});

test("Erfundene Kennungen werden abgelehnt, nicht ausgeführt", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: true, action: "set_status", description: "Erfundenes Ticket schließen", params: { ticketId: 999999, status: "geschlossen" } });
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Schließ Ticket 999999" } });
  assert.equal(r.data.understood, false);
  assert.equal(r.data.api, undefined);
});

test("„Ticket suchen“ ist lesend: Antwort als Text, ohne Bestätigungskarte", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: true, action: "search_tickets", description: "Suche", params: { q: "Drucker" } });
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Welche Tickets gibt es zu Drucker?" } });
  assert.equal(r.data.understood, true);
  assert.equal(r.data.api, undefined);
  assert.equal(r.data.source, "tickets");
  assert.match(r.data.message, /T-1001/);
  assert.match(r.data.message, /Drucker druckt nicht/);
});

test("Unverwertbare Modellausgabe und leere Nachricht enden freundlich, nicht als 500", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = "Ich bin leider kein JSON.";
  const broken = await call("POST", "/api/assistant/interpret", { body: { message: "Tu was" } });
  assert.equal(broken.status, 200);
  assert.equal(broken.data.understood, false);
  assert.match(broken.data.message, /nicht verwertbar/);

  const empty = await call("POST", "/api/assistant/interpret", { body: { message: "   " } });
  assert.equal(empty.status, 400);

  reply = () => { throw new Error("Modell nicht erreichbar"); };
  const down = await call("POST", "/api/assistant/interpret", { body: { message: "Tu was" } });
  assert.equal(down.status, 500);
  assert.equal(down.data.understood, false);
  assert.ok(!JSON.stringify(down.data).includes("nicht erreichbar"), "interne Fehlermeldung darf nicht nach außen");
});

test("Der Verlauf wird auf sechs Züge gekürzt und die Rollen normalisiert", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: false, message: "Was genau?" });
  const history = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "system" : "assistant", content: `Zug ${i}` }));
  await call("POST", "/api/assistant/interpret", { body: { message: "Hilf mir", history } });
  // sechs Verlaufszüge plus die aktuelle Nachricht
  assert.equal(lastRequest.messages.length, 7);
  assert.ok(lastRequest.messages.every((m) => m.role === "user" || m.role === "assistant"));
  assert.equal(lastRequest.messages[6].content, "Hilf mir");
});
