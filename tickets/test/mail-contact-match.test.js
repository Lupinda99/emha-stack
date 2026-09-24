// Kundenportal Schritt 3: "contact_central_id auch beim Mail-Eingang setzen, wenn die
// Absenderadresse genau einem Kontakt des Ticket-Kunden entspricht (sonst leer)". Läuft gegen
// einen winzigen echten Kundenstamm-Double (derselbe Sync-Client wie live, lib/customers-sync.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-contact-match-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_INTERNAL_SECRET = "customers-test-secret";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

let customersSvc;
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let app, server, base, customerId, customerCentralId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  customerCentralId = "cust-central-99";
  const customersServer = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/api/internal/customers")) {
      res.end(JSON.stringify({
        version: 1,
        customers: [{ id: customerCentralId, name: "Ostermann Bau GmbH", number: "K-1", version: 1, deletedAt: null, mergedInto: null }],
        contacts: [
          { id: "contact-eindeutig", customerId: customerCentralId, name: "Petra Ostermann", email: "petra@ostermann.example", deletedAt: null },
          { id: "contact-doppelt-a", customerId: customerCentralId, name: "Doppelt A", email: "gemeinsam@ostermann.example", deletedAt: null },
          { id: "contact-doppelt-b", customerId: customerCentralId, name: "Doppelt B", email: "gemeinsam@ostermann.example", deletedAt: null },
        ],
      }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => customersServer.listen(0, "127.0.0.1", r));
  customersSvc = customersServer;
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${customersServer.address().port}`;

  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  // Direkt in die Datenbank statt über die API: mit CUSTOMERS_INTERNAL_SECRET gesetzt würde die API
  // sonst versuchen, den neuen Kunden aktiv beim (Fake-)Kundenstamm anzulegen/abzugleichen -- hier
  // soll nur der PULL geprüft werden (Kontaktliste), nicht der Push-Weg einer neuen Kundenzeile.
  const db = getDb();
  const info = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)").run("Ostermann Bau GmbH", customerCentralId, Date.now());
  customerId = info.lastInsertRowid;
  await app.customerSync.pull();
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => customersSvc.close(r));
});

test("Mail-Eingang: eindeutiger Kontaktabgleich setzt contact_central_id", async () => {
  const ticket = await app.mailHooks.createTicketFromMail({
    customerId, title: "Betreff", description: "Text", reporterName: "Petra Ostermann", reporterEmail: "petra@ostermann.example", lookupSource: "zentral",
  });
  assert.equal(ticket.contact_central_id, "contact-eindeutig");
});

test("Mail-Eingang: mehrdeutiger Treffer (zwei Kontakte, dieselbe Adresse) bleibt leer", async () => {
  const ticket = await app.mailHooks.createTicketFromMail({
    customerId, title: "Betreff 2", description: "Text", reporterName: "?", reporterEmail: "gemeinsam@ostermann.example", lookupSource: "zentral",
  });
  assert.equal(ticket.contact_central_id, null);
});

test("Mail-Eingang: unbekannte Adresse bleibt leer (kein Treffer)", async () => {
  const ticket = await app.mailHooks.createTicketFromMail({
    customerId, title: "Betreff 3", description: "Text", reporterName: "Fremd", reporterEmail: "unbekannt@example.com", lookupSource: "zentral",
  });
  assert.equal(ticket.contact_central_id, null);
});
