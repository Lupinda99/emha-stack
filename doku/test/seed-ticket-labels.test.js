"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Demo-Seed enthält keine erfundenen Ticketnummern mehr", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "seed-demo-rmm.js"), "utf8");
  assert.doesNotMatch(src, /T-2026-04\d\d/);
});

test("runTicketLabelFix: bereinigt nur Demo-Kunden, nur Alarme ohne echte Ticket-URL", async () => {
  const { runTicketLabelFix } = require("../seed-demo");
  const calls = [];
  const pool = { async query(sql, params) { calls.push({ sql, params }); return { rowCount: calls.length === 1 ? 2 : 0 }; } };
  await runTicketLabelFix(pool);
  assert.equal(calls.length, 3);
  assert.match(calls[0].sql, /UPDATE rmm_alerts SET ticket_label = ''.*COALESCE\(ticket_url, ''\) = ''/s);
  assert.match(calls[1].sql, /UPDATE rmm_incidents SET ticket_label = ''/);
  assert.match(calls[2].sql, /DELETE FROM rmm_incident_events WHERE kind = 'ticket'/);
  for (const c of calls) assert.match(c.sql, /audit_log a WHERE a\.customer_id = c\.id/);
  assert.deepEqual(calls[0].params[1], ["T-2026-0417", "T-2026-0421"]);
});
