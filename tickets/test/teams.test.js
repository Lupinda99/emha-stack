// Gruppen als Zuständigkeit (Ad-hoc, Werkstatt) und die Leisten der Ticketliste: Anlage mit
// Gruppe, Umhängen per PATCH und Massenaktion, Filter teamId/unassigned, Zähler (facets=1) und die
// neuen Sortierschlüssel. Ohne Netz, Kunde direkt in der lokalen Tabelle.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-teams-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb, DEFAULT_TEAMS } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };

let server;
let base;
let db;
let customerId;
let adhoc;
let werkstatt;

async function call(method, url, body) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
async function newTicket(extra = {}) {
  const r = await call("POST", "/api/tickets", { customerId, title: extra.title || "Test", priority: "normal", ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  customerId = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Musterbau GmbH", Date.now()).lastInsertRowid;
});
after(() => server.close());

test("Migration legt die Gruppen Ad-hoc und Werkstatt an, GET /api/teams liefert sie in Reihenfolge", async () => {
  assert.deepEqual(DEFAULT_TEAMS, ["Ad-hoc", "Werkstatt"]);
  const r = await call("GET", "/api/teams");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.teams.map((t) => t.name), ["Ad-hoc", "Werkstatt"]);
  assert.ok(r.data.teams.every((t) => t.active === true));
  [adhoc, werkstatt] = r.data.teams.map((t) => t.id);
});

test("Anlage mit Gruppe: team_id gesetzt, Name im Detail, Ereignis im Verlauf", async () => {
  const id = await newTicket({ title: "Laptop Display", teamId: werkstatt });
  const t = (await call("GET", `/api/tickets/${id}`)).data;
  assert.equal(t.teamId, werkstatt);
  assert.equal(t.teamName, "Werkstatt");
  assert.ok(t.events.some((e) => e.kind === "team" && e.payload.to === "Werkstatt"));
});

test("Anlage mit unbekannter oder ungültiger Gruppe wird abgelehnt", async () => {
  assert.equal((await call("POST", "/api/tickets", { customerId, title: "x", teamId: 9999 })).status, 400);
  assert.equal((await call("POST", "/api/tickets", { customerId, title: "x", teamId: "abc" })).status, 400);
});

test("PATCH teamId: umhängen, entfernen, unbekannte Gruppe = 400", async () => {
  const id = await newTicket({ title: "Umhängen" });
  let r = await call("PATCH", `/api/tickets/${id}`, { teamId: adhoc });
  assert.equal(r.status, 200);
  assert.equal(r.data.teamName, "Ad-hoc");
  r = await call("PATCH", `/api/tickets/${id}`, { teamId: null });
  assert.equal(r.status, 200);
  assert.equal(r.data.teamId, null);
  assert.equal((await call("PATCH", `/api/tickets/${id}`, { teamId: 9999 })).status, 400);
  const events = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "team");
  assert.deepEqual(events.map((e) => [e.payload.from, e.payload.to]), [[null, "Ad-hoc"], ["Ad-hoc", null]]);
});

test("Massenaktion setzt und entfernt die Gruppe", async () => {
  const a = await newTicket({ title: "Bulk A" });
  const b = await newTicket({ title: "Bulk B" });
  let r = await call("POST", "/api/tickets/bulk", { ticketIds: [a, b], teamId: adhoc });
  assert.equal(r.status, 200);
  assert.equal(r.data.changed, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE id IN (?, ?) AND team_id = ?").get(a, b, adhoc).n, 2);
  r = await call("POST", "/api/tickets/bulk", { ticketIds: [a], teamId: null });
  assert.equal(r.data.changed, 1);
  assert.equal(db.prepare("SELECT team_id FROM tickets WHERE id = ?").get(a).team_id, null);
  assert.equal((await call("POST", "/api/tickets/bulk", { ticketIds: [a], teamId: 9999 })).status, 404);
});

test("Liste: Filter teamId, unassigned = weder Person noch Gruppe, Zähler je Dimension", async () => {
  db.prepare("DELETE FROM tickets").run();
  const w1 = await newTicket({ title: "W1", teamId: werkstatt });
  const w2 = await newTicket({ title: "W2", teamId: werkstatt, assignee: "a.schmidt" });
  const h1 = await newTicket({ title: "H1", teamId: adhoc });
  const p1 = await newTicket({ title: "P1", assignee: "b.keller" });
  const n1 = await newTicket({ title: "N1" });
  await call("PATCH", `/api/tickets/${h1}`, { status: "geschlossen" });

  const werk = (await call("GET", `/api/tickets?teamId=${werkstatt}&facets=1`)).data;
  assert.deepEqual(werk.tickets.map((t) => t.id).sort(), [w1, w2].sort());
  // Statuszähler ohne Statusfilter, aber mit Gruppenfilter: beide Werkstatt-Tickets sind neu/offen.
  assert.equal(werk.facets.statusAll, 2);
  assert.equal(werk.facets.status.geschlossen, 0);
  // Zuständigkeitszähler ohne Zuständigkeitsfilter: alle fünf Tickets.
  assert.equal(werk.facets.all, 5);
  assert.equal(werk.facets.teams[werkstatt], 2);
  assert.equal(werk.facets.teams[adhoc], 1);
  assert.equal(werk.facets.assignees["a.schmidt"], 1);
  assert.equal(werk.facets.assignees["b.keller"], 1);
  assert.equal(werk.facets.unassigned, 1);

  const none = (await call("GET", "/api/tickets?unassigned=1")).data;
  assert.deepEqual(none.tickets.map((t) => t.id), [n1]);

  // Nur geschlossene, mit Zählern: Zuständigkeit zählt jetzt nur noch das geschlossene Ad-hoc-Ticket.
  const closed = (await call("GET", "/api/tickets?status=geschlossen&facets=1")).data;
  assert.deepEqual(closed.tickets.map((t) => t.id), [h1]);
  assert.equal(closed.facets.all, 1);
  assert.equal(closed.facets.teams[adhoc], 1);
  assert.equal(closed.facets.status.neu + closed.facets.status.offen, 4);

  // Ohne facets=1 keine Zähler.
  assert.equal((await call("GET", "/api/tickets")).data.facets, undefined);
  void p1;
});

test("Sortierung nach Gruppe, Bearbeiter, Titel und Status", async () => {
  const names = (sort, dir) => call("GET", `/api/tickets?sort=${sort}&dir=${dir}`).then((r) => r.data.tickets);
  const byTeam = await names("team", "asc");
  assert.deepEqual(byTeam.map((t) => t.teamName || ""), [...byTeam.map((t) => t.teamName || "")].sort((a, b) => a.localeCompare(b)));
  assert.equal(byTeam[byTeam.length - 1].teamName, "Werkstatt");
  const byTitle = await names("title", "asc");
  assert.deepEqual(byTitle.map((t) => t.title), ["H1", "N1", "P1", "W1", "W2"]);
  const byStatus = await names("status", "desc");
  assert.equal(byStatus[0].status, "geschlossen");
  const byAssignee = await names("assignee", "desc");
  assert.equal(byAssignee[0].assignee, "b.keller");
});

test("Dashboard: Ticket in einer Gruppe zählt nicht als „neu, nicht zugewiesen“", async () => {
  const d = (await call("GET", "/api/dashboard")).data;
  const ids = d.newUnassigned.map((t) => t.title);
  assert.ok(ids.includes("N1"));
  assert.ok(!ids.includes("W1"));
});

test("Mehrfachauswahl: Gruppen, Personen und „nicht zugewiesen“ per ODER; Zeitsumme je Zeile", async () => {
  const titles = async (qs) => (await call("GET", `/api/tickets?${qs}&sort=title&dir=asc`)).data.tickets.map((t) => t.title);
  assert.deepEqual(await titles(`teamId=${adhoc},${werkstatt}`), ["H1", "W1", "W2"]);
  assert.deepEqual(await titles(`teamId=${werkstatt}&assignee=b.keller`), ["P1", "W1", "W2"]);
  assert.deepEqual(await titles("assignee=a.schmidt,b.keller&unassigned=1"), ["N1", "P1", "W2"]);
  assert.deepEqual(await titles(`status=neu,geschlossen&teamId=${adhoc}`), ["H1"]);
  const list = (await call("GET", "/api/tickets")).data.tickets;
  assert.ok(list.every((t) => t.totalMinutes === 0));
});

test("Gruppen verwalten: anlegen, umbenennen, deaktivieren; Löschen nur ohne Tickets", async () => {
  let r = await call("POST", "/api/teams", { name: "Projekte", sortOrder: 30, active: true });
  assert.equal(r.status, 201);
  const id = r.data.id;
  assert.equal((await call("POST", "/api/teams", { name: "Projekte", sortOrder: 40, active: true })).status, 409);
  r = await call("PUT", `/api/teams/${id}`, { name: "Projektteam", sortOrder: 30, active: false });
  assert.equal(r.status, 200);
  const list = (await call("GET", "/api/teams")).data.teams;
  const g = list.find((x) => x.id === id);
  assert.equal(g.name, "Projektteam");
  assert.equal(g.active, false);
  // Inaktive Gruppe lässt sich nicht neu zuweisen.
  assert.equal((await call("POST", "/api/tickets", { customerId, title: "x", teamId: id })).status, 400);
  // Benutzte Gruppe (Werkstatt) lässt sich nicht löschen, die unbenutzte schon.
  assert.equal((await call("DELETE", `/api/teams/${werkstatt}`)).status, 409);
  assert.equal((await call("DELETE", `/api/teams/${id}`)).status, 200);
});

test("Übersicht nach Kunde: customerId schränkt Kennzahlen und Listen ein", async () => {
  const other = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Andere GmbH", Date.now()).lastInsertRowid;
  await call("POST", "/api/tickets", { customerId: other, title: "Fremd", priority: "normal" });
  const all = (await call("GET", "/api/dashboard")).data;
  const scoped = (await call("GET", `/api/dashboard?customerId=${customerId}`)).data;
  assert.equal(all.openTotal, scoped.openTotal + 1);
  assert.ok(!scoped.newUnassigned.some((t) => t.title === "Fremd"));
});

test("Reklamation: neues Ticket beim selben Kunden, hoch, verknüpft, übernimmt Gruppe und Melder", async () => {
  const orig = await newTicket({ title: "Drucker", teamId: werkstatt, reporterName: "Petra", reporterEmail: "p@example.test" });
  assert.equal((await call("POST", `/api/tickets/${orig}/complaint`, {})).status, 400);
  const r = await call("POST", `/api/tickets/${orig}/complaint`, { description: "Druckt wieder nicht" });
  assert.equal(r.status, 201);
  const t = (await call("GET", `/api/tickets/${r.data.id}`)).data;
  assert.equal(t.priority, "hoch");
  assert.equal(t.category, "Reklamation");
  assert.equal(t.teamName, "Werkstatt");
  assert.equal(t.reporterEmail, "p@example.test");
  assert.match(t.title, /^Reklamation zu T-\d+: Drucker$/);
  assert.ok(t.links.some((l) => l.otherId === orig && l.word === "Reklamation zu"));
  const o = (await call("GET", `/api/tickets/${orig}`)).data;
  assert.ok(o.links.some((l) => l.otherId === r.data.id && l.word === "reklamiert in"));
});

test("Nutzerliste liefert workCount", async () => {
  const users = (await call("GET", "/api/users")).data.users;
  const anna = users.find((u) => u.username === "a.schmidt");
  assert.ok(anna.workCount > 0);
});

test("PUT ohne Vertrag bei gleichem Kunden hängt kein Ticket still an einen neuen Vertrag", async () => {
  const id = await newTicket({ title: "Ohne Vertrag" });
  const before = db.prepare("SELECT contract_id, sla_resolve_due_at FROM tickets WHERE id = ?").get(id);
  db.prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, active, created_at) VALUES (?, 'Paket', 'stundenpaket', 'monat', '2026-01-01', 1, ?)").run(customerId, Date.now());
  const r = await call("PUT", `/api/tickets/${id}`, { customerId, contractId: null, title: "Ohne Vertrag (korrigiert)" });
  assert.equal(r.status, 200);
  const after = db.prepare("SELECT contract_id, sla_resolve_due_at, title FROM tickets WHERE id = ?").get(id);
  assert.equal(after.title, "Ohne Vertrag (korrigiert)");
  assert.equal(after.contract_id, before.contract_id);
  assert.equal(after.sla_resolve_due_at, before.sla_resolve_due_at);
});

test("Liste: sort=constructor fällt auf Standard zurück statt 500", async () => {
  assert.equal((await call("GET", "/api/tickets?sort=constructor")).status, 200);
  assert.equal((await call("GET", "/api/tickets?sort=__proto__")).status, 200);
});
