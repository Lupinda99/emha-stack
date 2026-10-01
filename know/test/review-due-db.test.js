// „Prüfung fällig“ gegen eine ECHTE Postgres-Datenbank (P8 "wissen-aus-ticket"): ein Eintrag aus
// einem Ticket erscheint sofort, ein gewöhnlicher neuer nicht; nach dem Prüfen gilt wieder das
// Intervall. Wertet genau die Fragmente aus lib/review-due.js aus, die server.js benutzt.
//
// Läuft nur mit KNOW_TEST_DATABASE_URL (Wegwerf-Datenbank) -- ohne wird übersprungen, wie
// customer-portal-db.test.js. Die Tabellen werden aus schema.sql neu aufgebaut; NIE gegen eine echte
// know-Datenbank richten.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { reviewDueSql } = require("../lib/review-due");

const DB_URL = process.env.KNOW_TEST_DATABASE_URL || "";
const skip = !DB_URL ? "KNOW_TEST_DATABASE_URL nicht gesetzt (Wegwerf-Postgres nötig)" : false;

let pool;
const ids = {};

async function insert({ title, ticketNumber = null, verified = false, ageMonths = 0 }) {
  const { rows } = await pool.query(
    `INSERT INTO entries (title, category, raw_input, ticket_number, created_at, last_verified_at)
     VALUES ($1, 'Sonstiges', 'roh', $2, now() - ($3 || ' months')::interval, CASE WHEN $4::boolean THEN now() ELSE NULL END) RETURNING id`,
    [title, ticketNumber, String(ageMonths), verified]
  );
  return rows[0].id;
}

async function dueIds() {
  const due = reviewDueSql(12);
  const { rows } = await pool.query(
    `SELECT e.id, ${due.dueSinceSql} AS due_since
     FROM entries e LEFT JOIN review_intervals ri ON ri.category = e.category
     WHERE ${due.whereSql}`
  );
  return rows.map((r) => r.id);
}

before(async () => {
  if (skip) return;
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: DB_URL });
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  ids.fresh = await insert({ title: "Neu, gewöhnlich" });
  ids.fromTicket = await insert({ title: "Neu, aus Ticket", ticketNumber: "1042" });
  ids.fromTicketVerified = await insert({ title: "Aus Ticket, geprüft", ticketNumber: "1043", verified: true });
  ids.old = await insert({ title: "Alt, nie geprüft", ageMonths: 14 });
});
after(async () => {
  if (pool) await pool.end();
});

test("Ticket-Eintrag ohne Prüfung ist sofort fällig, ein gewöhnlicher neuer nicht", { skip }, async () => {
  const due = await dueIds();
  assert.ok(due.includes(ids.fromTicket));
  assert.ok(!due.includes(ids.fresh));
});

test("geprüfter Ticket-Eintrag ist nicht fällig, ein alter ungeprüfter schon", { skip }, async () => {
  const due = await dueIds();
  assert.ok(!due.includes(ids.fromTicketVerified));
  assert.ok(due.includes(ids.old));
});

test("nach „Als geprüft markieren“ verschwindet der Ticket-Eintrag aus der Liste", { skip }, async () => {
  await pool.query("UPDATE entries SET last_verified_at = now(), last_verified_by = 'test' WHERE id = $1", [ids.fromTicket]);
  assert.ok(!(await dueIds()).includes(ids.fromTicket));
});

test("fällig seit: Ticket-Eintrag ab Erstelldatum", { skip }, async () => {
  const id = await insert({ title: "Zweiter Ticket-Eintrag", ticketNumber: "1044" });
  const due = reviewDueSql(12);
  const { rows } = await pool.query(
    `SELECT (${due.dueSinceSql}) = e.created_at AS ab_erstellung FROM entries e LEFT JOIN review_intervals ri ON ri.category = e.category WHERE e.id = $1`,
    [id]
  );
  assert.equal(rows[0].ab_erstellung, true);
});
