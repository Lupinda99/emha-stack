// P16 csat, Verdrahtung in tickets: (1) Schalter je Kunde, (2) Abfrage-Mail beim Schließen (Kontakt mit
// Portalzugang und Mail-Benachrichtigung, höchstens eine je Ticket und je Kontakt in 7 Tagen, nicht,
// wenn der Kunde selbst im Portal geschlossen hat), (3) Bewertung im Portal: Kommentar höchstens 500,
// Ereignis ticket.csat_answered (gemockt, der Katalog kommt mit P2), Attention bei schlechter Note,
// (4) GET /api/csat/summary mit Recht wie die Berichte, (5) Kachel in der Kundenakte (Summary-Fan-out).
// Ein nachgebauter Kundenstamm liefert Kontakte und Portalstatus, ein nachgebautes settings die Rechte
// und den engen Mailpfad csat-request.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-csat-http-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
process.env.PORTAL_PUBLIC_URL = "https://portal.example.test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("@emha/stack-core/portal-context");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins|tool-tickets" };
const who = (username) => ({ "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": "tool-tickets" });
const CONSOLE_ADMIN = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets", { "X-Console-Actor": "a.schmidt", "X-Console-Groups": "admins|tool-tickets" }); // Dienst-Token (vf-w3b-auth)
const CONSOLE_LESER = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets", { "X-Console-Actor": "e.leser", "X-Console-Groups": "tool-tickets" }); // Dienst-Token (vf-w3b-auth)
const CONSOLE_FREMD = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets", { "X-Console-Actor": "f.fremd", "X-Console-Groups": "tool-tickets" }); // Dienst-Token (vf-w3b-auth)

const CENTRAL = "cust-csat-1";
const CONTACTS = {
  petra: { id: "k-petra", email: "petra@musterbau.example", name: "Petra Musterfrau" },
  paul: { id: "k-paul", email: "paul@musterbau.example", name: "Paul Muster" },
  stumm: { id: "k-stumm", email: "stumm@musterbau.example", name: "Sabine Stumm" },
  uwe: { id: "k-uwe", email: "uwe@musterbau.example", name: "Uwe Unbekannt" },
};
// e.leser darf keine Berichte sehen (kein abrechnung.sehen), b.berichte schon.
const ROLES = {
  "e.leser": ["tickets.alle-sehen", "tickets.kommentieren"],
  "b.berichte": ["tickets.alle-sehen", "abrechnung.sehen"],
  "f.fremd": ["tickets.kommentieren"], // sieht nur eigene Tickets
};

let app, server, base, db, customersSvc, settingsSvc;
let customerId;
const csatCalls = [];
let csatMode = "ok"; // ok | skipped | fail
const emitted = [];

function ctx(contact, scope = "own") {
  return {
    ...require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets"),
    "X-Portal-Context": portalContext.sign({ contactCentralId: contact.id, customerCentralId: CENTRAL, scope, portalEnabledAt: 1, name: contact.name, email: contact.email }, process.env.PORTAL_CONTEXT_SECRET),
  };
}

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

// Ein Ticket mit Kontakt (Melder-Adresse = Adresse des Kontakts, sonst gäbe es keinen Portal-Kontakt).
async function newTicket(title, contact, extra = {}) {
  const t = await call("POST", "/api/tickets", { body: { customerId, title, reporterEmail: contact ? contact.email : undefined, assignee: "a.schmidt", ...extra } });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  if (contact) assert.equal((await call("PATCH", `/api/tickets/${t.data.id}`, { body: { contactCentralId: contact.id } })).status, 200);
  return t.data.id;
}
const setStatus = (id, status) => call("PATCH", `/api/tickets/${id}`, { body: { status } });
const settle = () => app.settleFollowUps();
const ticketRow = (id) => db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);

before(async () => {
  customersSvc = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth").verifyServiceToken(String(req.headers["x-service-token"] || ""), { aud: "customers" }).ok) { res.statusCode = 403; res.end(); return; }
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/api/internal/customers") {
      res.end(JSON.stringify({
        version: 1,
        customers: [{ id: CENTRAL, name: "Musterbau GmbH", number: "K-1", version: 1, deletedAt: null, mergedInto: null }],
        contacts: Object.values(CONTACTS).map((c) => ({ id: c.id, customerId: CENTRAL, name: c.name, email: c.email, deletedAt: null, portalAccess: "own", portalNotify: c.id !== CONTACTS.stumm.id })),
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === `/api/internal/customers/${CENTRAL}`) {
      res.end(JSON.stringify({ customer: { portalEnabled: true, portalEnabledAt: 1 } }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => customersSvc.listen(0, "127.0.0.1", r));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${customersSvc.address().port}`;

  settingsSvc = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("Content-Type", "application/json");
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/api/internal/permissions") {
      const permissions = ROLES[url.searchParams.get("user")];
      res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/internal/portal/csat-request") {
      if (!require("@emha/stack-core/service-auth").verifyServiceToken(String(req.headers["x-service-token"] || ""), { aud: "settings" }).ok) { res.statusCode = 403; res.end("{}"); return; }
      csatCalls.push(JSON.parse(body || "{}"));
      if (csatMode === "fail") { res.statusCode = 500; res.end("{}"); return; }
      res.end(JSON.stringify(csatMode === "skipped" ? { ok: true, skipped: "abgeschaltet" } : { ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => settingsSvc.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_URL = `http://127.0.0.1:${settingsSvc.address().port}`;

  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  db = getDb();
  const existing = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(CENTRAL);
  customerId = existing
    ? existing.id
    : db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)").run("Musterbau GmbH", CENTRAL, Date.now()).lastInsertRowid;
  await app.customerSync.pull();
  // Ereignisse mocken: der Katalog (ticket.csat_answered) kommt mit P2; hier zählt, WAS tickets sendet.
  await new Promise((r) => setTimeout(r, 200));
  app.stackEvents.emit = (event) => { emitted.push(event); return event.event_id || "x"; };
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => customersSvc.close(r));
  await new Promise((r) => settingsSvc.close(r));
});

// --- (1) Schalter je Kunde --------------------------------------------------------------------------

test("Schalter: Vorgabe aus; PUT setzt ihn, fehlendes Feld lässt ihn unberührt; kein Wahrheitswert -> 400", async () => {
  assert.equal((await call("GET", `/api/customers/${customerId}`)).data.csatEnabled, false);
  const bad = await call("PUT", `/api/customers/${customerId}`, { body: { name: "Musterbau GmbH", csatEnabled: "ja" } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /csatEnabled/);
  const on = await call("PUT", `/api/customers/${customerId}`, { body: { name: "Musterbau GmbH", csatEnabled: true } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.equal((await call("GET", `/api/customers/${customerId}`)).data.csatEnabled, true);
  // ein PUT ohne das Feld (ältere Oberfläche, andere Clients) ändert den Schalter nicht
  assert.equal((await call("PUT", `/api/customers/${customerId}`, { body: { name: "Musterbau GmbH", notes: "x" } })).status, 200);
  assert.equal((await call("GET", `/api/customers/${customerId}`)).data.csatEnabled, true);
  const list = await call("GET", "/api/customers");
  assert.equal(list.data.customers.find((c) => c.id === customerId).csatEnabled, true);
  assert.equal((await call("PUT", `/api/customers/${customerId}`, { body: { name: "Musterbau GmbH", csatEnabled: false } })).status, 200);
  assert.equal(ticketRowCsat(), 0);
  assert.equal((await call("PUT", `/api/customers/${customerId}`, { body: { name: "Musterbau GmbH", csatEnabled: true } })).status, 200);
  assert.equal(ticketRowCsat(), 1);
});
function ticketRowCsat() { return db.prepare("SELECT csat_enabled FROM customers WHERE id = ?").get(customerId).csat_enabled; }

// --- (2) Abfrage-Mail beim Schließen ----------------------------------------------------------------

test("Schalter aus: Abschluss löst keine Abfrage aus", async () => {
  db.prepare("UPDATE customers SET csat_enabled = 0 WHERE id = ?").run(customerId);
  csatCalls.length = 0;
  const id = await newTicket("Schalter aus", CONTACTS.uwe);
  assert.equal((await setStatus(id, "geschlossen")).status, 200);
  await settle();
  assert.equal(csatCalls.length, 0);
  db.prepare("UPDATE customers SET csat_enabled = 1 WHERE id = ?").run(customerId);
});

test("Schalter an, Kontakt mit Portalzugang: Schließen schickt EINE Abfrage mit Portal-Link, Nummer und Betreff", async () => {
  csatCalls.length = 0;
  const id = await newTicket("Drucker druckt nicht", CONTACTS.petra);
  assert.equal((await setStatus(id, "geschlossen")).status, 200);
  await settle();
  assert.equal(csatCalls.length, 1);
  const c = csatCalls[0];
  assert.equal(c.to, CONTACTS.petra.email);
  assert.equal(c.number, `T-${ticketRow(id).number}`);
  assert.equal(c.subject, "Drucker druckt nicht");
  assert.equal(c.link, `https://portal.example.test/ticket.html?ref=${ticketRow(id).portal_ref}`);
  // nichts vom Ticketinhalt außer Nummer und Betreff
  assert.deepEqual(Object.keys(c).sort(), ["link", "number", "subject", "to"]);
  const row = db.prepare("SELECT * FROM csat_requests WHERE ticket_id = ?").get(id);
  assert.equal(row.contact_central_id, CONTACTS.petra.id);
  const ev = db.prepare("SELECT kind, payload FROM ticket_events WHERE ticket_id = ? AND kind = 'csat_requested'").get(id);
  assert.ok(ev, "Verlaufseintrag csat_requested");
  assert.ok(!ev.payload.includes(CONTACTS.petra.email), "keine Adresse im Verlauf");
});

test("Zweites Ticket desselben Kontakts binnen 7 Tagen: keine zweite Abfrage; nach 7 Tagen wieder", async () => {
  csatCalls.length = 0;
  const id = await newTicket("Zweites Ticket", CONTACTS.petra);
  await setStatus(id, "geschlossen");
  await settle();
  assert.equal(csatCalls.length, 0, "Kontakt-Sperre 7 Tage");
  // die erste Anfrage altert
  db.prepare("UPDATE csat_requests SET sent_at = ? WHERE contact_central_id = ?").run(Date.now() - 8 * 86400000, CONTACTS.petra.id);
  const id3 = await newTicket("Drittes Ticket", CONTACTS.petra);
  await setStatus(id3, "geschlossen");
  await settle();
  assert.equal(csatCalls.length, 1, "nach 7 Tagen darf wieder angefragt werden");
});

test("Höchstens eine Abfrage je Ticket: Wiedereröffnen und erneut Schließen fragt nicht noch einmal", async () => {
  csatCalls.length = 0;
  const id = await newTicket("Ticket mit Wiedereröffnung", CONTACTS.paul);
  await setStatus(id, "geschlossen");
  await settle();
  assert.equal(csatCalls.length, 1);
  db.prepare("UPDATE csat_requests SET sent_at = ? WHERE ticket_id = ?").run(Date.now() - 30 * 86400000, id);
  await setStatus(id, "offen");
  await setStatus(id, "geschlossen");
  await settle();
  assert.equal(csatCalls.length, 1, "dasselbe Ticket bekommt nie eine zweite Abfrage");
});

test("Kein Anstoß: Kontakt mit abgeschalteten Mails, ohne Kontakt, nur gelöst (nicht geschlossen)", async () => {
  csatCalls.length = 0;
  const stumm = await newTicket("Stummer Kontakt", CONTACTS.stumm);
  await setStatus(stumm, "geschlossen");
  const ohne = await newTicket("Ohne Ansprechpartner", null);
  await setStatus(ohne, "geschlossen");
  const gelöst = await newTicket("Nur gelöst", CONTACTS.uwe);
  await setStatus(gelöst, "geloest");
  await settle();
  assert.equal(csatCalls.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csat_requests WHERE ticket_id IN (?, ?, ?)").get(stumm, ohne, gelöst).n, 0);
});

test("Schließt der Kunde selbst im Portal (bestätigen), kommt keine Abfrage-Mail -- die Bewertung steht dort schon bereit", async () => {
  csatCalls.length = 0;
  const id = await newTicket("Vom Kunden bestätigt", CONTACTS.uwe);
  await setStatus(id, "geloest");
  const r = await call("POST", `/api/internal/portal/tickets/${ticketRow(id).portal_ref}/resolution`, { headers: ctx(CONTACTS.uwe), body: { action: "bestaetigen" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(ticketRow(id).status, "geschlossen");
  await settle();
  assert.equal(csatCalls.length, 0);
});

test("Versand abgeschaltet (settings: skipped) oder fehlgeschlagen: Reservierung wird freigegeben, kein Verlaufseintrag", async () => {
  for (const mode of ["skipped", "fail"]) {
    csatMode = mode;
    csatCalls.length = 0;
    const id = await newTicket(`Modus ${mode}`, CONTACTS.uwe);
    await setStatus(id, "geschlossen");
    await settle();
    assert.equal(csatCalls.length, 1, mode);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csat_requests WHERE ticket_id = ?").get(id).n, 0, `${mode}: Reservierung frei`);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_events WHERE ticket_id = ? AND kind = 'csat_requested'").get(id).n, 0, mode);
  }
  csatMode = "ok";
});

// --- (3) Bewertung im Portal ------------------------------------------------------------------------

async function closedTicketFor(contact, title) {
  const id = await newTicket(title, contact);
  await setStatus(id, "geloest");
  return id;
}
const rate = (id, contact, body) => call("POST", `/api/internal/portal/tickets/${ticketRow(id).portal_ref}/rating`, { headers: ctx(contact), body });

test("Bewertung: Kommentar höchstens 500 Zeichen (501 -> 400), 500 gehen durch; Zuständiger wird mitgeschrieben", async () => {
  const id = await closedTicketFor(CONTACTS.uwe, "Kommentarlänge");
  const tooLong = await rate(id, CONTACTS.uwe, { score: 4, comment: "x".repeat(501) });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.data.error, /500/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_ratings WHERE ticket_id = ?").get(id).n, 0);
  const ok = await rate(id, CONTACTS.uwe, { score: 4, comment: "y".repeat(500) });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  const row = db.prepare("SELECT * FROM ticket_ratings WHERE ticket_id = ?").get(id);
  assert.equal(row.comment.length, 500);
  assert.equal(row.assignee, "a.schmidt");
});

test("Ereignis ticket.csat_answered mit Score (ohne Kommentar), Kennzeichen schlecht nur bei 1-2", async () => {
  emitted.length = 0;
  const gut = await closedTicketFor(CONTACTS.petra, "Gute Bewertung");
  assert.equal((await rate(gut, CONTACTS.petra, { score: 5, comment: "Danke, alles bestens" })).status, 201);
  const schlecht = await closedTicketFor(CONTACTS.paul, "Schlechte Bewertung");
  assert.equal((await rate(schlecht, CONTACTS.paul, { score: 2, comment: "Hat zu lange gedauert, Passwort war 1234" })).status, 201);
  const events = emitted.filter((e) => e.type === "ticket.csat_answered");
  assert.equal(events.length, 2);
  const [a, b] = events;
  assert.equal(a.data.score, 5);
  assert.equal(a.data.bad, false);
  assert.equal(a.customer_id, CENTRAL);
  assert.equal(a.subject.label, `T-${ticketRow(gut).number}`);
  assert.equal(b.data.score, 2);
  assert.equal(b.data.bad, true);
  assert.ok(!JSON.stringify(events).includes("Passwort") && !JSON.stringify(events).includes("bestens"), "kein Kommentar im Ereignis");
  // eine abgelehnte (doppelte) Bewertung sendet nichts
  assert.equal((await rate(schlecht, CONTACTS.paul, { score: 1 })).status, 409);
  assert.equal(emitted.filter((e) => e.type === "ticket.csat_answered").length, 2);
});

test("Attention: nur die schlechte Bewertung steht in /api/internal/attention (Warnung, Zuständiger, ohne Kommentar)", async () => {
  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE_ADMIN });
  assert.equal(r.status, 200);
  const csat = r.data.items.filter((i) => i.id.startsWith("tickets:csat:"));
  assert.equal(csat.length, 1);
  assert.equal(csat[0].severity, "warning");
  assert.match(csat[0].problem, /2 von 5/);
  assert.equal(csat[0].owner, "a.schmidt");
  assert.ok(!JSON.stringify(csat[0]).includes("Passwort"));
  // Sichtbarkeit je Ticket gilt auch hier: mit „Alle Tickets sehen“ steht der Eintrag drin, ohne das Recht
  // (fremdes Ticket) nicht.
  const leser = await call("GET", "/api/internal/attention", { headers: CONSOLE_LESER });
  assert.equal(leser.data.items.filter((i) => i.id.startsWith("tickets:csat:")).length, 1);
  const fremd = await call("GET", "/api/internal/attention", { headers: CONSOLE_FREMD });
  assert.equal(fremd.status, 200);
  assert.equal(fremd.data.items.filter((i) => i.id.startsWith("tickets:csat:")).length, 0, "fremdes Ticket bleibt unsichtbar");
});

// --- (4) Auswertung ---------------------------------------------------------------------------------

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const RANGE = () => `from=${day(Date.now() - 30 * 86400000)}&to=${day(Date.now() + 86400000)}`;

test("GET /api/csat/summary: Durchschnitt, Verteilung, Antwortquote, je Techniker; Kunde per Id oder zentraler Kennung", async () => {
  const r = await call("GET", `/api/csat/summary?customer=${customerId}&${RANGE()}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ratings, 3); // 4, 5 und 2
  assert.equal(r.data.average, Math.round(((4 + 5 + 2) / 3) * 100) / 100);
  assert.deepEqual(r.data.distribution, { 1: 0, 2: 1, 3: 0, 4: 1, 5: 1 });
  assert.equal(r.data.bad, 1);
  assert.equal(typeof r.data.requests, "number");
  assert.ok(r.data.requests >= 3);
  assert.ok(r.data.answered >= 0 && r.data.responseRate !== undefined);
  assert.equal(r.data.technicians[0].username, "a.schmidt");
  assert.equal(r.data.technicians[0].name, "Anna Schmidt");
  assert.equal(r.data.technicians[0].count, 3);
  const byCentral = await call("GET", `/api/csat/summary?customer=${CENTRAL}&${RANGE()}`);
  assert.equal(byCentral.status, 200);
  assert.equal(byCentral.data.ratings, 3);
  const all = await call("GET", `/api/csat/summary?${RANGE()}`);
  assert.equal(all.status, 200);
  assert.equal(all.data.ratings, 3);
  assert.equal(all.data.customerId, null);
});

test("GET /api/csat/summary: Zeitraum wird geprüft, ohne Angabe gelten die letzten 90 Tage, Unbekanntes -> 404", async () => {
  assert.equal((await call("GET", "/api/csat/summary?from=gestern&to=heute")).status, 400);
  assert.equal((await call("GET", `/api/csat/summary?from=${day(Date.now())}&to=2020-01-01`)).status, 400);
  assert.equal((await call("GET", `/api/csat/summary?from=${day(Date.now())}`)).status, 400, "nur eine Grenze reicht nicht");
  const dflt = await call("GET", "/api/csat/summary");
  assert.equal(dflt.status, 200);
  assert.equal(dflt.data.ratings, 3);
  assert.ok(dflt.data.from < dflt.data.to);
  assert.equal((await call("GET", `/api/csat/summary?customer=999999&${RANGE()}`)).status, 404);
  assert.equal((await call("GET", `/api/csat/summary?customer=unbekannte-kennung&${RANGE()}`)).status, 404);
  const old = await call("GET", "/api/csat/summary?from=2020-01-01&to=2020-01-31");
  assert.equal(old.data.ratings, 0);
  assert.equal(old.data.average, null);
});

test("GET /api/csat/summary: Recht wie die Berichte (abrechnung.sehen), sonst 403", async () => {
  assert.equal((await call("GET", `/api/csat/summary?${RANGE()}`, { headers: who("e.leser") })).status, 403);
  assert.equal((await call("GET", `/api/csat/summary?${RANGE()}`, { headers: who("b.berichte") })).status, 200);
});

// --- (5) Kachel in der Kundenakte -------------------------------------------------------------------

test("Kundenakte: Kachel Zufriedenheit im Summary-Fan-out (Feld meta.csat), nur mit dem Recht der Berichte", async () => {
  const r = await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: CONSOLE_ADMIN });
  assert.equal(r.status, 200);
  const item = r.data.items.find((i) => /^Zufriedenheit/.test(i.label));
  assert.ok(item, "Kachel fehlt");
  assert.equal(item.kind, "count");
  assert.match(item.value, /von 5/);
  assert.equal(item.meta.csat, Math.round(((4 + 5 + 2) / 3) * 100) / 100);
  assert.match(item.url, /customer=cust-csat-1/);
  // direkt hinter den Zählern (Acht-Elemente-Kappung des Fan-outs)
  const lastCount = r.data.items.map((i) => i.kind).lastIndexOf("count");
  assert.equal(r.data.items.indexOf(item), lastCount);
  const leser = await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: CONSOLE_LESER });
  assert.equal(leser.status, 200);
  assert.ok(!leser.data.items.some((i) => /^Zufriedenheit/.test(i.label)), "ohne Recht keine Kachel");
});

// --- E2E Welle C: der ganze Weg einer Zufriedenheitsabfrage -------------------------------------------

// Q1: die Teile oben sind einzeln geprüft (Anstoß, Bewertung, Ereignis, Attention, Auswertung). Dieser Fall geht den Weg
// des Kunden einmal zusammenhängend: Abschluss → Mail mit Link → Bewertung über GENAU diese Kennung → alles, was daraus folgt.
test("E2E Zufriedenheit: Schließen → Abfrage-Mail → Bewertung über den Link der Mail → Ereignis, Attention, Auswertung, Kachel", async () => {
  csatMode = "ok";
  csatCalls.length = 0;
  emitted.length = 0;
  db.prepare("UPDATE customers SET csat_enabled = 1 WHERE id = ?").run(customerId);
  const csatItems = async () => (await call("GET", "/api/internal/attention", { headers: CONSOLE_ADMIN })).data.items.filter((i) => i.id.startsWith("tickets:csat:"));
  const before = (await call("GET", `/api/csat/summary?customer=${customerId}&${RANGE()}`)).data;
  const attentionBefore = (await csatItems()).length;

  const id = await newTicket("E2E: Monitor flackert", CONTACTS.uwe);
  // Gelöst ist noch kein Abschluss: keine Abfrage.
  assert.equal((await setStatus(id, "geloest")).status, 200);
  await settle();
  assert.equal(csatCalls.length, 0, "gelöst fragt nicht");
  // Schließen stößt genau eine Abfrage an; der Link trägt die Portal-Kennung dieses Tickets.
  assert.equal((await setStatus(id, "geschlossen")).status, 200);
  await settle();
  assert.equal(csatCalls.length, 1);
  assert.equal(csatCalls[0].to, CONTACTS.uwe.email);
  const ref = new URL(csatCalls[0].link).searchParams.get("ref");
  assert.equal(ref, ticketRow(id).portal_ref, "der Link der Mail führt zu diesem Ticket");

  // Der Kunde folgt dem Link: das Portal sieht das Ticket, bewerten darf der Melder, noch gibt es keine Bewertung.
  const opened = await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: ctx(CONTACTS.uwe) });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.equal(opened.data.canRate, true);
  assert.equal(opened.data.rating, null);
  const rated = await rate(id, CONTACTS.uwe, { score: 2, comment: "Der Techniker kam erst am nächsten Tag" });
  assert.equal(rated.status, 201, JSON.stringify(rated.data));
  // Danach steht die Bewertung im Portal, eine zweite ist nicht möglich, und im Ticket liegt eine interne Notiz.
  const done = await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: ctx(CONTACTS.uwe) });
  assert.equal(done.data.canRate, false);
  assert.equal(done.data.rating.score, 2);
  assert.equal((await rate(id, CONTACTS.uwe, { score: 5 })).status, 409);
  const note = db.prepare("SELECT body, internal FROM ticket_comments WHERE ticket_id = ? AND origin = 'portal'").get(id);
  assert.equal(note.internal, 1);
  assert.match(note.body, /2 von 5/);

  // Ereignis ohne Kommentar, schlechte Note gekennzeichnet.
  const events = emitted.filter((e) => e.type === "ticket.csat_answered");
  assert.equal(events.length, 1);
  assert.equal(events[0].data.score, 2);
  assert.equal(events[0].data.bad, true);
  assert.ok(!JSON.stringify(events[0]).includes("nächsten Tag"), "kein Kommentar im Ereignis");
  // Attention: genau ein Eintrag mehr, für dieses Ticket, mit Zuständigem und ohne Kommentar.
  const items = await csatItems();
  assert.equal(items.length, attentionBefore + 1);
  const mine = items.find((i) => i.id === `tickets:csat:ticket:${id}`);
  assert.ok(mine, "Eintrag zu diesem Ticket fehlt");
  assert.equal(mine.severity, "warning");
  assert.equal(mine.owner, "a.schmidt");
  assert.ok(!JSON.stringify(mine).includes("nächsten Tag"));
  // Auswertung und Kachel der Kundenakte rechnen die neue Bewertung mit.
  const after = (await call("GET", `/api/csat/summary?customer=${customerId}&${RANGE()}`)).data;
  assert.equal(after.ratings, before.ratings + 1);
  assert.equal(after.distribution[2], before.distribution[2] + 1);
  assert.equal(after.bad, before.bad + 1);
  assert.ok(after.requests >= before.requests + 1);
  const tile = (await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: CONSOLE_ADMIN })).data.items.find((i) => /^Zufriedenheit/.test(i.label));
  assert.equal(tile.meta.csat, after.average);
});
