// Ereignis-Rückgrat (2026-10-01), Seite tickets: Abonnent POST /api/internal/events/ingest →
// externe Webhooks (Katalogtypen, Signatur, Idempotenz je Webhook × event_id, Rechte des
// Besitzers, Aliase ohne Doppel-Zustellung), Relais für ticket.assigned/ticket.commented und die
// Outbox-Routen.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-backbone-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3563";
process.env.TICKETS_WEBHOOK_KEY = "test-webhook-key";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "STACK_PERMS_STRICT"]) delete process.env[k];

const PERMS = require("@emha/stack-core/stack-perms");
const W = require("../lib/webhooks");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const ALL = PERMS.ALL_KEYS;
const ROLES = { "a.schmidt": ALL, "c.ohne": ALL.filter((k) => k !== "rmm.view") };
let settingsBroken = false;
const fakeSettings = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  const u = new URL(req.url, "http://x");
  const user = u.searchParams.get("user");
  if (u.pathname === "/api/internal/permissions") {
    if (settingsBroken || !ROLES[user]) { res.statusCode = 500; return res.end("{}"); }
    return res.end(JSON.stringify({ source: "rollen", roles: ["r"], permissions: ROLES[user] }));
  }
  if (u.pathname === "/api/internal/user-security") {
    if (settingsBroken) { res.statusCode = 500; return res.end("{}"); }
    return res.end(JSON.stringify({ username: user, active: true }));
  }
  res.statusCode = req.method === "POST" ? 202 : 404;
  res.end("{}");
});

const sent = [];
async function fakeTransport(req) { sent.push(req); return { status: 200 }; }
async function fakeResolve() { return "203.0.113.10"; }

const H = (user) => ({ "X-Internal-Auth": "test", "X-Authentik-Username": user, "X-Authentik-Name": user, "X-Authentik-Groups": "admins" });
const CUST = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets"); // Dienst-Token (vf-w3b-auth)
const CENTRAL = "77777777-6666-5555-4444-333333333333";
let app, server, base, db, custA;

async function call(method, url, { body, headers = H("a.schmidt") } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
async function newHook(user, events, name = "Hook") {
  const r = await call("POST", "/api/settings/webhooks", { headers: H(user), body: { name, url: "https://hooks.example.test/in", events } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}
const deliveriesOf = (id) => db.prepare("SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id").all(id);
const off = (id) => db.prepare("UPDATE webhooks SET active = 0 WHERE id = ?").run(id);
let seq = 0;
function stackEvent(type, extra = {}) {
  return {
    schema: "stack.event/1",
    event_id: `33333333-3333-3333-3333-${String(++seq).padStart(12, "0")}`,
    type,
    ts: new Date().toISOString(),
    customer_id: CENTRAL,
    actor: { kind: "system", name: "doku" },
    subject: { type: "device", id: "7", label: "SRV-01", ref: "emha:doku:device:g7" },
    data: { device: "SRV-01" },
    ...extra,
  };
}
const outbox = () => db.prepare("SELECT payload_json FROM event_outbox ORDER BY rowid").all().map((r) => JSON.parse(r.payload_json));

before(async () => {
  await new Promise((r) => fakeSettings.listen(3563, "127.0.0.1", r));
  app = createApp({ webhookTransport: fakeTransport, webhookResolve: fakeResolve });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  custA = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)").run("Rückgrat GmbH", CENTRAL, "K-3001", Date.now()).lastInsertRowid;
  await new Promise((r) => setTimeout(r, 300)); // Outbox-Tabelle (start() ist asynchron)
});
after(() => {
  server.close();
  fakeSettings.close();
  app.publicApi.dispatcher.close();
});

test("Webhook-Auswahl: Katalog nach App gruppiert, bisherige Namen als Alias, unbekannte abgelehnt", async () => {
  const r = await call("GET", "/api/settings/api-keys");
  assert.equal(r.status, 200);
  const groups = r.data.eventGroups;
  assert.equal(groups[0].app, "tickets");
  const ticketKeys = groups[0].events.map((e) => e.key);
  for (const k of ["ticket.created", "ticket.updated", "ticket.status_changed", "ticket.commented", "alert.created", "ticket.closed", "ticket.assigned"]) assert.ok(ticketKeys.includes(k), k);
  assert.equal(groups[0].events.find((e) => e.key === "ticket.status_changed").alias, true);
  assert.equal(groups[0].events.filter((e) => e.key === "ticket.commented").length, 1, "kein Doppel lokal/Katalog");
  const doku = groups.find((g) => g.app === "doku");
  assert.equal(doku.label, "Dokumentation");
  assert.ok(doku.events.some((e) => e.key === "device.offline"));
  assert.equal(W.validateInput({ name: "x", url: "https://hooks.example.test/a", events: ["device.offline"] }).error, undefined);
  assert.match(W.validateInput({ name: "x", url: "https://hooks.example.test/a", events: ["device.explodiert"] }).error, /unbekanntes Ereignis/);
});

test("Ingest: nur mit Kundenstamm-Geheimnis, sonst 404", async () => {
  const r = await call("POST", "/api/internal/events/ingest", { headers: { "X-Internal-Auth": "falsch" }, body: { events: [] } });
  assert.equal(r.status, 404);
  const ok = await call("POST", "/api/internal/events/ingest", { headers: CUST, body: { events: [] } });
  assert.equal(ok.status, 200);
});

test("Katalogtyp aus dem Rückgrat → signierte Webhook-Zustellung; doppelt geliefert bleibt einmal", async () => {
  const h = await newHook("a.schmidt", ["device.offline", "ticket.created"], "Geräte");
  const e = stackEvent("device.offline");
  const r = await call("POST", "/api/internal/events/ingest", { headers: CUST, body: { events: [e, stackEvent("ticket.created", { subject: { type: "ticket", id: "1" }, data: {} }), { type: "quatsch", event_id: "kaputt-1" }] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.accepted, 1);
  assert.equal(r.data.skipped, 1, "ticket.created entsteht lokal und kommt nicht aus dem Rückgrat");
  assert.deepEqual(r.data.rejectedIds, ["kaputt-1"]);
  const again = await call("POST", "/api/internal/events/ingest", { headers: CUST, body: { events: [e] } });
  assert.equal(again.data.accepted, 0);
  assert.equal(deliveriesOf(h.id).length, 1);
  assert.equal(deliveriesOf(h.id)[0].stack_event_id, e.event_id);

  sent.length = 0;
  await app.webhooks.deliver();
  const req = sent.find((s) => s.headers["X-Webhook-Event"] === "device.offline");
  assert.ok(req, "zugestellt");
  const ts = req.headers["X-Webhook-Timestamp"];
  assert.equal(req.headers["X-Webhook-Signature"], `sha256=${crypto.createHmac("sha256", h.secret).update(`${ts}.${req.body}`).digest("hex")}`);
  const payload = JSON.parse(req.body);
  assert.equal(payload.event, "device.offline");
  assert.equal(payload.data.event.id, e.event_id);
  assert.equal(payload.data.event.title, "Gerät offline");
  assert.equal(payload.data.event.subject.ref, "emha:doku:device:g7");
  assert.equal(payload.data.event.customerId, CENTRAL);
  off(h.id);
});

test("Rechte des Besitzers: ohne rmm.view keine Geräte-Ereignisse", async () => {
  const h = await newHook("c.ohne", ["device.offline"], "Ohne RMM");
  const r = await call("POST", "/api/internal/events/ingest", { headers: CUST, body: { events: [stackEvent("device.offline")] } });
  assert.equal(r.data.accepted, 0);
  assert.equal(deliveriesOf(h.id).length, 0);
  off(h.id);
});

test("Kunde im Papierkorb: keine Zustellung", async () => {
  const h = await newHook("a.schmidt", ["device.online"], "Papierkorb");
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(custA);
  const r = await call("POST", "/api/internal/events/ingest", { headers: CUST, body: { events: [stackEvent("device.online")] } });
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(custA);
  assert.equal(r.data.accepted, 0);
  off(h.id);
});

test("Aliase: ticket.status_changed weiter aus den eigenen Tabellen, ticket.closed aus dem Rückgrat — kein Doppel", async () => {
  const h = await newHook("a.schmidt", ["ticket.status_changed", "ticket.closed", "ticket.commented"], "Alias");
  const t = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Alias-Ticket" } })).data;
  await call("PATCH", `/api/tickets/${t.id}`, { body: { status: "geschlossen" } });
  await call("POST", `/api/tickets/${t.id}/comments`, { body: { body: "Erledigt", internal: false } });
  await app.webhooks.collect();
  const local = deliveriesOf(h.id).map((d) => d.event);
  assert.ok(local.includes("ticket.status_changed"));
  assert.equal(local.filter((x) => x === "ticket.commented").length, 1);

  const subj = { type: "ticket", id: String(t.id), label: "T", ref: `emha:tickets:ticket:${t.id}` };
  const r = await call("POST", "/api/internal/events/ingest", {
    headers: CUST,
    body: { events: [
      stackEvent("ticket.closed", { subject: subj, data: {} }),
      stackEvent("ticket.commented", { subject: subj, data: { number: String(t.number), internal: false } }),
    ] },
  });
  assert.equal(r.data.accepted, 1, "nur ticket.closed");
  assert.equal(r.data.skipped, 1, "ticket.commented kommt lokal");
  const all = deliveriesOf(h.id).map((d) => d.event);
  assert.equal(all.filter((x) => x === "ticket.commented").length, 1);
  assert.equal(all.filter((x) => x === "ticket.closed").length, 1);
  off(h.id);
});

test("settings nicht erreichbar → 503, der Kundenstamm wiederholt später (nichts verloren)", async () => {
  const h = await newHook("a.schmidt", ["alarm.raised"], "Ausfall");
  settingsBroken = true;
  // Zwischengespeicherte Rechte überbrücken kurze Ausfälle; ein neuer Besitzer ist ungeprüft.
  db.prepare("UPDATE webhooks SET owner = 'z.neu' WHERE id = ?").run(h.id);
  const r = await call("POST", "/api/internal/events/ingest", { headers: CUST, body: { events: [stackEvent("alarm.raised", { data: { alarm: "Platte voll", severity: "warning" } })] } });
  settingsBroken = false;
  assert.equal(r.status, 503);
  assert.equal(deliveriesOf(h.id).length, 0);
  off(h.id);
});

test("Relais: Zuweisung und Kommentar werden zu ticket.assigned/ticket.commented — ohne Kommentartext", async () => {
  app.stackRelay.tick(); // Stand nachziehen
  const before = outbox().length;
  const t = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Relais" } })).data;
  await call("PATCH", `/api/tickets/${t.id}`, { body: { assignee: "a.schmidt" } });
  await call("POST", `/api/tickets/${t.id}/comments`, { body: { body: "Geheimer Inhalt 123", internal: true } });
  const r = app.stackRelay.tick();
  assert.ok(r.emitted >= 2);
  const fresh = outbox().slice(before);
  const assigned = fresh.find((e) => e.type === "ticket.assigned" && e.subject.id === String(t.id));
  assert.ok(assigned, "ticket.assigned");
  assert.equal(assigned.data.assignee, "a.schmidt");
  assert.equal(assigned.customer_id, CENTRAL);
  assert.equal(assigned.subject.ref, `emha:tickets:ticket:${t.id}`);
  const commented = fresh.find((e) => e.type === "ticket.commented" && e.subject.id === String(t.id));
  assert.ok(commented, "ticket.commented");
  assert.equal(commented.data.internal, true);
  assert.ok(!JSON.stringify(fresh).includes("Geheimer Inhalt"), "kein Kommentartext im Ereignis");
  assert.equal(app.stackRelay.tick().emitted, 0, "kein zweites Mal");
});

test("Outbox-Routen: Zustand und Erneut zustellen nur mit Kundenstamm-Geheimnis", async () => {
  const no = await call("GET", "/api/internal/events/outbox-status", { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(no.status, 404);
  const s = await call("GET", "/api/internal/events/outbox-status", { headers: CUST });
  assert.equal(s.status, 200);
  assert.equal(s.data.app, "tickets");
  assert.equal(s.data.enabled, true);
  assert.ok(s.data.pending >= 1, "Kundenstamm ist im Test nicht erreichbar → Ereignisse warten");
  const r = await call("POST", "/api/internal/events/outbox-retry", { headers: CUST });
  assert.equal(r.status, 200);
  assert.equal(typeof r.data.revived, "number");
});
