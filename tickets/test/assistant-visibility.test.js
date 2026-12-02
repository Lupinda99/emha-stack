// Assistent und Ticket-Sichtbarkeit (Audit G1): Ohne „Alle Tickets sehen“ liefern Suche,
// find_similar und die lesenden Fähigkeiten keine fremden Tickets — weder Titel noch Beschreibung
// oder interne Notizen, auch nicht im Prompt an das Modell. Eigene Datei wegen der Assistenten-Bremse.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-assistant-vis-"));
process.env.INTERNAL_SECRET = "test";
process.env.DOMAIN = "example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;
delete process.env.ANTHROPIC_API_KEY;

// Nachgebautes settings: der Azubi sieht nur eigene und nicht zugewiesene Tickets.
const ROLES = { "c.azubi": ["tickets.offene-pool-sehen", "tickets.anlegen", "tickets.kommentieren"] };
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});

const { createApp } = require("../server");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins" };
const AZUBI = { ...ADMIN, "X-Authentik-Username": "c.azubi", "X-Authentik-Name": "Carl Azubi", "X-Authentik-Groups": "tool-tickets" };
let app;
let server;
let base;
let foreignId;
let ownId;
const requests = [];
let reply = "";

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const routeThen = (route, answer) => (request) => (request.system.startsWith("Du bist ein Aktions-Assistent") ? JSON.stringify(route) : answer);
async function ask(route, message) {
  process.env.ANTHROPIC_API_KEY = "test-key";
  requests.length = 0;
  reply = routeThen(route, "Zusammenfassung");
  const r = await call("POST", "/api/assistant/interpret", { headers: AZUBI, body: { message } });
  return { ...r, seen: JSON.stringify(requests) + JSON.stringify(r.data) };
}

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  app = createApp();
  app.setAssistantModel(async (request) => {
    requests.push(request);
    return typeof reply === "function" ? reply(request) : reply;
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  const customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  foreignId = (await call("POST", "/api/tickets", { body: { customerId, title: "Geheimprojekt Gehaltsliste", description: "Vertrauliche Beschreibung", assignee: "a.schmidt" } })).data.id;
  await call("POST", `/api/tickets/${foreignId}/comments`, { body: { body: "Interne Notiz Kennwort", internal: true } });
  ownId = (await call("POST", "/api/tickets", { body: { customerId, title: "Geheimprojekt Druckerstau", assignee: "c.azubi" } })).data.id;
  // Kontrolle: die normale Ticketansicht verweigert dem Azubi das fremde Ticket.
  assert.equal((await call("GET", `/api/tickets/${foreignId}`, { headers: AZUBI })).status, 404);
});
after(() => { server.close(); settings.close(); });

test("find_similar mit Stichwort: nur eigene Treffer, kein fremder Titel", async () => {
  const r = await ask({ understood: true, action: "find_similar", params: { q: "Geheimprojekt" } }, "Ähnliche Tickets zu Geheimprojekt");
  assert.equal(r.status, 200);
  assert.match(r.data.message, /Druckerstau/);
  assert.doesNotMatch(r.seen, /Gehaltsliste/);
});

test("find_similar mit fremder Ticket-ID lädt den Titel nicht", async () => {
  const r = await ask({ understood: true, action: "find_similar", params: { ticketId: foreignId } }, "Ähnliche Tickets wie das andere");
  assert.doesNotMatch(r.seen, /Gehaltsliste/);
});

test("summarize_ticket auf ein fremdes Ticket: weder Beschreibung noch interne Notiz gehen an das Modell", async () => {
  const r = await ask({ understood: true, action: "summarize_ticket", params: { ticketId: foreignId } }, "Fasse das Ticket zusammen");
  assert.equal(r.data.understood, false);
  assert.doesNotMatch(r.seen, /Vertrauliche Beschreibung|Interne Notiz Kennwort|Gehaltsliste/);
});

test("Die Ticketliste im Prompt enthält nur sichtbare Tickets; das eigene bleibt nutzbar", async () => {
  const r = await ask({ understood: true, action: "summarize_ticket", params: { ticketId: ownId } }, "Fasse mein Ticket zusammen");
  assert.equal(r.status, 200);
  assert.equal(r.data.understood, true);
  assert.match(JSON.stringify(requests[0]), /Druckerstau/);
  assert.doesNotMatch(r.seen, /Gehaltsliste/);
});
