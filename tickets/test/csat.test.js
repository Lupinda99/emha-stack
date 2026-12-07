// P16 csat: Zufriedenheit. Reine Berechnung und Entscheidungen (lib/csat.js) auf einer im Speicher
// aufgebauten Datenbank: Migration 51, Anstoß-Bedingungen der Abfrage-Mail (Schalter, Kontakt,
// Dedupe je Ticket und je Kontakt 7 Tage), Auswertung (Durchschnitt, Verteilung, Antwortquote, je
// Techniker), Kachel der Kundenakte und die Attention-Einträge bei schlechter Bewertung.
// Das Portal konnte schon bewerten (Tabelle ticket_ratings seit Migration 24) -- das hier sind die Lücken.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-csat-"));
process.env.INTERNAL_SECRET = "test";

const CSAT = require("../lib/csat");
const CONSOLE = require("../lib/console");
const PERMISSIONS = require("../lib/permissions");
const { scrubContact } = require("../lib/contact-scrub");
const { openDb, migrate, MIGRATIONS } = require("../lib/db");

const DAY = 86400000;
const NOW = Date.parse("2026-10-01T10:00:00Z");
const T = (iso) => Date.parse(iso);

// Eine kleine, vollständig bekannte Datenlage.
//   Kunde 10 (aktiv, Schalter an), Kunde 20 (aktiv, Schalter aus), Kunde 30 (Papierkorb).
//   Tickets 1..9 mit Bewertungen, Zuständige a.schmidt / b.keller / keiner.
function seed() {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (id, name, central_id, active, csat_enabled, form_enabled, created_at) VALUES (10, 'Musterbau GmbH', 'cust-10', 1, 1, 0, 0), (20, 'Kanzlei Muster', 'cust-20', 1, 0, 0, 0), (30, 'Altlast AG', 'cust-30', 0, 1, 0, 0)").run();
  db.prepare("INSERT INTO users_seen (username, name, email, last_seen_at) VALUES ('a.schmidt', 'Anna Schmidt', 'a@example', 0), ('b.keller', 'Ben Keller', 'b@example', 0)").run();
  const insert = db.prepare(
    `INSERT INTO tickets (id, number, customer_id, title, status, assignee, source, created_at, updated_at, public_token, contact_central_id, portal_ref)
     VALUES (?, ?, ?, ?, ?, ?, 'portal', ?, ?, ?, ?, ?)`
  );
  const mk = (id, customer, status, assignee, contact) => insert.run(id, 1000 + id, customer, `Ticket ${id}`, status, assignee, NOW - 40 * DAY, NOW - DAY, `tok${id}`, contact, `ref-${id}`);
  mk(1, 10, "geschlossen", "a.schmidt", "k-1");
  mk(2, 10, "geschlossen", "a.schmidt", "k-1");
  mk(3, 10, "geloest", "b.keller", "k-2");
  mk(4, 10, "geschlossen", "b.keller", "k-2");
  mk(5, 10, "geschlossen", null, "k-3");
  mk(6, 20, "geschlossen", "a.schmidt", "k-9");
  mk(7, 30, "geschlossen", "a.schmidt", "k-8");
  mk(8, 10, "offen", "a.schmidt", "k-1");
  const rate = db.prepare("INSERT INTO ticket_ratings (ticket_id, contact_central_id, score, comment, created_at, assignee) VALUES (?, ?, ?, ?, ?, ?)");
  rate.run(1, "k-1", 5, "Prima", NOW - 5 * DAY, "a.schmidt");
  rate.run(2, "k-1", 4, "", NOW - 4 * DAY, "a.schmidt");
  rate.run(3, "k-2", 2, "Zu langsam", NOW - 2 * DAY, "b.keller");
  rate.run(4, "k-2", 1, "", NOW - 40 * DAY, "b.keller"); // außerhalb des 30-Tage-Fensters
  rate.run(5, "k-3", 3, "", NOW - 3 * DAY, null);
  rate.run(6, "k-9", 5, "", NOW - 3 * DAY, "a.schmidt"); // anderer Kunde
  rate.run(7, "k-8", 1, "", NOW - 3 * DAY, "a.schmidt"); // Papierkorb
  return db;
}

// --- Migration 51 -----------------------------------------------------------------------------------

test("Migration 51: customers.csat_enabled (Vorgabe aus), ticket_ratings.assignee, csat_requests", () => {
  const db = openDb(":memory:");
  migrate(db);
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 51").get());
  const cust = db.prepare("PRAGMA table_info(customers)").all().find((c) => c.name === "csat_enabled");
  assert.ok(cust, "Spalte customers.csat_enabled fehlt");
  assert.equal(String(cust.dflt_value), "0");
  assert.ok(db.prepare("PRAGMA table_info(ticket_ratings)").all().some((c) => c.name === "assignee"));
  const cols = db.prepare("PRAGMA table_info(csat_requests)").all().map((c) => c.name);
  for (const c of ["id", "ticket_id", "contact_central_id", "sent_at"]) assert.ok(cols.includes(c), c);
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (50, 'K', 0)").run();
  assert.equal(db.prepare("SELECT csat_enabled FROM customers WHERE id = 50").get().csat_enabled, 0);
});

test("Migration 51: ein Ticket hat höchstens eine Anfrage (UNIQUE), Löschen des Tickets nimmt sie mit", () => {
  const db = seed();
  db.prepare("INSERT INTO csat_requests (ticket_id, contact_central_id, sent_at) VALUES (1, 'k-1', ?)").run(NOW);
  assert.throws(() => db.prepare("INSERT INTO csat_requests (ticket_id, contact_central_id, sent_at) VALUES (1, 'k-1', ?)").run(NOW), /UNIQUE/);
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM ticket_ratings WHERE ticket_id = 1").run();
  db.prepare("DELETE FROM tickets WHERE id = 1").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csat_requests").get().n, 0);
});

test("Migration 51 läuft idempotent und füllt den Zuständigen alter Bewertungen nach", () => {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (50, 'K', 0)").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, status, assignee, created_at, updated_at, public_token) VALUES (50, 1050, 50, 'T', 'geloest', 'a.schmidt', 0, 0, 'x')").run();
  db.prepare("INSERT INTO ticket_ratings (ticket_id, contact_central_id, score, comment, created_at) VALUES (50, 'k', 4, '', 0)").run();
  const m51 = MIGRATIONS.find((m) => m.version === 51);
  assert.ok(m51);
  m51.up(db); // zweiter Lauf: keine Ausnahme (Spalten schon da), Nachfüllung greift
  assert.equal(db.prepare("SELECT assignee FROM ticket_ratings WHERE ticket_id = 50").get().assignee, "a.schmidt");
});

// --- Bewertungs-Hilfen ------------------------------------------------------------------------------

test("Konstanten: Kommentar höchstens 500, schlecht = 1 oder 2, Wörter statt nur Zahlen", () => {
  assert.equal(CSAT.COMMENT_MAX, 500);
  assert.equal(CSAT.isBad(1), true);
  assert.equal(CSAT.isBad(2), true);
  assert.equal(CSAT.isBad(3), false);
  assert.equal(CSAT.isBad(5), false);
  for (const s of [1, 2, 3, 4, 5]) assert.ok(CSAT.SCORE_WORDS[s].length > 3, String(s));
  assert.equal(CSAT.REQUEST_CONTACT_WINDOW_MS, 7 * DAY);
});

// --- Anstoß-Bedingungen -----------------------------------------------------------------------------

const CONTACT = { id: "k-5", email: "petra@kunde.example", name: "Petra Kunde", portalAccess: "own" };

function ticketRow(db, id) { return db.prepare("SELECT * FROM tickets WHERE id = ?").get(id); }
function customerRow(db, id) { return db.prepare("SELECT * FROM customers WHERE id = ?").get(id); }

test("Anstoß: alle Bedingungen erfüllt -> Reservierung, Zeile in csat_requests", () => {
  const db = seed();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, status, source, created_at, updated_at, public_token, contact_central_id, portal_ref) VALUES (20, 1020, 10, 'Neu', 'geschlossen', 'portal', 0, 0, 't20', 'k-5', 'ref-20')").run();
  const r = CSAT.tryReserveRequest(db, { ticket: ticketRow(db, 20), customer: customerRow(db, 10), contact: CONTACT, now: NOW });
  assert.deepEqual({ ok: r.ok }, { ok: true });
  const row = db.prepare("SELECT * FROM csat_requests WHERE ticket_id = 20").get();
  assert.equal(row.contact_central_id, "k-5");
  assert.equal(row.sent_at, NOW);
});

test("Anstoß: Schalter am Kunden aus (Vorgabe) -> keine Anfrage", () => {
  const db = seed();
  const r = CSAT.tryReserveRequest(db, { ticket: ticketRow(db, 6), customer: customerRow(db, 20), contact: CONTACT, now: NOW });
  assert.deepEqual([r.ok, r.reason], [false, "abgeschaltet"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csat_requests").get().n, 0);
});

test("Anstoß: nur bei geschlossenem Ticket", () => {
  const db = seed();
  for (const status of ["neu", "offen", "wartet_kunde", "geloest"]) {
    db.prepare("UPDATE tickets SET status = ? WHERE id = 8").run(status);
    const r = CSAT.tryReserveRequest(db, { ticket: ticketRow(db, 8), customer: customerRow(db, 10), contact: CONTACT, now: NOW });
    assert.deepEqual([r.ok, r.reason], [false, "nicht-geschlossen"], status);
  }
});

test("Anstoß: ohne Portal-Kontakt, ohne Adresse oder mit abgeschalteten Mails keine Anfrage", () => {
  const db = seed();
  db.prepare("UPDATE tickets SET status = 'geschlossen' WHERE id = 8").run();
  const t = () => ticketRow(db, 8);
  assert.equal(CSAT.tryReserveRequest(db, { ticket: t(), customer: customerRow(db, 10), contact: null, now: NOW }).reason, "kein-kontakt");
  assert.equal(CSAT.tryReserveRequest(db, { ticket: t(), customer: customerRow(db, 10), contact: { id: "k-5", email: "" }, now: NOW }).reason, "kein-kontakt");
  assert.equal(CSAT.tryReserveRequest(db, { ticket: t(), customer: customerRow(db, 10), contact: { ...CONTACT, portalNotify: false }, now: NOW }).reason, "benachrichtigung-aus");
  assert.equal(CSAT.tryReserveRequest(db, { ticket: t(), customer: null, contact: CONTACT, now: NOW }).reason, "abgeschaltet");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csat_requests").get().n, 0);
});

test("Anstoß: bereits bewertet -> keine Anfrage", () => {
  const db = seed();
  const r = CSAT.tryReserveRequest(db, { ticket: ticketRow(db, 1), customer: customerRow(db, 10), contact: { ...CONTACT, id: "k-1" }, now: NOW });
  assert.deepEqual([r.ok, r.reason], [false, "schon-bewertet"]);
});

test("Anstoß: höchstens eine Anfrage je Ticket", () => {
  const db = seed();
  db.prepare("UPDATE tickets SET status = 'geschlossen' WHERE id = 8").run();
  const t = () => ticketRow(db, 8);
  assert.equal(CSAT.tryReserveRequest(db, { ticket: t(), customer: customerRow(db, 10), contact: CONTACT, now: NOW }).ok, true);
  // Selbst nach Ablauf der 7 Tage nicht erneut für dasselbe Ticket
  const again = CSAT.tryReserveRequest(db, { ticket: t(), customer: customerRow(db, 10), contact: CONTACT, now: NOW + 30 * DAY });
  assert.deepEqual([again.ok, again.reason], [false, "schon-angefragt"]);
});

test("Anstoß: höchstens eine Anfrage je Kontakt in 7 Tagen, danach wieder möglich", () => {
  const db = seed();
  db.prepare("UPDATE tickets SET status = 'geschlossen' WHERE id = 8").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, status, source, created_at, updated_at, public_token, contact_central_id, portal_ref) VALUES (21, 1021, 10, 'Zweites', 'geschlossen', 'portal', 0, 0, 't21', 'k-5', 'ref-21')").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, status, source, created_at, updated_at, public_token, contact_central_id, portal_ref) VALUES (22, 1022, 10, 'Drittes', 'geschlossen', 'portal', 0, 0, 't22', 'k-6', 'ref-22')").run();
  const go = (id, contact, now) => CSAT.tryReserveRequest(db, { ticket: ticketRow(db, id), customer: customerRow(db, 10), contact, now });
  assert.equal(go(8, CONTACT, NOW).ok, true);
  const blocked = go(21, CONTACT, NOW + 6 * DAY + 23 * 3600000);
  assert.deepEqual([blocked.ok, blocked.reason], [false, "kontakt-gesperrt"]);
  // ein anderer Kontakt ist nicht betroffen
  assert.equal(go(22, { ...CONTACT, id: "k-6", email: "anderer@kunde.example" }, NOW + DAY).ok, true);
  // nach 7 Tagen wieder möglich
  assert.equal(go(21, CONTACT, NOW + 7 * DAY + 1000).ok, true);
});

test("Freigeben: nach einem Versandfehler darf ein späterer Abschluss erneut anfragen", () => {
  const db = seed();
  db.prepare("UPDATE tickets SET status = 'geschlossen' WHERE id = 8").run();
  const go = (now) => CSAT.tryReserveRequest(db, { ticket: ticketRow(db, 8), customer: customerRow(db, 10), contact: CONTACT, now });
  assert.equal(go(NOW).ok, true);
  CSAT.releaseRequest(db, 8);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csat_requests").get().n, 0);
  assert.equal(go(NOW + 1000).ok, true);
});

// --- Auswertung -------------------------------------------------------------------------------------

test("summary: Durchschnitt, Verteilung, schlecht, je Techniker -- Fenster und Kunde wirken, Papierkorb fällt weg", () => {
  const db = seed();
  const names = new Map([["a.schmidt", "Anna Schmidt"], ["b.keller", "Ben Keller"]]);
  const s = CSAT.summary(db, { scope: SYSTEM, customerId: 10, startMs: NOW - 30 * DAY, endMs: NOW + DAY, names });
  assert.equal(s.ratings, 4); // Tickets 1,2,3,5 (Ticket 4 liegt 40 Tage zurück)
  assert.equal(s.average, 3.5); // (5+4+2+3)/4
  assert.deepEqual(s.distribution, { 1: 0, 2: 1, 3: 1, 4: 1, 5: 1 });
  assert.equal(s.bad, 1);
  const byUser = Object.fromEntries(s.technicians.map((t) => [t.username || "(keiner)", t]));
  assert.equal(byUser["a.schmidt"].count, 2);
  assert.equal(byUser["a.schmidt"].average, 4.5);
  assert.equal(byUser["a.schmidt"].name, "Anna Schmidt");
  assert.equal(byUser["b.keller"].count, 1);
  assert.equal(byUser["b.keller"].average, 2);
  assert.equal(byUser["(keiner)"].count, 1);
  assert.equal(byUser["(keiner)"].name, "Nicht zugewiesen");
  // Sortierung: meiste Bewertungen zuerst
  assert.equal(s.technicians[0].username, "a.schmidt");
});

test("summary: ohne Kunde über alle aktiven Kunden, nie Papierkorb; leerer Zeitraum -> null statt 0", () => {
  const db = seed();
  const all = CSAT.summary(db, { scope: SYSTEM, startMs: NOW - 30 * DAY, endMs: NOW + DAY });
  assert.equal(all.ratings, 5); // + Kunde 20 (Ticket 6), ohne Papierkorb (Ticket 7)
  assert.equal(all.average, Math.round(((5 + 4 + 2 + 3 + 5) / 5) * 100) / 100);
  const none = CSAT.summary(db, { scope: SYSTEM, customerId: 10, startMs: NOW + 10 * DAY, endMs: NOW + 20 * DAY });
  assert.equal(none.ratings, 0);
  assert.equal(none.average, null);
  assert.deepEqual(none.distribution, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  assert.equal(none.responseRate, null);
  assert.deepEqual(none.technicians, []);
  const trash = CSAT.summary(db, { scope: SYSTEM, customerId: 30, startMs: NOW - 30 * DAY, endMs: NOW + DAY });
  assert.equal(trash.ratings, 0);
});

test("summary: Antwortquote = beantwortete Abfragen / gesendete Abfragen im Zeitraum", () => {
  const db = seed();
  const req = db.prepare("INSERT INTO csat_requests (ticket_id, contact_central_id, sent_at) VALUES (?, ?, ?)");
  req.run(1, "k-1", NOW - 6 * DAY); // beantwortet (Bewertung von Ticket 1)
  req.run(3, "k-2", NOW - 3 * DAY); // beantwortet
  req.run(5, "k-3", NOW - 4 * DAY); // beantwortet
  req.run(8, "k-1", NOW - 2 * DAY); // unbeantwortet
  req.run(2, "k-1", NOW - 90 * DAY); // außerhalb des Fensters
  const s = CSAT.summary(db, { scope: SYSTEM, customerId: 10, startMs: NOW - 30 * DAY, endMs: NOW + DAY });
  assert.equal(s.requests, 4);
  assert.equal(s.answered, 3);
  assert.equal(s.responseRate, 0.75);
});

test("summaryForDays: ISO-Tage als UTC-Fenster [von 00:00, bis+1 Tag); falsche Angaben -> Fehlertext", () => {
  const db = seed();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const ok = CSAT.summaryForDays(db, { scope: SYSTEM, customerId: 10, from: day(NOW - 30 * DAY), to: day(NOW) });
  assert.equal(ok.error, undefined);
  assert.equal(ok.summary.ratings, 4);
  assert.equal(ok.summary.from, day(NOW - 30 * DAY));
  assert.equal(ok.summary.to, day(NOW));
  // genau der letzte Tag zählt noch mit
  db.prepare("UPDATE ticket_ratings SET created_at = ? WHERE ticket_id = 3").run(Date.parse(`${day(NOW)}T23:59:59Z`));
  assert.equal(CSAT.summaryForDays(db, { scope: SYSTEM, customerId: 10, from: day(NOW), to: day(NOW) }).summary.ratings, 1);
  assert.match(CSAT.summaryForDays(db, { scope: SYSTEM, from: "gestern", to: "heute" }).error, /JJJJ-MM-TT/);
  assert.match(CSAT.summaryForDays(db, { scope: SYSTEM, from: "2026-02-02", to: "2026-01-01" }).error, /vor dem Anfang/);
});

// --- Kachel in der Kundenakte -----------------------------------------------------------------------

test("summaryItem: Wert mit Wort und Zahl, meta.csat, Warnung nur bei niedrigem Schnitt mit genug Bewertungen", () => {
  const db = seed();
  db.prepare("UPDATE ticket_ratings SET score = 2 WHERE ticket_id = 4").run(); // 90-Tage-Fenster: 5+4+2+2+3
  const item = CSAT.summaryItem(db, customerRow(db, 10), { scope: SYSTEM, now: NOW, url: "https://tickets.example.test/#/reports?customer=cust-10" });
  assert.equal(item.kind, "count");
  assert.match(item.label, /Zufriedenheit/);
  assert.match(item.value, /3,2 von 5/); // deutsches Komma
  assert.match(item.value, /5 Bewertungen/);
  assert.equal(item.meta.csat, 3.2);
  assert.equal(item.meta.ratings, 5);
  assert.equal(item.meta.bad, 2);
  assert.equal(item.url, "https://tickets.example.test/#/reports?customer=cust-10");
  assert.equal(item.severity, undefined);
  assert.ok(String(item.value).length <= 80);
  // niedriger Schnitt bei mindestens drei Bewertungen: Warnung
  db.prepare("UPDATE ticket_ratings SET score = 1 WHERE ticket_id IN (1,2)").run();
  const low = CSAT.summaryItem(db, customerRow(db, 10), { scope: SYSTEM, now: NOW });
  assert.equal(low.severity, "warning");
  assert.match(low.value, /niedrig/);
});

test("summaryItem: ohne Bewertung nur mit eingeschalteter Abfrage; sonst nichts", () => {
  const db = seed();
  db.prepare("DELETE FROM ticket_ratings").run();
  const on = CSAT.summaryItem(db, customerRow(db, 10), { scope: SYSTEM, now: NOW });
  assert.match(on.value, /noch keine Bewertung/);
  assert.ok(!on.meta || on.meta.csat === undefined, "ohne Bewertung kein Durchschnitt");
  assert.equal(CSAT.summaryItem(db, customerRow(db, 20), { scope: SYSTEM, now: NOW }), null);
});

// --- Attention bei schlechter Bewertung -------------------------------------------------------------

test("Attention: schlechte Bewertung (<= 2) der letzten 14 Tage, Warnung, ohne Kommentar, Zuständiger als Eigentümer", () => {
  const db = seed();
  const items = CONSOLE.attentionItems(db, { scope: SYSTEM, now: NOW, baseUrl: "https://tickets.example.test", names: new Map([["b.keller", "Ben Keller"]]) });
  const csat = items.filter((i) => i.id.startsWith("tickets:csat:"));
  assert.equal(csat.length, 1, "nur Ticket 3: Ticket 4 ist zu alt, Ticket 7 liegt im Papierkorb");
  const it = csat[0];
  assert.equal(it.id, "tickets:csat:ticket:3");
  assert.equal(it.severity, "warning");
  assert.equal(it.module, "tickets");
  assert.equal(it.customer.id, "cust-10");
  assert.match(it.problem, /2 von 5/);
  assert.match(it.problem, /wenig zufrieden/);
  assert.equal(it.owner, "b.keller");
  assert.equal(it.ownerName, "Ben Keller");
  assert.match(it.object.url, /#\/tickets\/3/);
  assert.ok(!JSON.stringify(it).includes("Zu langsam"), "der Kommentar des Kunden gehört nicht in die Console");
  assert.ok(Date.parse(it.since) === NOW - 2 * DAY);
});

test("Attention: nach 14 Tagen verschwindet der Eintrag, Bewertung 3 erzeugt keinen", () => {
  const db = seed();
  const at = (now) => CONSOLE.attentionItems(db, { scope: SYSTEM, now, baseUrl: "https://tickets.example.test" }).filter((i) => i.id.startsWith("tickets:csat:"));
  assert.equal(at(NOW + 11 * DAY).length, 1); // 13 Tage nach der Bewertung
  assert.equal(at(NOW + 13 * DAY).length, 0); // 15 Tage danach
  db.prepare("UPDATE ticket_ratings SET score = 3 WHERE ticket_id = 3").run();
  assert.equal(at(NOW).length, 0);
});

// --- Rechte -----------------------------------------------------------------------------------------

test("Rechte: GET /api/csat/* verlangt dasselbe Recht wie die Berichte", () => {
  assert.deepEqual(PERMISSIONS.ruleFor("GET", "/api/csat/summary"), PERMISSIONS.ruleFor("GET", "/api/reports/overview"));
  assert.deepEqual(PERMISSIONS.ruleFor("GET", "/api/csat/summary"), ["abrechnung.sehen"]);
  // Kunden-Schalter: wie Kunde bearbeiten
  assert.ok(PERMISSIONS.ruleFor("PUT", "/api/customers/5").length > 0);
});

// --- DSGVO ------------------------------------------------------------------------------------------

test("DSGVO: die Anonymisierung eines Kontakts löst auch die Abfrage-Zeilen von der Person (Zeitpunkt bleibt)", () => {
  const db = seed();
  db.prepare("INSERT INTO csat_requests (ticket_id, contact_central_id, sent_at) VALUES (1, 'k-1', ?), (3, 'k-2', ?)").run(NOW - DAY, NOW - DAY);
  scrubContact(db, { contactId: "k-1", now: NOW });
  const rows = db.prepare("SELECT ticket_id, contact_central_id, sent_at FROM csat_requests ORDER BY ticket_id").all();
  assert.equal(rows[0].contact_central_id, null);
  assert.equal(rows[0].sent_at, NOW - DAY, "die Zahl der Abfragen bleibt für die Antwortquote");
  assert.equal(rows[1].contact_central_id, "k-2");
  // Die Bewertung selbst: Note bleibt, Freitext und Person gehen (bestehendes Verhalten)
  const rating = db.prepare("SELECT score, comment, contact_central_id FROM ticket_ratings WHERE ticket_id = 1").get();
  assert.equal(rating.score, 5);
  assert.equal(rating.comment, "");
  assert.equal(rating.contact_central_id, null);
});
