const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-seed-"));
process.env.INTERNAL_SECRET = "test";

const { run } = require("../seed-demo");
const { getDb } = require("../lib/db");
const { ticketSla } = require("../lib/sla");

function counts(db) {
  return {
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    contracts: db.prepare("SELECT COUNT(*) AS n FROM contracts").get().n,
    tickets: db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n,
    comments: db.prepare("SELECT COUNT(*) AS n FROM ticket_comments").get().n,
    time: db.prepare("SELECT COUNT(*) AS n FROM time_entries").get().n,
    events: db.prepare("SELECT COUNT(*) AS n FROM ticket_events").get().n,
  };
}

// Die Migration legt den Sammelkunden „Unzugeordnet" an (Ziel für E-Mails ohne Zuordnung). Er
// zählt in customers mit, gehört aber nicht zum Seed — deshalb die Grundzahl als Bezug.
const BASE_CUSTOMERS = counts(getDb()).customers;

test("--dry-run schreibt nichts", () => {
  const db = getDb();
  const summary = run({ dryRun: true });
  assert.equal(summary.customersCreated, 3);
  assert.equal(summary.ticketsCreated, 10);
  assert.equal(counts(db).customers, BASE_CUSTOMERS);
});

test("Seed ist idempotent: zweiter Lauf legt nichts doppelt an", () => {
  const db = getDb();
  const first = run();
  assert.equal(first.customersCreated, 3);
  assert.equal(first.contractsCreated, 3);
  assert.equal(first.ticketsCreated, 10);
  const after1 = counts(db);
  assert.equal(after1.customers, BASE_CUSTOMERS + 3);
  assert.equal(after1.tickets, 10);
  assert.ok(after1.comments >= 8);
  assert.ok(after1.time >= 8);
  assert.ok(after1.events >= 10);

  const second = run();
  assert.equal(second.customersCreated, 0);
  assert.equal(second.contractsCreated, 0);
  assert.equal(second.ticketsCreated, 0);
  assert.equal(second.ticketsExisting, 10);
  assert.deepEqual(counts(db), after1);
});

test("Seed legt Tags, Ticket-Tags und eine Vorlage an — beim zweiten Lauf nichts doppelt", () => {
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tags").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_templates").get().n, 1);
  const template = db.prepare("SELECT * FROM ticket_templates").get();
  assert.equal(JSON.parse(template.checklist_json).length, 5);
  assert.equal(JSON.parse(template.tags_json).length, 1);
  const tagged = db.prepare("SELECT COUNT(*) AS n FROM ticket_tags").get().n;
  assert.ok(tagged >= 5, "mehrere Tickets tragen Tags");
  const again = run();
  assert.equal(again.tagsCreated, 0);
  assert.equal(again.templatesCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tags").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_tags").get().n, tagged);
});

test("Seed enthält ein SLA-verletztes Ticket, alle drei Vertragsarten und ein aktives Formular", () => {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM tickets WHERE status NOT IN ('geloest','geschlossen')").all();
  const violated = rows.filter((t) => ticketSla(t).worst === "verletzt");
  assert.ok(violated.length >= 1, "mindestens ein SLA-verletztes Ticket");
  const kinds = db.prepare("SELECT DISTINCT kind FROM contracts").all().map((r) => r.kind).sort();
  assert.deepEqual(kinds, ["einzelabrechnung", "flatrate", "stundenpaket"]);
  const withForm = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE form_enabled = 1 AND form_token IS NOT NULL").get().n;
  assert.equal(withForm, 1);
  const numbers = db.prepare("SELECT number FROM tickets ORDER BY number").all().map((r) => r.number);
  assert.equal(numbers[0], 1001);
  assert.equal(numbers[numbers.length - 1], 1010);
});

test("Seed legt Wartungspläne, Regeln und je einen Statuslink an — beim zweiten Lauf nichts doppelt", () => {
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recurring_tickets").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automations").get().n, 2);
  const plan = db.prepare("SELECT * FROM recurring_tickets WHERE title = ?").get("Monatliche Serverprüfung");
  assert.ok(plan.next_run_at > Date.now(), "der nächste Termin liegt in der Zukunft");
  assert.equal(JSON.parse(plan.checklist_json).length, 4);
  // Jedes Ticket hat einen eigenen Statuslink, keiner doppelt.
  const tokens = db.prepare("SELECT public_token FROM tickets").all().map((r) => r.public_token);
  assert.equal(tokens.filter(Boolean).length, 10);
  assert.equal(new Set(tokens).size, 10);
  const again = run();
  assert.equal(again.recurringCreated, 0);
  assert.equal(again.recurringExisting, 2);
  assert.equal(again.automationsCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recurring_tickets").get().n, 2);
});
