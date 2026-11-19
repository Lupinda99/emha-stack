// "Wissen sichern?" und Scrubber an den Routen (P8 "wissen-aus-ticket"):
//  - GET /api/tickets/:id liefert knowPrompt (gelöst/geschlossen + Lösungstext ≥ 80 Zeichen + nicht
//    verknüpft + nicht abgelehnt),
//  - POST /api/tickets/:id/know-entry/dismiss merkt „Nicht für dieses Ticket" (Migration 49),
//  - POST /api/tickets/:id/know-entry/preview nennt, was entfernt würde, ohne know zu fragen,
//  - POST /api/tickets/:id/know-entry schickt know nur noch bereinigte Texte (kein Rohwert).
// Eine Attrappe von know läuft auf eigenem Port (Bauart wie test/know-entry-route.test.js).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-know-prompt-route-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { ruleFor } = require("../lib/permissions");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "admins" };

const knowCalls = [];
let knowReply = () => ({ status: 200, body: { entry: { id: 900, title: "Draht – Problem", url: "https://know.example.test/?entry=900" } } });
const fakeKnow = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = { raw }; }
    knowCalls.push({ method: req.method, path: req.url, raw, body });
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

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...AUTH, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  await app.settleFollowUps();
  return { status: res.status, data };
}

function insertCustomer(name) {
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, NULL, NULL, 1, ?)").run(name, Date.now()).lastInsertRowid;
}

before(async () => {
  await new Promise((r) => fakeKnow.listen(0, "127.0.0.1", r));
  process.env.KNOW_URL = `http://127.0.0.1:${fakeKnow.address().port}`;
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

const LONG_SOLUTION = "Der Trunk wurde im Verwaltungsportal neu registriert, danach den Dienst neu gestartet und einen Testanruf geführt.";

async function newTicket(name, { description = "Der Drucker im OG zeigt einen Papierstau, der sich nicht beheben lässt.", comments = [LONG_SOLUTION], status = "geloest" } = {}) {
  const customerId = insertCustomer(name);
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht mehr", description } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  for (const body of comments) {
    const c = await call("POST", `/api/tickets/${r.data.id}/comments`, { body: { body, internal: false } });
    assert.equal(c.status, 201, JSON.stringify(c.data));
  }
  if (status) {
    const p = await call("PATCH", `/api/tickets/${r.data.id}`, { body: { status } });
    assert.equal(p.status, 200, JSON.stringify(p.data));
  }
  return r.data.id;
}
const detail = async (id) => (await call("GET", `/api/tickets/${id}`)).data;

// --- knowPrompt in der Ticketakte -----------------------------------------------------------------
test("Akte: gelöst, langer Lösungstext, nicht verknüpft -> knowPrompt", async () => {
  const id = await newTicket("Prompt A GmbH");
  const t = await detail(id);
  assert.equal(t.knowPrompt, true);
  assert.equal(t.knowDismissedAt, null);
});

test("Akte: offenes Ticket mit langem Lösungstext -> kein knowPrompt", async () => {
  const id = await newTicket("Prompt B GmbH", { status: "offen" });
  assert.equal((await detail(id)).knowPrompt, false);
});

test("Akte: kurzer Lösungstext -> kein knowPrompt", async () => {
  const id = await newTicket("Prompt C GmbH", { comments: ["Neu gestartet."] });
  assert.equal((await detail(id)).knowPrompt, false);
});

test("Akte: ein Kommentar des Kunden aus dem Portal zählt nicht als Lösung", async () => {
  const id = await newTicket("Prompt D GmbH", { comments: [] });
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, body, internal, created_at) VALUES (?, 'melder', 'portal', ?, 0, ?)").run(id, LONG_SOLUTION, Date.now());
  assert.equal((await detail(id)).knowPrompt, false);
});

test("Akte: geschlossenes Ticket zeigt den Vorschlag ebenfalls", async () => {
  const id = await newTicket("Prompt E GmbH", { status: "geschlossen" });
  assert.equal((await detail(id)).knowPrompt, true);
});

// --- Ablehnen -------------------------------------------------------------------------------------
test("Dismiss: merkt den Zeitpunkt, knowPrompt verschwindet, know wird nicht gefragt", async () => {
  const id = await newTicket("Prompt F GmbH");
  const before = Date.now();
  const r = await call("POST", `/api/tickets/${id}/know-entry/dismiss`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { ok: true });
  const stored = db.prepare("SELECT know_dismissed_at AS d FROM tickets WHERE id = ?").get(id).d;
  assert.ok(stored >= before, "Zeitpunkt gesetzt");
  const t = await detail(id);
  assert.equal(t.knowPrompt, false);
  assert.equal(t.knowDismissedAt, stored);
  assert.equal(knowCalls.length, 0);
});

test("Dismiss: zweimal hintereinander ist unschädlich, der erste Zeitpunkt bleibt", async () => {
  const id = await newTicket("Prompt G GmbH");
  await call("POST", `/api/tickets/${id}/know-entry/dismiss`);
  const first = db.prepare("SELECT know_dismissed_at AS d FROM tickets WHERE id = ?").get(id).d;
  const again = await call("POST", `/api/tickets/${id}/know-entry/dismiss`);
  assert.equal(again.status, 200);
  assert.equal(db.prepare("SELECT know_dismissed_at AS d FROM tickets WHERE id = ?").get(id).d, first);
});

test("Dismiss: unbekanntes Ticket ist 404", async () => {
  assert.equal((await call("POST", "/api/tickets/999999/know-entry/dismiss")).status, 404);
});

test("Dismiss: braucht dasselbe Recht wie der Wissensartikel (tickets.bearbeiten)", () => {
  assert.deepEqual(ruleFor("POST", "/api/tickets/5/know-entry/dismiss"), ["tickets.bearbeiten"]);
  assert.deepEqual(ruleFor("POST", "/api/tickets/5/know-entry/preview"), ["tickets.bearbeiten"]);
});

test("Der Menüweg „Als Wissensartikel übernehmen“ bleibt nach dem Ablehnen erreichbar", async () => {
  const id = await newTicket("Prompt H GmbH");
  await call("POST", `/api/tickets/${id}/know-entry/dismiss`);
  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(knowCalls.length, 1);
});

// --- Vorschau ohne Werte --------------------------------------------------------------------------
test("Vorschau: nennt Anzahl und Stellen ohne Werte, fragt know nicht", async () => {
  const id = await newTicket("Prompt I GmbH", {
    description: "Anmeldung mit PIN 4711 am Gerät fehlgeschlagen.",
    comments: ["Zugang war admin, Passwort: Sommer2024! — danach lief alles. Dazu der Trunk neu registriert und getestet.", "Zugriff über https://svc:T0pS3cret@git.example.test/team/app.git geprüft."],
  });
  const r = await call("POST", `/api/tickets/${id}/know-entry/preview`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.redactionCount, 3);
  assert.equal(r.data.redactions.length, 3);
  const text = JSON.stringify(r.data);
  for (const secret of ["4711", "Sommer2024", "T0pS3cret"]) assert.ok(!text.includes(secret), `${secret} in der Vorschau`);
  assert.ok(r.data.redactions.every((x) => x.kind && x.preview));
  assert.equal(knowCalls.length, 0);
});

test("Vorschau: ohne Fund Anzahl 0 und leere Liste", async () => {
  const id = await newTicket("Prompt J GmbH");
  const r = await call("POST", `/api/tickets/${id}/know-entry/preview`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { redactionCount: 0, redactions: [] });
});

test("Vorschau: gleiche Schranken wie die Übernahme (nur gelöst/geschlossen, 404)", async () => {
  const open = await newTicket("Prompt K GmbH", { status: "offen" });
  const r = await call("POST", `/api/tickets/${open}/know-entry/preview`);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /gelöste oder geschlossene/);
  assert.equal((await call("POST", "/api/tickets/999999/know-entry/preview")).status, 404);
});

// --- Übergabe mit Scrub ---------------------------------------------------------------------------
test("Übergabe: know erhält keinen Rohwert, weder in Titel, Beschreibung noch Kommentaren", async () => {
  const id = await newTicket("Prompt L GmbH", {
    description: "Anmeldung mit PIN 4711 am Gerät fehlgeschlagen.",
    comments: ["Passwort: Sommer2024! gesetzt, dazu den Dienst neu gestartet und anschließend einen Testanruf durchgeführt.", "Lizenz ABCDE-12345-FGHIJ-67890-KLMNO eingetragen."],
  });
  db.prepare("UPDATE tickets SET title = ? WHERE id = ?").run("Mailzugang api_key=Qq1Ww2Ee3 prüfen", id);
  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(knowCalls.length, 1);
  for (const secret of ["4711", "Sommer2024", "Qq1Ww2Ee3", "ABCDE-12345"]) {
    assert.ok(!knowCalls[0].raw.includes(secret), `${secret} wurde an know geschickt`);
  }
  const sent = knowCalls[0].body;
  assert.match(sent.description, /PIN \[entfernt\]/);
  assert.match(sent.comments[0].body, /Passwort: \[entfernt\]/);
  assert.match(sent.title, /api_key=\[entfernt\]/);
  assert.equal(r.data.redactionCount, 4);
});

test("Übergabe: Verlaufseintrag nennt die Zahl der entfernten Stellen nur, wenn es welche gab", async () => {
  const withSecret = await newTicket("Prompt M GmbH", { comments: ["Passwort: Sommer2024! gesetzt, dazu den Dienst neu gestartet und einen Testanruf durchgeführt, alles ok."] });
  await call("POST", `/api/tickets/${withSecret}/know-entry`);
  const ev = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'know_entry'").get(withSecret);
  assert.deepEqual(JSON.parse(ev.payload), { entryId: 900, title: "Draht – Problem", entfernt: 1 });

  knowReply = () => ({ status: 200, body: { entry: { id: 901, title: "Zweiter", url: "https://know.example.test/?entry=901" } } });
  const clean = await newTicket("Prompt N GmbH");
  const r = await call("POST", `/api/tickets/${clean}/know-entry`);
  assert.equal(r.data.redactionCount, 0);
  const ev2 = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'know_entry'").get(clean);
  assert.deepEqual(JSON.parse(ev2.payload), { entryId: 901, title: "Zweiter" });
});

test("Übergabe: nach der Verknüpfung kein knowPrompt mehr", async () => {
  const id = await newTicket("Prompt O GmbH");
  assert.equal((await detail(id)).knowPrompt, true);
  await call("POST", `/api/tickets/${id}/know-entry`);
  const t = await detail(id);
  assert.equal(t.knowEntryId, 900);
  assert.equal(t.knowPrompt, false);
});

test("Übergabe: scheitert know, bleibt der Vorschlag stehen (kein halb verknüpftes Ticket)", async () => {
  knowReply = () => ({ status: 500, body: { error: "Anlegen fehlgeschlagen" } });
  const id = await newTicket("Prompt P GmbH");
  const r = await call("POST", `/api/tickets/${id}/know-entry`);
  assert.equal(r.status, 502);
  assert.equal((await detail(id)).knowPrompt, true);
});
