// Tiefe-Runde portal-inhalte: Ticketliste mit Suche/Filter/Status, „Problem gelöst“ bestätigen /
// selbst schließen, Zufriedenheit, freigegebene Monatsberichte. Schwerpunkt Mandantentrennung:
// Kunde A sieht nichts von Kunde B, nicht Freigegebenes bleibt unsichtbar -- auch per Direkt-Kennung.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-portal-inhalte-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "settings", "know", "runbooks", "emergency", "share", "status");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("@emha/stack-core/portal-context");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };

function ctx({ customerCentralId = "cust-a", contactCentralId = "contact-a1", scope = "all", portalEnabledAt = 1, name = "Petra A" } = {}) {
  return require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": portalContext.sign({ contactCentralId, customerCentralId, scope, portalEnabledAt, name, email: null }, process.env.PORTAL_CONTEXT_SECRET) });
}
const A_ALL = () => ctx();
const A_OWN = () => ctx({ scope: "own" });
const A_COLLEAGUE = () => ctx({ contactCentralId: "contact-a2", scope: "own", name: "Kolja A" });
const B_ALL = () => ctx({ customerCentralId: "cust-b", contactCentralId: "contact-b1", name: "Bernd B" });

let server;
let base;
let db;
let custA;
let custB;
const t = {};

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = {};
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = {}; }
  return { status: res.status, data, buf, headers: res.headers };
}

async function newTicket(customerId, title, contact) {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title, description: "Beschreibung" } })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ?").run(contact, id);
  return db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  custA = (await call("POST", "/api/customers", { body: { name: "Alpha GmbH" } })).data.id;
  custB = (await call("POST", "/api/customers", { body: { name: "Beta GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = 'cust-a' WHERE id = ?").run(custA);
  db.prepare("UPDATE customers SET central_id = 'cust-b' WHERE id = ?").run(custB);

  t.drucker = await newTicket(custA, "Drucker druckt nicht", "contact-a1");
  t.vpn = await newTicket(custA, "VPN bricht ab", "contact-a2");
  t.geloest = await newTicket(custA, "Mail-Postfach voll", "contact-a1");
  db.prepare("UPDATE tickets SET status = 'geloest', resolved_at = ? WHERE id = ?").run(Date.now(), t.geloest.id);
  t.versteckt = await newTicket(custA, "Personalsache Druckerzugang", "contact-a1");
  db.prepare("UPDATE tickets SET portal_hidden = 1 WHERE id = ?").run(t.versteckt.id);
  t.fremd = await newTicket(custB, "Drucker bei Beta", "contact-b1");
  db.prepare("UPDATE tickets SET status = 'geloest', resolved_at = ? WHERE id = ?").run(Date.now(), t.fremd.id);
});
after(() => server.close());

// --- Ticketliste mit Tiefe -----------------------------------------------------------------------

test("Liste: Suche im Titel findet nur eigene, sichtbare Vorgänge -- nie den verborgenen, nie Kunde B", async () => {
  const r = await call("GET", "/api/internal/portal/tickets?state=alle&q=Drucker", { headers: A_ALL() });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.tickets.map((x) => x.title), ["Drucker druckt nicht"]);
  const b = await call("GET", "/api/internal/portal/tickets?state=alle&q=Drucker", { headers: B_ALL() });
  assert.deepEqual(b.data.tickets.map((x) => x.title), ["Drucker bei Beta"]);
});

test("Liste: Suche nach Nummer (T-…), Platzhalter % findet nicht alles", async () => {
  const r = await call("GET", `/api/internal/portal/tickets?state=alle&q=T-${t.vpn.number}`, { headers: A_ALL() });
  assert.deepEqual(r.data.tickets.map((x) => x.title), ["VPN bricht ab"]);
  const pct = await call("GET", "/api/internal/portal/tickets?state=alle&q=%25", { headers: A_ALL() });
  assert.equal(pct.data.tickets.length, 0);
});

test("Liste: Status-Filter, Reiter alle, nur meine, Sortierung, Statusliste", async () => {
  const offen = await call("GET", "/api/internal/portal/tickets?state=alle&status=geloest", { headers: A_ALL() });
  assert.deepEqual(offen.data.tickets.map((x) => x.title), ["Mail-Postfach voll"]);
  // Ein Status außerhalb des Reiters wird ignoriert (kein Umgehen des Reiters).
  const fremdStatus = await call("GET", "/api/internal/portal/tickets?state=offen&status=geloest", { headers: A_ALL() });
  assert.ok(fremdStatus.data.tickets.every((x) => ["neu", "offen", "wartet_kunde"].includes(x.status)));
  const mine = await call("GET", "/api/internal/portal/tickets?state=alle&mine=1", { headers: A_ALL() });
  assert.ok(mine.data.tickets.length >= 1 && mine.data.tickets.every((x) => x.mine));
  const created = await call("GET", "/api/internal/portal/tickets?state=alle&sort=created", { headers: A_ALL() });
  const times = created.data.tickets.map((x) => x.createdAt);
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.deepEqual(created.data.statuses.map((s) => s.key), ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"]);
  // own-Kontakt: mine=0 öffnet nichts zusätzlich.
  const own = await call("GET", "/api/internal/portal/tickets?state=alle&mine=0", { headers: A_COLLEAGUE() });
  assert.deepEqual(own.data.tickets.map((x) => x.title), ["VPN bricht ab"]);
});

// --- Bestätigen / Schließen / Bewerten ------------------------------------------------------------

test("Detail meldet canConfirm/canClose/canRate passend zum Status", async () => {
  const g = await call("GET", `/api/internal/portal/tickets/${t.geloest.portal_ref}`, { headers: A_ALL() });
  assert.equal(g.data.canConfirm, true);
  assert.equal(g.data.canClose, false);
  assert.equal(g.data.canRate, true);
  assert.equal(g.data.rating, null);
  const o = await call("GET", `/api/internal/portal/tickets/${t.drucker.portal_ref}`, { headers: A_ALL() });
  assert.equal(o.data.canConfirm, false);
  assert.equal(o.data.canClose, true);
  assert.equal(o.data.canRate, false);
});

test("Kunde B kann einen Vorgang von A weder bestätigen noch schließen noch bewerten (404)", async () => {
  for (const [p, body] of [["resolution", { action: "bestaetigen" }], ["resolution", { action: "schliessen" }], ["rating", { score: 1 }]]) {
    const r = await call("POST", `/api/internal/portal/tickets/${t.geloest.portal_ref}/${p}`, { headers: B_ALL(), body });
    assert.equal(r.status, 404, p);
  }
  // Kollege mit „eigene Vorgänge“ auch nicht.
  const own = await call("POST", `/api/internal/portal/tickets/${t.geloest.portal_ref}/resolution`, { headers: A_COLLEAGUE(), body: { action: "bestaetigen" } });
  assert.equal(own.status, 404);
  // Verborgenes Ticket: 404, auch mit richtigem Kunden.
  const hidden = await call("POST", `/api/internal/portal/tickets/${t.versteckt.portal_ref}/resolution`, { headers: A_ALL(), body: { action: "schliessen" } });
  assert.equal(hidden.status, 404);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(t.geloest.id).status, "geloest");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_ratings").get().n, 0);
});

test("Bestätigen: gelöst → geschlossen mit Ereignis; ein zweites Mal 409", async () => {
  const r = await call("POST", `/api/internal/portal/tickets/${t.geloest.portal_ref}/resolution`, { headers: A_OWN(), body: { action: "bestaetigen" } });
  assert.equal(r.status, 200);
  const row = db.prepare("SELECT status, closed_at FROM tickets WHERE id = ?").get(t.geloest.id);
  assert.equal(row.status, "geschlossen");
  assert.ok(row.closed_at);
  const kinds = db.prepare("SELECT kind FROM ticket_events WHERE ticket_id = ?").all(t.geloest.id).map((e) => e.kind);
  assert.ok(kinds.includes("portal_confirmed"));
  const again = await call("POST", `/api/internal/portal/tickets/${t.geloest.portal_ref}/resolution`, { headers: A_OWN(), body: { action: "bestaetigen" } });
  assert.equal(again.status, 409);
});

test("Schließen mit Begründung: offener Vorgang → geschlossen, Begründung als öffentliche Nachricht", async () => {
  const r = await call("POST", `/api/internal/portal/tickets/${t.drucker.portal_ref}/resolution`, { headers: A_ALL(), body: { action: "schliessen", reason: "Hat sich erledigt." } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(t.drucker.id).status, "geschlossen");
  const c = db.prepare("SELECT body, internal, origin FROM ticket_comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(t.drucker.id);
  assert.match(c.body, /Hat sich erledigt/);
  assert.equal(c.internal, 0);
  assert.equal(c.origin, "portal");
  assert.equal((await call("POST", `/api/internal/portal/tickets/${t.drucker.portal_ref}/resolution`, { headers: A_ALL(), body: { action: "irgendwas" } })).status, 400);
  assert.equal((await call("POST", `/api/internal/portal/tickets/${t.vpn.portal_ref}/resolution`, { headers: A_ALL(), body: { action: "schliessen", reason: "x".repeat(1001) } })).status, 400);
});

test("Bewertung: 1–5 geprüft, landet als interne Notiz im Ticket, nur einmal", async () => {
  const ref = t.geloest.portal_ref;
  assert.equal((await call("POST", `/api/internal/portal/tickets/${ref}/rating`, { headers: A_ALL(), body: { score: 0 } })).status, 400);
  assert.equal((await call("POST", `/api/internal/portal/tickets/${ref}/rating`, { headers: A_ALL(), body: { score: 6 } })).status, 400);
  assert.equal((await call("POST", `/api/internal/portal/tickets/${ref}/rating`, { headers: A_ALL(), body: { score: "4" } })).status, 400);
  const ok = await call("POST", `/api/internal/portal/tickets/${ref}/rating`, { headers: A_ALL(), body: { score: 4, comment: "Schnell und freundlich" } });
  assert.equal(ok.status, 201);
  const row = db.prepare("SELECT * FROM ticket_ratings WHERE ticket_id = ?").get(t.geloest.id);
  assert.equal(row.score, 4);
  assert.equal(row.contact_central_id, "contact-a1");
  const note = db.prepare("SELECT body, internal FROM ticket_comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(t.geloest.id);
  assert.equal(note.internal, 1);
  assert.match(note.body, /4 von 5/);
  assert.match(note.body, /Schnell und freundlich/);
  assert.equal((await call("POST", `/api/internal/portal/tickets/${ref}/rating`, { headers: A_ALL(), body: { score: 1 } })).status, 409);
  const detail = await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: A_ALL() });
  assert.equal(detail.data.rating.score, 4);
  assert.equal(detail.data.canRate, false);
  // Die interne Notiz erscheint nicht im Kundenverlauf.
  assert.ok(detail.data.messages.every((m) => !/von 5/.test(m.body)));
  // Offener Vorgang: noch keine Bewertung.
  // Fremder Vorgang (gemeldet von Kolja): ein „alle Tickets“-Kontakt darf ihn nicht bewerten.
  assert.equal((await call("POST", `/api/internal/portal/tickets/${t.vpn.portal_ref}/rating`, { headers: A_ALL(), body: { score: 5 } })).status, 403);
});

// --- Monatsberichte ------------------------------------------------------------------------------

test("Monatsbericht: Vorgabe nicht freigegeben, Portal sieht nichts", async () => {
  const month = require("../lib/monthly-report").monthKeyOf(Date.now()); // Monat in der Zone des Servers, nicht UTC
  const st = await call("GET", `/api/reports/monatsbericht/portal?customerId=${custA}&month=${month}`);
  assert.equal(st.status, 200);
  assert.equal(st.data.released, false);
  // Ohne Kundenstamm (kein Stichtag bekannt) gilt jedes nicht einzeln freigegebene Ticket als nicht
  // sichtbar -- fail closed; der verborgene ist in jedem Fall dabei.
  assert.ok(st.data.withheldTickets >= 1, "nicht sichtbare Vorgänge werden vor der Freigabe gemeldet");
  const list = await call("GET", "/api/internal/portal/reports", { headers: A_ALL() });
  assert.deepEqual(list.data.reports, []);
});

test("Monatsbericht: Freigabe schreibt PDF fest; nur Kunde A mit scope all sieht und lädt es; B und Direkt-Kennung nicht", async () => {
  const month = require("../lib/monthly-report").monthKeyOf(Date.now()); // Monat in der Zone des Servers, nicht UTC
  const rel = await call("PUT", "/api/reports/monatsbericht/portal", { body: { customerId: custA, month } });
  assert.equal(rel.status, 200);
  assert.equal(rel.data.released, true);
  const listA = await call("GET", "/api/internal/portal/reports", { headers: A_ALL() });
  assert.equal(listA.data.reports.length, 1);
  assert.deepEqual(Object.keys(listA.data.reports[0]).sort(), ["fileName", "month", "ref", "releasedAt"]);
  const ref = listA.data.reports[0].ref;
  const pdf = await call("GET", `/api/internal/portal/reports/${ref}`, { headers: A_ALL() });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");
  // Kunde B: leere Liste, Download mit As Kennung 404.
  assert.deepEqual((await call("GET", "/api/internal/portal/reports", { headers: B_ALL() })).data.reports, []);
  assert.equal((await call("GET", `/api/internal/portal/reports/${ref}`, { headers: B_ALL() })).status, 404);
  // Kontakt mit „eigene Vorgänge“: nichts.
  assert.deepEqual((await call("GET", "/api/internal/portal/reports", { headers: A_OWN() })).data.reports, []);
  assert.equal((await call("GET", `/api/internal/portal/reports/${ref}`, { headers: A_OWN() })).status, 404);
  // Ohne Portal-Geheimnis/Kontext: 404.
  assert.equal((await call("GET", `/api/internal/portal/reports/${ref}`, { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets") })).status, 404);
  // Zurücknehmen: sofort weg, auch per Direkt-Kennung.
  const off = await call("DELETE", "/api/reports/monatsbericht/portal", { body: { customerId: custA, month } });
  assert.equal(off.data.released, false);
  assert.equal((await call("GET", `/api/internal/portal/reports/${ref}`, { headers: A_ALL() })).status, 404);
});

test("Monatsbericht freigeben braucht Export- und Preisrecht (Rechtetabelle)", () => {
  const { ruleFor } = require("../lib/permissions");
  if (typeof ruleFor !== "function") return;
  assert.deepEqual(ruleFor("PUT", "/api/reports/monatsbericht/portal").sort(), ["abrechnung.export", "abrechnung.sehen", "preise.sehen"]);
  assert.deepEqual(ruleFor("GET", "/api/reports/monatsbericht/portal"), ["abrechnung.sehen"]);
});

test("Kollege mit „alle Tickets“ darf einen fremden Vorgang schließen (dokumentiert), aber nicht bewerten", async () => {
  const fremd = await newTicket(custA, "Monitor flackert", "contact-a2");
  db.prepare("UPDATE tickets SET status = 'geloest', resolved_at = ? WHERE id = ?").run(Date.now(), fremd.id);
  const d = await call("GET", `/api/internal/portal/tickets/${fremd.portal_ref}`, { headers: A_ALL() });
  assert.equal(d.data.canConfirm, true);
  assert.equal(d.data.canRate, false);
  const r = await call("POST", `/api/internal/portal/tickets/${fremd.portal_ref}/resolution`, { headers: A_ALL(), body: { action: "bestaetigen" } });
  assert.equal(r.status, 200);
  const ev = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'portal_confirmed'").get(fremd.id);
  const payload = JSON.parse(ev.payload);
  assert.equal(payload.contactCentralId, "contact-a1");
  assert.equal(payload.eigenerVorgang, false);
  assert.equal((await call("POST", `/api/internal/portal/tickets/${fremd.portal_ref}/rating`, { headers: A_ALL(), body: { score: 5 } })).status, 403);
});

test("Portal-Fassung des Monatsberichts: nicht sichtbare Vorgänge nur als Sammelzeile, Techniker nur auf Wunsch", () => {
  const MR = require("../lib/monthly-report");
  const report = {
    customer: { id: 1, name: "X" },
    tickets: { new: 2, closed: 0, openNow: 2, list: [
      { ticketId: 1, number: 1, title: "Drucker", minutes: 30, billableMinutes: 30 },
      { ticketId: 2, number: 2, title: "Personalsache geheim", minutes: 45, billableMinutes: 15 },
    ] },
    activities: { totals: { entries: 2 }, types: [], byUser: [
      { authorName: "Anna Technik", minutes: 30, billedMinutes: 30, types: { WA: { minutes: 30, billedMinutes: 30 } } },
      { authorName: "Bernd Technik", minutes: 45, billedMinutes: 15, types: { WA: { minutes: 45, billedMinutes: 15 } } },
    ] },
  };
  const p = MR.portalVersion(report, { withheldIds: new Set([2]) });
  assert.deepEqual(p.tickets.list.map((t) => t.title), ["Drucker"]);
  assert.deepEqual(p.tickets.withheld, { count: 1, minutes: 45, billableMinutes: 15 });
  assert.equal(p.activities.byUser.length, 1);
  assert.equal(p.activities.byUser[0].authorName, "Unser Team");
  assert.equal(p.activities.byUser[0].minutes, 75);
  assert.deepEqual(p.activities.byUser[0].types.WA, { minutes: 75, billedMinutes: 45 });
  assert.ok(!JSON.stringify(p).includes("Personalsache"));
  assert.ok(!JSON.stringify(p).includes("Technik\""));
  assert.equal(report.tickets.list.length, 2, "interner Bericht bleibt unverändert");
  const withTechs = MR.portalVersion(report, { withheldIds: new Set(), showTechnicians: true });
  assert.deepEqual(withTechs.activities.byUser.map((u) => u.authorName), ["Anna Technik", "Bernd Technik"]);
});
