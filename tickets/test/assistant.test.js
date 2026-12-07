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
const { SYSTEM } = require("../lib/visibility");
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
  const ctx = assistant.buildContext(db, { scope: SYSTEM });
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

test("Nicht verwertbar: einmal mit „nur JSON“ nachgefragt — die zweite Antwort zählt", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  const seen = [];
  reply = (request) => {
    seen.push(request.messages[request.messages.length - 1].content);
    return seen.length === 1 ? "Gern! Hier mein Vorschlag:" : JSON.stringify({ understood: false, message: "Welcher Kunde?" });
  };
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Leg ein Ticket an" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.message, "Welcher Kunde?");
  assert.equal(seen.length, 2);
  assert.match(seen[1], /kein gültiges JSON/);
  // Ohne Kontingent kein zweiter Aufruf (retryAllowed → false).
  let calls = 0;
  const out = await assistant.interpret({
    message: "Tu was", ctx: assistant.buildContext(require("../lib/db").getDb(), { scope: SYSTEM }), callModel: async () => { calls += 1; return "kein JSON"; }, retryAllowed: () => false,
  });
  assert.equal(calls, 1);
  assert.match(out.body.message, /nicht verwertbar/);
});

// Direkt über assistant.interpret (nicht über HTTP): der Mengenbegrenzer der Route (15/min) wäre
// sonst nach den übrigen Tests dieser Datei erschöpft.
const direct = (message, callModel) => {
  const db = require("../lib/db").getDb();
  return assistant.interpret({
    message, ctx: assistant.buildContext(db, { scope: SYSTEM }), brandName: "X", callModel,
    read: { loadTicket: (id) => assistant.buildTicketContext(db, id, { scope: SYSTEM }), links: { know: "https://know.example.test" } },
  });
};

test("Interne Kennungen erscheinen nie im Text der Karte", async () => {
  let system = "";
  const card = await direct("Ticket für Musterbau", async (request) => {
    system = request.system;
    return JSON.stringify({ understood: true, action: "create_ticket", description: `Neues Ticket für Musterbau GmbH (customerId=${customerId}) anlegen`, params: { customerId, title: "Test" } });
  });
  assert.equal(card.body.description, "Neues Ticket für Musterbau GmbH anlegen");
  assert.match(system, /NIE interne IDs/);
  const ask = await direct("x", async () => JSON.stringify({ understood: false, message: `Meinst du ticketId=${ticketId}?` }));
  assert.doesNotMatch(ask.body.message, /ticketId=/);
});

test("Wissenseintrag aus einem gelösten Ticket der letzten 90 Tage geht; andere Lese-Aktionen fragen nicht „Zu welchem Ticket?“", async () => {
  const done = (await call("POST", "/api/tickets", { body: { customerId, title: "VPN bricht ab" } })).data;
  assert.equal((await call("PATCH", `/api/tickets/${done.id}`, { body: { status: "geloest" } })).status, 200);
  const ctx = assistant.buildContext(require("../lib/db").getDb(), { scope: SYSTEM });
  assert.ok(!ctx.ticketIds.includes(done.id));
  assert.ok(ctx.recentIds.includes(done.id));
  assert.ok(assistant.systemPrompt(ctx, "X", "").includes(`ticketId=${done.id} (T-${done.number}, geloest`), "steht auch ohne Übergabe-Katalog im Prompt");
  const k = await direct(`Wissenseintrag aus T-${done.number}`, async (request) => (/Aktions-Assistent/.test(request.system)
    ? JSON.stringify({ understood: true, action: "draft_knowledge", description: "Wissenseintrag", params: { ticketId: done.id } })
    : "Titel: VPN bricht ab\n\nLösung: Zertifikat erneuert."));
  assert.equal(k.body.understood, true);
  assert.ok(k.body.message.startsWith(`Entwurf eines Wissenseintrags aus T-${done.number}`), k.body.message);
  const s = await direct(`Fasse T-${done.number} zusammen`, async () => JSON.stringify({ understood: true, action: "summarize_ticket", description: "Zusammenfassung", params: { ticketId: done.id } }));
  assert.equal(s.body.understood, false);
  assert.ok(s.body.message.startsWith(`T-${done.number} ist bereits gelöst`), s.body.message);
  // Älter als 90 Tage: nicht im Kontext.
  const old = assistant.buildContext(require("../lib/db").getDb(), { scope: SYSTEM, now: Date.now() + 91 * 86400000 });
  assert.ok(!old.recentIds.includes(done.id));
  const unknown = await direct("Wissenseintrag aus T-9", async () => JSON.stringify({ understood: true, action: "draft_knowledge", description: "x", params: { ticketId: 999999 } }));
  assert.match(unknown.body.message, /Zu welchem Ticket/);
});
