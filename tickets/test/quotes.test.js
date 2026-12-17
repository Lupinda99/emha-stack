// Angebote (Welle 4, Migration 42): Summen und Rundung auf den Cent, lückenloser Nummernkreis auch bei
// echter Parallelität (mehrere Prozesse), Versionen (Festschreiben, neue Version, alte bleibt lesbar),
// Versand mit Rückfrage und Mailkopie, Annahme im Portal (nur eigener Kunde, nur adressierter Kontakt),
// Übergang in Ticket und Material, Beschaffung, Rechte (auch Preise).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Kundenkreis: Direktaufrufe der Bausteine ausdrücklich ohne Einschränkung
const http = require("http");
const { execFile } = require("child_process");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-quotes-"));
process.env.INTERNAL_SECRET = "test";
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.TICKETS_SMTP_HOST = "smtp.example.test";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example.test";

// Nachgebautes settings: Rechte je Nutzer und Firmendaten.
const STANDARD = require("@emha/stack-core/stack-perms").STANDARD_KEYS;
const ROLES = {
  "s.leser": ["angebote.sehen", "preise.sehen", "tickets.alle-sehen"],
  "s.ohneangebote": ["tickets.alle-sehen", "preise.sehen"],
  "s.bearbeiter": ["angebote.sehen", "angebote.bearbeiten", "preise.sehen", "tickets.alle-sehen"],
  "s.ohnepreise": ["angebote.sehen", "angebote.bearbeiten", "tickets.alle-sehen"],
  "s.versender": ["angebote.sehen", "angebote.bearbeiten", "angebote.versenden", "preise.sehen", "tickets.alle-sehen"],
  // darf Angebote, sieht aber nur eigene Tickets
  "s.eigene": ["angebote.sehen", "angebote.bearbeiten", "preise.sehen"],
};
const COMPANY = { name: "Beispiel IT GmbH", street: "Werkstr. 1", zip: "89073", city: "Ulm", phone: "0731 1234", email: "info@beispiel-it.example", vatId: "DE123456789", senderName: "Anna Schmidt", signature: "Beispiel IT GmbH\nTel. 0731 1234" };
const settings = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  res.setHeader("content-type", "application/json");
  if (url.pathname === "/api/internal/company") return res.end(JSON.stringify(COMPANY));
  const user = url.searchParams.get("user");
  const permissions = ROLES[user];
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: STANDARD }));
});

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const mail = require("../lib/mail");
const Q = require("../lib/quotes");
const P = require("../lib/permissions");
const portalContext = require("@emha/stack-core/portal-context");

const who = (username, groups = "tool-tickets") => ({ "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups });
const ADMIN = who("a.schmidt", "admins");
function ctx({ customerCentralId = "cust-a", contactCentralId = "contact-a1", scope = "all", name = "Petra Kundin" } = {}) {
  return require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": portalContext.sign({ contactCentralId, customerCentralId, scope, portalEnabledAt: 1, name, email: null }, process.env.PORTAL_CONTEXT_SECRET) });
}

let server;
let base;
let db;
let custA;
let custB;
const sent = [];
const TODAY = Q.dayIso();

async function call(method, url, { body, headers = ADMIN, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  if (raw) return { status: res.status, buf, headers: res.headers };
  let data = {};
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = { text: buf.toString("utf8") }; }
  return { status: res.status, data, buf, headers: res.headers };
}

const ITEMS = [
  { name: "Switch 24 Port PoE", articleNo: "SW-24P", quantity: 2, unit: "Stk", unitPriceCents: 45900, taxRateBp: 1900 },
  { name: "Installation und Konfiguration", quantity: 3.5, unit: "h", unitPriceCents: 9500, discountBp: 1000, taxRateBp: 1900 },
  { name: "Wartungsvertrag Erstjahr (optional)", quantity: 1, unit: "Pausch.", unitPriceCents: 60000, taxRateBp: 1900, optional: true },
];

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  mail.setTransportFactory(() => ({ sendMail: async (m) => { sent.push(m); return { messageId: `<q${sent.length}@example.test>` }; } }));
  const ins = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)");
  custA = Number(ins.run("Musterbau GmbH", "cust-a", Date.now()).lastInsertRowid);
  custB = Number(ins.run("Beta Bau GmbH", "cust-b", Date.now()).lastInsertRowid);
  await call("GET", "/api/me");
});
after(() => {
  mail.setTransportFactory(null);
  server.close();
  settings.close();
});

// --- Summen und Rundung ---------------------------------------------------------------------------

test("Zeile: Menge × Preis kaufmännisch auf Cent, Rabatt auf den Zeilenbetrag", () => {
  assert.deepEqual(Q.lineAmounts({ quantity: 3, unitPriceCents: 1999, discountBp: 0 }), { qtyMilli: 3000, grossCents: 5997, discountCents: 0, netCents: 5997 });
  const d = Q.lineAmounts({ quantity: 3, unitPriceCents: 1999, discountBp: 1000 });
  assert.equal(d.discountCents, 600, "5,997 € Rabatt → 6,00 €");
  assert.equal(d.netCents, 5397);
  assert.equal(Q.lineAmounts({ quantity: 0.5, unitPriceCents: 999, discountBp: 0 }).grossCents, 500, "499,5 Cent → 500 (aufrunden bei .5)");
  assert.equal(Q.lineAmounts({ quantity: 0.333, unitPriceCents: 1000, discountBp: 0 }).grossCents, 333);
  assert.equal(Q.lineAmounts({ quantity: 1000000, unitPriceCents: 100000000, discountBp: 0 }).grossCents, 100000000000000, "keine Fließkomma-Fehler bei Extremwerten");
});

test("Summen: Steuer je Steuersatz aus der Netto-Summe, optionale Positionen nicht enthalten", () => {
  const items = [
    { key: "a", quantity: 3, unitPriceCents: 1999, discountBp: 1000, taxRateBp: 1900 },
    { key: "b", quantity: 1, unitPriceCents: 10000, discountBp: 0, taxRateBp: 700 },
    { key: "c", quantity: 1, unitPriceCents: 5000, discountBp: 0, taxRateBp: 1900, optional: true },
  ];
  const t = Q.computeTotals(items);
  assert.equal(t.netCents, 5397 + 10000);
  assert.deepEqual(t.taxLines, [{ rateBp: 700, netCents: 10000, taxCents: 700 }, { rateBp: 1900, netCents: 5397, taxCents: 1025 }], "19 % von 53,97 = 10,2543 → 10,25");
  assert.equal(t.taxCents, 1725);
  assert.equal(t.grossCents, 15397 + 1725);
  assert.equal(t.optionalNetCents, 5000);
  const chosen = Q.computeTotals(items, { selected: ["c"] });
  assert.equal(chosen.netCents, 5397 + 10000 + 5000);
  assert.equal(chosen.optionalNetCents, 0);
});

test("Prüfung der Positionen lehnt Unsinn ab", () => {
  const bad = (patch) => Q.validateItems([{ name: "X", quantity: 1, unit: "Stk", unitPriceCents: 100, ...patch }]).error;
  assert.match(bad({ name: "" }), /Bezeichnung/);
  assert.match(bad({ quantity: 0 }), /Menge/);
  assert.match(bad({ quantity: 1.2345 }), /Nachkommastellen/);
  assert.match(bad({ unit: "Kisten" }), /Einheit/);
  assert.match(bad({ unitPriceCents: -1 }), /Einzelpreis/);
  assert.match(bad({ unitPriceCents: 12.5 }), /Einzelpreis/);
  assert.match(bad({ discountBp: 10001 }), /Rabatt/);
  assert.match(bad({ taxRateBp: 5000 }), /Steuersatz/);
  assert.match(Q.validateItems([{ name: "A", key: "gleicher-key", quantity: 1, unitPriceCents: 1 }, { name: "B", key: "gleicher-key", quantity: 1, unitPriceCents: 1 }]).error, /doppelt/);
  assert.match(Q.validateItems(Array.from({ length: 201 }, () => ({ name: "A", quantity: 1, unitPriceCents: 1 }))).error, /Höchstens/);
  const ok = Q.validateItems([{ name: "Kabel", articleNo: "K-1", quantity: "2.5", unit: "m", unitPriceCents: 199 }]);
  assert.equal(ok.value[0].quantity, 2.5);
  assert.equal(ok.value[0].taxRateBp, 1900, "Vorgabe 19 %");
  assert.equal(ok.value[0].kind, "artikel");
  assert.match(ok.value[0].key, /^[A-Za-z0-9-]{6,40}$/);
});

// --- Nummernkreis ---------------------------------------------------------------------------------

// Versandfertiges Angebot anlegen und (ohne Mail) festschreiben: erst dabei entsteht die Nummer.
function sendable(subject, { now } = {}) {
  const at = now || Date.now();
  const items = Q.validateItems([{ name: "Position", quantity: 1, unitPriceCents: 1000 }]).value;
  const id = Q.createQuote(db, { customerId: custA, header: { subject, validUntil: Q.addDays(Q.dayIso(at), 10) }, items, actor: "t", now: at });
  return id;
}

test("Nummernkreis: Entwurf ohne Nummer, Nummer erst beim ersten Versand, lückenlos, je Jahr", () => {
  const draft = sendable("Nur Entwurf");
  const d = Q.getQuote(db, draft);
  assert.equal(Q.hasNumber(d), false, "ein Entwurf hat noch keine Nummer");
  assert.equal(Q.quoteOut(db, d).number, null);
  assert.equal(Q.quoteOut(db, d).label, "Entwurf");
  assert.ok(Q.listQuotes(db, { scope: SYSTEM }).quotes.filter((x) => x.id === draft).every((x) => x.number === null && x.label === "Entwurf"));
  const nums = [];
  for (let i = 0; i < 10; i += 1) {
    const id = sendable(`Nr ${i}`);
    // Dazwischen verworfene Entwürfe (Kunde endgültig gelöscht) reißen keine Lücke mehr.
    sendable(`verworfen ${i}`);
    const r = Q.lockAndMarkSent(db, id, { actor: "t", to: "x@example.test" });
    assert.equal(r.ok, true, JSON.stringify(r));
    nums.push(r.number);
    assert.equal(Q.getQuote(db, id).number, r.number);
  }
  const year = TODAY.slice(0, 4);
  const first = Number(nums[0].split("-")[2]);
  assert.deepEqual(nums, Array.from({ length: 10 }, (_, i) => `AN-${year}-${String(first + i).padStart(4, "0")}`));
  // Nicht versandfertig → nichts festgeschrieben, keine Nummer verbraucht.
  const bad = Q.createQuote(db, { customerId: custA, header: { subject: "" }, actor: "t" });
  assert.equal(Q.lockAndMarkSent(db, bad, {}).status, 400);
  assert.equal(Q.hasNumber(Q.getQuote(db, bad)), false);
  const after = Q.lockAndMarkSent(db, sendable("danach"), { actor: "t" }).number;
  assert.equal(after, `AN-${year}-${String(first + 10).padStart(4, "0")}`, "der gescheiterte Versand hat keine Nummer verbraucht");
  // Neue Version nach dem Versand behält die Nummer.
  const sentId = db.prepare("SELECT id FROM quotes WHERE number = ?").get(after).id;
  Q.newVersion(db, sentId, { actor: "t" });
  assert.equal(Q.lockAndMarkSent(db, sentId, { actor: "t" }).number, after, "Version 2 behält die Nummer");
  const jan = Date.UTC(2031, 0, 5, 12);
  const next = Q.lockAndMarkSent(db, sendable("2031", { now: jan }), { actor: "t", now: jan }).number;
  assert.equal(next, "AN-2031-0001", "neues Jahr beginnt bei 0001");
  assert.throws(() => db.prepare("UPDATE quotes SET number = 'AN-1999-0001' WHERE number = ?").run(nums[0]), /unveränderlich/);
  assert.throws(() => db.prepare("UPDATE quotes SET number = 'ENTWURF-x' WHERE number = ?").run(nums[0]), /unveränderlich/, "vergebene Nummer nicht zurück auf Entwurf");
  const placeholder = Q.getQuote(db, draft).number;
  assert.throws(() => db.prepare("UPDATE quotes SET number = 'ENTWURF-anders' WHERE id = ?").run(draft), /unveränderlich/, "Platzhalter nur gegen eine echte Nummer tauschbar");
  assert.equal(Q.getQuote(db, draft).number, placeholder);
  // Suche nach „ENTWURF" findet keine Platzhalter.
  assert.equal(Q.listQuotes(db, { q: "ENTWURF-", scope: SYSTEM }).quotes.length, 0);
});

test("Nummernkreis: vier Prozesse versenden gleichzeitig und ergeben eine lückenlose Reihe ohne Doppelte", async () => {
  const before = db.prepare("SELECT last FROM quote_counters WHERE year = ?").get(Number(TODAY.slice(0, 4))).last;
  const file = path.join(process.env.TICKETS_DATA_DIR, "tickets.sqlite");
  const worker = path.join(__dirname, "quotes-worker.js");
  const runs = await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    execFile(process.execPath, [worker, file, String(custA), "15"], { timeout: 60000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(JSON.parse(stdout))));
  })));
  const all = runs.flat();
  assert.equal(all.length, 60);
  assert.equal(new Set(all).size, 60, "keine doppelte Nummer");
  const seq = all.map((n) => Number(n.split("-")[2])).sort((a, b) => a - b);
  assert.deepEqual(seq, Array.from({ length: 60 }, (_, i) => before + 1 + i), "lückenlos fortlaufend");
});

// --- Versionen -----------------------------------------------------------------------------------

test("Versionen: Versand schreibt fest, Änderung danach ist eine neue Version, die alte bleibt lesbar", () => {
  const items = Q.validateItems(ITEMS).value;
  const id = Q.createQuote(db, { customerId: custA, header: { subject: "Netzwerk", contactName: "Petra Kundin", contactEmail: "petra@example.test", validUntil: Q.addDays(TODAY, 20) }, items, actor: "a.schmidt" });
  assert.equal(Q.updateDraft(db, id, { header: { subject: "Netzwerk neu" }, actor: "a.schmidt" }).ok, true);
  const locked = Q.lockAndMarkSent(db, id, { actor: "a.schmidt", to: "petra@example.test", company: COMPANY });
  assert.equal(locked.ok, true);
  assert.match(locked.sha256, /^[0-9a-f]{64}$/);
  const v1 = db.prepare("SELECT id FROM quote_versions WHERE quote_id = ? AND version = 1").get(id);
  assert.throws(() => db.prepare("UPDATE quote_versions SET subject = 'geändert' WHERE id = ?").run(v1.id), /unveränderlich/);
  assert.throws(() => db.prepare("DELETE FROM quote_versions WHERE id = ?").run(v1.id), /unveränderlich/);
  assert.equal(Q.updateDraft(db, id, { header: { subject: "Nochmal" } }).status, 409, "versendete Version nicht mehr änderbar");
  assert.equal(Q.lockAndMarkSent(db, id, {}).status, 409, "nicht zweimal versenden");

  const nv = Q.newVersion(db, id, { actor: "a.schmidt" });
  assert.equal(nv.version, 2);
  assert.equal(Q.getQuote(db, id).status, "entwurf");
  assert.equal(Q.newVersion(db, id, {}).status, 409, "es gibt schon einen Entwurf");
  const edited = Q.validateItems([{ ...Q.parseItems(Q.getVersion(db, id, 2).items_json)[0], quantity: 5 }]).value;
  Q.updateDraft(db, id, { header: { subject: "Version zwei" }, items: edited, actor: "a.schmidt" });
  const view = (n) => Q.quoteOut(db, Q.getQuote(db, id), { version: n });
  assert.equal(view(1).version.subject, "Netzwerk neu", "Version 1 unverändert lesbar");
  assert.equal(view(1).version.items.length, 3);
  assert.equal(view(2).version.subject, "Version zwei");
  assert.equal(view(2).version.items.length, 1);
  assert.deepEqual(view(2).versions.map((v) => [v.version, v.locked]), [[2, false], [1, true]]);

  // Überarbeitung verwerfen → Stand davor zurück
  const d = Q.discardRevision(db, id, { actor: "a.schmidt" });
  assert.equal(d.status, "versendet");
  assert.equal(Q.getQuote(db, id).current_version, 1);
  assert.equal(Q.getVersion(db, id, 2), null);
  assert.equal(Q.discardRevision(db, id, {}).status, 409);
});

test("Versandprüfung: ohne Betreff, ohne feste Position, mit vergangenem Datum nicht versandfertig", () => {
  const id = Q.createQuote(db, { customerId: custA, header: { subject: "", validUntil: Q.addDays(TODAY, -1) }, items: Q.validateItems([{ name: "Nur optional", quantity: 1, unitPriceCents: 100, optional: true }]).value, actor: "t" });
  const r = Q.lockAndMarkSent(db, id, {});
  assert.equal(r.status, 400);
  assert.equal(r.problems.length, 3);
  assert.equal(Q.getQuote(db, id).status, "entwurf", "nichts festgeschrieben");
});

// --- Ablauf über die Oberfläche (HTTP): anlegen, versenden mit Rückfrage, Mailkopie ------------------

let qid;
let qnumber;
let qref;

test("Anlegen aus einem Ticket übernimmt Kunde, Betreff und Melder; PUT speichert Positionen; GET rechnet", async () => {
  const ticket = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Neues Netzwerk für die Halle", reporterName: "Petra Kundin", reporterEmail: "petra@example.test" } })).data.id;
  const r = await call("POST", "/api/quotes", { body: { ticketId: ticket } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  qid = r.data.id;
  assert.equal(r.data.number, null, "Nummer erst beim Versand");
  assert.equal(r.data.label, "Entwurf");
  let g = (await call("GET", `/api/quotes/${qid}`)).data;
  assert.equal(g.status, "entwurf");
  assert.equal(g.customerName, "Musterbau GmbH");
  assert.equal(g.version.subject, "Neues Netzwerk für die Halle");
  assert.equal(g.version.contactEmail, "petra@example.test");
  assert.equal(g.ticketId, ticket);
  assert.match(g.version.introText, /vielen Dank/, "Einleitung vorbelegt");
  assert.ok(g.problems.length > 0, "ohne Positionen nicht versandfertig");

  const put = await call("PUT", `/api/quotes/${qid}`, { body: { items: ITEMS, contactCentralId: "contact-a1", contactName: "Petra Kundin", validUntil: Q.addDays(TODAY, 30) } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  g = (await call("GET", `/api/quotes/${qid}`)).data;
  // 2 × 459,00 = 918,00 · 3,5 h × 95,00 = 332,50 − 10 % (33,25) = 299,25 → netto 1.217,25; optional 600,00 nicht enthalten
  assert.equal(g.version.totals.netCents, 121725);
  assert.equal(g.version.totals.taxCents, 23128, "19 % von 1.217,25 = 231,2775 → 231,28"); // Rundung: .2775 → .28
  assert.equal(g.version.totals.grossCents, 144853);
  assert.equal(g.version.totals.optionalNetCents, 60000);
  assert.deepEqual(g.problems, []);
  qref = db.prepare("SELECT portal_ref FROM quotes WHERE id = ?").get(qid).portal_ref;
  assert.equal((await call("PUT", `/api/quotes/${qid}`, { body: { items: [{ name: "", quantity: 1, unitPriceCents: 1 }] } })).status, 400);
  assert.equal((await call("PUT", `/api/quotes/${qid}`, { body: { validUntil: "31.12.2026" } })).status, 400);
  assert.equal((await call("PUT", `/api/quotes/${qid}`, { body: { contactEmail: "kein-mail" } })).status, 400);
});

test("Rückfrage vor Versand: ohne confirm passiert nichts; Vorschau nennt Empfänger, Text und Anhang", async () => {
  const prev = (await call("GET", `/api/quotes/${qid}/mail-preview`)).data;
  assert.equal(prev.to, "petra@example.test");
  assert.equal(prev.numberPending, true);
  assert.equal(prev.pdfName, "[Angebotsnummer]-v1.pdf");
  assert.match(prev.subject, /^Angebot \[Angebotsnummer\]: /);
  assert.match(prev.text, /Angebot \[Angebotsnummer\] „/);
  assert.match(prev.text, /^Guten Tag Petra Kundin,/);
  assert.match(prev.text, /1\.448,53 € brutto/);
  assert.match(prev.text, /Mit freundlichen Grüßen\nAnna Schmidt$/);
  assert.equal(prev.signature, COMPANY.signature);
  const no = await call("POST", `/api/quotes/${qid}/send`, { body: { text: prev.text } });
  assert.equal(no.status, 400);
  assert.equal(sent.length, 0);
  assert.equal(db.prepare("SELECT status FROM quotes WHERE id = ?").get(qid).status, "entwurf");
});

test("Versand: PDF als Anhang, Text mit Signatur, Kopie im Verlauf, Version festgeschrieben, Ticket-Verlauf", async () => {
  const prev = (await call("GET", `/api/quotes/${qid}/mail-preview`)).data;
  const r = await call("POST", `/api/quotes/${qid}/send`, { body: { confirm: true, to: prev.to, subject: prev.subject, text: prev.text } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  qnumber = r.data.number;
  assert.match(qnumber, /^AN-\d{4}-\d{4}$/, "Nummer beim ersten Versand vergeben");
  assert.equal(sent.length, 1);
  const m = sent[0];
  assert.equal(m.subject, prev.subject.replace("[Angebotsnummer]", qnumber), "Platzhalter im Betreff ersetzt");
  assert.ok(m.text.includes(`Angebot ${qnumber} „`) && !m.text.includes("[Angebotsnummer]"), "Platzhalter im Text ersetzt");
  assert.equal(m.to, "petra@example.test");
  assert.equal(m.attachments[0].filename, `${qnumber}-v1.pdf`);
  assert.equal(m.attachments[0].content.subarray(0, 4).toString(), "%PDF");
  assert.match(m.text, /Tel\. 0731 1234$/, "Signatur aus settings");
  assert.equal(m.replyTo, "info@beispiel-it.example");
  const g = (await call("GET", `/api/quotes/${qid}`)).data;
  assert.equal(g.status, "versendet");
  assert.equal(g.version.locked, true);
  assert.equal(g.sentTo, "petra@example.test");
  const ev = g.events.find((e) => e.kind === "versendet");
  assert.equal(ev.payload.text, prev.text.split("[Angebotsnummer]").join(qnumber), "Kopie des tatsächlich versendeten Mailtexts im Verlauf");
  assert.equal(ev.payload.pdf.name, `${qnumber}-v1.pdf`);
  assert.match(ev.payload.pdf.sha256, /^[0-9a-f]{64}$/);
  const tev = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'quote_sent'").get(g.ticketId);
  assert.match(JSON.parse(tev.payload).text, /versendet/);
  assert.equal((await call("PUT", `/api/quotes/${qid}`, { body: { subject: "Nachträglich" } })).status, 409);
  // erneut senden = dieselbe Version, kein zweites Festschreiben
  const again = await call("POST", `/api/quotes/${qid}/send`, { body: { confirm: true, to: "petra@example.test", subject: "Erinnerung", text: "Zur Erinnerung unser Angebot." } });
  assert.equal(again.status, 200);
  assert.equal(sent.length, 2);
  assert.ok((await call("GET", `/api/quotes/${qid}`)).data.events.some((e) => e.kind === "erneut_versendet"));
});

test("Fehlgeschlagene Mail: Version bleibt festgeschrieben, Fehler im Verlauf, Wiederholung möglich", async () => {
  const id = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Mailfehler", contactEmail: "x@example.test", items: [{ name: "A", quantity: 1, unitPriceCents: 1000 }] } })).data.id;
  mail.setTransportFactory(() => ({ sendMail: async () => { throw new Error("SMTP down"); } }));
  const r = await call("POST", `/api/quotes/${id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } });
  assert.equal(r.status, 502);
  assert.match(r.data.error, /Erneut senden/);
  assert.equal(r.data.mailFailed, true, "Oberfläche erkennt: festgeschrieben, aber Mail fehlgeschlagen");
  assert.equal(r.data.quote.status, "versendet");
  assert.match(r.data.quote.number, /^AN-\d{4}-\d{4}$/, "Nummer ist vergeben und bleibt es (kein Loch im Nummernkreis)");
  const failed = (await call("GET", `/api/quotes/${id}`)).data;
  assert.equal(failed.mailFailed, true, "Ansicht zeigt „Erneut senden“ als Hauptaktion");
  assert.equal((await call("POST", `/api/quotes/${id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } })).data.mailFailed, true, "auch der zweite Fehlversuch bleibt sauber");
  assert.equal(db.prepare("SELECT number FROM quotes WHERE id = ?").get(id).number, r.data.quote.number, "Nummer bleibt beim Wiederholen gleich");
  assert.equal(db.prepare("SELECT status FROM quotes WHERE id = ?").get(id).status, "versendet");
  assert.ok((await call("GET", `/api/quotes/${id}`)).data.events.some((e) => e.kind === "mail_fehler"));
  mail.setTransportFactory(() => ({ sendMail: async (m) => { sent.push(m); return { messageId: "<ok@example.test>" }; } }));
  assert.equal((await call("POST", `/api/quotes/${id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } })).status, 200);
  assert.equal((await call("GET", `/api/quotes/${id}`)).data.mailFailed, false, "nach dem geglückten Versand kein Fehlerzustand mehr");
});

test("PDF: Firmen-Layout, Version wählbar, Entwurf als Vorschau", async () => {
  const pdf = await call("GET", `/api/quotes/${qid}/pdf`, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");
  assert.match(pdf.headers.get("content-disposition"), new RegExp(qnumber));
  assert.equal((await call("GET", `/api/quotes/${qid}/pdf?version=9`)).status, 404);
  const draft = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Entwurf", items: ITEMS } })).data.id;
  assert.equal((await call("GET", `/api/quotes/${draft}/pdf`, { raw: true })).buf.subarray(0, 4).toString(), "%PDF");
});

// --- Kundenportal -----------------------------------------------------------------------------------

test("Portal: Liste und Detail nur für den eigenen Kunden; Entwürfe unsichtbar; fremder Kunde 404", async () => {
  const list = (await call("GET", "/api/internal/portal/quotes", { headers: ctx() })).data.quotes;
  assert.ok(list.some((x) => x.ref === qref));
  assert.ok(list.every((x) => x.status !== "entwurf"));
  const own = await call("GET", `/api/internal/portal/quotes/${qref}`, { headers: ctx() });
  assert.equal(own.status, 200);
  assert.equal(own.data.number, qnumber);
  assert.equal(own.data.canDecide, true);
  assert.equal(own.data.totals.grossCents, 144853);
  assert.equal(own.data.items.length, 3);
  assert.ok(!("createdBy" in own.data) && !("events" in own.data), "keine internen Felder");
  const other = ctx({ customerCentralId: "cust-b", contactCentralId: "contact-b1" });
  assert.equal((await call("GET", `/api/internal/portal/quotes/${qref}`, { headers: other })).status, 404);
  assert.equal((await call("GET", `/api/internal/portal/quotes/${qref}/pdf`, { headers: other, raw: true })).status, 404);
  assert.deepEqual((await call("GET", "/api/internal/portal/quotes", { headers: other })).data.quotes, []);
  assert.equal((await call("POST", `/api/internal/portal/quotes/${qref}/decision`, { headers: other, body: { action: "annehmen", confirm: true, name: "Bernd B" } })).status, 404);
  assert.equal(db.prepare("SELECT status FROM quotes WHERE id = ?").get(qid).status, "versendet", "Fremdversuch ändert nichts");
  assert.equal((await call("GET", `/api/internal/portal/quotes/${qref}`, { headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  const pdf = await call("GET", `/api/internal/portal/quotes/${qref}/pdf`, { headers: ctx(), raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");
});

test("Portal: Kontakt mit Zugang „eigene“ sieht nur an ihn adressierte Angebote", async () => {
  const mine = ctx({ contactCentralId: "contact-a1", scope: "own" });
  const colleague = ctx({ contactCentralId: "contact-a2", scope: "own", name: "Kolja" });
  assert.ok((await call("GET", "/api/internal/portal/quotes", { headers: mine })).data.quotes.some((x) => x.ref === qref));
  assert.ok(!(await call("GET", "/api/internal/portal/quotes", { headers: colleague })).data.quotes.some((x) => x.ref === qref));
  assert.equal((await call("GET", `/api/internal/portal/quotes/${qref}`, { headers: colleague })).status, 404);
  assert.equal((await call("POST", `/api/internal/portal/quotes/${qref}/decision`, { headers: colleague, body: { action: "annehmen", confirm: true, name: "Kolja Kunde" } })).status, 404);
});

test("Portal: Annahme braucht Bestätigung und Namen; danach Zeitstempel, IP, Ticket und Material", async () => {
  const url = `/api/internal/portal/quotes/${qref}/decision`;
  assert.equal((await call("POST", url, { headers: ctx(), body: { action: "annehmen", name: "Petra Kundin" } })).status, 400, "ohne Bestätigung");
  assert.equal((await call("POST", url, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "P" } })).status, 400, "Name zu kurz");
  assert.equal((await call("POST", url, { headers: ctx(), body: { action: "vielleicht", confirm: true, name: "Petra Kundin" } })).status, 400);
  assert.equal((await call("POST", url, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin", optional: ["gibt-es-nicht"] } })).status, 400);
  const optionalKey = (await call("GET", `/api/internal/portal/quotes/${qref}`, { headers: ctx() })).data.items.find((i) => i.optional).key;
  const before = Date.now();
  const r = await call("POST", url, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin", optional: [optionalKey], ip: "203.0.113.7" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "angenommen");
  assert.equal(r.data.orderCreated, true);
  const row = db.prepare("SELECT * FROM quotes WHERE id = ?").get(qid);
  assert.equal(row.status, "angenommen");
  assert.equal(row.decided_by, "Petra Kundin");
  assert.equal(row.decided_channel, "portal");
  assert.equal(row.decided_ip, "203.0.113.7");
  assert.ok(row.decided_at >= before && row.decided_at <= Date.now());
  assert.equal(row.decided_contact, "contact-a1");
  assert.deepEqual(JSON.parse(row.accepted_optional_json), [optionalKey]);
  // Ticket-Verknüpfung: das Ursprungsticket bekommt das Material (kein zweites Ticket)
  assert.equal(row.order_ticket_id, row.ticket_id);
  const mats = db.prepare("SELECT * FROM ticket_materials WHERE ticket_id = ? ORDER BY id").all(row.ticket_id);
  assert.equal(mats.length, 3, "zwei feste Positionen und die gewählte optionale");
  assert.ok(mats.every((x) => x.billing_run_id === null), "noch nicht abgerechnet");
  assert.equal(mats[0].name, "Switch 24 Port PoE");
  assert.equal(mats[0].article_no, "SW-24P");
  assert.equal(mats[0].quantity, 2);
  assert.equal(mats[0].unit_price_cents, 45900);
  // Rabatt: eine Pauschale zum Netto-Zeilenbetrag, damit die Abrechnung auf den Cent stimmt
  assert.equal(mats[1].unit, "Pausch.");
  assert.equal(mats[1].unit_price_cents, 29925);
  assert.match(mats[1].name, /Installation und Konfiguration \(3,5 h à 95,00 €, 10 % Rabatt\)/);
  assert.equal(mats[2].unit_price_cents, 60000);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM quote_lines WHERE quote_id = ?").get(qid).n, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title LIKE ?").get(`Auftrag ${qnumber}%`).n, 0, "kein zusätzliches Ticket");
  // zweite Annahme, Ablehnung nach Annahme: 409, nichts doppelt
  assert.equal((await call("POST", url, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin" } })).status, 409);
  assert.equal((await call("POST", url, { headers: ctx(), body: { action: "ablehnen", confirm: true, name: "Petra Kundin" } })).status, 409);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?").get(row.ticket_id).n, 3);
  // Verlauf und Ticket-Ereignis
  const g = (await call("GET", `/api/quotes/${qid}`)).data;
  const ev = g.events.find((e) => e.kind === "angenommen");
  assert.equal(ev.payload.channel, "portal");
  assert.equal(ev.payload.ip, "203.0.113.7");
  assert.ok(db.prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'quote_accepted'").get(row.ticket_id));
  assert.equal(g.decided.optionalKeys.length, 1);
  assert.equal(g.version.totals.grossCents, 144853 + 71400, "angenommene Summe inkl. gewählter optionaler Position");
});

test("Beschaffung je Position: offen → bestellt → geliefert, mit Verlauf; ungültiger Status 400", async () => {
  const g = (await call("GET", `/api/quotes/${qid}`)).data;
  assert.equal(g.lines.length, 3);
  assert.ok(g.lines.every((l) => l.procurement === "offen"));
  const key = g.lines[0].itemKey;
  assert.equal((await call("PUT", `/api/quotes/${qid}/procurement`, { body: { itemKey: key, status: "bestellt" } })).status, 200);
  assert.equal((await call("PUT", `/api/quotes/${qid}/procurement`, { body: { itemKey: key, status: "verschollen" } })).status, 400);
  assert.equal((await call("PUT", `/api/quotes/${qid}/procurement`, { body: { itemKey: "nicht-da", status: "geliefert" } })).status, 404);
  assert.equal((await call("PUT", `/api/quotes/${qid}/procurement`, { body: { itemKey: key, status: "geliefert" } })).status, 200);
  const after = (await call("GET", `/api/quotes/${qid}`)).data;
  assert.equal(after.lines[0].procurement, "geliefert");
  assert.equal(after.events.filter((e) => e.kind === "beschaffung").length, 2);
  const open = db.prepare("SELECT id FROM quotes WHERE status = 'entwurf' LIMIT 1").get();
  assert.equal((await call("PUT", `/api/quotes/${open.id}/procurement`, { body: { itemKey: key, status: "bestellt" } })).status, 409, "nur bei angenommenen Angeboten");
});

test("Portal-Ablehnung mit Grund; Angebot ohne Ursprungsticket: Annahme legt ein Auftragsticket an", async () => {
  const a = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Backup-Lösung", contactCentralId: "contact-a1", contactName: "Petra Kundin", contactEmail: "petra@example.test", items: [{ name: "Backup-Appliance", quantity: 1, unit: "Stk", unitPriceCents: 129900 }] } })).data;
  assert.equal((await call("POST", `/api/quotes/${a.id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } })).status, 200);
  const ref = db.prepare("SELECT portal_ref FROM quotes WHERE id = ?").get(a.id).portal_ref;
  const r = await call("POST", `/api/internal/portal/quotes/${ref}/decision`, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin" } });
  assert.equal(r.status, 200);
  const row = db.prepare("SELECT * FROM quotes WHERE id = ?").get(a.id);
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(row.order_ticket_id);
  assert.equal(ticket.title, `Auftrag ${row.number}: Backup-Lösung`);
  assert.equal(ticket.customer_id, custA);
  assert.equal(ticket.contact_central_id, "contact-a1");
  assert.match(ticket.description, /Backup-Appliance/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?").get(ticket.id).n, 1);
  // „Auftrag anlegen“ wiederholt nichts doppelt
  const again = await call("POST", `/api/quotes/${a.id}/order`);
  assert.equal(again.data.already, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?").get(ticket.id).n, 1);

  const b = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Drucker", items: [{ name: "Drucker", quantity: 1, unitPriceCents: 39900 }] } })).data;
  await call("POST", `/api/quotes/${b.id}/send`, { body: { confirm: true, to: "petra@example.test", subject: "Angebot", text: "Text" } });
  const refB = db.prepare("SELECT portal_ref FROM quotes WHERE id = ?").get(b.id).portal_ref;
  const no = await call("POST", `/api/internal/portal/quotes/${refB}/decision`, { headers: ctx(), body: { action: "ablehnen", confirm: true, name: "Petra Kundin", reason: "Zu teuer" } });
  assert.equal(no.status, 200);
  const rowB = db.prepare("SELECT * FROM quotes WHERE id = ?").get(b.id);
  assert.equal(rowB.status, "abgelehnt");
  assert.equal(rowB.decided_note, "Zu teuer");
  assert.equal(rowB.order_ticket_id, null, "keine Ticketanlage bei Ablehnung");
  // Neue Version nach Ablehnung ist möglich, angenommene sind endgültig
  assert.equal((await call("POST", `/api/quotes/${b.id}/new-version`)).status, 201);
  assert.equal((await call("POST", `/api/quotes/${a.id}/new-version`)).status, 409);
  assert.equal((await call("POST", `/api/quotes/${a.id}/cancel`, { body: { reason: "x" } })).status, 409);
});

test("Ablauf: nach Gültig-bis nicht mehr per Portal annehmbar, intern noch nachtragbar", () => {
  const items = Q.validateItems([{ name: "X", quantity: 1, unitPriceCents: 5000 }]).value;
  const id = Q.createQuote(db, { customerId: custA, header: { subject: "Befristet", contactCentralId: "contact-a1", validUntil: Q.addDays(TODAY, 5) }, items, actor: "t" });
  Q.lockAndMarkSent(db, id, { actor: "t", to: "petra@example.test" });
  const later = Date.now() + 40 * 86400000;
  assert.equal(Q.quoteOut(db, Q.getQuote(db, id), { now: later }).status, "abgelaufen", "Status wird auch ohne Lauf von expireDue richtig gezeigt");
  const portal = Q.decide(db, id, { action: "annehmen", channel: "portal", name: "Petra Kundin", now: later });
  assert.equal(portal.status, 409);
  assert.match(portal.error, /abgelaufen/);
  assert.equal(Q.getQuote(db, id).status, "versendet", "abgelehnter Versuch ändert nichts");
  const intern = Q.decide(db, id, { action: "annehmen", channel: "intern", name: "Anna Schmidt", note: "telefonisch", actor: "a.schmidt", now: later });
  assert.equal(intern.status, "angenommen");
  assert.equal(Q.getQuote(db, id).decided_channel, "intern");
});

test("Intern als angenommen markieren legt den Auftrag an; storniertes Angebot ist im Portal als zurückgezogen sichtbar", async () => {
  const q1 = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Telefonzusage", contactEmail: "petra@example.test", contactCentralId: "contact-a1", items: [{ name: "Headset", quantity: 4, unit: "Stk", unitPriceCents: 8900 }] } })).data;
  assert.equal((await call("POST", `/api/quotes/${q1.id}/decision`, { body: { action: "annehmen" } })).status, 409, "Entwurf ist nicht beantwortbar");
  await call("POST", `/api/quotes/${q1.id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } });
  const r = await call("POST", `/api/quotes/${q1.id}/decision`, { body: { action: "annehmen", name: "Petra Kundin", note: "telefonisch zugesagt" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.orderTicketId);
  assert.equal(db.prepare("SELECT quantity FROM ticket_materials WHERE ticket_id = ?").get(r.data.orderTicketId).quantity, 4);
  const q2 = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Zurückgezogen", contactCentralId: "contact-a1", contactEmail: "petra@example.test", items: [{ name: "X", quantity: 1, unitPriceCents: 100 }] } })).data;
  await call("POST", `/api/quotes/${q2.id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } });
  assert.equal((await call("POST", `/api/quotes/${q2.id}/cancel`, { body: { reason: "Irrtum" } })).status, 200);
  const list = (await call("GET", "/api/internal/portal/quotes", { headers: ctx() })).data.quotes;
  const q2number = Q.getQuote(db, q2.id).number;
  assert.equal(list.find((x) => x.number === q2number).status, "storniert");
  assert.equal(list.find((x) => x.number === q2number).canDecide, false);
  const ref2 = db.prepare("SELECT portal_ref FROM quotes WHERE id = ?").get(q2.id).portal_ref;
  assert.equal((await call("POST", `/api/internal/portal/quotes/${ref2}/decision`, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin" } })).status, 409);
});

test("Neue Version nach Versand: im Portal nicht sichtbar, bis die neue Version verschickt ist", async () => {
  const q = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Überarbeitung", contactCentralId: "contact-a1", contactEmail: "petra@example.test", items: [{ name: "A", quantity: 1, unitPriceCents: 1000 }] } })).data;
  await call("POST", `/api/quotes/${q.id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } });
  const ref = db.prepare("SELECT portal_ref FROM quotes WHERE id = ?").get(q.id).portal_ref;
  assert.equal((await call("GET", `/api/internal/portal/quotes/${ref}`, { headers: ctx() })).status, 200);
  await call("POST", `/api/quotes/${q.id}/new-version`);
  assert.equal((await call("GET", `/api/internal/portal/quotes/${ref}`, { headers: ctx() })).status, 404, "in Überarbeitung");
  await call("PUT", `/api/quotes/${q.id}`, { body: { items: [{ name: "A", quantity: 2, unitPriceCents: 1000 }] } });
  assert.equal((await call("POST", `/api/quotes/${q.id}/send`, { body: { confirm: true, subject: "Angebot Version 2", text: "Text" } })).status, 200);
  const d = (await call("GET", `/api/internal/portal/quotes/${ref}`, { headers: ctx() })).data;
  assert.equal(d.version, 2);
  assert.equal(d.totals.netCents, 2000);
  const wrongVersion = await call("POST", `/api/internal/portal/quotes/${ref}/decision`, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin", version: 1 } });
  assert.equal(wrongVersion.status, 409, "Annahme einer veralteten Version wird abgelehnt");
  assert.equal(Q.getVersion(db, q.id, 1).locked_at != null, true, "Version 1 bleibt lesbar");
});

test("Gleichzeitige Annahme (zweimal parallel): genau eine gewinnt, Material nur einmal", async () => {
  const q = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "Doppelklick", contactCentralId: "contact-a1", contactEmail: "petra@example.test", items: [{ name: "Doppelt", quantity: 1, unitPriceCents: 1000 }] } })).data;
  await call("POST", `/api/quotes/${q.id}/send`, { body: { confirm: true, subject: "Angebot", text: "Text" } });
  const ref = db.prepare("SELECT portal_ref FROM quotes WHERE id = ?").get(q.id).portal_ref;
  const go = () => call("POST", `/api/internal/portal/quotes/${ref}/decision`, { headers: ctx(), body: { action: "annehmen", confirm: true, name: "Petra Kundin" } });
  const results = await Promise.all([go(), go(), go()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  const row = db.prepare("SELECT * FROM quotes WHERE id = ?").get(q.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?").get(row.order_ticket_id).n, 1);
});

// --- Liste, Filter, Kundenakte ---------------------------------------------------------------------------

test("Liste: Filter nach Status, Kunde, Suche; Zähler je Status", async () => {
  const all = (await call("GET", "/api/quotes")).data;
  assert.ok(all.quotes.length > 5);
  assert.ok(all.counts.entwurf >= 1 && all.counts.angenommen >= 1 && all.counts.offen >= 1);
  const open = (await call("GET", "/api/quotes?status=offen")).data.quotes;
  assert.ok(open.every((x) => x.status === "entwurf" || x.status === "versendet"));
  const accepted = (await call("GET", "/api/quotes?status=angenommen")).data.quotes;
  assert.ok(accepted.every((x) => x.status === "angenommen"));
  assert.ok(accepted.some((x) => x.number === qnumber));
  assert.equal((await call("GET", `/api/quotes?customerId=${custB}`)).data.quotes.length, 0);
  assert.ok((await call("GET", `/api/quotes?q=${encodeURIComponent("Backup")}`)).data.quotes.some((x) => x.subject === "Backup-Lösung"));
  assert.ok((await call("GET", `/api/quotes?q=${qnumber}`)).data.quotes.some((x) => x.number === qnumber));
  assert.equal((await call("GET", "/api/quotes?status=quatsch")).status, 400);
  const byTicket = (await call("GET", `/api/quotes?ticketId=${db.prepare("SELECT ticket_id FROM quotes WHERE id = ?").get(qid).ticket_id}`)).data.quotes;
  assert.ok(byTicket.some((x) => x.id === qid));
});

test("Kundenakte-Kachel „Offene Angebote“ nur mit Recht und nur wenn es Angebote gibt", async () => {
  db.prepare("UPDATE customers SET central_id = 'cust-a' WHERE id = ?").run(custA);
  const summary = async (headers, central = "cust-a") => (await (await fetch(`${base}/api/internal/customers/${central}/summary`, { headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets", { ...headers }) })).json()).items;
  const admin = await summary({ "X-Console-Actor": "a.schmidt", "X-Console-Groups": "admins" });
  const tile = admin.find((i) => i.label === "Offene Angebote");
  assert.ok(tile, JSON.stringify(admin.map((i) => i.label)));
  assert.equal(tile.kind, "count");
  assert.equal(typeof tile.value, "number");
  assert.match(tile.url, /#\/angebote\?customer=cust-a$/);
  assert.ok(admin.findIndex((i) => i.label === "Offene Angebote") <= 3, "direkt hinter den Zählern");
  const noRight = await summary({ "X-Console-Actor": "s.ohneangebote", "X-Console-Groups": "tool-tickets" });
  assert.ok(!noRight.some((i) => i.label === "Offene Angebote"));
  const noQuotes = await summary({ "X-Console-Actor": "a.schmidt", "X-Console-Groups": "admins" }, "cust-b");
  assert.ok(!noQuotes.some((i) => i.label === "Offene Angebote"));
});

// --- Rechte ----------------------------------------------------------------------------------------------------

test("Regeltabelle: Angebote brauchen Sehen, Bearbeiten, Versenden und Preise", () => {
  assert.deepEqual(P.ruleFor("GET", "/api/quotes"), ["angebote.sehen"]);
  assert.deepEqual(P.ruleFor("GET", "/api/quotes/5"), ["angebote.sehen"]);
  assert.deepEqual(P.ruleFor("GET", "/api/quotes/5/pdf"), ["angebote.sehen", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("GET", "/api/quotes/5/mail-preview"), ["angebote.versenden", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/quotes"), ["angebote.bearbeiten", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("PUT", "/api/quotes/5"), ["angebote.bearbeiten", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/quotes/5/decision"), ["angebote.bearbeiten", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("PUT", "/api/quotes/5/procurement"), ["angebote.bearbeiten", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/quotes/5/send"), ["angebote.versenden", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/API/Quotes/5/Send/"), ["angebote.versenden", "preise.sehen"], "Groß-/Kleinschreibung und Schrägstrich");
  for (const key of ["angebote.sehen", "angebote.bearbeiten", "angebote.versenden"]) assert.ok(require("@emha/stack-core/stack-perms").ALL_KEYS.includes(key), key);
  assert.ok(!require("@emha/stack-core/stack-perms").STANDARD_KEYS.includes("angebote.versenden"), "Versenden ist kein Standardrecht");
});

test("Rechte: ohne Sehen 403; Leser darf nicht schreiben; ohne Preise weder schreiben noch PDF, Beträge fehlen in Antworten", async () => {
  const q = qid;
  assert.equal((await call("GET", "/api/quotes", { headers: who("s.ohneangebote") })).status, 403);
  assert.equal((await call("GET", `/api/quotes/${q}`, { headers: who("s.ohneangebote") })).status, 403);
  assert.equal((await call("GET", `/api/quotes/${q}`, { headers: who("s.leser") })).status, 200);
  assert.equal((await call("POST", "/api/quotes", { headers: who("s.leser"), body: { customerId: custA, subject: "X" } })).status, 403);
  assert.equal((await call("PUT", `/api/quotes/${q}`, { headers: who("s.leser"), body: { subject: "X" } })).status, 403);
  assert.equal((await call("POST", `/api/quotes/${q}/decision`, { headers: who("s.leser"), body: { action: "annehmen" } })).status, 403);
  // ohne Preise: sehen ja, aber keine Beträge; schreiben/PDF nein
  const np = who("s.ohnepreise");
  const one = (await call("GET", `/api/quotes/${q}`, { headers: np })).data;
  const flat = JSON.stringify(one);
  for (const key of ["unitPriceCents", "grossCents", "netCents", "taxCents", "lineNetCents", "discountBp", "taxLines"]) assert.ok(!flat.includes(`"${key}"`), `${key} darf ohne Preisrecht nicht erscheinen`);
  assert.equal(one.number, qnumber);
  assert.ok(!JSON.stringify((await call("GET", "/api/quotes", { headers: np })).data).includes("grossCents"));
  const denied = await call("POST", "/api/quotes", { headers: np, body: { customerId: custA, subject: "X" } });
  assert.equal(denied.status, 403);
  assert.match(denied.data.error, /preise/i);
  assert.equal((await call("GET", `/api/quotes/${q}/pdf`, { headers: np, raw: true })).status, 403);
  // Bearbeiter darf schreiben, aber nicht versenden
  const bear = who("s.bearbeiter");
  const created = await call("POST", "/api/quotes", { headers: bear, body: { customerId: custA, subject: "Vom Bearbeiter", contactEmail: "petra@example.test", items: [{ name: "A", quantity: 1, unitPriceCents: 100 }] } });
  assert.equal(created.status, 201);
  const sendsBefore = sent.length;
  assert.equal((await call("POST", `/api/quotes/${created.data.id}/send`, { headers: bear, body: { confirm: true, subject: "S", text: "T" } })).status, 403);
  assert.equal((await call("GET", `/api/quotes/${created.data.id}/mail-preview`, { headers: bear })).status, 403);
  assert.equal(sent.length, sendsBefore);
  assert.equal(db.prepare("SELECT status FROM quotes WHERE id = ?").get(created.data.id).status, "entwurf");
  // Versender darf
  assert.equal((await call("POST", `/api/quotes/${created.data.id}/send`, { headers: who("s.versender"), body: { confirm: true, subject: "S", text: "T" } })).status, 200);
  // Standardrechte (Nutzer ohne Rolle): sehen und bearbeiten ja, versenden nein
  const std = who("x.keinerolle");
  assert.equal((await call("GET", "/api/quotes", { headers: std })).status, 200);
  assert.equal((await call("POST", `/api/quotes/${created.data.id}/send`, { headers: std, body: { confirm: true } })).status, 403);
});

test("Kunde im Papierkorb: seine Angebote sind in Liste und Portal unsichtbar", async () => {
  const cid = Number(db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Weg GmbH', 'cust-weg', 1, ?)").run(Date.now()).lastInsertRowid);
  const id = Q.createQuote(db, { customerId: cid, header: { subject: "Weg", contactCentralId: "contact-w", validUntil: Q.addDays(TODAY, 9) }, items: Q.validateItems([{ name: "X", quantity: 1, unitPriceCents: 100 }]).value, actor: "t" });
  Q.lockAndMarkSent(db, id, { actor: "t", to: "w@example.test" });
  const ref = Q.getQuote(db, id).portal_ref;
  const wctx = ctx({ customerCentralId: "cust-weg", contactCentralId: "contact-w" });
  assert.equal((await call("GET", `/api/internal/portal/quotes/${ref}`, { headers: wctx })).status, 200);
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(cid);
  assert.equal((await call("GET", `/api/internal/portal/quotes/${ref}`, { headers: wctx })).status, 404);
  assert.ok(!(await call("GET", "/api/quotes")).data.quotes.some((x) => x.id === id));
  assert.equal((await call("GET", `/api/quotes/${id}`)).status, 404);
  // Endgültiges Löschen: Entwürfe gehen mit, versendete bleiben
  const draft = Q.createQuote(db, { customerId: cid, header: { subject: "Entwurf" }, items: [], actor: "t" });
  assert.equal(Q.purgeDraftsOf(db, cid), 1);
  assert.equal(Q.getQuote(db, draft), null);
  assert.ok(Q.getQuote(db, id), "versendetes Angebot bleibt als Geschäftsvorfall");
});

// --- Oberfläche (public/quotes.js) ohne Browser: echte Serverantworten in die Renderfunktionen ---------------

const vm = require("vm");

// Alles, was quotes.js aus app.js, autosave.js, text-templates.js und materials.js erwartet, muss dort auch stehen.
test("quotes.js: benutzte Hilfen stehen in app.js, autosave.js, text-templates.js oder materials.js", () => {
  const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
  const defined = ["app.js", "autosave.js", "text-templates.js", "materials.js"].map(pub).join("\n");
  const names = ["api", "view", "setHeader", "loadCustomers", "customerOptionsHtml", "resolveCustomerParam", "can", "navigate", "PLUS_ICON", "rowMenuButtonHtml", "fmtDay", "fmtDate",
    "flash", "openDialog", "field", "wireDialogForm", "loadUsers", "userLabel", "render", "todayIso", "escapeHtml", "wireAutosaveForm", "setAutosaveStatus",
    "wireTextTemplateButton", "fmtEuroCents", "fmtQty", "parseGermanNumber", "parseEuroToCents", "centsToEuroInput", "materialUnitOptionsHtml", "loadMaterialSuggestions",
    "materialSuggestOptionsHtml", "materialSuggestCache", "SERVICE_DESK_CRUMB"];
  for (const n of names) assert.match(defined, new RegExp(`(?:function|const|let|var)\\s+${n}\\b`), `${n} ist nirgends definiert`);
  const app = pub("app.js");
  assert.match(app, /angebote: \{ title: "Angebote", group: "Service Desk", perm: "angebote\.sehen" \}/);
  assert.match(app, /renderQuotesPage\(query\)/);
  assert.match(app, /createQuoteFromTicket\(t\)/);
  assert.match(pub("index.html"), /\/quotes\.js\?v=[\w.-]+"/);
  assert.ok(pub("index.html").indexOf("/quotes.js") < pub("index.html").indexOf("/app.js"), "quotes.js wird vor app.js geladen");
});

function uiContext(apiFn) {
  const els = new Map();
  const mk = (id) => ({ id, value: "", checked: false, dataset: {}, hidden: false, textContent: "", addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; }, focus() {}, remove() {}, setSelectionRange() {} });
  const view = { innerHTML: "", querySelectorAll: () => [] };
  const headers = [];
  const esc = (x) => String(x == null ? "" : x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const sandbox = {
    console, URLSearchParams, view, document: { getElementById: (id) => { if (!els.has(id)) els.set(id, mk(id)); return els.get(id); }, querySelectorAll: () => [] }, api: apiFn,
    SERVICE_DESK_CRUMB: { label: "Service Desk", href: "#/tickets" }, setHeader: (h) => headers.push(h), can: () => true, navigate() {}, PLUS_ICON: "+", rowMenuButtonHtml: () => "", fmtDay: (d) => d, fmtDate: (t) => String(t), flash() {},
    openDialog: () => mk("overlay"), field: (l, c, e = "") => `${l}${c}${e}`, wireDialogForm() {}, loadUsers: async () => [], userLabel: (u) => u || "—", render() {},
    todayIso: () => TODAY, escapeHtml: esc, wireAutosaveForm() {}, setAutosaveStatus() {}, autosaveTime: () => "12:00", wireTextTemplateButton() {},
    loadCustomers: async () => [], customerOptionsHtml: () => "<option>Alle</option>", resolveCustomerParam: async (v) => v || "",
    stackDialog: { confirm: async () => true, prompt: async () => "", error() {}, warn() {}, notice() {}, fieldError() {}, clearFieldError() {} },
  };
  vm.createContext(sandbox);
  for (const f of ["materials.js", "quotes.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8"), sandbox, { filename: f });
  return { run: (code) => vm.runInContext(code, sandbox), view, headers };
}
const apiVia = (headers = ADMIN) => async (url) => {
  const r = await call("GET", url, { headers });
  if (r.status !== 200) throw new Error(r.data.error || `HTTP ${r.status}`);
  return r.data;
};
const clean = (html) => assert.doesNotMatch(html, /undefined|NaN|\[object|null</, "kein Rohwert in der Oberfläche");

test("Oberfläche: Liste zeigt Status mit Zeichen und Wort, Beträge, Filter und Zähler", async () => {
  const ui = uiContext(apiVia());
  await ui.run("renderQuotesPage('status=alle')");
  const html = ui.view.innerHTML;
  clean(html);
  assert.match(html, /→ Versendet/);
  assert.match(html, /✓ Angenommen/);
  assert.match(html, /– Entwurf/);
  assert.match(html, new RegExp(`href="#/angebote\\?id=${qid}"`));
  assert.match(html, /data-qfilter="offen"[^>]*aria-pressed="false"/);
  assert.match(html, /data-qfilter="alle"[^>]*aria-pressed="true"/);
  assert.equal(ui.headers.at(-1).title, "Angebote");
  assert.match(ui.headers.at(-1).primary.label, /Angebot anlegen/);
  await ui.run("renderQuotesPage('status=angenommen&q=Backup')");
  assert.match(ui.view.innerHTML, /Backup-Lösung/);
  assert.doesNotMatch(ui.view.innerHTML, /Erneuerung der Datensicherung/);
});

test("Oberfläche: Akte im Entwurf (bearbeitbar), angenommen mit Beschaffung, ältere Version, Überarbeitung", async () => {
  const draftId = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "UI-Entwurf", contactEmail: "petra@example.test", items: ITEMS } })).data.id;
  let ui = uiContext(apiVia());
  await ui.run(`renderQuoteDetail(${draftId}, null)`);
  let html = ui.view.innerHTML;
  clean(html);
  assert.match(html, /id="qi-add"/, "Position hinzufügen");
  assert.match(html, /id="qf-subject"[^>]*value="UI-Entwurf"/);
  assert.match(html, /data-qi-edit="0"/);
  assert.match(html, /optional/);
  assert.match(html, /Gesamtsumme brutto/);
  assert.match(html, /1\.448,53/);
  assert.equal(ui.headers.at(-1).primary.label, "Versenden …");
  assert.doesNotMatch(html, /<fieldset[^>]*disabled/);

  ui = uiContext(apiVia());
  await ui.run(`renderQuoteDetail(${qid}, null)`);
  html = ui.view.innerHTML;
  clean(html);
  assert.match(html, /✓ Angenommen/);
  assert.match(html, /im Kundenportal bestätigt, IP 203\.0\.113\.7/);
  assert.match(html, /id="qp-card"/, "Beschaffung");
  assert.match(html, /data-qp="/);
  assert.match(html, /optional · gewählt/);
  assert.match(html, /<fieldset[^>]*disabled/, "angenommen ist nicht bearbeitbar");
  assert.doesNotMatch(html, /id="qi-add"/);
  assert.equal(ui.headers.at(-1).primary.label, "Auftrag öffnen");
  assert.match(html, /Kopie der E-Mail/);

  const versioned = (await call("POST", "/api/quotes", { body: { customerId: custA, subject: "UI-Versionen", contactEmail: "petra@example.test", items: ITEMS } })).data.id;
  await call("POST", `/api/quotes/${versioned}/send`, { body: { confirm: true, subject: "S", text: "T" } });
  await call("POST", `/api/quotes/${versioned}/new-version`);
  ui = uiContext(apiVia());
  await ui.run(`renderQuoteDetail(${versioned}, "1")`);
  html = ui.view.innerHTML;
  clean(html);
  assert.match(html, /Du siehst Version 1/);
  await ui.run(`renderQuoteDetail(${versioned}, null)`);
  clean(ui.view.innerHTML);
  assert.match(ui.view.innerHTML, /Du überarbeitest ein bereits versendetes Angebot/);
});

test("Oberfläche: ohne Preisrecht ohne Beträge und ohne Fehler", async () => {
  const ui = uiContext(apiVia(who("s.ohnepreise")));
  await ui.run(`renderQuoteDetail(${qid}, null)`);
  const html = ui.view.innerHTML;
  clean(html);
  assert.match(html, /nicht sichtbar/);
  assert.doesNotMatch(html, /1\.448,53/);
  await ui.run("renderQuotesPage('status=alle')");
  clean(ui.view.innerHTML);
});

test("Oberfläche: Ereignistexte für jede Art aus dem Server", () => {
  const ui = uiContext(apiVia());
  const kinds = new Set(db.prepare("SELECT DISTINCT kind FROM quote_events").all().map((r) => r.kind));
  for (const k of ["erstellt", "festgeschrieben", "versendet", "erneut_versendet", "mail_fehler", "neue_version", "ueberarbeitung_verworfen", "angenommen", "abgelehnt", "abgelaufen", "storniert", "auftrag", "beschaffung"]) kinds.add(k);
  for (const k of kinds) {
    const text = ui.run(`quoteEventText(${JSON.stringify({ kind: k, version: 1, actor: "a.schmidt", payload: { to: "x@example.test", name: "Petra", channel: "portal", ip: "1.2.3.4", positionen: 2, created: true, position: 1, von: "offen", nach: "bestellt" } })})`);
    assert.doesNotMatch(text, /Weiteres Ereignis|undefined/, `Ereignisart ${k} hat keinen Text`);
  }
});

// Muss als Letztes laufen: expireDue mit „später“ setzt alle dann abgelaufenen Angebote dauerhaft um.
test("expireDue setzt versendete Angebote nach Gültig-bis dauerhaft auf abgelaufen, mit Verlauf", () => {
  const items = Q.validateItems([{ name: "X", quantity: 1, unitPriceCents: 5000 }]).value;
  const id = Q.createQuote(db, { customerId: custA, header: { subject: "Läuft ab", contactCentralId: "contact-a1", validUntil: Q.addDays(TODAY, 3) }, items, actor: "t" });
  Q.lockAndMarkSent(db, id, { actor: "t", to: "petra@example.test" });
  assert.equal(Q.expireDue(db, Date.now()), 0, "heute noch gültig");
  const later = Date.now() + 40 * 86400000;
  assert.ok(Q.expireDue(db, later) >= 1);
  assert.equal(Q.getQuote(db, id).status, "abgelaufen");
  assert.ok(Q.eventsOf(db, id).some((e) => e.kind === "abgelaufen"));
  assert.equal(Q.expireDue(db, later), 0, "nur einmal");
  // Nach Ablauf lässt sich eine neue Version anlegen (neues Datum) und wieder versenden
  const nv = Q.newVersion(db, id, { actor: "t", now: later });
  assert.equal(nv.version, 2);
  assert.ok(Q.getVersion(db, id, 2).valid_until >= Q.dayIso(later), "Gültig-bis der neuen Version liegt nicht in der Vergangenheit");
});

test("Angebot aus einem Ticket ohne Sichtrecht: Anlegen 404, Akte zeigt weder Titel noch Link", async () => {
  const geheim = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Vertraulich: Kündigung Geschäftsführer", reporterName: "Chef", reporterEmail: "chef@example.test" } })).data.id;
  db.prepare("UPDATE tickets SET assignee = 'a.schmidt', created_by = 'a.schmidt' WHERE id = ?").run(geheim);
  const eig = who("s.eigene");
  const denied = await call("POST", "/api/quotes", { headers: eig, body: { ticketId: geheim } });
  assert.equal(denied.status, 404, JSON.stringify(denied.data));
  assert.ok(!JSON.stringify(denied.data).includes("Vertraulich") && !JSON.stringify(denied.data).includes("chef@"));
  // Ein Kollege mit Sichtrecht legt das Angebot am Ticket an; der ohne Sichtrecht sieht das Angebot, aber nicht das Ticket.
  const q = (await call("POST", "/api/quotes", { body: { ticketId: geheim, subject: "Neutral" } })).data;
  const view = await call("GET", `/api/quotes/${q.id}`, { headers: eig });
  assert.equal(view.status, 200);
  assert.equal(view.data.ticket, null);
  assert.ok(!JSON.stringify(view.data).includes("Vertraulich"), "kein Tickettitel");
  assert.ok((await call("GET", `/api/quotes/${q.id}`)).data.ticket, "mit Sichtrecht erscheint das Ticket");
  // Eigenes Ticket geht weiter.
  const own = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Eigenes Ticket" } })).data.id;
  db.prepare("UPDATE tickets SET assignee = 's.eigene' WHERE id = ?").run(own);
  assert.equal((await call("POST", "/api/quotes", { headers: eig, body: { ticketId: own } })).status, 201);
});

test("PDF: mit inline=1 als Ansicht im Browser-Tab, sonst als Download", async () => {
  const dl = await call("GET", `/api/quotes/${qid}/pdf`, { raw: true });
  assert.match(dl.headers.get("content-disposition"), /^attachment/);
  const view = await call("GET", `/api/quotes/${qid}/pdf?version=1&inline=1`, { raw: true });
  assert.equal(view.status, 200);
  assert.match(view.headers.get("content-disposition"), /^inline; filename="[A-Za-z0-9._-]+\.pdf"/);
  assert.equal(view.headers.get("content-type"), "application/pdf");
  assert.equal(view.buf.subarray(0, 4).toString(), "%PDF");
});
