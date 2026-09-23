// Gespeicherte Ansichten (Migration 11): je Benutzer, Owner-Trennung, Validierung als eigener
// ablehnender Schritt — dazu die Listenfilter der eingebauten Ansichten (staleDays, sla=gefahr).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-views-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

let server;
let base;
const ANNA = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins|tool-tickets" };
const BEN = { ...ANNA, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = ANNA } = {}) {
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

let customerId;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  customerId = (await call("POST", "/api/customers", { body: { name: "Ansichten GmbH" } })).data.id;
});
after(() => server.close());

test("Ansicht anlegen, lesen, umbenennen, löschen — nur die eigenen", async () => {
  const created = await call("POST", "/api/views", { body: { name: "Meine kritischen", query: { status: "open", priority: "kritisch", assignee: "a.schmidt" } } });
  assert.equal(created.status, 201);
  assert.equal(created.data.name, "Meine kritischen");
  assert.deepEqual(created.data.query, { status: "open", priority: "kritisch", assignee: "a.schmidt" });
  const id = created.data.id;

  // Ben sieht Annas Ansicht nicht und kann sie weder ändern noch löschen (404, keine Existenz-Info).
  assert.deepEqual((await call("GET", "/api/views", { headers: BEN })).data.views, []);
  assert.equal((await call("PUT", `/api/views/${id}`, { headers: BEN, body: { name: "Gekapert", query: {} } })).status, 404);
  assert.equal((await call("DELETE", `/api/views/${id}`, { headers: BEN })).status, 404);

  // Gleicher Name bei einem anderen Benutzer ist erlaubt, beim selben nicht.
  assert.equal((await call("POST", "/api/views", { headers: BEN, body: { name: "Meine kritischen", query: { priority: "kritisch" } } })).status, 201);
  assert.equal((await call("POST", "/api/views", { body: { name: "Meine kritischen", query: {} } })).status, 409);

  const renamed = await call("PUT", `/api/views/${id}`, { body: { name: "Kritisch (ich)", query: created.data.query } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.name, "Kritisch (ich)");
  const mine = (await call("GET", "/api/views")).data.views;
  assert.deepEqual(mine.map((v) => v.name), ["Kritisch (ich)"]);

  assert.equal((await call("DELETE", `/api/views/${id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/views/${id}`)).status, 404);
  assert.deepEqual((await call("GET", "/api/views")).data.views, []);
  assert.equal((await call("GET", "/api/views", { headers: BEN })).data.views.length, 1);
});

test("Ansicht: Validierung lehnt ab, statt still zu kürzen", async () => {
  const bad = [
    { name: "", query: {} },
    { name: "x".repeat(61), query: {} },
    { name: "Steuer\u0007zeichen", query: {} },
    { name: "Ohne Filter" },
    { name: "Array", query: ["status"] },
    { name: "Unbekannt", query: { status: "open", drop: "table" } },
    { name: "Objektwert", query: { status: { $ne: 1 } } },
    { name: "Zu lang", query: { q: "x".repeat(201) } },
    { name: "Zu groß", query: Object.fromEntries(["status", "customerId", "assignee", "teamId", "q", "priority", "tagId", "category", "contractId", "source", "sla"].map((k) => [k, "y".repeat(199)])) },
  ];
  for (const body of bad) {
    const r = await call("POST", "/api/views", { body });
    assert.equal(r.status, 400, `sollte abgelehnt werden: ${JSON.stringify(body).slice(0, 80)}`);
    assert.ok(r.data.error);
  }
  // Leere Werte fallen weg, Zahlen werden Text.
  const ok = await call("POST", "/api/views", { body: { name: "  Gruppe 3  ", query: { teamId: 3, q: "", status: "open" } } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.name, "Gruppe 3");
  assert.deepEqual(ok.data.query, { teamId: "3", status: "open" });
  await call("DELETE", `/api/views/${ok.data.id}`);
});

test("Ansicht: höchstens 50 je Benutzer", async () => {
  const H = { ...BEN, "X-Authentik-Username": "c.viel" };
  for (let i = 0; i < 50; i += 1) assert.equal((await call("POST", "/api/views", { headers: H, body: { name: `V${i}`, query: { q: String(i) } } })).status, 201);
  assert.equal((await call("POST", "/api/views", { headers: H, body: { name: "V50", query: {} } })).status, 400);
});

test("Listenfilter staleDays: misst ab dem letzten Statuswechsel, nicht ab updated_at", async () => {
  const mk = async (title) => (await call("POST", "/api/tickets", { body: { customerId, title } })).data.id;
  const oldWait = await mk("Wartet lange");
  const newWait = await mk("Wartet kurz");
  for (const id of [oldWait, newWait]) assert.equal((await call("PATCH", `/api/tickets/${id}`, { body: { status: "wartet_kunde" } })).status, 200);
  const db = getDb();
  const fourDaysAgo = Date.now() - 4 * 24 * 3600 * 1000;
  db.prepare("UPDATE ticket_events SET created_at = ? WHERE ticket_id = ? AND kind = 'status'").run(fourDaysAgo, oldWait);
  db.prepare("UPDATE tickets SET created_at = ? WHERE id IN (?, ?)").run(fourDaysAgo - 1000, oldWait, newWait);
  // Eine interne Notiz frischt updated_at auf — darf am Ergebnis nichts ändern.
  await call("POST", `/api/tickets/${oldWait}/comments`, { body: { body: "Nachgehakt, keine Antwort", internal: true } });

  const list = (await call("GET", `/api/tickets?status=wartet_kunde&staleDays=3&customerId=${customerId}`)).data;
  assert.deepEqual(list.tickets.map((t) => t.id), [oldWait]);
  // Ungültige Werte werden ignoriert (kein Filter).
  const all = (await call("GET", `/api/tickets?status=wartet_kunde&staleDays=abc&customerId=${customerId}`)).data;
  assert.equal(all.total, 2);
});

test("Listenfilter sla=gefahr: verletzt oder bald fällig, nur offene", async () => {
  // Eigener Kunde: die Tickets des vorigen Tests tragen Standard-SLA-Fristen.
  const slaCustomer = (await call("POST", "/api/customers", { body: { name: "SLA-Test AG" } })).data.id;
  const mk = async (title) => (await call("POST", "/api/tickets", { body: { customerId: slaCustomer, title } })).data.id;
  const violated = await mk("SLA verletzt");
  const soon = await mk("SLA bald fällig");
  const fine = await mk("SLA entspannt");
  const db = getDb();
  const now = Date.now();
  const h = 3600 * 1000;
  const set = db.prepare("UPDATE tickets SET created_at = ?, first_response_at = NULL, sla_response_due_at = ?, sla_resolve_due_at = ? WHERE id = ?");
  set.run(now - 10 * h, now - h, now + 10 * h, violated);
  set.run(now - 9 * h, now + h, now + 20 * h, soon); // Reaktion: 1 h Rest von 10 h = 10 %
  set.run(now - h, now + 9 * h, now + 20 * h, fine);
  const ids = async (q) => (await call("GET", `/api/tickets?${q}&customerId=${slaCustomer}`)).data.tickets.map((t) => t.id).sort();
  assert.deepEqual(await ids("sla=gefahr"), [violated, soon].sort());
  assert.deepEqual(await ids("sla=verletzt"), [violated]);
  assert.deepEqual(await ids("sla=bald_faellig"), [soon]);
});
