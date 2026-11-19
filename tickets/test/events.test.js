// Ereignisse (stack.event/1): tickets legt ticket.created, ticket.closed und ticket.sla_at_risk
// in die Outbox. Geprüft wird die Outbox-Tabelle direkt — es geht kein Aufruf ins Netz, der
// Kundenstamm ist in diesem Test absichtlich nicht erreichbar.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-events-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins" };
const CENTRAL = "99999999-8888-7777-6666-555555555555";
let app;
let server;
let base;
let db;
let customerId;

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

// Alles, was in der Outbox liegt — der Versand scheitert (kein Kundenstamm), also bleibt es dort.
function outbox() {
  return db
    .prepare("SELECT payload_json FROM event_outbox ORDER BY rowid ASC")
    .all()
    .map((r) => JSON.parse(r.payload_json));
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  customerId = db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run("Ereignis GmbH", CENTRAL, "K-2001", Date.now()).lastInsertRowid;
  // start() ist asynchron (legt die Tabelle an) — kurz warten, sonst fehlt sie beim ersten emit.
  await new Promise((r) => setTimeout(r, 300));
});
after(() => server.close());

test("Die Outbox-Tabelle existiert, sobald der Emitter gestartet ist", () => {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'event_outbox'").get();
  assert.ok(row, "event_outbox fehlt — der Emitter wurde nicht gestartet");
});

test("ticket.created: mit zentraler Kundenkennung, ohne Beschreibungstext", async () => {
  const before = outbox().length;
  const r = await call("POST", "/api/tickets", {
    body: { customerId, title: "Telefonanlage ohne Amtsleitung", description: "GEHEIMER TEXT aus der Beschreibung", priority: "hoch" },
  });
  assert.equal(r.status, 201);
  const events = outbox();
  assert.equal(events.length, before + 1);
  const e = events[events.length - 1];
  assert.equal(e.schema, "stack.event/1");
  assert.equal(e.type, "ticket.created");
  assert.equal(e.customer_id, CENTRAL);
  assert.equal(e.actor.kind, "user");
  assert.equal(e.actor.name, "a.schmidt");
  assert.equal(e.subject.type, "ticket");
  assert.match(e.subject.label, /^T-\d+$/);
  assert.match(e.subject.url, /^https:\/\/tickets\.example\.test\/#\/tickets\/\d+$/);
  assert.equal(e.data.priority, "hoch");
  assert.equal(e.data.status, "neu");
  assert.equal(e.data.title, "Telefonanlage ohne Amtsleitung");
  assert.ok(!JSON.stringify(e).includes("GEHEIMER TEXT"), "die Beschreibung gehört nicht ins Ereignis");
  assert.ok(!Object.prototype.hasOwnProperty.call(e.data, "description"));
});

test("Ein langer Titel wird im Ereignis auf 120 Zeichen gekürzt", async () => {
  const long = "A".repeat(200);
  await call("POST", "/api/tickets", { body: { customerId, title: long } });
  const e = outbox().pop();
  assert.equal(e.data.title.length, 120);
});

test("ticket.closed nur beim Schließen, nicht beim Lösen", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Wird geschlossen" } })).data.id;
  const beforeResolve = outbox().length;
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });
  assert.equal(outbox().length, beforeResolve, "„gelöst“ ist kein Abschluss — der Melder kann noch widersprechen");
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geschlossen" } });
  const e = outbox().pop();
  assert.equal(e.type, "ticket.closed");
  assert.equal(e.data.status, "geschlossen");
  assert.equal(e.customer_id, CENTRAL);
});

test("ticket.sla_at_risk kommt einmal je Ticket aus dem Minutenjob", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Frist läuft ab" } })).data.id;
  db.prepare("UPDATE tickets SET sla_response_due_at = ?, sla_resolve_due_at = ? WHERE id = ?")
    .run(Date.now() + 20 * 60 * 1000, Date.now() + 20 * 60 * 1000, id);
  await app.runMinuteJob();
  const first = outbox().filter((e) => e.type === "ticket.sla_at_risk" && e.subject.id === String(id));
  assert.equal(first.length, 1);
  assert.equal(first[0].actor.kind, "system");
  await app.runMinuteJob();
  const second = outbox().filter((e) => e.type === "ticket.sla_at_risk" && e.subject.id === String(id));
  assert.equal(second.length, 1, "ein zweiter Durchlauf darf nicht erneut melden");
});

// Vertrag 2.3 und der Kopf von lib/stack-events.js verlangen, dass das Ereignis in DERSELBEN
// Transaktion wie die Fachänderung in die Outbox geht. Sonst kann ein Absturz dazwischen ein
// Ticket ohne Ereignis zurücklassen (Review 1, Befund 7). Geprüft wird über `db.inTransaction`
// zum Zeitpunkt des Emits.
test("created und closed werden innerhalb der Transaktion abgelegt", async () => {
  const seen = [];
  const original = app.stackEvents.emit;
  app.stackEvents.emit = (event, options) => {
    seen.push({ type: event.type, inTransaction: db.inTransaction });
    return original(event, options);
  };
  try {
    const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Transaktionsprobe" } })).data.id;
    await call("PATCH", `/api/tickets/${id}`, { body: { status: "geschlossen" } });
  } finally {
    app.stackEvents.emit = original;
  }
  const created = seen.find((e) => e.type === "ticket.created");
  const closed = seen.find((e) => e.type === "ticket.closed");
  assert.ok(created, "ticket.created fehlt");
  assert.equal(created.inTransaction, true, "ticket.created lag außerhalb der Transaktion");
  assert.ok(closed, "ticket.closed fehlt");
  assert.equal(closed.inTransaction, true, "ticket.closed lag außerhalb der Transaktion");
});

// Eine Anlage-Regel läuft INNERHALB der Transaktion und damit vor dem Emit: das Ereignis muss den
// Zustand NACH der Regel tragen, nicht davor (Review 2, D7).
test("ticket.created trägt den Stand nach den Anlage-Automatisierungen", async () => {
  const rule = await call("POST", "/api/automations", {
    body: {
      name: "Notfälle sind kritisch",
      trigger: "anlage",
      active: true,
      conditions: { category: "Notfall" },
      actions: { priority: "kritisch" },
    },
  });
  assert.equal(rule.status, 201, JSON.stringify(rule.data));
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Totalausfall Serverraum", category: "Notfall", priority: "niedrig" } });
  assert.equal(r.status, 201);
  const e = outbox().filter((x) => x.type === "ticket.created").pop();
  assert.equal(e.subject.id, String(r.data.id));
  assert.equal(e.data.priority, "kritisch", "das Ereignis meldet die Priorität von vor der Regel");
  // Gegenprobe: am Ticket selbst steht dasselbe.
  const detail = await call("GET", `/api/tickets/${r.data.id}`);
  assert.equal(detail.data.priority, "kritisch");
});

test("Ohne erreichbaren Kundenstamm bleiben die Ereignisse in der Outbox und blockieren nichts", async () => {
  const status = await app.stackEvents.status();
  assert.ok(status.pending > 0, "die Ereignisse müssen auf den Versand warten");
  assert.equal(status.dropped, 0, "kein Ereignis darf als ungültig verworfen worden sein");
  // Der Dienst antwortet weiterhin normal.
  const r = await call("GET", "/api/tickets");
  assert.equal(r.status, 200);
});
