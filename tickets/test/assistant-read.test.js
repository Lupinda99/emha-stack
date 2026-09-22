// Assistent, lesende Fähigkeiten (Vertrag 2.4): Zusammenfassen, Antwort entwerfen, Wissenseintrag
// vorbereiten, Runbook-Verweis, ähnliche Tickets. Eigene Datei, damit die Bremse des
// Assistenten-Endpunkts (15 Aufrufe je Minute) nicht mit test/assistant.test.js geteilt wird.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-assistant-read-"));
process.env.INTERNAL_SECRET = "test";
process.env.DOMAIN = "example.test";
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

let reply = "";
before(async () => {
  app = createApp();
  app.setAssistantModel(async (request) => {
    lastRequest = request;
    return typeof reply === "function" ? reply(request) : reply;
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht", description: "Gibt keine Seiten aus." } })).data.id;
});
after(() => server.close());

// --- Lesende Fähigkeiten (Vertrag 2.4) -----------------------------------------------------------
// Das Modell wird zweimal befragt: einmal zum Weichenstellen (JSON), einmal für den Text. Der
// Mock unterscheidet beides an der Systemanweisung.
function routeThen(route, answer) {
  return (request) => (request.system.startsWith("Du bist ein Aktions-Assistent") ? JSON.stringify(route) : answer);
}

test("summarize_ticket: an die Modell-API geht nur dieses eine Ticket, keine Kundenliste", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = routeThen({ understood: true, action: "summarize_ticket", params: { ticketId } }, "Der Drucker gibt keine Seiten aus. Nächster Schritt: Toner prüfen.");
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Fasse T-1001 zusammen" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.understood, true);
  assert.equal(r.data.api, undefined, "lesend heißt: keine Bestätigungskarte");
  assert.match(r.data.message, /Toner prüfen/);
  // Der zweite Aufruf trug nur das Ticket — kein „customerId=“-Verzeichnis, keine Fremdtickets.
  const user = lastRequest.messages[0].content;
  assert.match(user, /Ticket: T-\d+/);
  assert.ok(!user.includes("customerId="), "die Kundenliste darf nicht mitgeschickt werden");
  assert.ok(!user.includes("ticketId="), "andere Tickets dürfen nicht mitgeschickt werden");
});

test("draft_reply entwirft nur — gesendet wird nichts", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = routeThen({ understood: true, action: "draft_reply", params: { ticketId } }, "Guten Tag,\n\nwir prüfen das.\n\nViele Grüße");
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Formuliere eine Antwort an den Kunden zu T-1001" } });
  assert.equal(r.data.api, undefined);
  assert.match(r.data.message, /gesendet wurde nichts/i);
  assert.match(r.data.message, /Viele Grüße/);
  // Absätze bleiben erhalten (die Vorschlags-Normalisierung würde sie schlucken).
  assert.ok(r.data.message.includes("\n\n"));
});

test("draft_knowledge hängt Titel, Ticketnummer und Kunde an den know-Link", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = routeThen({ understood: true, action: "draft_knowledge", params: { ticketId } }, "Titel: Drucker gibt keine Seiten aus\n\nSymptom: …\nLösung: …");
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Bereite einen Wissenseintrag aus T-1001 vor" } });
  assert.match(r.data.message, /title=Drucker\+gibt\+keine\+Seiten\+aus|title=Drucker%20gibt/);
  assert.match(r.data.message, /fromTicket=\d+/);
});

test("suggest_runbook rät nicht, sondern verweist auf das Runbook-Modul", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  let modelCalls = 0;
  reply = (request) => {
    modelCalls += 1;
    return JSON.stringify({ understood: true, action: "suggest_runbook", params: { ticketId } });
  };
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Welches Runbook passt zu T-1001?" } });
  assert.equal(modelCalls, 1, "ohne Katalog braucht es keinen zweiten Modellaufruf");
  assert.match(r.data.message, /rate deshalb nicht/);
  assert.match(r.data.message, /runbooks\./);
});

test("find_similar sucht in der Datenbank statt im Modell", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: true, action: "find_similar", params: { q: "Drucker" } });
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Ähnliche Tickets zu „Drucker druckt nicht“" } });
  assert.match(r.data.message, /ähnliche Tickets zu „Drucker“/);
  assert.match(r.data.message, /Drucker druckt nicht/);
});

test("Eine lesende Fähigkeit auf einem erfundenen Ticket wird abgelehnt", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  reply = JSON.stringify({ understood: true, action: "summarize_ticket", params: { ticketId: 999999 } });
  const r = await call("POST", "/api/assistant/interpret", { body: { message: "Fasse T-999999 zusammen" } });
  assert.equal(r.data.understood, false);
  assert.match(r.data.message, /Ticketnummer/);
});

test("Das Profil nennt die Fähigkeiten, die der Assistent wirklich hat", () => {
  const keys = assistant.PROFILE.capabilities.map((c) => c.key);
  for (const key of Object.keys(assistant.READ_ACTIONS)) assert.ok(keys.includes(key), `${key} fehlt im Profil`);
  for (const key of Object.keys(assistant.ACTIONS)) assert.ok(keys.includes(key), `${key} fehlt im Profil`);
  for (const c of assistant.PROFILE.capabilities) {
    assert.ok(assistant.READ_ACTIONS[c.key] || assistant.ACTIONS[c.key], `${c.key} steht im Profil, ist aber nicht umgesetzt`);
  }
});

