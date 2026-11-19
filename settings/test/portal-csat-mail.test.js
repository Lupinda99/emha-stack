// P16 csat: der enge Pfad, über den TICKETS einem Portal-Kontakt nach dem Abschluss eines Tickets
// die Zufriedenheitsabfrage schickt. Wie reply-notify: eigenes Geheimnis PORTAL_NOTIFY_SECRET, fester
// Text in Sie-Form, tickets liefert NUR {to, link, number, subject} -- vom Ticket stehen in der Mail
// ausschließlich Nummer und Betreff, nie Beschreibung oder Antworttexte. Der Ereigniskatalog kennt
// `tickets.csat_request` (Vorgabe Mail an, Admin kann global abschalten, kein persönlicher Schalter,
// weil der Empfänger ein Kunde ist und kein Mitarbeiter).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-portal-csat-");
require("@emha/stack-core/service-auth-testkit").install("settings");
const { createApp } = require("../server");
const { csatMail } = require("../lib/portal-csat-mail");
const { EVENTS, getEvent } = require("../lib/events");
const notify = require("../lib/notify");
const { getDb } = require("../lib/db");

const directory = H.fakeDirectory({
  users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } },
});
const nm = H.fakeNodemailer();
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("tickets", "settings"); // Dienst-Token (vf-w3b-auth)
const PORTAL_LOGIN = require("@emha/stack-core/service-auth-testkit").headers("portal", "settings"); // Dienst-Token (vf-w3b-auth)
const CUSTOMERS = require("@emha/stack-core/service-auth-testkit").headers("customers", "settings"); // Dienst-Token (vf-w3b-auth)
const VALID_REF = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const VALID_LINK = `https://portal.example.test/ticket.html?ref=${VALID_REF}`;
const BODY = { to: "kunde@example.com", link: VALID_LINK, number: "T-1042", subject: "Drucker im Büro druckt nicht" };

let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm } });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call("PUT", "/api/mail", {
    body: { kind: "smtp", smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it@firma.de", password: "Sehr-Geheim-123", from: "it@firma.de" } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
after(() => server && server.close());

test("Katalog: tickets.csat_request, Mail an, kein Posteingang, extern (kein persönlicher Schalter)", () => {
  const e = getEvent("tickets.csat_request");
  assert.ok(e, "Ereignis fehlt im Katalog");
  assert.equal(e.app, "tickets");
  assert.equal(e.mail, true);
  assert.equal(e.inapp, false);
  assert.equal(e.external, true);
  assert.match(e.label, /Zufriedenheit/);
  assert.equal(EVENTS.filter((x) => x.event === "tickets.csat_request").length, 1);
});

test("Mein Konto listet kein externes Ereignis; die Admin-Vorgaben schon", async () => {
  const db = getDb();
  assert.ok(!notify.listForUser(db, "a.schmidt").some((e) => e.event === "tickets.csat_request"));
  assert.ok(notify.listForUser(db, "a.schmidt").some((e) => e.event === "tickets.assigned"));
  const defaults = await call("GET", "/api/notifications/defaults");
  assert.equal(defaults.status, 200);
  const row = defaults.data.events.find((e) => e.event === "tickets.csat_request");
  assert.ok(row);
  assert.equal(row.mail, true);
});

test("csatMail: Sie-Form, Nummer und Betreff, Link, sonst nichts vom Ticket", () => {
  const m = csatMail({ brandName: "Beispiel IT", link: VALID_LINK, number: "T-1042", subject: "Drucker im Büro druckt nicht" });
  assert.match(m.subject, /zufrieden/i);
  assert.match(m.subject, /Beispiel IT/);
  assert.ok(m.text.includes("T-1042"));
  assert.ok(m.text.includes("Drucker im Büro druckt nicht"));
  assert.ok(m.text.includes(VALID_LINK));
  assert.match(m.text, /\b(Sie|Ihr|Ihre|Ihren|Ihrem)\b/);
  assert.doesNotMatch(m.text, /\b(du|dein|deine|dich|dir)\b/i);
  // Betreff einzeilig und gekürzt, Steuerzeichen raus
  const long = csatMail({ brandName: "X", link: VALID_LINK, number: "T-7", subject: `Zeile eins\r\nBcc: boese@example.com\n${"a".repeat(400)}` });
  const subjectLine = long.text.split("\n").find((l) => l.includes("Zeile eins"));
  assert.ok(subjectLine && !subjectLine.includes("\r"));
  const quoted = /„(.*)“/.exec(subjectLine);
  assert.ok(quoted && quoted[1].length <= 120, "Betreff gekürzt");
  assert.ok(!long.text.split("\n").some((l) => l.startsWith("Bcc:")), "kein eingeschleuster Kopf");
});

test("Geheimnis: nur PORTAL_NOTIFY_SECRET öffnet csat-request; PORTAL_API_SECRET/CUSTOMERS_INTERNAL_SECRET/ohne -> 403", async () => {
  for (const headers of [{}, { "X-Internal-Auth": "falsch" }, CUSTOMERS, PORTAL_LOGIN]) {
    const r = await call("POST", "/api/internal/portal/csat-request", { headers, body: BODY });
    assert.equal(r.status, 403, JSON.stringify(headers));
  }
  const ok = await call("POST", "/api/internal/portal/csat-request", { headers: PORTAL, body: BODY });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.ok, true);
});

test("Versand: fester Text, kein eingeschleustes Feld, Link und Nummer im Text", async () => {
  const before = nm.sent.length;
  const r = await call("POST", "/api/internal/portal/csat-request", {
    headers: PORTAL,
    body: { ...BODY, to: "andere@example.com", text: "Beschreibung: geheime Details", description: "Passwort ist 1234", mailSubject: "Eingeschleust" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(nm.sent.length, before + 1);
  const m = nm.sent.at(-1);
  assert.deepEqual([].concat(m.to), ["andere@example.com"]);
  assert.ok(!m.subject.includes("Eingeschleust"));
  assert.ok(!m.text.includes("geheime Details") && !m.text.includes("1234"));
  assert.ok(m.text.includes(VALID_LINK) && m.text.includes("T-1042"));
});

test("Validierung: Adresse, Link (nur Portal-Ticketlink), Nummer, Betreff -> 400, keine Mail", async () => {
  const before = nm.sent.length;
  const bad = [
    { ...BODY, to: "keine-adresse" },
    { ...BODY, link: `https://boese-seite.example/ticket.html?ref=${VALID_REF}` },
    { ...BODY, link: "https://portal.example.test/ticket.html?ref=nicht-uuid" },
    { ...BODY, link: `${VALID_LINK}&x=1` },
    { ...BODY, number: "1042" },
    { ...BODY, number: "T-12\nBcc: x@y.z" },
    { ...BODY, subject: "" },
    { ...BODY, subject: 42 },
  ];
  for (const body of bad) {
    const r = await call("POST", "/api/internal/portal/csat-request", { headers: PORTAL, body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(nm.sent.length, before);
});

test("Admin-Vorgabe Mail aus: kein Versand, Antwort sagt es (skipped), tickets gibt die Reservierung frei", async () => {
  const off = await call("PUT", "/api/notifications/defaults", { body: { "tickets.csat_request": false } });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  const before = nm.sent.length;
  const r = await call("POST", "/api/internal/portal/csat-request", { headers: PORTAL, body: { ...BODY, to: "stumm@example.com" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.skipped, "abgeschaltet");
  assert.equal(nm.sent.length, before);
  const on = await call("PUT", "/api/notifications/defaults", { body: { "tickets.csat_request": true } });
  assert.equal(on.status, 200);
  const again = await call("POST", "/api/internal/portal/csat-request", { headers: PORTAL, body: { ...BODY, to: "stumm@example.com" } });
  assert.equal(again.status, 200);
  assert.equal(again.data.skipped, undefined);
  assert.equal(nm.sent.length, before + 1);
});
