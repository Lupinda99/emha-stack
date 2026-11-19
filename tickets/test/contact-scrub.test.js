// Re-Audit R2, Paket R-T3: die DSGVO-Anonymisierung eines Kontakts im Kundenstamm erreicht tickets.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-contact-scrub-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
delete process.env.TICKETS_SMTP_HOST;

const { getDb } = require("../lib/db");
const { emailHash, ANONYMIZED } = require("../lib/contact-scrub");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const CONTACT = "ct-petra";
let server;
let base;
let mine;
let byMail;
let other;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const db = () => getDb();

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  const customerId = (await call("POST", "/api/customers", { body: { name: "Scrub GmbH" } })).data.id;
  mine = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker Petra", reporterName: "Petra Muster", reporterEmail: "petra@scrub.example" } })).data.id;
  byMail = (await call("POST", "/api/tickets", { body: { customerId, title: "Mail von Petra", reporterName: "P. Muster", reporterEmail: "Petra@Scrub.example" } })).data.id;
  other = (await call("POST", "/api/tickets", { body: { customerId, title: "Klaus sein Ticket", reporterName: "Klaus Anders", reporterEmail: "klaus@scrub.example" } })).data.id;
  const now = Date.now();
  db().prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ?").run(CONTACT, mine);
  const ins = db().prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  ins.run(mine, "Petra Muster", "portal", CONTACT, "Geht wieder nicht.", 0, now);
  ins.run(mine, "Petra Muster", "portal", CONTACT, "Zufriedenheit aus dem Kundenportal: 2 von 5\nKommentar: Petra war sauer", 1, now);
  ins.run(byMail, "petra@scrub.example", "email", null, "Per Mail geantwortet.", 0, now);
  ins.run(other, "Klaus Anders", "portal", "ct-klaus", "Bei mir auch.", 0, now);
  db().prepare("INSERT INTO ticket_ratings (ticket_id, contact_central_id, score, comment, created_at) VALUES (?, ?, 2, 'Petra war sauer', ?)").run(mine, CONTACT, now);
  const ev = db().prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, ?, ?, ?)");
  ev.run(mine, "portal_created", JSON.stringify({ contactName: "Petra Muster" }), now);
  ev.run(mine, "portal_confirmed", JSON.stringify({ contactName: "Petra Muster", contactCentralId: CONTACT, eigenerVorgang: true }), now);
  ev.run(mine, "public_reply", JSON.stringify({ quelle: "portal", author: "Petra Muster" }), now);
  ev.run(mine, "ticket_changed", JSON.stringify({ felder: { melder: { from: "Petra M.", to: "Petra Muster" }, titel: { from: "Petra Muster ruft an", to: "Drucker Petra" } } }), now);
  ev.run(byMail, "public_reply", JSON.stringify({ quelle: "email", from: "petra@scrub.example" }), now);
  ev.run(other, "portal_created", JSON.stringify({ contactName: "Klaus Anders" }), now);
  const mm = db().prepare("INSERT INTO mail_messages (message_id, ticket_id, direction, from_email, subject, created_at) VALUES (?, ?, 'in', ?, 'x', ?)");
  mm.run("<m1@x>", byMail, "Petra@Scrub.example", now);
  mm.run("<m2@x>", other, "klaus@scrub.example", now);
  // Nahtstellen R3 (S2-Audit Bug 5): Betreffzeilen und lokaler Kundenspiegel.
  const mo = db().prepare("INSERT INTO mail_messages (message_id, ticket_id, direction, from_email, subject, created_at) VALUES (?, ?, 'out', NULL, ?, ?)");
  mo.run("<m3@x>", mine, "Re: Drucker — Petra Muster (Petra@Scrub.example)", now);
  mo.run("<m4@x>", other, "Klaus Anders fragt nach Petra Muster", now);
  db().prepare("UPDATE customers SET contact_name = 'Petra Muster', contact_email = 'petra@scrub.example' WHERE id = ?").run(customerId);
  const klausAg = (await call("POST", "/api/customers", { body: { name: "Klaus AG" } })).data.id;
  db().prepare("UPDATE customers SET contact_name = 'Klaus Anders', contact_email = 'klaus@scrub.example' WHERE id = ?").run(klausAg);
  db().prepare("INSERT INTO ticket_protocols (ticket_id, number, work_date, technician, content_json, signer_name, signature_png, signed_at, created_at) VALUES (?, 1, '2026-09-01', 'a.schmidt', '{}', 'Petra Muster', ?, ?, ?)")
    .run(mine, Buffer.from("png"), now, now);
});
after(() => server.close());

const scrub = (id, body = {}, secret = "scrub-test") => call("POST", `/api/internal/contacts/${id}/anonymize`, { body, headers: secret === "scrub-test" ? require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets") : secret ? { "X-Internal-Auth": secret } : {} }); // Standard = Dienst-Token

test("ohne bzw. mit falschem Geheimnis: 404, nichts passiert", async () => {
  assert.equal((await scrub(CONTACT, {}, "")).status, 404);
  assert.equal((await scrub(CONTACT, {}, "test")).status, 404, "App-Geheimnis öffnet den Löschpfad nicht");
  assert.equal((await scrub(CONTACT, { emailHash: "nicht-hex" })).status, 400);
  assert.equal(db().prepare("SELECT reporter_name FROM tickets WHERE id = ?").get(mine).reporter_name, "Petra Muster");
});

test("Anonymisieren: Melder, Portal-Antworten, Mail-Verfasser, Bewertung, Ereignisse — fremde bleiben", async () => {
  const r = await scrub(CONTACT, { emailHash: emailHash("petra@scrub.example") });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.affectedTickets, 2);
  for (const id of [mine, byMail]) {
    const t = db().prepare("SELECT reporter_name, reporter_email, title FROM tickets WHERE id = ?").get(id);
    assert.equal(t.reporter_name, ANONYMIZED);
    assert.equal(t.reporter_email, null);
  }
  assert.equal(db().prepare("SELECT title FROM tickets WHERE id = ?").get(mine).title, "Drucker Petra", "Titel bleibt (Vorgang)");
  const comments = db().prepare("SELECT ticket_id, author, body FROM ticket_comments ORDER BY id").all();
  assert.deepEqual(comments.map((c) => c.author), [ANONYMIZED, ANONYMIZED, ANONYMIZED, "Klaus Anders"]);
  assert.equal(comments[0].body, "Geht wieder nicht.", "Nachrichtentext bleibt");
  assert.equal(comments[1].body, "Zufriedenheit aus dem Kundenportal: 2 von 5", "Freitext der Bewertung ist weg");
  const rating = db().prepare("SELECT * FROM ticket_ratings WHERE ticket_id = ?").get(mine);
  assert.equal(rating.score, 2);
  assert.equal(rating.comment, "");
  assert.equal(rating.contact_central_id, null);
  // Keine Payload nennt Petra noch als Wert (Titeltexte des Vorgangs bleiben, sie sind kein Name-Feld).
  const leaves = [];
  const walk = (o) => { for (const v of Object.values(o)) { if (v && typeof v === "object") walk(v); else leaves.push(v); } };
  for (const e of db().prepare("SELECT payload FROM ticket_events WHERE ticket_id IN (?, ?)").all(mine, byMail)) walk(JSON.parse(e.payload));
  for (const bad of ["Petra Muster", "Petra M.", "petra@scrub.example"]) assert.ok(!leaves.includes(bad), bad);
  assert.ok(leaves.includes("Petra Muster ruft an"), "Titel-Diff bleibt");
  assert.ok(db().prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'kontakt_anonymisiert'").get(mine));
  const klaus = db().prepare("SELECT payload FROM ticket_events WHERE ticket_id = ?").all(other).map((e) => e.payload).join("\n");
  assert.ok(klaus.includes("Klaus Anders"), "fremder Kontakt unberührt");
  assert.equal(db().prepare("SELECT reporter_name FROM tickets WHERE id = ?").get(other).reporter_name, "Klaus Anders");
});

test("zweiter Aufruf ist harmlos (idempotent)", async () => {
  const r = await scrub(CONTACT, { emailHash: emailHash("petra@scrub.example") });
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets, 0);
  assert.equal(r.data.comments, 0);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM ticket_events WHERE ticket_id = ? AND kind = 'kontakt_anonymisiert'").get(mine).n, 1);
});

test("Review M2: Mail-Absender und Protokoll-Unterzeichner — Unterschrift und Zeitpunkt bleiben", () => {
  const mails = db().prepare("SELECT message_id, from_email FROM mail_messages WHERE message_id IN ('<m1@x>', '<m2@x>') ORDER BY id").all();
  assert.deepEqual(mails.map((m) => m.from_email), [null, "klaus@scrub.example"]);
  const p = db().prepare("SELECT signer_name, signature_png, signed_at FROM ticket_protocols WHERE ticket_id = ?").get(mine);
  assert.equal(p.signer_name, ANONYMIZED);
  assert.ok(p.signature_png && p.signed_at, "Nachweis bleibt");
});

test("Nahtstellen R3: Betreff im Mail-Protokoll und lokaler Kundenspiegel — Name und Adresse weg, Fremdes bleibt", () => {
  const subj = (id) => db().prepare("SELECT subject FROM mail_messages WHERE message_id = ?").get(id).subject;
  assert.equal(subj("<m3@x>"), `Re: Drucker — ${ANONYMIZED} (${ANONYMIZED})`);
  assert.equal(subj("<m4@x>"), "Klaus Anders fragt nach Petra Muster", "fremdes Ticket bleibt unberührt");
  const cust = db().prepare("SELECT name, contact_name, contact_email FROM customers WHERE name IN ('Scrub GmbH', 'Klaus AG') ORDER BY name").all();
  assert.deepEqual(cust.map((c) => [c.name, c.contact_name, c.contact_email]), [
    ["Klaus AG", "Klaus Anders", "klaus@scrub.example"],
    ["Scrub GmbH", ANONYMIZED, null],
  ]);
});
