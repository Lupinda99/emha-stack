// Wartungspläne: erst die reine Terminrechnung (lib/recurring.js, Zeit gestellt), dann die
// Verwaltung und der Minutenjob über HTTP.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-recurring-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const recurring = require("../lib/recurring");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PLAIN = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-tickets" };
let app;
let server;
let base;
let customerId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

const T = (iso) => Date.parse(iso);

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
});
after(() => server.close());

// --- Terminrechnung -----------------------------------------------------------------------------

test("firstRunAt wöchentlich: nächster passender Wochentag um 07:00 UTC", () => {
  // 2026-01-05 ist ein Montag. Von Dienstag 09:00 aus ist der nächste Montag der 12.
  const next = recurring.firstRunAt({ interval: "woechentlich", weekday: 1 }, T("2026-01-06T09:00:00Z"));
  assert.equal(new Date(next).toISOString(), "2026-01-12T07:00:00.000Z");
  // Am Montag selbst, aber vor 07:00, ist heute gemeint.
  const today = recurring.firstRunAt({ interval: "woechentlich", weekday: 1 }, T("2026-01-05T05:00:00Z"));
  assert.equal(new Date(today).toISOString(), "2026-01-05T07:00:00.000Z");
});

test("firstRunAt monatlich: dieser Monat, wenn der Tag noch kommt, sonst der nächste", () => {
  const thisMonth = recurring.firstRunAt({ interval: "monatlich", dayOfMonth: 15 }, T("2026-01-02T09:00:00Z"));
  assert.equal(new Date(thisMonth).toISOString(), "2026-01-15T07:00:00.000Z");
  const nextMonth = recurring.firstRunAt({ interval: "monatlich", dayOfMonth: 15 }, T("2026-01-20T09:00:00Z"));
  assert.equal(new Date(nextMonth).toISOString(), "2026-02-15T07:00:00.000Z");
});

test("advance: Tag im Monat wird auf die Monatslänge geklemmt und kehrt danach zurück", () => {
  const jan31 = T("2026-01-31T07:00:00Z");
  const feb = recurring.advance(jan31, { interval: "monatlich", dayOfMonth: 31 });
  assert.equal(new Date(feb).toISOString(), "2026-02-28T07:00:00.000Z");
  const mar = recurring.advance(feb, { interval: "monatlich", dayOfMonth: 31 });
  assert.equal(new Date(mar).toISOString(), "2026-03-31T07:00:00.000Z");
});

test("advance: Quartal springt drei Monate, jährlich zwölf, wöchentlich sieben Tage", () => {
  const start = T("2026-01-10T07:00:00Z");
  assert.equal(new Date(recurring.advance(start, { interval: "quartal", dayOfMonth: 10 })).toISOString(), "2026-04-10T07:00:00.000Z");
  assert.equal(new Date(recurring.advance(start, { interval: "jaehrlich", dayOfMonth: 10 })).toISOString(), "2027-01-10T07:00:00.000Z");
  assert.equal(new Date(recurring.advance(start, { interval: "woechentlich" })).toISOString(), "2026-01-17T07:00:00.000Z");
});

test("catchUp: ein lange überfälliger Plan landet wieder in der Zukunft, nicht bei jedem Zyklus", () => {
  const overdue = T("2026-01-05T07:00:00Z");
  const now = T("2026-04-20T09:00:00Z");
  const next = recurring.catchUp(overdue, { interval: "woechentlich" }, now);
  assert.ok(next > now, "nächster Termin muss in der Zukunft liegen");
  assert.ok(next - now < 8 * 24 * 3600 * 1000, "und zwar innerhalb einer Woche");
});

test("describe: jeder Takt bekommt einen deutschen Satz", () => {
  assert.equal(recurring.describe({ interval: "woechentlich", weekday: 3 }), "jeden Mittwoch");
  assert.equal(recurring.describe({ interval: "monatlich", dayOfMonth: 1 }), "monatlich am 1.");
  assert.equal(recurring.describe({ interval: "quartal", dayOfMonth: 5 }), "alle drei Monate am 5.");
});

// --- Verwaltung und Job -------------------------------------------------------------------------

test("Wartungsplan anlegen: Pflichtfelder, nur Administratoren, nextRunAt wird gesetzt", async () => {
  assert.equal((await call("POST", "/api/recurring", { body: { customerId, title: "X", interval: "woechentlich" } })).status, 400);
  assert.equal((await call("POST", "/api/recurring", { body: { customerId, title: "X", interval: "quatsch" } })).status, 400);
  assert.equal((await call("POST", "/api/recurring", { body: { customerId, title: "X", interval: "monatlich", dayOfMonth: 1 }, headers: PLAIN })).status, 403);
  const r = await call("POST", "/api/recurring", {
    body: { customerId, title: "Serverprüfung", description: "Monatliche Sichtprüfung", interval: "monatlich", dayOfMonth: 1, priority: "hoch", category: "Projekt", checklist: ["Backups prüfen", "Updates einspielen"] },
  });
  assert.equal(r.status, 201);
  assert.ok(r.data.nextRunAt > Date.now());
  const list = await call("GET", "/api/recurring");
  const plan = list.data.recurring.find((p) => p.id === r.data.id);
  assert.equal(plan.rhythm, "monatlich am 1.");
  assert.equal(plan.checklist.length, 2);
  assert.equal(plan.active, true);
});

test("Wartungsplan: unbekannter Kunde ist 404, fremder Vertrag 400", async () => {
  assert.equal((await call("POST", "/api/recurring", { body: { customerId: 999999, title: "X", interval: "monatlich", dayOfMonth: 1 } })).status, 404);
  const other = (await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner" } })).data.id;
  const contract = (await call("POST", "/api/contracts", { body: { customerId: other, name: "Flat", kind: "flatrate", period: "monat", periodStart: "2026-01-01" } })).data.id;
  const r = await call("POST", "/api/recurring", { body: { customerId, title: "X", interval: "monatlich", dayOfMonth: 1, contractId: contract } });
  assert.equal(r.status, 400);
});

test("Minutenjob: ein fälliger Plan erzeugt GENAU EIN Ticket mit Verlaufseintrag und schiebt den Termin", async () => {
  const created = await call("POST", "/api/recurring", { body: { customerId, title: "Wöchentlicher Check", interval: "woechentlich", weekday: 1, checklist: ["Log ansehen"] } });
  const planId = created.data.id;
  // Termin künstlich in die Vergangenheit ziehen, damit der Job ihn sieht (dieselbe Datenbank wie
  // der Dienst — getDb() liefert die eine zwischengespeicherte Verbindung).
  const past = Date.now() - 30 * 24 * 3600 * 1000;
  const db = require("../lib/db").getDb();
  db.prepare("UPDATE recurring_tickets SET next_run_at = ? WHERE id = ?").run(past, planId);

  const before = (await call("GET", "/api/tickets?q=Wöchentlicher")).data.total;
  const run = await app.runMinuteJob();
  assert.equal(run.recurring.filter((c) => c.recurringId === planId).length, 1);
  const after = (await call("GET", "/api/tickets?q=Wöchentlicher")).data.total;
  assert.equal(after, before + 1);

  const plan = (await call("GET", "/api/recurring")).data.recurring.find((p) => p.id === planId);
  assert.ok(plan.nextRunAt > Date.now(), "Termin muss nach dem Lauf in der Zukunft liegen");
  assert.ok(plan.lastTicketId);

  const ticket = (await call("GET", `/api/tickets/${plan.lastTicketId}`)).data;
  assert.equal(ticket.source, "wartungsplan");
  assert.ok(ticket.events.some((e) => e.kind === "wartungsplan"));
  assert.equal(ticket.checklist.length, 1);

  // Zweiter Lauf direkt danach legt nichts nach — der Termin liegt ja wieder vorn.
  const second = await app.runMinuteJob();
  assert.equal(second.recurring.filter((c) => c.recurringId === planId).length, 0);
});

test("Wartungsplan: inaktive Pläne laufen nicht, „Jetzt ausführen“ legt sofort an, Löschen geht", async () => {
  const r = await call("POST", "/api/recurring", { body: { customerId, title: "Ruhender Plan", interval: "monatlich", dayOfMonth: 1, active: false } });
  const db = require("../lib/db").getDb();
  db.prepare("UPDATE recurring_tickets SET next_run_at = ? WHERE id = ?").run(Date.now() - 1000, r.data.id);
  const run = await app.runMinuteJob();
  assert.equal(run.recurring.filter((c) => c.recurringId === r.data.id).length, 0);

  const now = await call("POST", `/api/recurring/${r.data.id}/run`);
  assert.equal(now.status, 201);
  assert.ok(now.data.ticketId);

  assert.equal((await call("DELETE", `/api/recurring/${r.data.id}`, { headers: PLAIN })).status, 403);
  assert.equal((await call("DELETE", `/api/recurring/${r.data.id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/recurring/${r.data.id}`)).status, 404);
});
