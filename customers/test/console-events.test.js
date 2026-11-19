// Ereignisbasis zentral: Annahme über /api/internal/events, Idempotenz, Allowlist,
// Aufbewahrung — und die Timeline mit ihrem serverseitigen Rechtefilter.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-events-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { purgeOldEvents } = require("../lib/console/events");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
const APP_AUTH = require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers"); // Dienst-Token (vf-w3b-auth)
const AZUBI = { ...CONSOLE, "X-Authentik-Username": "l.lehrling", "X-Authentik-Groups": "tool-lookup" };

let server;
let base = "";
const call = caller(() => base);
let customerId = "";
let seq = 0;

function ticketEvent(extra = {}) {
  return {
    schema: "stack.event/1",
    event_id: `11111111-1111-1111-1111-${String(++seq).padStart(12, "0")}`,
    type: "ticket.created",
    ts: new Date().toISOString(),
    customer_id: customerId,
    actor: { kind: "user", name: "a.schmidt" },
    subject: { type: "ticket", id: "42", label: "T-42", url: "https://tickets.beispiel.test/#/tickets/42" },
    data: { priority: "hoch" },
    ...extra,
  };
}

before(async () => {
  server = await listen(createApp({ fetch: async () => new Response("{}", { status: 404 }) }));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call("POST", "/api/customers", { body: { name: "Ereignis GmbH" } });
  customerId = r.data.customer.id;
});
after(() => server && server.close());

test("customers schreibt seine eigenen Ereignisse ohne Outbox direkt mit", async () => {
  const r = await call("GET", `/api/console/timeline?customer=${customerId}`, { headers: CONSOLE });
  assert.equal(r.status, 200);
  const created = r.data.events.find((e) => e.type === "customer.created");
  assert.ok(created, "customer.created fehlt");
  assert.equal(created.app, "customers");
  assert.equal(created.subject.url, `https://customers.beispiel.test/#/kunden/${customerId}`);
  assert.equal(created.actor.kind, "user");
});

test("Änderung, Papierkorb und Wiederherstellung erzeugen je ein Ereignis", async () => {
  await call("PUT", `/api/customers/${customerId}`, { body: { city: "Ulm" } });
  await call("DELETE", `/api/customers/${customerId}`);
  await call("POST", `/api/customers/${customerId}/restore`);
  const r = await call("GET", `/api/console/timeline?customer=${customerId}`, { headers: CONSOLE });
  const types = r.data.events.map((e) => e.type);
  for (const t of ["customer.updated", "customer.deleted", "customer.restored"]) assert.ok(types.includes(t), `${t} fehlt`);
  const updated = r.data.events.find((e) => e.type === "customer.updated");
  assert.deepEqual(updated.data.fields, ["Ort"]);
});

test("Ein Batch aus einer App wird angenommen, doppelte Zustellung ist ein No-Op", async () => {
  const ev = ticketEvent();
  const first = await call("POST", "/api/internal/events", { headers: APP_AUTH, body: { events: [ev] } });
  assert.equal(first.status, 200);
  assert.deepEqual(first.data, { accepted: 1, ignored: 0, rejected: 0 });
  const again = await call("POST", "/api/internal/events", { headers: APP_AUTH, body: { events: [ev] } });
  assert.deepEqual(again.data, { accepted: 0, ignored: 1, rejected: 0 });
});

test("Die Annahme ist eine Allowlist: unbekannte Felder, Typen und Geheimnisse werden abgewiesen", async () => {
  const cases = [
    [{ ...ticketEvent(), schaden: 1 }, /Unbekanntes Feld/],
    [ticketEvent({ type: "ticket.geloescht" }), /Unbekannter Ereignistyp/],
    [ticketEvent({ data: { password: "hunter2" } }), /password/],
    [ticketEvent({ data: { a: { b: { c: { d: 1 } } } } }), /tiefer/],
    [ticketEvent({ data: { text: "x".repeat(5000) } }), /größer/],
  ];
  for (const [ev, re] of cases) {
    const r = await call("POST", "/api/internal/events", { headers: APP_AUTH, body: { events: [ev] } });
    assert.equal(r.status, 200, JSON.stringify(ev.type));
    assert.equal(r.data.rejected, 1);
    assert.equal(r.data.accepted, 0);
    assert.match(r.data.errors[0], re);
  }
});

test("Ein ungültiges Ereignis reißt die gültigen daneben nicht mit", async () => {
  // Sonst hielte der Client die 400 für „dieser Batch wird nie angenommen" und setzte bis zu 99
  // gültige Ereignisse auf dead_at.
  const gut1 = ticketEvent();
  const gut2 = ticketEvent({ type: "ticket.closed" });
  const schlecht = ticketEvent({ type: "ticket.gibtsnicht" });
  const r = await call("POST", "/api/internal/events", { headers: APP_AUTH, body: { events: [gut1, schlecht, gut2] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.accepted, 2);
  assert.equal(r.data.rejected, 1);
  assert.equal(r.data.errors.length, 1);
  assert.match(r.data.errors[0], /Ereignis 2/);
  // Die Kennung des abgewiesenen Ereignisses kommt zurück, damit die sendende App die Zeile als
  // Dead-Letter behalten kann statt sie zu löschen.
  assert.deepEqual(r.data.rejectedIds, [schlecht.event_id]);
});

test("Ein Batch über 100 Ereignisse und eine unbekannte Herkunfts-App werden abgelehnt", async () => {
  const many = Array.from({ length: 101 }, () => ticketEvent());
  const big = await call("POST", "/api/internal/events", { headers: APP_AUTH, body: { events: many } });
  assert.equal(big.status, 400);
  assert.match(big.data.error, /Höchstens 100/);

  // Herkunft ist der Token-Aussteller: ein Dienst außerhalb der Erzeuger wird abgewiesen …
  const fremd = await call("POST", "/api/internal/events", { headers: require("@emha/stack-core/service-auth-testkit").headers("lookup", "customers"), body: { events: [ticketEvent()] } });
  assert.equal(fremd.status, 403);
  // … und ein selbst gesetzter X-Origin-App-Header ändert die Herkunft nicht.
  const vorgetaeuscht = await call("POST", "/api/internal/events", { headers: { ...APP_AUTH, "X-Origin-App": "botnetz" }, body: { events: [ticketEvent()] } });
  assert.equal(vorgetaeuscht.status, 200);
});

test("Die Ereignis-Annahme hängt am Kundenstamm-Secret, nicht an Identitätsheadern", async () => {
  const r = await call("POST", "/api/internal/events", {
    headers: { "X-Internal-Auth": "falsch", "X-Origin-App": "tickets", "X-Authentik-Groups": "admins" },
    body: { events: [ticketEvent()] },
  });
  assert.equal(r.status, 401);
});

test("Die Timeline filtert serverseitig auf die Module des Nutzers", async () => {
  // Seit dem Ereignis-Rückgrat (2026-10-01) sendet jede App nur ihre eigenen Katalogtypen.
  await call("POST", "/api/internal/events", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "customers"), body: { events: [ticketEvent({ type: "device.offline", data: { device: "sw-core-01" }, subject: { type: "device", id: "7", label: "sw-core-01", url: "https://doku.beispiel.test/" } })] } });
  const admin = await call("GET", `/api/console/timeline?customer=${customerId}`, { headers: CONSOLE });
  assert.ok(admin.data.events.some((e) => e.app === "doku"));

  const azubi = await call("GET", `/api/console/timeline?customer=${customerId}`, { headers: AZUBI });
  assert.ok(!azubi.data.events.some((e) => e.app === "doku"), "ohne tool-doku keine doku-Ereignisse");
  assert.ok(azubi.data.events.some((e) => e.app === "tickets"), "tickets ist offen für alle");
});

test("Die Timeline hält sich an das Limit und liefert nur den gefragten Kunden", async () => {
  const r = await call("GET", `/api/console/timeline?customer=${customerId}&limit=2`, { headers: CONSOLE });
  assert.equal(r.data.events.length, 2);
  assert.ok(r.data.events.every((e) => e.customerId === customerId));
  const fremd = await call("GET", "/api/console/timeline?customer=gibt-es-nicht", { headers: CONSOLE });
  assert.deepEqual(fremd.data.events, []);
  assert.deepEqual(fremd.data.apps, []);
});

test("Die Timeline nennt ALLE Apps mit Ereignissen des Kunden für den Filter — unabhängig von Limit und App-Filter", async () => {
  const all = (await call("GET", `/api/console/timeline?customer=${customerId}&limit=200`, { headers: CONSOLE })).data;
  const expected = [...new Set(all.events.map((e) => e.app))].sort();
  assert.ok(expected.length >= 2, "Testdaten aus mindestens zwei Apps");
  const one = (await call("GET", `/api/console/timeline?customer=${customerId}&limit=1`, { headers: CONSOLE })).data;
  assert.equal(one.events.length, 1);
  assert.deepEqual(one.apps.map((a) => a.app).sort(), expected, "auch Apps, die nicht unter den neuesten Einträgen stehen");
  assert.ok(one.apps.every((a) => typeof a.label === "string" && a.label));
  const filtered = (await call("GET", `/api/console/timeline?customer=${customerId}&app=tickets&limit=1`, { headers: CONSOLE })).data;
  assert.deepEqual(filtered.apps.map((a) => a.app).sort(), expected, "der gewählte Filter verengt die Auswahl nicht");
  const azubi = (await call("GET", `/api/console/timeline?customer=${customerId}`, { headers: AZUBI })).data;
  assert.ok(!azubi.apps.some((a) => a.app === "doku"), "nur Apps, die der Nutzer sehen darf");
});

test("Endgültiges Löschen räumt Ereignisse, Befunde und die Zuletzt-Listen mit ab", async () => {
  const { upsertFinding } = require("../lib/db");
  const db = getDb();
  const neu = await call("POST", "/api/customers", { body: { name: "Vergessen GmbH" } });
  const id = neu.data.customer.id;
  await call("POST", "/api/internal/events", { headers: APP_AUTH, body: { events: [ticketEvent({ customer_id: id })] } });
  upsertFinding(db, { kind: "waise", app: "doku", subjectId: `w-${id}`, subjectLabel: "Waise", customerId: id });
  await call("POST", "/api/console/recent", { headers: CONSOLE, body: { customer: { id, name: "Vergessen GmbH", number: "K-9" } } });
  await call("PUT", "/api/console/prefs", { headers: CONSOLE, body: { activeCustomer: { id, name: "Vergessen GmbH" } } });

  assert.ok((await call("GET", `/api/console/timeline?customer=${id}`, { headers: CONSOLE })).data.events.length > 0);

  await call("DELETE", `/api/customers/${id}`);
  const purged = await call("POST", `/api/customers/${id}/purge`);
  assert.equal(purged.status, 200);

  // Nach dem endgültigen Löschen bleibt genau EIN Ereignis stehen: die Löschung selbst. Alles
  // andere — Ticketbetreffe, Gerätenamen, die eigene Vorgeschichte — ist weg. Der Grabstein
  // entspricht dem, was `changes` und die Kundenzeile (Name + Nummer) ohnehin behalten.
  const rest = (await call("GET", `/api/console/timeline?customer=${id}`, { headers: CONSOLE })).data.events;
  assert.deepEqual(rest.map((e) => e.type), ["customer.purged"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE customer_id = ? AND type <> 'customer.purged'").get(id).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reconcile_findings WHERE customer_id = ?").get(id).n, 0);
  const prefs = (await call("GET", "/api/console/prefs", { headers: CONSOLE })).data.prefs;
  assert.ok(!prefs.recentCustomers.some((c) => c.id === id));
  assert.equal(prefs.activeCustomer, null);
});

test("Die Aufbewahrung räumt Ereignisse älter als 180 Tage ab", () => {
  const db = getDb();
  const before = db.prepare("SELECT COUNT(*) AS n FROM events").get().n;
  db.prepare("UPDATE events SET received_at = ? WHERE type = 'customer.created'").run(Date.now() - 200 * 24 * 60 * 60 * 1000);
  const r = purgeOldEvents(db);
  assert.ok(r.purged >= 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events").get().n, before - r.purged);
});
