// Demo-Angebote der Musterbau GmbH (Welle 4): ein Entwurf, ein versendetes und ein angenommenes
// Angebot; angenommen mit Auftrag am Demo-Ticket und Beschaffungsstand. Idempotent, Trockenlauf schreibt nichts.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-quotes-seed-"));
process.env.INTERNAL_SECRET = "test";

const { run } = require("../seed-demo");
const { getDb } = require("../lib/db");
const Q = require("../lib/quotes");

const quotesOf = (db) => db.prepare(
  "SELECT q.*, v.subject FROM quotes q JOIN quote_versions v ON v.quote_id = q.id AND v.version = 1 WHERE q.demo = 1 ORDER BY q.id"
).all();

test("Trockenlauf zählt drei Angebote und schreibt keins", () => {
  const db = getDb();
  assert.equal(run({ dryRun: true }).quotesCreated, 3);
  assert.equal(quotesOf(db).length, 0);
});

test("Seed legt drei Musterbau-Angebote an: Entwurf, versendet, angenommen; zweiter Lauf nichts doppelt", () => {
  const db = getDb();
  assert.equal(run().quotesCreated, 3);
  const byStatus = new Map(quotesOf(db).map((q) => [q.status, q]));
  const quotes = ["entwurf", "versendet", "angenommen"].map((s) => byStatus.get(s));
  assert.ok(quotes.every(Boolean), "je ein Entwurf, ein versendetes und ein angenommenes Angebot");
  const musterbau = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  assert.ok(quotes.every((q) => q.customer_ref === musterbau && q.demo === 1));
  assert.equal(Q.hasNumber(quotes[0]), false, "der Entwurf hat noch keine Nummer");
  assert.match(quotes[1].number, /^AN-\d{4}-\d{4}$/);
  assert.match(quotes[2].number, /^AN-\d{4}-\d{4}$/);
  const seq = (n) => Number(n.split("-")[2]);
  assert.equal(seq(quotes[1].number), seq(quotes[2].number) + 1, "lückenlos, in Versandreihenfolge (das ältere zuerst)");

  const sent = Q.getVersion(db, quotes[1].id, 1);
  assert.ok(sent.locked_at, "versendetes Angebot ist festgeschrieben");
  assert.equal(Q.getVersion(db, quotes[0].id, 1).locked_at, null, "Entwurf ist es nicht");
  // versendet: mit optionaler Position und Rabatt; Summen stimmen auf den Cent
  const totals = Q.computeTotals(Q.parseItems(sent.items_json));
  assert.equal(totals.netCents, 129000 + 34200, "Appliance + 4 h à 95,00 € − 10 % Rabatt");
  assert.equal(totals.optionalNetCents, 48000);

  // angenommen: Portal, mit Auftrag am Demo-Ticket (Material noch nicht abgerechnet) und Beschaffung
  const accepted = quotes[2];
  assert.equal(accepted.decided_channel, "portal");
  assert.ok(accepted.decided_ip && accepted.decided_by);
  assert.ok(accepted.order_ticket_id, accepted.order_error || "Auftrag fehlt");
  const ticket = db.prepare("SELECT title FROM tickets WHERE id = ?").get(accepted.order_ticket_id);
  assert.equal(ticket.title, "VPN-Zugang für neuen Polier einrichten");
  const mats = db.prepare("SELECT * FROM ticket_materials WHERE ticket_id = ? AND note LIKE ?").all(accepted.order_ticket_id, `Angebot ${accepted.number}%`);
  assert.equal(mats.length, 3);
  assert.ok(mats.every((m) => m.billing_run_id === null && m.unit_price_cents > 0));
  const lines = db.prepare("SELECT procurement FROM quote_lines WHERE quote_id = ? ORDER BY position").all(accepted.id);
  assert.deepEqual(lines.map((l) => l.procurement), ["bestellt", "offen", "offen"]);

  const before = db.prepare("SELECT COUNT(*) AS n FROM quotes").get().n;
  assert.equal(run().quotesCreated, 0, "idempotent");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM quotes").get().n, before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ? AND note LIKE ?").get(accepted.order_ticket_id, `Angebot ${accepted.number}%`).n, 3);
});

test("Seed nutzt den echten Ansprechpartner des Kundenstamms, wenn er bekannt ist; ohne Ticket bleibt der Auftrag offen und wiederholbar", () => {
  const { openDb, migrate } = require("../lib/db");
  const { seedQuotes } = require("../lib/quotes-seed");
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Musterbau GmbH', 'central-musterbau', 1, ?)").run(Date.now());
  const contacts = [{ id: "k-1", customerId: "central-musterbau", name: "Petra Kundin", email: "petra@example.test" }];
  assert.equal(seedQuotes(db, { contacts }).created, 3);
  const v = db.prepare("SELECT contact_central_id, contact_name, contact_email FROM quote_versions WHERE version = 1").all();
  assert.ok(v.every((x) => x.contact_central_id === "k-1" && x.contact_name === "Petra Kundin" && x.contact_email === "petra@example.test"));
  const accepted = db.prepare("SELECT status, order_ticket_id, order_error FROM quotes WHERE status = 'angenommen'").get();
  assert.equal(accepted.order_ticket_id, null, "ohne Demo-Ticket kein Auftrag");
  assert.ok(accepted.order_error, "der Grund steht am Angebot");
  assert.equal(seedQuotes(db, { contacts }).created, 0);
});
