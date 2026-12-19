// Operations Console: die drei internen Endpunkte, das Assistenten-Profil, die neuen Listenfilter
// der gespeicherten Ansichten, die Merge-Vorschau, das Audit beim Löschen einer Zeitbuchung und
// die SLA-Wache. Alles ohne Netz: der Kundenstamm wird nicht angefragt, die zentrale Kennung wird
// direkt in die lokale Tabelle geschrieben (genau das täte der Pull auch).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-console-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
// Zeigt ins Leere: der Abgleich scheitert leise, das ist für diesen Test genau richtig.
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const CONSOLE_AUTH = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets"); // Dienst-Token (vf-w3b-auth)
const HOUR = 60 * 60 * 1000;
const CENTRAL = "11111111-2222-3333-4444-555555555555";

let app;
let server;
let base;
let db;
let customerId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

// Ein Ticket mit gestellten Zeiten: die Fristen stehen in der Tabelle, also lassen sie sich für
// den Test direkt setzen, statt Stunden zu warten.
function shiftTicket(id, patch) {
  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(", ");
  db.prepare(`UPDATE tickets SET ${sets} WHERE id = ?`).run(...Object.values(patch), id);
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  // Direkt in die lokale Tabelle: POST /api/customers ginge über den Kundenstamm, der in diesem
  // Test absichtlich nicht erreichbar ist. Der Pull schriebe dieselben Spalten.
  customerId = db
    .prepare("INSERT INTO customers (name, contact_email, central_id, number, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run("Musterbau GmbH", "info@musterbau.test", CENTRAL, "K-1001", Date.now()).lastInsertRowid;
});
after(() => server.close());

// --- Auth und Fehlersemantik ---------------------------------------------------------------------

test("attention/search/summary antworten ohne oder mit falschem Secret mit 404, nie mit 403", async () => {
  for (const url of ["/api/internal/attention", "/api/internal/search?q=dru", `/api/internal/customers/${CENTRAL}/summary`]) {
    assert.equal((await call("GET", url, { headers: {} })).status, 404, url);
    assert.equal((await call("GET", url, { headers: { "X-Internal-Auth": "falsch" } })).status, 404, url);
  }
});

test("summary: unbekannter Kunde ergibt 404", async () => {
  const r = await call("GET", "/api/internal/customers/gibt-es-nicht/summary", { headers: CONSOLE_AUTH });
  assert.equal(r.status, 404);
});

test("Die internen Endpunkte werten keine X-Authentik-Header aus", async () => {
  // Ein Angreifer, der nur die Identitätsheader setzt, kommt nicht durch.
  const r = await call("GET", "/api/internal/attention", { headers: { "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" } });
  assert.equal(r.status, 404);
});

// --- attention ------------------------------------------------------------------------------------

test("attention: SLA-Verletzung ist critical, ein unzugewiesenes altes Ticket warning", async () => {
  const violated = (await call("POST", "/api/tickets", { body: { customerId, title: "Server down", priority: "kritisch" } })).data.id;
  shiftTicket(violated, { sla_response_due_at: Date.now() - HOUR, sla_resolve_due_at: Date.now() - HOUR, created_at: Date.now() - 4 * HOUR });
  const old = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht" } })).data.id;
  shiftTicket(old, { created_at: Date.now() - 3 * HOUR, sla_response_due_at: Date.now() + 40 * HOUR, sla_resolve_due_at: Date.now() + 80 * HOUR });

  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE_AUTH });
  assert.equal(r.status, 200);
  const byId = new Map(r.data.items.map((i) => [i.id, i]));
  const crit = byId.get(`tickets:ticket:${violated}`);
  assert.ok(crit, "verletztes Ticket fehlt in der Attention Queue");
  assert.equal(crit.severity, "critical");
  assert.equal(crit.module, "tickets");
  assert.deepEqual(crit.customer, { id: CENTRAL, name: "Musterbau GmbH" });
  assert.equal(crit.action.label, "Ticket öffnen");
  assert.match(crit.action.url, /^https:\/\/tickets\.example\.test\/#\/tickets\/\d+\?customer=11111111-/);
  assert.ok(!Number.isNaN(Date.parse(crit.since)), "since muss ISO sein");

  const warn = byId.get(`tickets:ticket:${old}`);
  assert.equal(warn.severity, "warning");
  assert.match(warn.problem, /niemandem zugewiesen/);
  assert.equal(warn.owner, null);

  // Kritisch steht vor Warnung.
  assert.ok(r.data.items.findIndex((i) => i.severity === "critical") < r.data.items.findIndex((i) => i.severity === "warning"));
  // Ein Ticket erzeugt höchstens ein Element.
  assert.equal(new Set(r.data.items.map((i) => i.id)).size, r.data.items.length);
});

test("attention: gelöste Tickets und Beschreibungstexte tauchen nicht auf", async () => {
  const done = (await call("POST", "/api/tickets", { body: { customerId, title: "Erledigt", description: "GEHEIMER TEXT" } })).data.id;
  shiftTicket(done, { created_at: Date.now() - 5 * HOUR });
  await call("PATCH", `/api/tickets/${done}`, { body: { status: "geschlossen" } });
  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE_AUTH });
  assert.ok(!r.data.items.some((i) => i.id === `tickets:ticket:${done}`));
  assert.ok(!JSON.stringify(r.data).includes("GEHEIMER TEXT"));
  assert.ok(!JSON.stringify(r.data).includes("info@musterbau.test"));
});

// Vertrag 2.1 (präzisiert in Korrekturrunde 1): `owner` ist der BENUTZERNAME — die Console filtert
// „Meine Arbeit" damit gegen X-Authentik-Username. Der Anzeigename steht daneben in `ownerName`.
test("attention: owner ist der Benutzername, ownerName der Anzeigename", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Zugewiesen und überfällig", assignee: "a.schmidt" } })).data.id;
  shiftTicket(id, { sla_resolve_due_at: Date.now() - HOUR, created_at: Date.now() - 6 * HOUR });
  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE_AUTH });
  const item = r.data.items.find((i) => i.id === `tickets:ticket:${id}`);
  assert.equal(item.owner, "a.schmidt", "owner muss der Benutzername sein, sonst ist „Meine Arbeit“ immer leer");
  assert.equal(item.ownerName, "Anna Schmidt");
  // Ein Ticket ohne Zuständigen liefert beide Felder als null, nicht als leere Zeichenkette.
  const un = r.data.items.find((i) => i.owner === null);
  assert.ok(un, "es muss ein unzugewiesenes Element geben");
  assert.equal(un.ownerName, null);
});

test("attention: ein überfälliges Ticket fällt nicht aus der Warteschlange", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Seit Tagen überfällig", assignee: "a.schmidt" } })).data.id;
  // Zugewiesen, SLA-Fristen weit in der Zukunft, kein „wartet auf Kunde“ — vor der Korrektur
  // griff hier keine einzige Regel und das Ticket war unsichtbar.
  shiftTicket(id, {
    due_at: Date.now() - 3 * 24 * HOUR,
    created_at: Date.now() - 5 * 24 * HOUR,
    sla_response_due_at: Date.now() + 40 * HOUR,
    sla_resolve_due_at: Date.now() + 80 * HOUR,
    first_response_at: Date.now() - 4 * 24 * HOUR,
  });
  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE_AUTH });
  const item = r.data.items.find((i) => i.id === `tickets:ticket:${id}`);
  assert.ok(item, "überfälliges Ticket fehlt in der Attention Queue");
  assert.equal(item.severity, "warning");
  assert.match(item.problem, /überfällig/);
  // `since` ist die Fälligkeit, nicht die Anlage.
  assert.ok(Math.abs(Date.parse(item.since) - (Date.now() - 3 * 24 * HOUR)) < 60000);
});

// --- search ---------------------------------------------------------------------------------------

test("search: Tickets und Verträge, Ticketnummer trifft, limit wird gekappt", async () => {
  const created = await call("POST", "/api/contracts", {
    body: { customerId, name: "Wartungsvertrag Basis", kind: "stundenpaket", hoursIncluded: 10, period: "monat", periodStart: new Date().toISOString().slice(0, 8) + "01" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));

  const short = await call("GET", "/api/internal/search?q=d", { headers: CONSOLE_AUTH });
  assert.deepEqual(short.data.results, [], "weniger als zwei Zeichen liefert nichts");

  const r = await call("GET", "/api/internal/search?q=Drucker&limit=99", { headers: CONSOLE_AUTH });
  assert.ok(r.data.results.length >= 1 && r.data.results.length <= 20);
  const hit = r.data.results[0];
  assert.equal(hit.type, "ticket");
  assert.match(hit.label, /^T-\d+ · Drucker druckt nicht$/);
  assert.match(hit.url, /\?customer=11111111-/);
  assert.equal(hit.customer.id, CENTRAL);
  assert.equal(typeof hit.score, "number");

  const contracts = await call("GET", "/api/internal/search?q=Wartungsvertrag", { headers: CONSOLE_AUTH });
  const contract = contracts.data.results.find((x) => x.type === "contract");
  assert.ok(contract, "Vertrag fehlt in der Suche");
  assert.equal(contract.label, "Wartungsvertrag Basis");
  assert.match(contract.url, /#\/contracts\?customer=/);
});

// `%` und `_` sind in LIKE Platzhalter. Ohne Maskierung hätte „%%“ die gesamte Liste geliefert
// (Review 1, Befund 17).
test("search: Platzhalterzeichen der Eingabe wirken nicht als SQL-Wildcards", async () => {
  const all = await call("GET", "/api/internal/search?q=%25%25", { headers: CONSOLE_AUTH });
  assert.deepEqual(all.data.results, [], "„%%“ darf nicht die ganze Liste liefern");
  const underscore = await call("GET", "/api/internal/search?q=D_ucker", { headers: CONSOLE_AUTH });
  assert.deepEqual(underscore.data.results, [], "„_“ darf kein einzelnes Zeichen ersetzen");
  // Ein Titel, der die Zeichen wirklich enthält, bleibt auffindbar.
  await call("POST", "/api/tickets", { body: { customerId, title: "Rabatt 100% für Kunde_A" } });
  const literal = await call("GET", "/api/internal/search?q=100%25%20f%C3%BCr", { headers: CONSOLE_AUTH });
  assert.ok(literal.data.results.some((x) => x.label.includes("Rabatt 100%")), "wörtliche Treffer müssen bleiben");
});

// --- summary --------------------------------------------------------------------------------------

test("summary: kind je Element, offene Tickets einzeln, Vertrag mit Restkontingent", async () => {
  const r = await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: CONSOLE_AUTH });
  assert.equal(r.status, 200);
  const kinds = r.data.items.map((i) => i.kind);
  assert.ok(kinds.includes("ticket"));
  assert.ok(kinds.includes("count"));
  assert.ok(kinds.includes("contract"));
  assert.ok(r.data.items.filter((i) => i.kind === "ticket").length <= 3, "höchstens drei Einzeltickets");
  for (const item of r.data.items) assert.ok(item.url.includes(`customer=${CENTRAL}`), item.url);
  const contract = r.data.items.find((i) => i.kind === "contract");
  assert.match(String(contract.value), /h (übrig|über Kontingent)/);
});

// Das Cockpit kappt hart bei acht Elementen (customers/lib/cockpit.js, MAX_ITEMS = 8). Die
// Reihenfolge muss also dafür sorgen, dass die Kernaussage die Kappung überlebt (Review 1,
// Befund 10) — vorher fiel „Aktive Verträge“ immer heraus und von drei Verträgen blieb einer.
test("summary: die ersten acht Elemente tragen alle drei Zähler und mindestens zwei Verträge", async () => {
  const start = new Date().toISOString().slice(0, 8) + "01";
  for (const name of ["Zusatzvertrag A", "Zusatzvertrag B"]) {
    const c = await call("POST", "/api/contracts", { body: { customerId, name, kind: "stundenpaket", hoursIncluded: 5, period: "monat", periodStart: start } });
    assert.equal(c.status, 201, JSON.stringify(c.data));
  }
  const r = await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: CONSOLE_AUTH });
  const first8 = r.data.items.slice(0, 8);
  const labels = first8.map((i) => i.label);
  for (const label of ["Offene Tickets", "Tickets gesamt", "Aktive Verträge"]) {
    assert.ok(labels.includes(label), `„${label}“ fällt aus den ersten acht Elementen heraus`);
  }
  assert.ok(first8.filter((i) => i.kind === "contract").length >= 2, "mindestens zwei Verträge müssen die Kappung überleben");
  assert.equal(first8.filter((i) => i.kind === "count").length, 3);
});

test("summary: bis zu fünf letzte Tätigkeiten am Ende, neueste zuerst, ohne interne Notiz", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Tätigkeiten fürs Cockpit" } })).data.id;
  const number = (await call("GET", `/api/tickets/${id}`)).data.number;
  const days = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06"];
  for (const [i, day] of days.entries()) {
    await call("POST", `/api/tickets/${id}/time`, { body: { minutes: 30 + i * 15, activityType: i === 5 ? "AZB" : "AZ0", description: `Schritt ${i + 1}\nzweite Zeile`, workedOn: day, internalNote: "GEHEIM-NOTIZ" } });
  }
  const r = await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: CONSOLE_AUTH });
  const acts = r.data.items.filter((i) => i.kind === "activity");
  // Andere Tätigkeiten dieses Kunden aus früheren Tests sind älter (oder gleich alt) — die neueste
  // steht vorn, höchstens fünf.
  assert.equal(acts.length, 5);
  assert.equal(acts[0].label, "Schritt 6 zweite Zeile");
  assert.equal(acts[0].value, "AZB · 1:45");
  assert.deepEqual(acts[0].meta, { date: "2026-01-06", author: "Anna Schmidt", ticket: `T-${number}` });
  assert.equal(acts[0].url, `https://tickets.example.test/#/tickets/${id}?customer=${CENTRAL}`);
  assert.equal(acts[1].value, "AZ0 · 1:30");
  // Die Tätigkeiten kommen NACH Zählern, Tickets und Verträgen.
  const firstActivity = r.data.items.findIndex((i) => i.kind === "activity");
  assert.ok(r.data.items.slice(firstActivity).every((i) => i.kind === "activity"));
  assert.equal(JSON.stringify(r.data).includes("GEHEIM-NOTIZ"), false);
});

// --- Assistent-Profil -------------------------------------------------------------------------------

test("GET /api/assistant/profile liefert Titel, Beispiele und Fähigkeiten mit risk", async () => {
  const r = await call("GET", "/api/assistant/profile");
  assert.equal(r.status, 200);
  assert.equal(r.data.title, "Service-Desk-Assistent");
  // Live-Check 2026-10-02: die Beispiele tragen den Platzhalter {ticket}; das Widget setzt das geöffnete Ticket ein.
  assert.ok(r.data.examples.includes("Fasse {ticket} zusammen"));
  assert.ok(r.data.examples.some((e) => e.startsWith("Formuliere eine Antwort")));
  assert.ok(r.data.examples.some((e) => e.startsWith("Welches Runbook")));
  assert.ok(r.data.examples.some((e) => e.startsWith("Lege einen Wissenseintrag")));
  assert.ok(!r.data.examples.some((e) => e.includes("T-1003")));
  assert.ok(r.data.capabilities.length >= 5);
  for (const c of r.data.capabilities) {
    assert.ok(["read", "write", "critical"].includes(c.risk), `unerwartetes risk: ${c.risk}`);
    assert.equal(typeof c.label, "string");
  }
  // Zusammenführen und Löschen bietet der Assistent bewusst nicht an.
  assert.ok(!r.data.capabilities.some((c) => /zusammenführ|lösch/i.test(c.label)));
});

// --- Filter der gespeicherten Ansichten ---------------------------------------------------------------

test("Listenfilter: unassigned, sla, dueToday, unbilled, source, Zeitraum", async () => {
  const unassigned = await call("GET", "/api/tickets?open=1&unassigned=1");
  assert.ok(unassigned.data.tickets.length > 0);
  assert.ok(unassigned.data.tickets.every((t) => !t.assignee));

  const violated = await call("GET", "/api/tickets?sla=verletzt");
  assert.ok(violated.data.tickets.length > 0);
  assert.ok(violated.data.tickets.every((t) => t.sla.worst === "verletzt"));

  const today = (await call("POST", "/api/tickets", { body: { customerId, title: "Heute fällig", dueAt: Date.now() } })).data.id;
  const due = await call("GET", "/api/tickets?dueToday=1");
  assert.ok(due.data.tickets.some((t) => t.id === today));

  const billed = (await call("POST", "/api/tickets", { body: { customerId, title: "Gelöst mit Zeit" } })).data.id;
  await call("POST", `/api/tickets/${billed}/time`, { body: { minutes: 30, billable: true, description: "Arbeit" } });
  await call("PATCH", `/api/tickets/${billed}`, { body: { status: "geloest" } });
  const unbilled = await call("GET", "/api/tickets?unbilled=1");
  assert.ok(unbilled.data.tickets.some((t) => t.id === billed));
  assert.ok(unbilled.data.tickets.every((t) => t.status === "geloest"));

  const intern = await call("GET", "/api/tickets?source=intern");
  assert.ok(intern.data.tickets.every((t) => t.source === "intern"));
  const byMail = await call("GET", "/api/tickets?source=email");
  assert.equal(byMail.data.total, 0);

  const iso = new Date().toISOString().slice(0, 10);
  const range = await call("GET", `/api/tickets?from=${iso}&to=${iso}`);
  assert.ok(range.data.total > 0);
  const empty = await call("GET", "/api/tickets?from=2000-01-01&to=2000-01-02");
  assert.equal(empty.data.total, 0);
});

// --- Merge-Vorschau ---------------------------------------------------------------------------------

test("Merge-Vorschau zählt, was wandern würde, und ändert nichts", async () => {
  const source = (await call("POST", "/api/tickets", { body: { customerId, title: "Quelle" } })).data.id;
  const target = (await call("POST", "/api/tickets", { body: { customerId, title: "Ziel" } })).data.id;
  await call("POST", `/api/tickets/${source}/comments`, { body: { body: "Ein Kommentar", internal: true } });
  await call("POST", `/api/tickets/${source}/time`, { body: { minutes: 45, billable: true, description: "Arbeit" } });

  const r = await call("GET", `/api/tickets/${source}/merge-preview?targetId=${target}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.moves.comments, 1);
  assert.equal(r.data.moves.times, 1);
  assert.equal(r.data.moves.minutes, 45);
  assert.equal(r.data.customerChanges, false);
  assert.match(r.data.source.label, /^T-\d+$/);
  // Nichts verschoben: die Quelle hat ihren Kommentar noch.
  const after = await call("GET", `/api/tickets/${source}`);
  assert.equal(after.data.comments.length, 1);
  assert.equal(after.data.status, "neu");

  assert.equal((await call("GET", `/api/tickets/${source}/merge-preview?targetId=${source}`)).status, 400);
  assert.equal((await call("GET", `/api/tickets/${source}/merge-preview?targetId=999999`)).status, 404);
});

// --- Audit beim Löschen einer Zeitbuchung ---------------------------------------------------------

test("Eine gelöschte Zeitbuchung steht im Verlauf des Tickets", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Zeit löschen" } })).data.id;
  const entry = (await call("POST", `/api/tickets/${id}/time`, { body: { minutes: 20, billable: true, description: "Fernwartung" } })).data.id;
  const added = await call("GET", `/api/tickets/${id}`);
  assert.ok(added.data.events.some((e) => e.kind === "time_added" && e.payload.minutes === 20));

  await call("DELETE", `/api/time-entries/${entry}`);
  const after = await call("GET", `/api/tickets/${id}`);
  const del = after.data.events.find((e) => e.kind === "time_deleted");
  assert.ok(del, "Löschen einer Zeitbuchung muss im Verlauf stehen");
  assert.equal(del.payload.minutes, 20);
  assert.equal(del.actor, "a.schmidt");
});

// --- Geräteakte (doku, Paket T 2026-09-24): GET /api/internal/devices/tickets -------------------

test("devices/tickets: falsches/fehlendes Secret und fehlende Parameter sind 404, nie 403/400", async () => {
  const url = `/api/internal/devices/tickets?customer=${CENTRAL}&device=g1`;
  assert.equal((await call("GET", url, { headers: {} })).status, 404);
  assert.equal((await call("GET", url, { headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/devices/tickets?device=g1", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") })).status, 404);
  assert.equal((await call("GET", `/api/internal/devices/tickets?customer=${CENTRAL}`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") })).status, 404);
});

test("devices/tickets: unbekannter Kunde liefert leere Listen statt eines Fehlers", async () => {
  const r = await call("GET", "/api/internal/devices/tickets?customer=unbekannt&device=g1", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { open: [], closed: [], canCreate: false });
});

test("devices/tickets: offene und die letzten 10 erledigten Tickets eines Geräts, andere Geräte bleiben draußen", async () => {
  const mine = (await call("POST", "/api/tickets", {
    body: { customerId, title: "Server SRV-01 startet nicht", deviceRef: { deviceId: "5", customerCentralId: CENTRAL, name: "SRV-01", key: "r5" } },
  })).data.id;
  const otherDevice = (await call("POST", "/api/tickets", {
    body: { customerId, title: "Anderes Gerät", deviceRef: { deviceId: "9", customerCentralId: CENTRAL, name: "PC-02", key: "g9" } },
  })).data.id;
  const noDevice = (await call("POST", "/api/tickets", { body: { customerId, title: "Ohne Gerät" } })).data.id;

  let r = await call("GET", `/api/internal/devices/tickets?customer=${CENTRAL}&device=r5`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.equal(r.data.open.length, 1);
  assert.equal(r.data.open[0].id, mine);
  assert.equal(r.data.open[0].title, "Server SRV-01 startet nicht");
  assert.equal(r.data.open[0].statusWord, "Neu");
  assert.ok(r.data.open[0].url.includes(`/#/tickets/${mine}`));
  assert.equal(r.data.closed.length, 0);
  assert.ok(!r.data.open.some((t) => t.id === otherDevice || t.id === noDevice));

  await call("PATCH", `/api/tickets/${mine}`, { body: { status: "geloest" } });
  r = await call("GET", `/api/internal/devices/tickets?customer=${CENTRAL}&device=r5`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.equal(r.data.open.length, 0);
  assert.equal(r.data.closed.length, 1);
  assert.equal(r.data.closed[0].status, "geloest");
});

test("devices/tickets: eine Gerätereferenz ohne `key` (Altbestand vor Paket T) gilt als g<deviceId>", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Altes Ticket" } })).data.id;
  // sanitizeRef schreibt beim Anlegen immer einen key — ein wirklich alter Bestand (vor Paket T)
  // wird hier direkt in der Tabelle nachgestellt, ohne über die Route zu gehen.
  db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(
    JSON.stringify({ app: "doku", customerCentralId: CENTRAL, deviceId: "77", name: "Altgerät" }),
    id
  );
  const r = await call("GET", `/api/internal/devices/tickets?customer=${CENTRAL}&device=g77`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.equal(r.data.open.length, 1);
  assert.equal(r.data.open[0].id, id);
});

// --- Geräteliste (doku, Paket T2 2026-09-24): GET /api/internal/devices/tickets-by-device --------

test("devices/tickets-by-device: falsches/fehlendes Secret ist 404, ohne Parameter leere Liste", async () => {
  const url = `/api/internal/devices/tickets-by-device?customer=${CENTRAL}&devices=g1,r2`;
  assert.equal((await call("GET", url, { headers: {} })).status, 404);
  assert.equal((await call("GET", url, { headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  const noCustomer = await call("GET", "/api/internal/devices/tickets-by-device?devices=g1", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.deepEqual(noCustomer.data, { items: [] });
  const noDevices = await call("GET", `/api/internal/devices/tickets-by-device?customer=${CENTRAL}`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.deepEqual(noDevices.data, { items: [] });
});

test("devices/tickets-by-device: unbekannter Kunde liefert jeden angefragten Schlüssel mit 0", async () => {
  const r = await call("GET", "/api/internal/devices/tickets-by-device?customer=unbekannt&devices=g1,r2", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.deepEqual(r.data.items, [{ device: "g1", open: 0 }, { device: "r2", open: 0 }]);
});

test("devices/tickets-by-device: zählt nur offene Tickets je Schlüssel, andere Geräte/Status bleiben draußen", async () => {
  // Eigene, in keinem anderen Test dieser Datei verwendete Schlüssel (r55/g88) — die vorigen
  // Tests hier legen bereits Tickets auf r5/g9 an, ein geteilter Schlüssel würde die Zählung der
  // vorigen Tests mitzählen.
  await call("POST", "/api/tickets", { body: { customerId, title: "FW-01 A", deviceRef: { deviceId: "55", customerCentralId: CENTRAL, name: "FW-01", key: "r55" } } });
  await call("POST", "/api/tickets", { body: { customerId, title: "FW-01 B", deviceRef: { deviceId: "55", customerCentralId: CENTRAL, name: "FW-01", key: "r55" } } });
  const solved = (await call("POST", "/api/tickets", { body: { customerId, title: "FW-01 C (gelöst)", deviceRef: { deviceId: "55", customerCentralId: CENTRAL, name: "FW-01", key: "r55" } } })).data.id;
  await call("PATCH", `/api/tickets/${solved}`, { body: { status: "geloest" } });
  await call("POST", "/api/tickets", { body: { customerId, title: "Noch ein Gerät", deviceRef: { deviceId: "88", customerCentralId: CENTRAL, name: "PC-88", key: "g88" } } });

  const r = await call("GET", `/api/internal/devices/tickets-by-device?customer=${CENTRAL}&devices=r55,g88,g123`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  const byDevice = Object.fromEntries(r.data.items.map((i) => [i.device, i.open]));
  assert.deepEqual(byDevice, { r55: 2, g88: 1, g123: 0 });
});

test("devices/tickets-by-device: ungültige Schlüssel (kein g<zahl>/r<zahl>) werden verworfen, kein Absturz", async () => {
  const r = await call("GET", `/api/internal/devices/tickets-by-device?customer=${CENTRAL}&devices=g1,unfug,r`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") });
  assert.deepEqual(r.data.items, [{ device: "g1", open: 0 }]);
});

test("Eine über den Assistenten bestätigte Statusänderung ist im Verlauf erkennbar", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Per Assistent" } })).data.id;
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "offen" }, headers: { ...AUTH, "X-Via-Assistant": "1" } });
  const after = await call("GET", `/api/tickets/${id}`);
  assert.ok(after.data.events.some((e) => e.kind === "assistant" && e.payload.was === "status"));
});

// --- share (Ausbau-Runde 2026-09-24 "Rückverweise"): GET /api/tickets/:id/shares ----------------

test("tickets/:id/shares: unbekanntes Ticket ist 404, share nicht erreichbar ergibt available:false statt eines Fehlers", async () => {
  const missing = await call("GET", "/api/tickets/999999/shares");
  assert.equal(missing.status, 404);
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Freigaben-Karte" } })).data.id;
  const r = await call("GET", `/api/tickets/${id}/shares`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { available: false, shares: [] });
});

// --- SLA-Wache ----------------------------------------------------------------------------------

test("Die SLA-Wache meldet jede Frist genau einmal (Reaktion und Lösung getrennt)", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Läuft bald ab" } })).data.id;
  shiftTicket(id, { sla_response_due_at: Date.now() + 30 * 60 * 1000, sla_resolve_due_at: Date.now() + 30 * 60 * 1000 });
  const first = await app.runMinuteJob();
  assert.ok(first.slaAtRisk.includes(id));
  const second = await app.runMinuteJob();
  assert.ok(!second.slaAtRisk.includes(id), "zweiter Durchlauf darf nicht erneut melden");
  const detail = await call("GET", `/api/tickets/${id}`);
  const risks = detail.data.events.filter((e) => e.kind === "sla_at_risk").map((e) => e.payload.frist).sort();
  assert.deepEqual(risks, ["loesung", "reaktion"], "beide knappen Fristen je einmal");
});

// Tiefe-Audit A3 Paket 4: vorher kam nach der ersten Warnung nie wieder eine -- weder für die
// Lösungsfrist noch nach einer neuen Fälligkeit (Priorität, Wiedereröffnung).
test("SLA-Wache: Lösungsfrist warnt eigenständig, neue Fälligkeit warnt erneut", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Zwei Fristen" } })).data.id;
  const now = Date.now();
  shiftTicket(id, { sla_response_due_at: now + 30 * 60 * 1000, sla_resolve_due_at: now + 10 * 3600 * 1000 });
  assert.ok((await app.runMinuteJob(now)).slaAtRisk.includes(id), "Reaktionsfrist knapp");
  db.prepare("UPDATE tickets SET first_response_at = ? WHERE id = ?").run(now + 60 * 1000, id);
  const later = now + 9 * 3600 * 1000;
  assert.ok((await app.runMinuteJob(later)).slaAtRisk.includes(id), "Lösungsfrist meldet sich trotz früherer Reaktionswarnung");
  assert.ok(!(await app.runMinuteJob(later + 60 * 1000)).slaAtRisk.includes(id));
  shiftTicket(id, { sla_resolve_due_at: later + 90 * 60 * 1000 });
  assert.ok((await app.runMinuteJob(later + 2 * 60 * 1000)).slaAtRisk.includes(id), "neue Fälligkeit ist ein neuer Schlüssel");
});

test("SLA-Wache: ein Alteintrag ohne Frist sperrt die damals laufende Frist (keine Mailwelle nach dem Update)", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Altbestand" } })).data.id;
  const now = Date.now();
  shiftTicket(id, { sla_response_due_at: now + 30 * 60 * 1000, sla_resolve_due_at: now + 10 * 3600 * 1000 });
  db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, 'sla_at_risk', '{\"restMinuten\":40}', ?)").run(id, now - 10 * 60 * 1000);
  assert.ok(!(await app.runMinuteJob(now)).slaAtRisk.includes(id));
});

// --- know (Ausbau-Runde 2026-09-24 "Rückverweise"): GET /api/internal/tickets/by-know-entry/:id -

test("tickets/by-know-entry: falsches/fehlendes Secret und ungültige Kennung sind 404, nie 403/400", async () => {
  assert.equal((await call("GET", "/api/internal/tickets/by-know-entry/1", { headers: {} })).status, 404);
  assert.equal((await call("GET", "/api/internal/tickets/by-know-entry/1", { headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/tickets/by-know-entry/abc", { headers: require("@emha/stack-core/service-auth-testkit").headers("know", "tickets") })).status, 404);
  assert.equal((await call("GET", "/api/internal/tickets/by-know-entry/0", { headers: require("@emha/stack-core/service-auth-testkit").headers("know", "tickets") })).status, 404);
});

test("tickets/by-know-entry: kein Ticket mit dieser know_entry_id liefert eine leere Liste", async () => {
  const r = await call("GET", "/api/internal/tickets/by-know-entry/999999", { headers: require("@emha/stack-core/service-auth-testkit").headers("know", "tickets") });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { tickets: [] });
});

test("tickets/by-know-entry: liefert Nummer/Titel/Status/URL des verknüpften Tickets", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Aus diesem Ticket entstand ein Artikel" } })).data.id;
  const ticket = db.prepare("SELECT number FROM tickets WHERE id = ?").get(id);
  db.prepare("UPDATE tickets SET know_entry_id = ?, know_entry_url = ? WHERE id = ?").run(42, "https://know.example.test/#/entries/42", id);
  const r = await call("GET", "/api/internal/tickets/by-know-entry/42", { headers: require("@emha/stack-core/service-auth-testkit").headers("know", "tickets") });
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets.length, 1);
  assert.equal(r.data.tickets[0].id, id);
  assert.equal(r.data.tickets[0].number, ticket.number);
  assert.equal(r.data.tickets[0].title, "Aus diesem Ticket entstand ein Artikel");
  assert.equal(r.data.tickets[0].statusWord, "Neu");
  assert.ok(r.data.tickets[0].url.includes(`/#/tickets/${id}`));
});

// --- Startseite „Meine Tickets": GET /api/internal/my-tickets --------------------------------------

test("my-tickets: ohne Secret oder ohne Aufrufer 404, ungültiger Kunde 400", async () => {
  assert.equal((await call("GET", "/api/internal/my-tickets", { headers: { "X-Console-Actor": "m.meier" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/my-tickets", { headers: CONSOLE_AUTH })).status, 404);
  assert.equal((await call("GET", "/api/internal/my-tickets?customer=1;drop", { headers: { ...CONSOLE_AUTH, "X-Console-Actor": "m.meier" } })).status, 400);
});

test("my-tickets: zählt offene Tickets mir zugewiesen und in meinen aktiven Gruppen, optional je Kunde", async () => {
  // headers() statt Spread: ME wird mehrfach benutzt, jedes Lesen braucht ein frisches Token.
  const ME = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets", { "X-Console-Actor": "m.meier" });
  const now = Date.now();
  const team = db.prepare("INSERT INTO teams (name, sort_order, active, created_at) VALUES ('Meine-Gruppe-Test', 90, 1, ?)").run(now).lastInsertRowid;
  const inactive = db.prepare("INSERT INTO teams (name, sort_order, active, created_at) VALUES ('Alte-Gruppe-Test', 91, 0, ?)").run(now).lastInsertRowid;
  db.prepare("INSERT INTO team_members (team_id, username) VALUES (?, 'm.meier'), (?, 'm.meier')").run(team, inactive);
  const other = db
    .prepare("INSERT INTO customers (name, contact_email, central_id, number, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run("Zweitkunde GmbH", "info@zweit.test", "99999999-2222-3333-4444-555555555555", "K-1002", now).lastInsertRowid;
  const mk = async (cust, title, patch) => {
    const id = (await call("POST", "/api/tickets", { body: { customerId: cust, title } })).data.id;
    shiftTicket(id, patch);
    return id;
  };
  await mk(customerId, "Mir A", { assignee: "m.meier" });
  await mk(other, "Mir B", { assignee: "m.meier" });
  await mk(customerId, "Mir, aber gelöst", { assignee: "m.meier", status: "geloest" });
  await mk(customerId, "Gruppe A", { team_id: team });
  await mk(customerId, "Gruppe und mir", { team_id: team, assignee: "m.meier" });
  await mk(customerId, "Inaktive Gruppe", { team_id: inactive });

  const r = await call("GET", "/api/internal/my-tickets", { headers: ME });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { assigned: 3, groups: 2, hasGroups: true, canCreate: true });

  const scoped = await call("GET", `/api/internal/my-tickets?customer=${CENTRAL}`, { headers: ME });
  assert.deepEqual(scoped.data, { assigned: 2, groups: 2, hasGroups: true, canCreate: true });

  const lonely = await call("GET", "/api/internal/my-tickets", { headers: { ...CONSOLE_AUTH, "X-Console-Actor": "n.niemand" } });
  assert.deepEqual(lonely.data, { assigned: 0, groups: 0, hasGroups: false, canCreate: true });
});

test("devices/tickets: filtert nach den Rechten des Aufrufers (X-Console-Actor/-Groups)", async () => {
  const id = (await call("POST", "/api/tickets", {
    body: { customerId, title: "Nur für Beteiligte", deviceRef: { deviceId: "4242", customerCentralId: CENTRAL, name: "PC-4242", key: "g4242" } },
  })).data.id;
  const url = `/api/internal/devices/tickets?customer=${CENTRAL}&device=g4242`;
  // Die Geräteakte fragt doku (Allowlist der Route: nur doku).
  const by = (actor, groups = "") => ({ headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets", { "X-Console-Actor": actor, "X-Console-Groups": groups }) });
  // Ersteller sieht es, Admin sieht es, ein Fremder ohne „Alle Tickets sehen“ nicht (weder Liste noch Zahl).
  assert.deepEqual((await call("GET", url, by("a.schmidt"))).data.open.map((t) => t.id), [id]);
  assert.deepEqual((await call("GET", url, by("x.admin", "admins"))).data.open.map((t) => t.id), [id]);
  // Rechte des Fremden: nur Grundrechte (settings ist im Test nicht erreichbar, also von Hand gesetzt).
  const PERMS = require("../lib/permissions").PERMS;
  const orig = PERMS.permissionsFor;
  PERMS.permissionsFor = async () => ({ permissions: new Set(["tickets.sehen"]) });
  let stranger;
  try { stranger = await call("GET", url, by("n.niemand")); } finally { PERMS.permissionsFor = orig; }
  assert.deepEqual(stranger.data, { open: [], closed: [], canCreate: false });
  const count = (r) => r.data.items.find((i) => i.device === "g4242").open;
  const bd = `/api/internal/devices/tickets-by-device?customer=${CENTRAL}&devices=g4242`;
  assert.equal(count(await call("GET", bd, by("a.schmidt"))), 1);
  PERMS.permissionsFor = async () => ({ permissions: new Set(["tickets.sehen"]) });
  try { assert.equal(count(await call("GET", bd, by("n.niemand"))), 0); } finally { PERMS.permissionsFor = orig; }
});
