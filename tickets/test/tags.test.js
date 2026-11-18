// Tags und Kategorien: Verwaltung (nur Administratoren), Vergabe am Ticket und der Filter in der
// Ticketliste.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-tags-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");

let server;
let base;
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };
const USER = { ...ADMIN, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

let customerId;
let ticketA;
let ticketB;
let tagId;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketA = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker streikt" } })).data.id;
  ticketB = (await call("POST", "/api/tickets", { body: { customerId, title: "VPN einrichten" } })).data.id;
});
after(() => server.close());

test("Tag anlegen: 400 ohne Name, 400 bei unbekannter Farbe, 201, 409 doppelt", async () => {
  assert.equal((await call("POST", "/api/tags", { body: {} })).status, 400);
  const badColor = await call("POST", "/api/tags", { body: { name: "Hardware", color: "#ff0000" } });
  assert.equal(badColor.status, 400);
  assert.match(badColor.data.error, /Farbe/);
  const r = await call("POST", "/api/tags", { body: { name: "Hardware", color: "blau" } });
  assert.equal(r.status, 201);
  tagId = r.data.id;
  // UNIQUE COLLATE NOCASE: "hardware" ist derselbe Tag.
  assert.equal((await call("POST", "/api/tags", { body: { name: "hardware" } })).status, 409);
});

test("Tags pflegen ist Administratoren vorbehalten", async () => {
  assert.equal((await call("POST", "/api/tags", { body: { name: "Netzwerk" }, headers: USER })).status, 403);
  assert.equal((await call("PUT", `/api/tags/${tagId}`, { body: { name: "Hardware", color: "rot" }, headers: USER })).status, 403);
  assert.equal((await call("DELETE", `/api/tags/${tagId}`, { headers: USER })).status, 403);
});

test("Tag ändern und Liste liefert Farbe und Verwendungszähler", async () => {
  assert.equal((await call("PUT", `/api/tags/${tagId}`, { body: { name: "Hardware", color: "rot" } })).status, 200);
  const list = await call("GET", "/api/tags");
  assert.equal(list.status, 200);
  const tag = list.data.tags.find((t) => t.id === tagId);
  assert.equal(tag.color, "rot");
  assert.equal(tag.ticketCount, 0);
  assert.deepEqual(list.data.colors, ["grau", "blau", "gruen", "gelb", "rot"]);
});

test("Tag am Ticket vergeben und wieder entfernen", async () => {
  assert.equal((await call("POST", `/api/tickets/${ticketA}/tags`, { body: {} })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketA}/tags`, { body: { tagId: 99999 } })).status, 404);
  const added = await call("POST", `/api/tickets/${ticketA}/tags`, { body: { tagId }, headers: USER });
  assert.equal(added.status, 201);
  assert.deepEqual(added.data.tags.map((t) => t.name), ["Hardware"]);
  // Zweimal derselbe Tag bleibt ein Tag.
  await call("POST", `/api/tickets/${ticketA}/tags`, { body: { tagId } });
  const detail = await call("GET", `/api/tickets/${ticketA}`);
  assert.equal(detail.data.tags.length, 1);
  assert.equal((await call("GET", "/api/tags")).data.tags.find((t) => t.id === tagId).ticketCount, 1);
});

test("Ticketliste: Filter nach Tag, Tags stehen an jeder Zeile", async () => {
  const filtered = await call("GET", `/api/tickets?tagId=${tagId}`);
  assert.equal(filtered.data.total, 1);
  assert.equal(filtered.data.tickets[0].id, ticketA);
  assert.deepEqual(filtered.data.tickets[0].tags.map((t) => t.name), ["Hardware"]);
  const other = (await call("GET", "/api/tickets")).data.tickets.find((t) => t.id === ticketB);
  assert.deepEqual(other.tags, []);
  assert.equal((await call("GET", "/api/tickets?tagId=99999")).data.total, 0);
});

test("Tag entfernen lässt das Ticket unberührt, Tag löschen räumt die Zuordnung ab", async () => {
  const removed = await call("DELETE", `/api/tickets/${ticketA}/tags/${tagId}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.data.tags, []);
  assert.equal((await call("GET", `/api/tickets/${ticketA}`)).status, 200);
  await call("POST", `/api/tickets/${ticketA}/tags`, { body: { tagId } });
  assert.equal((await call("DELETE", `/api/tags/${tagId}`)).status, 200);
  assert.equal((await call("GET", `/api/tickets/${ticketA}`)).data.tags.length, 0);
});

test("Kategorien: Grundbestand aus der Migration, anlegen, 409 doppelt, nur Admin", async () => {
  const list = await call("GET", "/api/categories");
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.categories.map((c) => c.name), ["Störung", "Anfrage", "Änderung", "Projekt"]);
  assert.equal((await call("POST", "/api/categories", { body: { name: "Beschaffung" }, headers: USER })).status, 403);
  const r = await call("POST", "/api/categories", { body: { name: "Beschaffung", sortOrder: 50 } });
  assert.equal(r.status, 201);
  assert.equal((await call("POST", "/api/categories", { body: { name: "Beschaffung" } })).status, 409);
  assert.equal((await call("POST", "/api/categories", { body: { name: "" } })).status, 400);
});

test("Kategorie umbenennen zieht die Tickets mit, deaktivierte verschwinden aus /api/meta", async () => {
  await call("PUT", `/api/tickets/${ticketB}`, { body: { customerId, title: "VPN einrichten", category: "Beschaffung" } });
  const cat = (await call("GET", "/api/categories")).data.categories.find((c) => c.name === "Beschaffung");
  assert.equal(cat.ticketCount, 1);
  assert.equal((await call("PUT", `/api/categories/${cat.id}`, { body: { name: "Einkauf", sortOrder: 50 } })).status, 200);
  assert.equal((await call("GET", `/api/tickets/${ticketB}`)).data.category, "Einkauf");
  assert.ok((await call("GET", "/api/meta")).data.categories.includes("Einkauf"));
  assert.equal((await call("PUT", `/api/categories/${cat.id}`, { body: { name: "Einkauf", active: false } })).status, 200);
  assert.ok(!(await call("GET", "/api/meta")).data.categories.includes("Einkauf"));
});

test("Kategorie mit Tickets wird nicht versehentlich gelöscht (409, mit force=1 doch)", async () => {
  const cat = (await call("GET", "/api/categories")).data.categories.find((c) => c.name === "Einkauf");
  const blocked = await call("DELETE", `/api/categories/${cat.id}`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.ticketCount, 1);
  assert.equal((await call("DELETE", `/api/categories/${cat.id}?force=1`)).status, 200);
  // Das Ticket behält seinen Text, nur die Auswahlliste ist kürzer.
  assert.equal((await call("GET", `/api/tickets/${ticketB}`)).data.category, "Einkauf");
});

test("SLA-Standardwerte: Verwaltung setzt sie, neue Tickets rechnen damit", async () => {
  assert.equal((await call("GET", "/api/settings", { headers: USER })).status, 403);
  const before = await call("GET", "/api/settings");
  assert.equal(before.data.slaDefaults.response.normal, 8);
  assert.equal(before.data.mail.inbound.configured, false);
  assert.equal(before.data.mail.outbound.configured, false);

  assert.equal((await call("PUT", "/api/settings/sla", { body: { response: { normal: 2 } } })).status, 400);
  const saved = await call("PUT", "/api/settings/sla", {
    body: { response: { niedrig: 24, normal: 2, hoch: 1, kritisch: 0.5 }, resolve: { niedrig: 100, normal: 20, hoch: 10, kritisch: 4 } },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.slaDefaults.response.normal, 2);

  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Nach neuer SLA" } });
  const t = (await call("GET", `/api/tickets/${r.data.id}`)).data;
  assert.equal(t.slaResponseDueAt - t.createdAt, 2 * 3600 * 1000);
  assert.equal(t.slaResolveDueAt - t.createdAt, 20 * 3600 * 1000);
  assert.equal(t.slaHours.responseHours, 2);
});

test("Signatur: kommt aus settings › Unternehmen, der frühere tickets-Text bleibt nur Rückfall", async () => {
  const settings = require("../lib/settings");
  const { getDb } = require("../lib/db");
  // Ändern geht hier nicht mehr
  assert.equal((await call("PUT", "/api/settings/signature", { body: { signature: "Anna Schmidt\nService Desk" } })).status, 410);
  // Früherer eigener Text, settings noch ohne Signatur → Rückfall mit Quelle
  settings.setSignature(getDb(), "Alt\nService Desk", "test");
  let sig = (await call("GET", "/api/settings")).data.signature;
  assert.deepEqual(sig, { text: "Alt\nService Desk", source: "tickets-alt" });
  // settings kennt eine Signatur → sie gilt
  settings.setCompanySnapshot(getDb(), { at: Date.now(), signature: "Beispiel IT\n{{techniker.name}}", calendar: null, address: {} });
  sig = (await call("GET", "/api/settings")).data.signature;
  assert.deepEqual(sig, { text: "Beispiel IT\n{{techniker.name}}", source: "settings" });
  getDb().prepare("DELETE FROM settings WHERE key IN (?, ?)").run(settings.KEYS.companySnapshot, settings.KEYS.signature);
});

test("Monatsbericht automatisch versenden: Vorgabe aus, nur Administratoren schalten um (Paket Q)", async () => {
  assert.equal((await call("GET", "/api/settings")).data.reportMonthlyAuto, false);
  assert.equal((await call("PUT", "/api/settings/report-monthly-auto", { body: { enabled: "ja" } })).status, 400);
  assert.equal((await call("PUT", "/api/settings/report-monthly-auto", { body: { enabled: true }, headers: USER })).status, 403);
  const r = await call("PUT", "/api/settings/report-monthly-auto", { body: { enabled: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.reportMonthlyAuto, true);
  assert.equal((await call("GET", "/api/settings")).data.reportMonthlyAuto, true);
  await call("PUT", "/api/settings/report-monthly-auto", { body: { enabled: false } });
});
