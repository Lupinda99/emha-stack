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

test("--dry-run schreibt nichts", () => {
  const db = getDb();
  const summary = run({ dryRun: true });
  assert.equal(summary.customersCreated, 3);
  assert.equal(summary.ticketsCreated, 10);
  assert.equal(counts(db).customers, 0);
});

test("Seed ist idempotent: zweiter Lauf legt nichts doppelt an", () => {
  const db = getDb();
  const first = run();
  assert.equal(first.customersCreated, 3);
  assert.equal(first.contractsCreated, 3);
  assert.equal(first.ticketsCreated, 10);
  const after1 = counts(db);
  assert.equal(after1.customers, 3);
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
