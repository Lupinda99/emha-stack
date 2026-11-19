// Review Welle 2: Sichtbarkeit der „ähnlichen Tickets“ und Beobachter-Meldung bei übernommener Priorität.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-aifix-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const ROLES = { "c.azubi": ["tickets.offene-pool-sehen", "tickets.anlegen", "tickets.kommentieren"] };
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});
const { createApp } = require("../server");
const dbLib = require("../lib/db");

const who = (username, groups = "tool-tickets") => ({ "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups });
const ADMIN = who("a.schmidt", "admins");
let app, server, base, db, customerId;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
function suggest(ticketId, extra = {}) {
  db.prepare("INSERT INTO ticket_ai_suggestions (ticket_id, state, suggestion_json, applied_json, model, demo, created_at) VALUES (?, 'offen', ?, '[]', 'Test', 0, ?)")
    .run(ticketId, JSON.stringify({ summary: "Test", category: null, priority: "hoch", teamId: null, teamName: null, customer: null, device: null, similar: [], ...extra }), Date.now());
}

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = dbLib.getDb();
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
});
after(() => { server.close(); settings.close(); });

test("Ähnliche Tickets: ohne „Alle Tickets sehen“ nur sichtbare, Admin sieht alle", async () => {
  const mine = (await call("POST", "/api/tickets", { body: { customerId, title: "Eigenes Ticket", assignee: "c.azubi" } })).data.id;
  const foreign = (await call("POST", "/api/tickets", { body: { customerId, title: "Geheimes Fremdticket", assignee: "a.schmidt" } })).data;
  const pool = (await call("POST", "/api/tickets", { body: { customerId, title: "Offenes Pool-Ticket" } })).data;
  suggest(mine, { similar: [{ id: foreign.id }, { id: pool.id }] });
  const azubi = (await call("GET", `/api/tickets/${mine}`, { headers: who("c.azubi") })).data;
  assert.deepEqual(azubi.aiSuggestion.similar.map((s) => s.id), [pool.id]);
  assert.doesNotMatch(JSON.stringify(azubi.aiSuggestion), /Geheimes/);
  const admin = (await call("GET", `/api/tickets/${mine}`)).data;
  assert.deepEqual(admin.aiSuggestion.similar.map((s) => s.id).sort(), [foreign.id, pool.id].sort());
});

test("Priorität übernehmen: Beobachter bekommt die Prioritätsmeldung wie bei PATCH", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Mit Beobachter" } })).data.id;
  await call("POST", `/api/tickets/${id}/watch`, { body: { watch: true }, headers: who("d.buch") });
  suggest(id);
  const r = await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: ["priority"] } });
  assert.deepEqual(r.data.applied, ["priority"]);
  await app.settleFollowUps();
  const n = db.prepare("SELECT text FROM notifications WHERE ticket_id = ? AND username = 'd.buch' AND kind = 'priority'").all(id);
  assert.equal(n.length, 1);
  assert.match(n[0].text, /Priorität geändert auf „hoch“/);
});
