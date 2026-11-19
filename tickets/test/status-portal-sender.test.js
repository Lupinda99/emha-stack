// Review 2026-09-24, Befund 2: der öffentliche Statuslink /t/ darf einen Portal-Kommentar
// (origin='portal') NIE als BRAND_NAME (Mitarbeiter) ausgeben. Vorher griff die alte Heuristik
// ("kein @, nicht 'melder' ⇒ Mitarbeiter") -- ein Kontaktname wie "Max Mustermann" enthält kein
// "@" und ist nicht "melder", wäre also fälschlich als BRAND_NAME erschienen (rot). Jetzt: „Sie",
// wenn der Verfasser derselbe Kontakt wie der Ansprechpartner des Tickets ist, sonst „Weitere
// Person" -- nie BRAND_NAME.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-status-sender-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let ticketId;
let token;
let db;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  db = getDb();
  const app = createApp({ db });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht", reporterName: "Max Mustermann", reporterEmail: "max@musterbau.example" } })).data.id;
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  token = t.statusUrl.split("/").pop();
  // Ansprechpartner direkt in der DB gesetzt (dieser Test prüft senderLabel(), nicht den
  // Kundenstamm-Abgleich, der für "Ansprechpartner setzen" per PATCH sonst einen zentralen Kontakt
  // bräuchte).
  db.prepare("UPDATE tickets SET contact_central_id = 'contact-max' WHERE id = ?").run(ticketId);
  const now = Date.now();
  // Portal-Antwort DESSELBEN Kontakts, der am Ticket hängt -- muss "Sie" ergeben.
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, 'Max Mustermann', 'portal', 'contact-max', ?, 0, ?)")
    .run(ticketId, "Ich habe es nochmal versucht.", now);
  // Portal-Antwort eines ANDEREN Kontakts derselben Firma -- muss "Weitere Person" ergeben, NIE
  // BRAND_NAME (die alte Heuristik hätte hier "Beispiel IT" ausgegeben: kein "@", nicht "melder").
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, 'Erika Kollegin', 'portal', 'contact-erika', ?, 0, ?)")
    .run(ticketId, "Bei mir tritt das auch auf.", now + 1);
});
after(() => server.close());

test("Portal-Kommentar desselben Ansprechpartners: \"Sie\", nie BRAND_NAME", async () => {
  const r = await call("GET", `/api/public/ticket/${token}`, { headers: { "X-Internal-Auth": "test" } });
  assert.equal(r.status, 200);
  const first = r.data.comments.find((c) => c.body.includes("nochmal versucht"));
  assert.equal(first.von, "Sie");
});

test("Portal-Kommentar eines ANDEREN Kontakts: \"Weitere Person\", nie BRAND_NAME", async () => {
  const r = await call("GET", `/api/public/ticket/${token}`, { headers: { "X-Internal-Auth": "test" } });
  const second = r.data.comments.find((c) => c.body.includes("tritt das auch auf"));
  assert.equal(second.von, "Weitere Person");
  assert.notEqual(second.von, process.env.BRAND_NAME);
});
