// Rechte aus den Rollen der Einstellungen (lib/permissions.js): ein nachgebauter settings-Dienst
// liefert je Nutzer die Rechte, tickets setzt sie durch.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-perms-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

// Nachgebautes settings: /api/internal/permissions?user=… aus dieser Tabelle.
const ROLES = {
  "c.azubi": ["tickets.offene-pool-sehen", "tickets.anlegen", "tickets.kommentieren", "zeiten.erfassen"],
  "d.buch": ["tickets.alle-sehen", "abrechnung.sehen", "vertraege.verwalten"],
  // Audit C14: darf Tickets bearbeiten, aber keine Wissenseinträge in know anlegen.
  "e.ohneknow": ["tickets.alle-sehen", "tickets.bearbeiten"],
};
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});

const { createApp } = require("../server");
const P = require("../lib/permissions");

const who = (username, groups = "tool-tickets") => ({
  "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups,
});
const ADMIN = who("a.schmidt", "admins");
let server;
let base;
let customerId;
let foreignTicket;
let poolTicket;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  foreignTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "Fremdes Ticket", assignee: "a.schmidt" } })).data.id;
  poolTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "Offenes Ticket" } })).data.id;
  await call("POST", "/api/contracts", { body: { customerId, name: "Wartung", kind: "stundenpaket", hoursIncluded: 10, period: "monat", periodStart: "2026-01-01", hourlyRate: 95 } });
});
after(() => {
  server.close();
  settings.close();
});

test("Regeltabelle: Pfad und Methode ergeben das Recht, auch mit Schrägstrich und Großbuchstaben", () => {
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/5/comments"), ["tickets.kommentieren"]);
  assert.deepEqual(P.ruleFor("PATCH", "/api/tickets/5"), ["tickets.bearbeiten"]);
  assert.deepEqual(P.ruleFor("GET", "/api/reports/leistungsnachweis"), ["abrechnung.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/categories"), ["stammdaten.verwalten"]);
  assert.deepEqual(P.ruleFor("DELETE", "/api/contracts/5/"), ["vertraege.loeschen"], "Schrägstrich am Ende");
  assert.deepEqual(P.ruleFor("PUT", "/API/Settings/sla"), ["einstellungen.verwalten"], "Großbuchstaben");
  assert.deepEqual(P.ruleFor("PUT", "/api/customers/3"), ["kunden.verwalten", "customers.bearbeiten"], "Kundenstamm-Recht zusätzlich");
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/5/watch"), [], "Beobachten braucht kein Recht");
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/5/know-entry"), ["tickets.bearbeiten", "know.schreiben"], "Wissenseintrag braucht das know-Recht (Audit C14)");
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/5/know-entry/preview"), ["tickets.bearbeiten"]);
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/5/know-entry/dismiss"), ["tickets.bearbeiten"]);
  assert.deepEqual(P.stripPrices({ a: 1, hourlyRate: 9, x: [{ unitPriceCents: 3, n: "m" }] }), { a: 1, x: [{ n: "m" }] });
});

test("ohne Rolle gilt der Standard: Stammdaten nur für Admins, Tickets wie bisher", async () => {
  const u = who("b.keller");
  assert.equal((await call("POST", "/api/categories", { body: { name: "X" }, headers: u })).status, 403);
  assert.equal((await call("GET", `/api/tickets/${foreignTicket}`, { headers: u })).status, 200);
});

test("Azubi: sieht nur eigene und nicht zugewiesene Tickets, keine Abrechnung", async () => {
  const u = who("c.azubi");
  const list = (await call("GET", "/api/tickets", { headers: u })).data.tickets.map((t) => t.id);
  assert.ok(list.includes(poolTicket));
  assert.ok(!list.includes(foreignTicket));
  assert.equal((await call("GET", `/api/tickets/${foreignTicket}`, { headers: u })).status, 404);
  assert.equal((await call("GET", `/api/tickets/${poolTicket}`, { headers: u })).status, 200);
  const denied = await call("GET", "/api/reports/leistungsnachweis", { headers: u });
  assert.equal(denied.status, 403);
  assert.match(denied.data.error, /Leistungsnachweis/);
  assert.equal((await call("PATCH", `/api/tickets/${poolTicket}`, { body: { priority: "hoch" }, headers: u })).status, 403, "ohne „Tickets bearbeiten“");
  assert.equal((await call("POST", `/api/tickets/${poolTicket}/comments`, { body: { body: "Hallo" }, headers: u })).status, 201);
  assert.equal((await call("GET", `/API/tickets/${foreignTicket}/`, { headers: u })).status, 404, "auch nicht über Großbuchstaben");
});

test("Kind-Objekte fremder Tickets (Zeiteintrag) sind auch über ihre eigene ID gesperrt", async () => {
  const entry = (await call("POST", `/api/tickets/${foreignTicket}/time`, { body: { minutes: 15, description: "Geheime Arbeit" } })).data.id;
  assert.ok(entry, "Zeiteintrag angelegt");
  const u = who("c.azubi");
  assert.equal((await call("PATCH", `/api/time-entries/${entry}`, { body: { minutes: 30 }, headers: u })).status, 404);
  assert.equal((await call("DELETE", `/api/time-entries/${entry}/`, { headers: u })).status, 404);
});

test("ohne „Preise sehen“ fehlen Stundensätze; Exporte mit Beträgen sind gesperrt", async () => {
  const u = who("d.buch");
  const contracts = (await call("GET", `/api/contracts?customerId=${customerId}`, { headers: u })).data;
  assert.ok(JSON.stringify(contracts).includes("Wartung"));
  assert.ok(!JSON.stringify(contracts).includes("hourlyRate"));
  assert.ok(JSON.stringify((await call("GET", `/api/contracts?customerId=${customerId}`)).data).includes("hourlyRate"), "Admin sieht sie");
  assert.equal((await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&format=csv`, { headers: u })).status, 403);
});

test("/api/me nennt die Rechte für die Oberfläche", async () => {
  const me = (await call("GET", "/api/me", { headers: who("c.azubi") })).data;
  assert.deepEqual(me.permissions.sort(), [...ROLES["c.azubi"]].sort());
});

test("Als Wissensartikel übernehmen: ohne know.schreiben 403, bevor know gefragt wird (Audit C14)", async () => {
  const r = await call("POST", `/api/tickets/${foreignTicket}/know-entry`, { headers: who("e.ohneknow"), body: {} });
  assert.equal(r.status, 403);
  assert.equal(r.data.permission, "know.schreiben");
  // „Nicht nötig“ bleibt reine Ticketbearbeitung.
  assert.notEqual((await call("POST", `/api/tickets/${foreignTicket}/know-entry/dismiss`, { headers: who("e.ohneknow"), body: {} })).data.permission, "know.schreiben");
});
