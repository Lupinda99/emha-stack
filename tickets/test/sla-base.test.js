// Re-Audit R2, Paket R-T1: EINE SLA-Basiszeit für alle Neuberechnungen. Nach einer Wiedereröffnung
// durch den Kunden rechnen Priorität, Vertrag, Kunde, Regeln und Massenaktion ab der
// Wiedereröffnung (tickets.sla_base_at), nicht mehr ab der Anlage. Und: ein kombiniertes PATCH bzw.
// eine Massenaktion mit Status + Priorität verliert die gerade beendete SLA-Pause nicht mehr.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-sla-base-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { getDb } = require("../lib/db");
const { computeDueDates, slaBaseOf, ticketSla } = require("../lib/sla");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PUBLIC = { "X-Internal-Auth": "test" };
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let app;
let server;
let base;
let customerId;
let otherCustomerId;
let pauseContract;
let plainContract;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Basis GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Andere AG" } })).data.id;
  pauseContract = (await call("POST", "/api/contracts", { body: { customerId, name: "Mit Pause", kind: "flatrate", period: "monat", periodStart: "2026-01-01", slaPauseWaiting: true } })).data.id;
  plainContract = (await call("POST", "/api/contracts", { body: { customerId, name: "Ohne Pause", kind: "flatrate", period: "monat", periodStart: "2026-01-01" } })).data.id;
});
after(() => server.close());

const db = () => getDb();
const row = (id) => db().prepare("SELECT * FROM tickets WHERE id = ?").get(id);

// Ticket vor `ageDays` Tagen angelegt, gelöst, dann per Statuslink vom Kunden wiedereröffnet.
async function reopenedTicket({ ageDays = 10, contractId = plainContract, priority = "normal" } = {}) {
  const id = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: `Alt ${Math.random()}`, priority, reporterName: "Klara", reporterEmail: "klara@basis.example" } })).data.id;
  const created = Date.now() - ageDays * DAY;
  // Anlage zurückdatieren: die ursprünglichen Fristen liegen damit weit in der Vergangenheit.
  const due = computeDueDates({ createdAt: created, priority, contract: null });
  db().prepare("UPDATE tickets SET created_at = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, first_response_at = ? WHERE id = ?")
    .run(created, due.slaResponseDueAt, due.slaResolveDueAt, created + HOUR, id);
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });
  db().prepare("UPDATE tickets SET resolved_at = ? WHERE id = ?").run(created + 2 * HOUR, id);
  const token = (await call("GET", `/api/tickets/${id}`)).data.statusUrl.split("/").pop();
  const r = await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: "Geht doch wieder nicht." } });
  assert.equal(r.status, 201);
  const t = row(id);
  assert.equal(t.status, "offen");
  assert.ok(t.sla_base_at >= Date.now() - 60 * 1000, "Wiedereröffnung ist die neue Basis");
  return id;
}

test("computeDueDates: Lösungsfrist ab baseAt, Reaktionsfrist ab Anlage, Pausen vor der Basis zählen nicht", () => {
  const createdAt = 1_000_000;
  const baseAt = createdAt + 5 * DAY;
  const d = computeDueDates({ createdAt, baseAt, basePausedMs: 2 * HOUR, pausedMs: 3 * HOUR, priority: "normal", contract: null });
  assert.equal(d.slaResponseDueAt, createdAt + 8 * HOUR + 3 * HOUR);
  assert.equal(d.slaResolveDueAt, baseAt + 72 * HOUR + 1 * HOUR);
  // Ohne Basis wie bisher.
  const old = computeDueDates({ createdAt, pausedMs: HOUR, priority: "normal", contract: null });
  assert.equal(old.slaResolveDueAt, createdAt + 72 * HOUR + HOUR);
  assert.deepEqual(slaBaseOf({ created_at: 5, sla_base_at: 9, sla_base_paused_ms: 1, sla_paused_ms: 4 }), { createdAt: 5, baseAt: 9, basePausedMs: 1, pausedMs: 4 });
  assert.equal(slaBaseOf({ created_at: 5, sla_paused_ms: 4 }, 7).pausedMs, 7);
});

test("ticketSla: „bald fällig“ misst nach der Wiedereröffnung ab der neuen Basis", () => {
  const now = 10 * DAY;
  const t = { created_at: 0, sla_base_at: now - HOUR, sla_resolve_due_at: now + 71 * HOUR, sla_response_due_at: 8 * HOUR, first_response_at: HOUR };
  assert.equal(ticketSla(t, now).resolve.state, "ok");
});

test("Wiedereröffnet, dann Priorität geändert: Frist rechnet ab der Wiedereröffnung, nicht „verletzt“", async () => {
  const id = await reopenedTicket();
  const before = row(id);
  const r = await call("PATCH", `/api/tickets/${id}`, { body: { priority: "hoch" } });
  assert.equal(r.status, 200);
  const t = row(id);
  assert.ok(t.sla_resolve_due_at > Date.now(), "Lösungsfrist liegt in der Zukunft");
  assert.ok(Math.abs(t.sla_resolve_due_at - (before.sla_base_at + 24 * HOUR)) < 1000, "hoch = 24 h ab Wiedereröffnung");
  const detail = (await call("GET", `/api/tickets/${id}`)).data;
  assert.notEqual(detail.sla.resolve.state, "verletzt");
});

test("Wiedereröffnet, dann Vertrags- und Kundenwechsel (PUT): Basis bleibt die Wiedereröffnung", async () => {
  const id = await reopenedTicket({ contractId: null });
  const t0 = (await call("GET", `/api/tickets/${id}`)).data;
  const body = { customerId, contractId: pauseContract, title: t0.title, description: t0.description || "", category: t0.category, reporterName: t0.reporterName, reporterEmail: t0.reporterEmail, dueAt: null };
  const r = await call("PUT", `/api/tickets/${id}`, { body });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(row(id).sla_resolve_due_at > Date.now(), "Vertragswechsel: Frist ab Wiedereröffnung");
  const r2 = await call("PUT", `/api/tickets/${id}`, { body: { ...body, customerId: otherCustomerId, contractId: null } });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  assert.ok(row(id).sla_resolve_due_at > Date.now(), "Kundenwechsel: Frist ab Wiedereröffnung");
});

test("Wiedereröffnet, dann Massenaktion Priorität + Kunde: Basis bleibt, keine Verletzung", async () => {
  const id = await reopenedTicket();
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [id], priority: "kritisch" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(row(id).sla_resolve_due_at > Date.now());
  const r2 = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [id], priority: "niedrig", customerId: otherCustomerId } });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  const t = row(id);
  assert.equal(t.priority, "niedrig");
  // Kundenwechsel NACH der Prioritätsänderung derselben Massenaktion rechnet mit der NEUEN Priorität.
  assert.ok(Math.abs(t.sla_resolve_due_at - (t.sla_base_at + 168 * HOUR)) < 1000, "niedrig = 168 h ab Wiedereröffnung");
});

test("Wiedereröffnet, dann Regel „inaktiv“ ändert die Priorität: Basis bleibt", async () => {
  const id = await reopenedTicket();
  const regelKunde = (await call("POST", "/api/customers", { body: { name: "Regel KG" } })).data.id;
  db().prepare("UPDATE tickets SET customer_id = ? WHERE id = ?").run(regelKunde, id);
  const rule = await call("POST", "/api/automations", { body: { name: "Liegengeblieben", trigger: "inaktiv", conditions: { customerId: regelKunde, days: 1 }, actions: { priority: "hoch" } } });
  assert.equal(rule.status, 201, JSON.stringify(rule.data));
  db().prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(Date.now() - 2 * DAY, id);
  await app.runMinuteJob();
  const t = row(id);
  assert.equal(t.priority, "hoch");
  assert.ok(Math.abs(t.sla_resolve_due_at - (t.sla_base_at + 24 * HOUR)) < 1000, "hoch = 24 h ab Wiedereröffnung");
});

test("PATCH mit Status (Pause endet) UND Priorität: die verschobenen Fristen bleiben erhalten", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, contractId: pauseContract, title: "Pause + Prio", priority: "normal" } })).data.id;
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "wartet_kunde" } });
  // Pause zwei Stunden zurückdatieren.
  db().prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(Date.now() - 2 * HOUR, id);
  const r = await call("PATCH", `/api/tickets/${id}`, { body: { status: "offen", priority: "hoch" } });
  assert.equal(r.status, 200);
  const t = row(id);
  assert.equal(t.sla_paused_at, null);
  assert.ok(t.sla_paused_ms >= 2 * HOUR - 1000, "Pausendauer gespeichert");
  // hoch: Lösung 24 h ab Anlage + Pausendauer — ohne frisches Lesen fehlte die Pause.
  assert.ok(Math.abs(t.sla_resolve_due_at - (t.created_at + 24 * HOUR + t.sla_paused_ms)) < 1000, "Pause bleibt in der neuen Frist");
});

test("Massenaktion mit Status (Pause endet) UND Priorität: Pause geht nicht verloren", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, contractId: pauseContract, title: "Bulk Pause + Prio", priority: "normal" } })).data.id;
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "wartet_kunde" } });
  db().prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(Date.now() - 3 * HOUR, id);
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [id], status: "offen", priority: "kritisch" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = row(id);
  assert.equal(t.sla_paused_at, null);
  assert.ok(t.sla_paused_ms >= 3 * HOUR - 1000);
  assert.ok(Math.abs(t.sla_resolve_due_at - (t.created_at + 8 * HOUR + t.sla_paused_ms)) < 1000, "kritisch = 8 h + Pause");
  assert.ok(Math.abs(t.sla_response_due_at - (t.created_at + 1 * HOUR + t.sla_paused_ms)) < 1000, "Reaktion: 1 h + Pause");
});
