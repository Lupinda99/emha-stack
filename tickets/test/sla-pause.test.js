// SLA-Pause bei „wartet auf Kunde" (Tiefe-Audit A3, Paket 5): Schalter je Vertrag, Vorgabe aus.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-sla-pause-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { getDb } = require("../lib/db");
const { ticketSla, computeDueDates } = require("../lib/sla");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const HOUR = 60 * 60 * 1000;
let app;
let server;
let base;
let customerId;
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
  customerId = (await call("POST", "/api/customers", { body: { name: "Warte GmbH" } })).data.id;
  pauseContract = (await call("POST", "/api/contracts", { body: { customerId, name: "Mit Pause", kind: "flatrate", period: "monat", periodStart: "2026-01-01", slaPauseWaiting: true } })).data.id;
  plainContract = (await call("POST", "/api/contracts", { body: { customerId, name: "Ohne Pause", kind: "flatrate", period: "monat", periodStart: "2026-01-01" } })).data.id;
});
after(() => server.close());

const db = () => getDb();
const row = (id) => db().prepare("SELECT * FROM tickets WHERE id = ?").get(id);

test("Vertrag: Schalter ist ohne Angabe aus und bleibt bei PUT ohne Feld erhalten", async () => {
  assert.equal((await call("GET", `/api/contracts/${plainContract}`)).data.slaPauseWaiting, false);
  const c = (await call("GET", `/api/contracts/${pauseContract}`)).data;
  assert.equal(c.slaPauseWaiting, true);
  const { slaPauseWaiting, usage, renewalState, customerName, ...rest } = c;
  assert.equal((await call("PUT", `/api/contracts/${pauseContract}`, { body: rest })).status, 200);
  assert.equal((await call("GET", `/api/contracts/${pauseContract}`)).data.slaPauseWaiting, true);
});

test("Ohne Schalter läuft die Uhr bei „wartet auf Kunde“ weiter", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: plainContract, title: "Ohne Pause" } })).data.id;
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  assert.equal(row(t).sla_paused_at, null);
  const detail = (await call("GET", `/api/tickets/${t}`)).data;
  assert.ok(!detail.sla.paused);
  assert.ok(!detail.events.some((e) => e.kind === "sla_pause"));
});

test("Mit Schalter: Pause beginnt, Anzeige eingefroren, beim Verlassen verschieben sich offene Fristen", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: pauseContract, title: "Mit Pause", priority: "normal" } })).data.id;
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  const paused = row(t);
  assert.ok(paused.sla_paused_at, "Pause hat begonnen");
  let detail = (await call("GET", `/api/tickets/${t}`)).data;
  assert.equal(detail.sla.paused, true);
  assert.equal(detail.sla.worst, "pausiert");
  assert.ok(detail.events.some((e) => e.kind === "sla_pause"));

  // Pause zwei Stunden zurückdatieren, dann weiter bearbeiten.
  const pausedAt = Date.now() - 2 * HOUR;
  db().prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(pausedAt, t);
  const before = row(t);
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "offen" } });
  const after1 = row(t);
  assert.equal(after1.sla_paused_at, null);
  const shift = after1.sla_resolve_due_at - before.sla_resolve_due_at;
  assert.ok(shift >= 2 * HOUR && shift < 2 * HOUR + 60000, `Lösungsfrist um ~2 h verschoben (${shift})`);
  assert.equal(after1.sla_response_due_at - before.sla_response_due_at, shift);
  assert.equal(after1.sla_paused_ms, shift);
  detail = (await call("GET", `/api/tickets/${t}`)).data;
  const resume = detail.events.find((e) => e.kind === "sla_resume");
  assert.equal(resume.payload.dauerMinuten, 120);

  // Prioritätswechsel danach: die bisherige Pause bleibt in den Fristen enthalten.
  await call("PATCH", `/api/tickets/${t}`, { body: { priority: "hoch" } });
  const after2 = row(t);
  const expected = computeDueDates({ createdAt: after2.created_at, priority: "hoch", contract: db().prepare("SELECT * FROM contracts WHERE id = ?").get(pauseContract), defaults: null, pausedMs: after1.sla_paused_ms });
  assert.equal(after2.sla_resolve_due_at, expected.slaResolveDueAt);
});

test("Eine schon vor der Pause überschrittene Frist bleibt, wie sie war", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: pauseContract, title: "Schon verletzt" } })).data.id;
  const past = Date.now() - 5 * HOUR;
  db().prepare("UPDATE tickets SET sla_response_due_at = ? WHERE id = ?").run(past, t);
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  assert.equal((await call("GET", `/api/tickets/${t}`)).data.sla.worst, "verletzt");
  db().prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(Date.now() - HOUR, t);
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "offen" } });
  assert.equal(row(t).sla_response_due_at, past);
});

test("Vertragswechsel während der Pause beendet sie sauber", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: pauseContract, title: "Wechsel in Pause" } })).data.id;
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  db().prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(Date.now() - HOUR, t);
  await call("PUT", `/api/tickets/${t}`, { body: { customerId, contractId: plainContract, title: "Wechsel in Pause" } });
  const r = row(t);
  assert.equal(r.sla_paused_at, null);
  assert.ok(r.sla_paused_ms >= HOUR);
  const events = (await call("GET", `/api/tickets/${t}`)).data.events;
  assert.ok(events.some((e) => e.kind === "sla_resume" && e.payload.grund === "Vertragswechsel"));
});

test("SLA-Wachen überspringen pausierte Tickets", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: pauseContract, title: "Wache" } })).data.id;
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  db().prepare("UPDATE tickets SET sla_response_due_at = ?, sla_resolve_due_at = ? WHERE id = ?").run(Date.now() + 60000, Date.now() + 120000, t);
  await app.runMinuteJob(Date.now() + 10 * HOUR);
  const events = (await call("GET", `/api/tickets/${t}`)).data.events;
  assert.ok(!events.some((e) => e.kind === "sla_at_risk" || e.kind === "sla_breached"));
});

test("ticketSla: pausiert friert den Rest ein", () => {
  const now = 1_000_000_000_000;
  const t = { created_at: now - 10 * HOUR, sla_response_due_at: now + 5 * HOUR, sla_resolve_due_at: now + 20 * HOUR, sla_paused_at: now - 3 * HOUR };
  const s = ticketSla(t, now);
  assert.equal(s.paused, true);
  assert.equal(s.remainingMs, 8 * HOUR);
});
