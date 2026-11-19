// „Verknüpft" (Paket objektref): GET /api/internal/related?ref=… für den Fan-out des Kundenstamms.
// Kunde → offene/zuletzt gelöste Tickets und Verträge; Gerät → Tickets mit diesem Gerät; Ticket →
// Kunde, Gerät, Angebot, Projekt; Wissenseintrag → verknüpfte Tickets. Immer nach den Rechten des
// Aufrufers (X-Console-Actor/-Groups), ohne Aufrufer leer.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-related-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.DOMAIN = "example.test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const PERMS = require("../lib/permissions").PERMS;

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const CONSOLE = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets"); // Dienst-Token (vf-w3b-auth)
const as = (actor, groups = "") => require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets", { "X-Console-Actor": actor, "X-Console-Groups": groups });
const ADMIN = as("a.schmidt", "admins");
const CENTRAL = "11111111-2222-3333-4444-555555555555";

let server;
let base;
let db;
let customerId;
let ticketA;
let ticketB;
let ticketDone;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const related = (ref, headers = ADMIN, extra = "") => call("GET", `/api/internal/related?ref=${encodeURIComponent(ref)}${extra}`, { headers });
const group = (r, key) => (r.data.groups || []).find((g) => g.key === key);

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  customerId = db
    .prepare("INSERT INTO customers (name, contact_email, central_id, number, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run("Musterbau GmbH", "info@musterbau.test", CENTRAL, "K-1001", Date.now()).lastInsertRowid;
  const mk = async (title, extra = {}) => (await call("POST", "/api/tickets", { body: { customerId, title, ...extra } })).data.id;
  ticketA = await mk("Drucker streikt", { deviceRef: { deviceId: "12", customerCentralId: CENTRAL, name: "PC-12", key: "g12" } });
  ticketB = await mk("VPN langsam");
  ticketDone = await mk("Monitor flackert", { deviceRef: { deviceId: "12", customerCentralId: CENTRAL, name: "PC-12", key: "g12" } });
  db.prepare("UPDATE tickets SET status = 'geloest', resolved_at = ? WHERE id = ?").run(Date.now(), ticketDone);
  db.prepare("UPDATE tickets SET know_entry_id = 77 WHERE id IN (?, ?)").run(ticketA, ticketB);
  db.prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, active, created_at) VALUES (?, 'Wartung 2026', 'kontingent', 'monat', '2026-01-01', 1, ?)").run(customerId, Date.now());
});
after(() => server.close());

test("related: falsches Secret 404, ungültige Referenz 400", async () => {
  assert.equal((await call("GET", "/api/internal/related?ref=emha:tickets:ticket:1", { headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/related?ref=emha:tickets:ticket:1", { headers: AUTH })).status, 404, "App-Secret öffnet die Console-Route nicht");
  assert.equal((await related("emha:tickets:ticket:abc")).status, 400);
  assert.equal((await related("emha:tickets:ticket:1", ADMIN, "&customer=kaputt")).status, 400);
});

test("related: ohne Aufrufer leer — nie 403 mit Details", async () => {
  const r = await related(`emha:customers:customer:${CENTRAL}`, CONSOLE);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { groups: [] });
});

test("related: Kunde → offene Tickets (Zahl), zuletzt gelöste als Einträge, Verträge", async () => {
  const r = await related(`emha:customers:customer:${CENTRAL}`);
  assert.equal(r.status, 200);
  const t = group(r, "tickets");
  assert.equal(t.count, 2);
  assert.equal(t.summary, "2 offene Tickets");
  assert.equal(t.items.length, 3, "zwei offene, dazu das kürzlich gelöste");
  const done = t.items.find((i) => i.ref === `emha:tickets:ticket:${ticketDone}`);
  assert.equal(done.state, "Gelöst");
  assert.equal(done.tone, "ok");
  assert.match(t.items[0].url, new RegExp(`^https://tickets\\.example\\.test/#/tickets/\\d+\\?customer=${CENTRAL}$`));
  assert.match(t.items[0].title, /^T-\d+ /);
  assert.ok(t.items[0].when);
  assert.equal(t.moreUrl, `https://tickets.example.test/#/tickets?customer=${CENTRAL}`);
  const c = group(r, "contracts");
  assert.equal(c.count, 1);
  assert.equal(c.summary, "1 Vertrag");
  assert.equal(c.items[0].title, "Wartung 2026");
});

test("related: unbekannter oder inaktiver Kunde liefert nichts", async () => {
  assert.deepEqual((await related("emha:customers:customer:99999999-2222-3333-4444-555555555555")).data, { groups: [] });
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(customerId);
  try {
    assert.deepEqual((await related(`emha:customers:customer:${CENTRAL}`)).data, { groups: [] });
  } finally {
    db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(customerId);
  }
});

test("related: Gerät → Tickets mit genau diesem Gerät (auch Alias ohne g)", async () => {
  for (const ref of ["emha:doku:device:g12", "emha:doku:device:12"]) {
    const t = group(await related(ref, ADMIN, `&customer=${CENTRAL}`), "tickets");
    assert.deepEqual(t.items.map((i) => i.ref).sort(), [`emha:tickets:ticket:${ticketA}`, `emha:tickets:ticket:${ticketDone}`].sort());
    assert.equal(t.count, 1, "ein offenes");
  }
  assert.deepEqual((await related("emha:doku:device:r12")).data, { groups: [] }, "Schrankgerät r12 ist ein anderes Gerät");
});

test("related: Ticket → Kunde und Gerät als Bezüge mit Deep-Links in die Ziel-Apps", async () => {
  const r = await related(`emha:tickets:ticket:${ticketA}`);
  const ctx = group(r, "context");
  assert.ok(ctx, "Bezüge fehlen");
  const cust = ctx.items.find((i) => i.ref === `emha:customers:customer:${CENTRAL}`);
  assert.equal(cust.title, "Musterbau GmbH");
  assert.equal(cust.url, `https://customers.example.test/?customer=${CENTRAL}#/kunden/${CENTRAL}`);
  const dev = ctx.items.find((i) => i.ref === "emha:doku:device:g12");
  assert.equal(dev.title, "PC-12");
  assert.equal(dev.url, `https://doku.example.test/?customer=${CENTRAL}&device=g12#/geraet`);
  assert.equal(ctx.summary, "Kunde · Gerät");
});

test("related: Wissenseintrag → verknüpfte Tickets (statt Doppelsprung know → tickets)", async () => {
  const t = group(await related("emha:know:entry:77"), "tickets");
  assert.equal(t.count, 2);
  assert.equal(t.summary, "2 Tickets");
  assert.deepEqual((await related("emha:know:entry:78")).data, { groups: [] });
});

test("related: Sichtbarkeit — ohne „Alle Tickets sehen“ nur eigene, Fremde sehen nichts", async () => {
  const orig = PERMS.permissionsFor;
  PERMS.permissionsFor = async () => ({ permissions: new Set(["tickets.sehen"]) });
  try {
    const stranger = await related(`emha:customers:customer:${CENTRAL}`, as("n.niemand", "tool-tickets"));
    assert.equal(group(stranger, "tickets"), undefined, "keine fremden Tickets");
    const entry = await related("emha:know:entry:77", as("n.niemand", "tool-tickets"));
    assert.deepEqual(entry.data.groups.filter((g) => g.key === "tickets"), []);
    const ticket = await related(`emha:tickets:ticket:${ticketA}`, as("n.niemand", "tool-tickets"));
    assert.deepEqual(ticket.data, { groups: [] }, "fremdes Ticket: nicht einmal der Kunde");
    // Der Ersteller sieht seine eigenen.
    const own = await related(`emha:customers:customer:${CENTRAL}`, as("a.schmidt", "tool-tickets"));
    assert.equal(group(own, "tickets").count, 2);
  } finally {
    PERMS.permissionsFor = orig;
  }
});
