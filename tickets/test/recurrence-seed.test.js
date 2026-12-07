// Paket D2 wiederkehrend (2026-10-01): Demo-Daten — drei gleichartige Tickets der Musterbau GmbH
// und ein Demo-Alarm, der dreimal ausgelöst hat; daraus zwei Muster. Idempotent, --dry-run schreibt nichts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-recseed-"));
process.env.INTERNAL_SECRET = "test";

const { run, DEMO_RECURRENCE } = require("../seed-demo");
const { getDb } = require("../lib/db");
const R = require("../lib/recurrence");

const count = (db, sql) => db.prepare(sql).get().n;

test("Demo „Wiederkehrend“: --dry-run zählt, schreibt aber nichts", () => {
  const db = getDb();
  const s = run({ dryRun: true });
  assert.equal(s.recurrenceTicketsCreated, DEMO_RECURRENCE.similar.length + 1);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM ticket_recurrences"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM ticket_alerts"), 0);
});

test("Demo „Wiederkehrend“: drei gleichartige Tickets + ein Alarm 3× ergeben zwei Muster, zweiter Lauf legt nichts an", () => {
  const db = getDb();
  const first = run();
  assert.equal(first.recurrenceTicketsCreated, 4);
  assert.equal(first.recurrencesCreated, 2);
  const musterbau = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  const rows = R.listRecurrences(db, { scope: SYSTEM, customerId: musterbau });
  assert.deepEqual(rows.map((r) => r.kind).sort(), ["alarm", "anfrage"]);
  const alarm = rows.find((r) => r.kind === "alarm");
  assert.equal(alarm.count, 3);
  assert.equal(alarm.key, `doku-rmm|${DEMO_RECURRENCE.alarm.externalId}`);
  const desk = rows.find((r) => r.kind === "anfrage");
  assert.equal(desk.count, 3);
  assert.equal(desk.category, "Störung");
  // Alarm-Ticket: Kategorie Alarm, Quelle Monitoring, im Portal verborgen, zwei „erneut ausgelöst“.
  const t = db.prepare("SELECT * FROM tickets WHERE title = ? AND customer_id = ?").get(DEMO_RECURRENCE.alarm.title, musterbau);
  assert.equal(t.category, "Alarm");
  assert.equal(t.source, "monitoring");
  assert.equal(t.portal_hidden, 1);
  assert.equal(count(db, `SELECT COUNT(*) AS n FROM ticket_events WHERE ticket_id = ${t.id} AND kind = 'alarm_erneut'`), 2);

  const before = {
    tickets: count(db, "SELECT COUNT(*) AS n FROM tickets"),
    alerts: count(db, "SELECT COUNT(*) AS n FROM ticket_alerts"),
    recurrences: db.prepare("SELECT * FROM ticket_recurrences ORDER BY id").all(),
  };
  const second = run();
  assert.equal(second.recurrenceTicketsCreated, 0);
  assert.equal(second.recurrencesCreated, 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM tickets"), before.tickets);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM ticket_alerts"), before.alerts);
  assert.deepEqual(db.prepare("SELECT * FROM ticket_recurrences ORDER BY id").all(), before.recurrences);
});
