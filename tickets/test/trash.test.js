// Papierkorb des Kundenstamms: ein Kunde mit active = 0 verschwindet mitsamt seinen Datensätzen
// aus Listen, Kennzahlen, Berichten, Auswahlfeldern, Jobs und von den öffentlichen Seiten; der
// endgültige Purge über den Pull räumt Kunde und alle Kinddaten ab; Wiederherstellen bringt
// alles zurück.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-trash-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const VIS = require("../lib/visibility");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PUBLIC = { "X-Internal-Auth": "test" };
let app;
let server;
let base;
let db;
let goneId;
let keptId;
let goneTicket;
let keptTicket;
let goneContract;
let goneToken;
let goneStatusToken;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

const setActive = (id, value) => db.prepare("UPDATE customers SET active = ? WHERE id = ?").run(value, id);
const today = () => new Date().toISOString().slice(0, 10);

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");

  goneId = (await call("POST", "/api/customers", { body: { name: "Bald geloescht GmbH", contactEmail: "it@geloescht.example" } })).data.id;
  keptId = (await call("POST", "/api/customers", { body: { name: "Bleibt GmbH" } })).data.id;
  // Der Kundenstamm vergibt die central_id; hier von Hand, damit der Pull sie wiederfindet.
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("central-gone", goneId);

  goneContract = (await call("POST", "/api/contracts", { body: { customerId: goneId, name: "Wartung", kind: "flatrate", period: "monat", periodStart: "2026-01-01" } })).data.id;
  goneTicket = (await call("POST", "/api/tickets", { body: { customerId: goneId, title: "Verschwindet mit dem Kunden", reporterEmail: "melder@geloescht.example" } })).data.id;
  keptTicket = (await call("POST", "/api/tickets", { body: { customerId: keptId, title: "Bleibt sichtbar" } })).data.id;
  await call("POST", `/api/tickets/${goneTicket}/time`, { body: { minutes: 60, description: "Arbeit", workedOn: today() } });
  await call("POST", `/api/tickets/${keptTicket}/time`, { body: { minutes: 30, description: "Arbeit", workedOn: today() } });
  await call("POST", `/api/tickets/${goneTicket}/comments`, { body: { body: "Ein Kommentar am Ticket des gelöschten Kunden" } });
  await call("POST", "/api/recurring", { body: { customerId: goneId, title: "Plan des gelöschten Kunden", interval: "woechentlich", weekday: 1 } });
  await call("POST", `/api/customers/${goneId}/form-token`, { body: { action: "enable" } });
  goneToken = (await call("GET", `/api/customers/${goneId}`)).data.formToken;
  goneStatusToken = (await call("GET", `/api/tickets/${goneTicket}`)).data.statusUrl.split("/").pop();
});
after(() => server.close());

test("Der zentrale Helfer erkennt den Papierkorb und lässt Zeilen ohne active-Spalte durch", () => {
  assert.equal(VIS.isActiveCustomerId(db, keptId), true);
  setActive(goneId, 0);
  assert.equal(VIS.isActiveCustomerId(db, goneId), false);
  assert.equal(VIS.isActiveCustomerId(db, 999999), false);
  setActive(goneId, 1);
  assert.equal(VIS.isActiveCustomerId(db, goneId), true);
  // Vollständige refs-Liste: JEDE Tabelle mit einer customer_id steht drin.
  const withCustomerId = db
    .prepare("SELECT m.name AS tbl FROM sqlite_master m WHERE m.type = 'table'")
    .all()
    .map((r) => r.tbl)
    .filter((tbl) => db.prepare(`PRAGMA table_info(${tbl})`).all().some((c) => c.name === "customer_id"))
    .sort();
  assert.deepEqual(VIS.CUSTOMER_REFS.map(([t]) => t).sort(), withCustomerId);
});

test("Inaktiver Kunde: seine Tickets, Verträge, Zeiten und Pläne fallen aus allen Listen", async () => {
  setActive(goneId, 0);
  const tickets = await call("GET", "/api/tickets");
  assert.ok(!tickets.data.tickets.some((t) => t.id === goneTicket), "Ticket darf nicht mehr in der Liste stehen");
  assert.ok(tickets.data.tickets.some((t) => t.id === keptTicket));

  const contracts = await call("GET", "/api/contracts");
  assert.ok(!contracts.data.contracts.some((c) => c.id === goneContract));

  const entries = await call("GET", "/api/time-entries");
  assert.ok(!entries.data.entries.some((e) => e.ticketId === goneTicket));
  assert.ok(entries.data.entries.some((e) => e.ticketId === keptTicket));

  const plans = await call("GET", "/api/recurring");
  assert.ok(!plans.data.recurring.some((p) => p.customerId === goneId));

  // Der Kunde selbst bleibt im Kunden-Reiter sichtbar — mit Wort und Link zum Kundenstamm.
  const customers = await call("GET", "/api/customers");
  const gone = customers.data.customers.find((c) => c.id === goneId);
  assert.equal(gone.active, false);
  assert.equal(gone.inTrash, true);
  assert.match(gone.trashUrl, /central-gone$/);
  assert.equal(gone.openTickets, 0, "die Zähler des Kunden stehen auf 0");
  assert.equal(gone.activeContracts, 0);
});

test("Inaktiver Kunde: Kennzahlen und Berichte zählen ihn nicht mehr mit", async () => {
  setActive(goneId, 1);
  const before = (await call("GET", "/api/dashboard")).data;
  const beforeReport = (await call("GET", `/api/reports/overview?from=2026-01-01&to=2027-12-31`)).data;
  setActive(goneId, 0);
  const after = (await call("GET", "/api/dashboard")).data;
  const afterReport = (await call("GET", `/api/reports/overview?from=2026-01-01&to=2027-12-31`)).data;

  assert.equal(after.openTotal, before.openTotal - 1);
  assert.ok(!after.mine.concat(after.overdue, after.slaViolated).some((t) => t.id === goneTicket));
  assert.equal(afterReport.byCustomerMonth.total, beforeReport.byCustomerMonth.total - 1);
  assert.ok(!afterReport.byCustomerMonth.rows.some((r) => r.customerId === goneId));
  assert.equal(afterReport.utilization.totals.minutes, beforeReport.utilization.totals.minutes - 60);
  assert.equal(afterReport.sla.tickets, beforeReport.sla.tickets - 1);
  assert.equal(afterReport.topCategories.total, beforeReport.topCategories.total - 1);
});

test("Direktaufruf eines Datensatzes im Papierkorb: 404 mit „Kunde im Papierkorb“", async () => {
  setActive(goneId, 0);
  const ticket = await call("GET", `/api/tickets/${goneTicket}`);
  assert.equal(ticket.status, 404);
  assert.equal(ticket.data.error, "Kunde im Papierkorb");
  const contract = await call("GET", `/api/contracts/${goneContract}`);
  assert.equal(contract.status, 404);
  assert.equal(contract.data.error, "Kunde im Papierkorb");
  const report = await call("GET", `/api/reports/leistungsnachweis?customerId=${goneId}&from=2026-01-01&to=2027-12-31`);
  assert.equal(report.status, 404);
  assert.equal(report.data.error, "Kunde im Papierkorb");
  // Neu anlegen geht auch nicht mehr.
  const created = await call("POST", "/api/tickets", { body: { customerId: goneId, title: "Darf nicht entstehen" } });
  assert.equal(created.status, 404);
  assert.equal(created.data.error, "Kunde im Papierkorb");
});

test("Öffentliche Seiten eines Kunden im Papierkorb antworten mit 404", async () => {
  setActive(goneId, 0);
  const form = await call("GET", `/api/public/form/${goneToken}`, { headers: PUBLIC });
  assert.equal(form.status, 404);
  const posted = await call("POST", `/api/public/form/${goneToken}`, {
    headers: PUBLIC,
    body: { name: "Bot", email: "x@y.example", subject: "Hallo", description: "Text" },
  });
  assert.equal(posted.status, 404);
  const status = await call("GET", `/api/public/ticket/${goneStatusToken}`, { headers: PUBLIC });
  assert.equal(status.status, 404);
  const reply = await call("POST", `/api/public/ticket/${goneStatusToken}`, { headers: PUBLIC, body: { body: "Antwort" } });
  assert.equal(reply.status, 404);
});

test("Hintergrundjobs überspringen Datensätze inaktiver Kunden", async () => {
  setActive(goneId, 0);
  const planId = db.prepare("SELECT id FROM recurring_tickets WHERE customer_id = ?").get(goneId).id;
  db.prepare("UPDATE recurring_tickets SET next_run_at = ? WHERE id = ?").run(Date.now() - 1000, planId);
  // Eine Regel, die auf jedes liegengebliebene Ticket passt.
  await call("POST", "/api/automations", { body: { name: "Alles eskalieren", trigger: "inaktiv", conditions: { days: 1 }, actions: { priority: "kritisch" } } });
  db.prepare("UPDATE tickets SET updated_at = ? WHERE id IN (?, ?)").run(Date.now() - 10 * 24 * 3600 * 1000, goneTicket, keptTicket);

  const run = await app.runMinuteJob();
  assert.equal(run.recurring.length, 0, "kein Wartungsplan eines gelöschten Kunden läuft");
  assert.ok(!run.automations.some((a) => a.ticketId === goneTicket), "keine Regel greift auf seinem Ticket");
  assert.ok(run.automations.some((a) => a.ticketId === keptTicket), "auf dem sichtbaren Ticket greift sie sehr wohl");
  assert.equal(db.prepare("SELECT priority FROM tickets WHERE id = ?").get(goneTicket).priority, "normal");
});

test("Wiederherstellen (active = 1) macht alles wieder sichtbar", async () => {
  setActive(goneId, 1);
  const tickets = await call("GET", "/api/tickets");
  assert.ok(tickets.data.tickets.some((t) => t.id === goneTicket));
  assert.equal((await call("GET", `/api/tickets/${goneTicket}`)).status, 200);
  assert.equal((await call("GET", `/api/contracts/${goneContract}`)).status, 200);
  assert.equal((await call("GET", `/api/public/form/${goneToken}`, { headers: PUBLIC })).status, 200);
  assert.equal((await call("GET", `/api/public/ticket/${goneStatusToken}`, { headers: PUBLIC })).status, 200);
  const customers = await call("GET", "/api/customers");
  assert.equal(customers.data.customers.find((c) => c.id === goneId).inTrash, false);
});

test("Endgültiges Löschen über den Pull entfernt Kunde und ALLE Kinddaten", async () => {
  const countFor = () => ({
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(goneId).n,
    tickets: db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ?").get(goneId).n,
    contracts: db.prepare("SELECT COUNT(*) AS n FROM contracts WHERE customer_id = ?").get(goneId).n,
    time: db.prepare("SELECT COUNT(*) AS n FROM time_entries WHERE customer_id = ?").get(goneId).n,
    recurring: db.prepare("SELECT COUNT(*) AS n FROM recurring_tickets WHERE customer_id = ?").get(goneId).n,
    comments: db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(goneTicket).n,
    events: db.prepare("SELECT COUNT(*) AS n FROM ticket_events WHERE ticket_id = ?").get(goneTicket).n,
    watchers: db.prepare("SELECT COUNT(*) AS n FROM ticket_watchers WHERE ticket_id = ?").get(goneTicket).n,
  });
  // Audit E3: eine eingegangene Mail am Ticket — nach dem Purge bleibt nur die Message-ID.
  db.prepare("INSERT INTO mail_messages (message_id, ticket_id, direction, from_email, subject, outcome, created_at) VALUES (?, ?, 'in', ?, ?, 'kommentar', ?)")
    .run("<purge-e3@geloescht.example>", goneTicket, "melder@geloescht.example", "Drucker bei Bald geloescht GmbH", Date.now());
  const before = countFor();
  assert.equal(before.customers, 1);
  assert.ok(before.tickets > 0 && before.contracts > 0 && before.time > 0 && before.recurring > 0);
  assert.ok(before.comments > 0 && before.events > 0 && before.watchers > 0);

  // Der Adapter des laufenden Dienstes ist genau der, den der Pull benutzt — hier direkt
  // aufgerufen, statt den Kundenstamm nachzustellen.
  app.customerAdapter.purge(goneId);

  const after = countFor();
  assert.deepEqual(after, { customers: 0, tickets: 0, contracts: 0, time: 0, recurring: 0, comments: 0, events: 0, watchers: 0 });
  assert.deepEqual(
    { ...db.prepare("SELECT ticket_id, from_email, subject FROM mail_messages WHERE message_id = ?").get("<purge-e3@geloescht.example>") },
    { ticket_id: null, from_email: null, subject: null }
  );
  // Und das sichtbare Ticket des anderen Kunden ist unberührt.
  assert.equal((await call("GET", `/api/tickets/${keptTicket}`)).status, 200);
});
