// Rückkanal runbooks → Ticket (Tiefe-Runde runbooks-tiefe, Audit A5/S3 R3):
//   - POST /api/internal/tickets/:id/runbook-note (eigenes Geheimnis TICKETS_RUNBOOKS_SECRET):
//     interner Kommentar + Verlaufseintrag, idempotent über `key`, beim Abschluss optional Status
//     „gelöst“/„geschlossen“ (nur vorwärts), 410 für unbekannte Tickets, ohne Secret 404.
//   - POST /api/tickets/:id/runbook-start gibt Zuständigen, Frist, Gerät und die Abschluss-Option mit.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-runbook-feedback-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "admins" };

const runbooksCalls = [];
const fakeRunbooks = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    runbooksCalls.push({ method: req.method, path: req.url, body: raw ? JSON.parse(raw) : null });
    res.statusCode = 201;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ runId: 5, url: "https://runbooks.example.test/#/runs/5", title: "Offboarding – Ticket", status: "offen", progress: { percent: 0 } }));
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
// Jede Meldung kommt von Durchlauf 7 (newTicket verknüpft ihn wie ein Start aus der Ticketakte).
const LINKED_RUN = 7;
const note = (id, body, secret = "rueckkanal-geheim") =>
  call("POST", `/api/internal/tickets/${id}/runbook-note`, { body: { runId: LINKED_RUN, ...body }, headers: secret === "rueckkanal-geheim" ? require("@emha/stack-core/service-auth-testkit").headers("runbooks", "tickets") : secret ? { "X-Internal-Auth": secret } : {} }); // Standard = Dienst-Token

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
after(async () => {
  if (app.settleFollowUps) await app.settleFollowUps();
  server.close();
  fakeRunbooks.close();
});
beforeEach(() => {
  runbooksCalls.length = 0;
});

let seq = 0;
async function newTicket() {
  seq += 1;
  const customerId = db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run(`Rückkanal ${seq}`, `3${String(seq).padStart(7, "0")}-3333-4444-5555-666666666666`, `K-9${seq}`, Date.now()).lastInsertRowid;
  const r = await call("POST", "/api/tickets", { body: { customerId, title: `Offboarding ${seq}`, description: "Mitarbeiter verlässt das Unternehmen zum Monatsende." } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, 'a.schmidt', 'runbook', ?, ?)")
    .run(r.data.id, JSON.stringify({ name: "Offboarding", url: "https://runbooks.example.test/#/runs/7?customer=x", runId: LINKED_RUN }), Date.now());
  return r.data.id;
}

test("ohne/mit falschem Secret 404 (Route verrät sich nicht), unbekanntes Ticket 410, unvollständig 400", async () => {
  const id = await newTicket();
  const body = { key: "runbooks:1:started:1", kind: "started", text: "Runbook: Durchlauf begonnen" };
  assert.equal((await note(id, body, "")).status, 404);
  assert.equal((await note(id, body, "falsch")).status, 404);
  assert.equal((await note(999999, body)).status, 410);
  assert.equal((await note(id, { key: "k", kind: "gelöscht", text: "x" })).status, 400);
  assert.equal((await note(id, { kind: "started", text: "x" })).status, 400);
  assert.equal((await note(id, { ...body, runId: "" })).status, 400);
});

test("nur verknüpfte Durchläufe dürfen melden (runId aus dem Verlauf „runbook“, ältere Einträge über die URL)", async () => {
  const id = await newTicket();
  const body = { key: "runbooks:70:started:1", kind: "started", text: "Runbook: begonnen" };
  const foreign = await note(id, { ...body, runId: 70 });
  assert.equal(foreign.status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(id).n, 0);
  db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, 'a.schmidt', 'runbook', ?, ?)")
    .run(id, JSON.stringify({ name: "Alt", url: "https://runbooks.example.test/#/runs/70" }), Date.now());
  assert.equal((await note(id, { ...body, runId: 70 })).status, 200, "alter Eintrag ohne runId, erkannt an der URL");
  assert.equal((await note(id, { ...body, key: "runbooks:700:started:1", runId: 700 })).status, 404, "/runs/70 ist nicht /runs/700");
});

test("Meldung wird interner Kommentar + Verlaufseintrag; Wiederholung mit demselben key ist ein No-op", async () => {
  const id = await newTicket();
  const body = { key: "runbooks:2:started:100", kind: "started", title: "Offboarding Meier", text: "Runbook: Durchlauf begonnen — „Offboarding Meier“\nFortschritt: 1 von 3", url: "https://runbooks.example.test/#/runs/2", progressLabel: "1 von 3" };
  const r = await note(id, body);
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  const again = await note(id, body);
  assert.equal(again.data.duplicate, true);
  const comments = db.prepare("SELECT author, body, internal FROM ticket_comments WHERE ticket_id = ?").all(id);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].internal, 1, "nur intern, der Melder sieht es nie");
  assert.equal(comments[0].author, "runbooks");
  assert.match(comments[0].body, /1 von 3/);
  const ev = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'runbook_update'").all(id);
  assert.equal(ev.length, 1);
  const p = JSON.parse(ev[0].payload);
  assert.equal(p.kind, "started");
  assert.equal(p.name, "Offboarding Meier");
  assert.equal(p.url, "https://runbooks.example.test/#/runs/2");
});

test("Abschluss setzt den Status nur, wenn gewünscht, und nur vorwärts", async () => {
  const id = await newTicket();
  const r = await note(id, { key: "runbooks:3:completed:1", kind: "completed", text: "Runbook: Durchlauf abgeschlossen", setStatus: "geloest" });
  assert.equal(r.data.statusChanged, true);
  const t = db.prepare("SELECT status, resolved_at FROM tickets WHERE id = ?").get(id);
  assert.equal(t.status, "geloest");
  assert.ok(t.resolved_at);
  const statusEvent = db.prepare("SELECT actor, payload FROM ticket_events WHERE ticket_id = ? AND kind = 'status'").all(id).pop();
  assert.equal(statusEvent.actor, "runbooks");
  assert.equal(JSON.parse(statusEvent.payload).via, "runbook");
  // Schon gelöst → „geschlossen“ aus runbooks ändert nichts mehr (nur vorwärts aus offenen Zuständen).
  const again = await note(id, { key: "runbooks:3:completed:2", kind: "completed", text: "nochmal", setStatus: "geschlossen" });
  assert.equal(again.data.statusChanged, false);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(id).status, "geloest");
  // setStatus bei anderen Meldungen als „completed“ wird ignoriert.
  const id2 = await newTicket();
  const c = await note(id2, { key: "runbooks:4:cancelled:1", kind: "cancelled", text: "abgebrochen", setStatus: "geschlossen" });
  assert.equal(c.data.statusChanged, false);
  assert.notEqual(db.prepare("SELECT status FROM tickets WHERE id = ?").get(id2).status, "geschlossen");
});

test("Start aus dem Ticket gibt Zuständigen, Frist, Gerät und die Abschluss-Option mit", async () => {
  const id = await newTicket();
  const due = Date.UTC(2026, 10, 30, 17);
  db.prepare("UPDATE tickets SET assignee = 'skeller', due_at = ?, device_ref_json = ? WHERE id = ?").run(due, JSON.stringify({ app: "doku", key: "g42", deviceId: "42", name: "NB-Meier" }), id);
  const r = await call("POST", `/api/tickets/${id}/runbook-start`, { body: { templateId: 3, closeStatus: "geloest" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const sent = runbooksCalls.find((c) => c.path === "/api/internal/runs").body;
  assert.equal(sent.ticket.assignee, "skeller");
  assert.equal(sent.ticket.dueAt, due);
  assert.deepEqual(sent.ticket.device, { key: "g42", name: "NB-Meier" });
  assert.equal(sent.ticketStatusOnComplete, "geloest");
  const startEvent = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'runbook' ORDER BY id DESC").get(id);
  assert.equal(JSON.parse(startEvent.payload).runId, 5, "Start merkt sich die runId für den Rückkanal");
  // Ohne Häkchen/mit Unsinn: nicht ändern.
  await call("POST", `/api/tickets/${id}/runbook-start`, { body: { templateId: 3, closeStatus: "loeschen" } });
  assert.equal(runbooksCalls.filter((c) => c.path === "/api/internal/runs").pop().body.ticketStatusOnComplete, "");
});
