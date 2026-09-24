// Kundenportal — interne, NUR LESENDE Endpunkte in tickets (Spec §1.2, Schritt 1+2). Eigenes
// Geheimnis, Felder-Whitelist, Mandantengrenze, opake Kennungen statt fortlaufender Nummern.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-portal-"));
process.env.INTERNAL_SECRET = "test";
process.env.PORTAL_API_SECRET = "portal-test-secret";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PORTAL_ALL = { "X-Internal-Auth": "portal-test-secret", "X-Portal-Customer": "cust-central-1", "X-Portal-Contact": "contact-petra", "X-Portal-Scope": "all" };
const PORTAL_OWN = { "X-Internal-Auth": "portal-test-secret", "X-Portal-Customer": "cust-central-1", "X-Portal-Contact": "contact-petra", "X-Portal-Scope": "own" };

let server;
let base;
let db;
let customerId;
let ticketA, ticketB;

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();

  customerId = (await call("POST", "/api/customers", { body: { name: "Ostermann Bau GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-central-1", customerId);

  const other = (await call("POST", "/api/customers", { body: { name: "Fremdfirma GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-central-2", other);

  // Ticket A: Ansprechpartner ist die anfragende Kontaktperson (contact-petra) — "mine".
  ticketA = (await call("POST", "/api/tickets", {
    body: { customerId, title: "Drucker druckt nicht", description: "Seit heute früh", reporterName: "Petra Ostermann", reporterEmail: "petra@ostermann.example" },
  })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ?").run("contact-petra", ticketA);

  // Ticket B: derselbe Kunde, aber ein anderer Ansprechpartner (Kollege) — sichtbar bei scope=all,
  // nicht bei scope=own.
  ticketB = (await call("POST", "/api/tickets", {
    body: { customerId, title: "VPN geht nicht", description: "Seit gestern", reporterName: "Kolja Ostermann", reporterEmail: "kolja@ostermann.example" },
  })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ?").run("contact-kolja", ticketB);

  // Ticket bei der Fremdfirma — darf niemals im Portal des ersten Kunden auftauchen (IDOR-Kanarienvogel).
  await call("POST", "/api/tickets", { body: { customerId: other, title: "Fremdes Ticket" } });

  await call("POST", `/api/tickets/${ticketA}/comments`, { body: { body: "Interne Notiz, geht niemanden an", internal: true } });
  await call("POST", `/api/tickets/${ticketA}/comments`, { body: { body: "Wir schauen uns das an." } });
});
after(() => server.close());

test("403/404 ohne gültiges Geheimnis; TICKETS-/CUSTOMERS_INTERNAL_SECRET öffnet die Portal-Route nicht", async () => {
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...PORTAL_ALL, "X-Internal-Auth": "" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...PORTAL_ALL, "X-Internal-Auth": "falsch" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...PORTAL_ALL, "X-Internal-Auth": "test" } })).status, 404, "TICKETS_INTERNAL_SECRET (App-Gate) öffnet die Portal-Route nicht");
  // Umgekehrt: das Portal-Geheimnis öffnet nicht die allgemeine interne API.
  const attention = await call("GET", "/api/internal/attention", { headers: { "X-Internal-Auth": "portal-test-secret" } });
  assert.equal(attention.status, 404);
});

test("ohne gültigen Portal-Kontext (Header) → 404", async () => {
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { "X-Internal-Auth": "portal-test-secret" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...PORTAL_ALL, "X-Portal-Scope": "irgendwas" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...PORTAL_ALL, "X-Portal-Customer": "unbekannt" } })).status, 404);
});

test("GET /tickets: Whitelist exakt, scope=all sieht beide Tickets, mine korrekt gesetzt", async () => {
  const r = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets.length, 2);
  for (const t of r.data.tickets) {
    assert.deepEqual(Object.keys(t).sort(), ["ref", "label", "title", "status", "statusWord", "priorityWord", "category", "createdAt", "updatedAt", "reporterName", "mine"].sort());
  }
  const a = r.data.tickets.find((t) => t.label === "T-1001");
  const b = r.data.tickets.find((t) => t.label === "T-1002");
  assert.equal(a.mine, true);
  assert.equal(b.mine, false);
  assert.match(a.ref, /^[0-9a-f-]{36}$/, "ref ist eine opake UUID, keine fortlaufende Nummer");
});

test("GET /tickets: scope=own sieht nur eigene Tickets", async () => {
  const r = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_OWN });
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets.length, 1);
  assert.equal(r.data.tickets[0].label, "T-1001");
});

test("GET /tickets: fremder Kunde taucht nie auf (Mandantengrenze)", async () => {
  const r = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const body = JSON.stringify(r.data);
  assert.ok(!body.includes("Fremdes Ticket"));
});

test("GET /tickets/:ref: Detail mit Whitelist, öffentliche Nachricht, keine interne Notiz", async () => {
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const ref = list.data.tickets.find((t) => t.label === "T-1001").ref;
  const r = await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: PORTAL_ALL });
  assert.equal(r.status, 200);
  const expectedKeys = ["ref", "label", "title", "status", "statusWord", "priorityWord", "category", "createdAt", "updatedAt", "reporterName", "mine", "description", "messages"];
  assert.deepEqual(Object.keys(r.data).sort(), expectedKeys.sort());
  assert.equal(r.data.messages.length, 1);
  assert.equal(r.data.messages[0].body, "Wir schauen uns das an.");
  assert.equal(r.data.messages[0].von, "Beispiel IT");
  const body = JSON.stringify(r.data);
  assert.ok(!body.includes("Interne Notiz"));
  assert.ok(!body.includes("a.schmidt"));
  assert.ok(!body.includes("Anna Schmidt"));
  assert.ok(!body.includes("petra@ostermann.example"), "reporter_email darf nie ausgeliefert werden");
  assert.ok(!body.includes("kolja@ostermann.example"));
});

test("GET /tickets/:ref: opake Kennung eines fremden Kunden → 404 (IDOR)", async () => {
  const foreign = db.prepare("SELECT portal_ref FROM tickets WHERE title = 'Fremdes Ticket'").get();
  const r = await call("GET", `/api/internal/portal/tickets/${foreign.portal_ref}`, { headers: PORTAL_ALL });
  assert.equal(r.status, 404);
});

test("GET /tickets/:ref: scope=own darf ein fremdes Ticket desselben Kunden nicht lesen", async () => {
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const refB = list.data.tickets.find((t) => t.label === "T-1002").ref;
  const r = await call("GET", `/api/internal/portal/tickets/${refB}`, { headers: PORTAL_OWN });
  assert.equal(r.status, 404);
});

test("Anhänge: nur public=1 wird ausgeliefert, Mandantengrenze gilt auch beim Download", async () => {
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const refA = list.data.tickets.find((t) => t.label === "T-1001").ref;

  db.prepare("INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, portal_ref, created_at) VALUES (?, NULL, 'geheim.pdf', 'application/pdf', 100, 'x/y', 'att-private', ?)").run(ticketA, Date.now());
  const dataDir = process.env.TICKETS_DATA_DIR;
  fs.mkdirSync(path.join(dataDir, "attachments", "pub"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "pub", "datei.txt"), "Inhalt");
  db.prepare("INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, public, portal_ref, created_at) VALUES (?, NULL, 'freigegeben.txt', 'text/plain', 6, 'pub/datei.txt', 1, 'att-public', ?)").run(ticketA, Date.now());

  const detail = await call("GET", `/api/internal/portal/tickets/${refA}`, { headers: PORTAL_ALL });
  assert.ok(!JSON.stringify(detail.data).includes("geheim.pdf"), "interner Anhang taucht nie auf, auch nicht am Ticket");

  const forbidden = await call("GET", "/api/internal/portal/attachments/att-private", { headers: PORTAL_ALL, raw: true });
  assert.equal(forbidden.status, 404);

  const ok = await call("GET", "/api/internal/portal/attachments/att-public", { headers: PORTAL_ALL, raw: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.match(ok.headers.get("content-disposition") || "", /attachment/);
  assert.equal(await ok.text(), "Inhalt");

  const wrongCustomer = await call("GET", "/api/internal/portal/attachments/att-public", {
    headers: { "X-Internal-Auth": "portal-test-secret", "X-Portal-Customer": "cust-central-2", "X-Portal-Contact": "irgendwer", "X-Portal-Scope": "all" },
    raw: true,
  });
  assert.equal(wrongCustomer.status, 404);
});
