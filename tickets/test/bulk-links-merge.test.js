// Massenaktionen, Verknüpfungen und Zusammenführen über HTTP.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-bulk-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let customerId;
let otherCustomerId;
let tagId;
let ids = [];

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner" } })).data.id;
  tagId = (await call("POST", "/api/tags", { body: { name: "Hardware", color: "blau" } })).data.id;
  for (let i = 0; i < 3; i += 1) {
    const r = await call("POST", "/api/tickets", { body: { customerId, title: `Ticket ${i + 1}`, priority: "normal" } });
    ids.push(r.data.id);
  }
});
after(() => server.close());

// --- Massenaktionen -----------------------------------------------------------------------------

test("Bulk: leere Auswahl und Auswahl ohne Änderung sind 400", async () => {
  assert.equal((await call("POST", "/api/tickets/bulk", { body: { ticketIds: [], status: "offen" } })).status, 400);
  assert.equal((await call("POST", "/api/tickets/bulk", { body: { ticketIds: ids } })).status, 400);
});

test("Bulk: mehr als 200 Tickets werden abgelehnt", async () => {
  const many = Array.from({ length: 201 }, (_, i) => i + 1);
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: many, status: "offen" } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /200/);
});

test("Bulk: ein unbekanntes Ticket lässt die GANZE Aktion scheitern (Transaktion)", async () => {
  const before = (await call("GET", `/api/tickets/${ids[0]}`)).data.status;
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [...ids, 999999], status: "geschlossen" } });
  assert.equal(r.status, 404);
  assert.equal((await call("GET", `/api/tickets/${ids[0]}`)).data.status, before);
});

test("Bulk: Status, Zuständiger und Priorität in einem Aufruf, Verlaufseintrag je Ticket", async () => {
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: ids, status: "offen", assignee: "a.schmidt", priority: "hoch" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.requested, 3);
  assert.equal(r.data.changed, 3);
  for (const id of ids) {
    const t = (await call("GET", `/api/tickets/${id}`)).data;
    assert.equal(t.status, "offen");
    assert.equal(t.assignee, "a.schmidt");
    assert.equal(t.priority, "hoch");
    const kinds = t.events.map((e) => e.kind);
    assert.ok(kinds.includes("status") && kinds.includes("assignee") && kinds.includes("priority"));
    assert.ok(t.events.some((e) => e.kind === "priority" && e.payload.bulk === true));
  }
});

test("Bulk: Tag hinzufügen und wieder entfernen", async () => {
  const add = await call("POST", "/api/tickets/bulk", { body: { ticketIds: ids, addTagId: tagId } });
  assert.equal(add.data.changed, 3);
  assert.equal((await call("GET", `/api/tickets/${ids[0]}`)).data.tags.length, 1);
  const remove = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [ids[0]], removeTagId: tagId } });
  assert.equal(remove.data.changed, 1);
  assert.equal((await call("GET", `/api/tickets/${ids[0]}`)).data.tags.length, 0);
});

test("Bulk: Kundenwechsel mit moveEntries zieht Vertrag und offene Zeiteinträge mit, unbekannter Kunde ist 404", async () => {
  await call("POST", `/api/tickets/${ids[2]}/time`, { body: { minutes: 30, description: "Fernwartung" } });
  assert.equal((await call("POST", "/api/tickets/bulk", { body: { ticketIds: [ids[2]], customerId: 999999 } })).status, 404);
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [ids[2]], customerId: otherCustomerId, moveEntries: true } });
  assert.equal(r.status, 200);
  const t = (await call("GET", `/api/tickets/${ids[2]}`)).data;
  assert.equal(t.customerId, otherCustomerId);
  assert.equal(t.contractId, null);
  const entries = (await call("GET", `/api/time-entries?ticketId=${ids[2]}`)).data.entries;
  assert.equal(entries[0].customerId, otherCustomerId);
});

// --- Verknüpfungen ------------------------------------------------------------------------------

test("Verknüpfung: anlegen, in beiden Richtungen sichtbar, doppelt ist 409", async () => {
  const r = await call("POST", `/api/tickets/${ids[0]}/links`, { body: { otherId: ids[1], kind: "blockiert" } });
  assert.equal(r.status, 201);
  const fromA = r.data.links.find((l) => l.otherId === ids[1]);
  assert.equal(fromA.direction, "aus");
  assert.equal(fromA.word, "blockiert");
  const fromB = (await call("GET", `/api/tickets/${ids[1]}/links`)).data.links.find((l) => l.otherId === ids[0]);
  assert.equal(fromB.direction, "ein");
  assert.equal(fromB.word, "wird blockiert von");
  assert.equal((await call("POST", `/api/tickets/${ids[0]}/links`, { body: { otherId: ids[1], kind: "blockiert" } })).status, 409);
});

test("Verknüpfung: mit sich selbst, unbekanntes Ziel und unbekannte Art werden abgelehnt", async () => {
  assert.equal((await call("POST", `/api/tickets/${ids[0]}/links`, { body: { otherId: ids[0] } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ids[0]}/links`, { body: { otherId: 999999 } })).status, 404);
  assert.equal((await call("POST", `/api/tickets/${ids[0]}/links`, { body: { otherId: ids[1], kind: "quatsch" } })).status, 400);
});

test("Verknüpfung: löschen entfernt sie auf beiden Seiten", async () => {
  const links = (await call("GET", `/api/tickets/${ids[0]}/links`)).data.links;
  const link = links.find((l) => l.otherId === ids[1]);
  const r = await call("DELETE", `/api/tickets/${ids[0]}/links/${link.id}`);
  assert.equal(r.status, 200);
  assert.equal((await call("GET", `/api/tickets/${ids[1]}/links`)).data.links.length, 0);
});

// --- Zusammenführen -----------------------------------------------------------------------------

test("Zusammenführen: Kommentare, Zeiten und Anhänge wandern, Quelle wird geschlossen und verlinkt", async () => {
  const source = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker klemmt (Dublette)", reporterEmail: "a.schmidt@example.test" } })).data.id;
  const target = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker klemmt" } })).data.id;
  await call("POST", `/api/tickets/${source}/comments`, { body: { body: "Mehr Details vom Melder" } });
  await call("POST", `/api/tickets/${source}/time`, { body: { minutes: 20, description: "Erstanalyse" } });

  const r = await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: target, comment: "Zusammengeführt, siehe Dublette" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.moved.comments, 1);
  assert.equal(r.data.moved.times, 1);

  const s = (await call("GET", `/api/tickets/${source}`)).data;
  assert.equal(s.status, "geschlossen");
  assert.ok(s.events.some((e) => e.kind === "merge" && e.payload.richtung === "quelle"));
  assert.equal(s.links[0].kind, "duplikat");
  assert.equal(s.comments.length, 0);

  const t = (await call("GET", `/api/tickets/${target}`)).data;
  assert.equal(t.comments.length, 2); // übernommener Kommentar + interne Notiz aus dem Dialog
  assert.equal(t.totalMinutes, 20);
  assert.equal(t.links[0].otherId, source);
  // Der Melder der Quelle hat dieselbe Adresse wie der angemeldete Nutzer → er beobachtet das Ziel.
  assert.equal(t.watching, true);
});

test("Zusammenführen über zwei Kunden: öffentliche Kommentare werden beim Ziel intern", async () => {
  const source = (await call("POST", "/api/tickets", { body: { customerId: otherCustomerId, title: "Falsch zugeordnet" } })).data.id;
  const target = (await call("POST", "/api/tickets", { body: { customerId, title: "Richtiges Ticket" } })).data.id;
  await call("POST", `/api/tickets/${source}/comments`, { body: { body: "Antwort an Kunde A" } });
  const r = await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: target } });
  assert.equal(r.status, 200);
  const t = (await call("GET", `/api/tickets/${target}`)).data;
  const moved = t.comments.find((c) => c.body === "Antwort an Kunde A");
  assert.ok(moved);
  assert.equal(moved.internal, true);
});

test("Zusammenführen: Ziel gleich Quelle, unbekanntes Ziel und zweiter Versuch werden abgelehnt", async () => {
  const source = (await call("POST", "/api/tickets", { body: { customerId, title: "Dublette zwei" } })).data.id;
  const target = (await call("POST", "/api/tickets", { body: { customerId, title: "Original zwei" } })).data.id;
  assert.equal((await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: source } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: 999999 } })).status, 404);
  assert.equal((await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: target } })).status, 200);
  const again = await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: target } });
  assert.equal(again.status, 409);
});
