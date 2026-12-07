// P16 csat: Demo-Daten der Zufriedenheit im Seed (seed-demo.js) -- idempotent, --dry-run schreibt
// nichts, der Demo-Kunde Musterbau bekommt den Schalter und eine schlechte Bewertung für die Attention.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-csat-seed-"));
process.env.INTERNAL_SECRET = "test";

const { run } = require("../seed-demo");
const { getDb } = require("../lib/db");
const CSAT = require("../lib/csat");

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test("--dry-run: meldet die Demo-Bewertungen, schreibt aber nichts", () => {
  const db = getDb();
  const summary = run({ dryRun: true });
  assert.ok(summary.csatRatingsCreated >= 4, "Trockenlauf zählt die noch nicht vorhandenen Demo-Bewertungen");
  assert.equal(count(db, "ticket_ratings"), 0);
  assert.equal(count(db, "csat_requests"), 0);
});

test("Seed legt Bewertungen an, schaltet die Abfrage beim Demo-Kunden ein und ist idempotent", () => {
  const db = getDb();
  const first = run();
  assert.ok(first.csatRatingsCreated >= 4);
  const ratings = count(db, "ticket_ratings");
  assert.equal(ratings, first.csatRatingsCreated);
  const musterbau = db.prepare("SELECT * FROM customers WHERE name = 'Musterbau GmbH'").get();
  assert.equal(musterbau.csat_enabled, 1);
  assert.equal(db.prepare("SELECT csat_enabled FROM customers WHERE name = 'Kanzlei Muster & Partner'").get().csat_enabled, 0, "nur der Portal-Demo-Kunde");
  // jede Bewertung gehört zu einem erledigten Ticket und trägt den Zuständigen
  const rows = db.prepare("SELECT r.score, r.assignee, t.status FROM ticket_ratings r JOIN tickets t ON t.id = r.ticket_id").all();
  assert.ok(rows.every((r) => ["geloest", "geschlossen"].includes(r.status) && r.score >= 1 && r.score <= 5));
  assert.ok(rows.some((r) => CSAT.isBad(r.score)), "mindestens eine schlechte Bewertung für die Attention Queue");
  assert.ok(rows.every((r) => r.assignee), "Zuständiger gesetzt");
  // eine Abfrage zu einem geschlossenen Demo-Ticket
  assert.ok(count(db, "csat_requests") >= 1);
  // zweiter Lauf: nichts doppelt, der Schalter bleibt, wie er ist
  db.prepare("UPDATE customers SET csat_enabled = 0 WHERE id = ?").run(musterbau.id);
  const second = run();
  assert.equal(second.csatRatingsCreated || 0, 0);
  assert.equal(count(db, "ticket_ratings"), ratings);
  assert.equal(db.prepare("SELECT csat_enabled FROM customers WHERE id = ?").get(musterbau.id).csat_enabled, 0, "ein bewusst ausgeschalteter Schalter wird nicht wieder angeschaltet");
});

test("Demo-Auswertung: Durchschnitt, Antwortquote und Attention stehen nach dem Seed bereit", () => {
  const db = getDb();
  const s = CSAT.summary(db, { scope: SYSTEM, startMs: Date.now() - 90 * 86400000, endMs: Date.now() + 86400000 });
  assert.ok(s.ratings >= 4);
  assert.ok(s.average >= 1 && s.average <= 5);
  assert.ok(s.technicians.length >= 2, "beide Demo-Techniker kommen vor");
  assert.ok(s.requests >= 1 && s.responseRate !== null);
  const CONSOLE = require("../lib/console");
  const items = CONSOLE.attentionItems(db, { scope: SYSTEM, now: Date.now(), baseUrl: "https://tickets.example.test" }).filter((i) => i.id.startsWith("tickets:csat:"));
  assert.ok(items.length >= 1);
});
