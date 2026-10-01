// "Wissen sichern?" (P8 "wissen-aus-ticket"): wann die Ticketakte nach dem Lösen/Schließen anbietet,
// einen Wissenseintrag vorzuschlagen -- Länge des Lösungstextes, Status, schon verknüpft, abgelehnt --
// und die Migration 49 (tickets.know_dismissed_at).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-know-prompt-"));
process.env.INTERNAL_SECRET = "test";

const { MIN_SOLUTION_CHARS, solutionText, shouldPromptKnow } = require("../lib/know-prompt");
const { getDb, MIGRATIONS } = require("../lib/db");

const LONG = "Der Trunk wurde im 3CX-Verwaltungsportal neu registriert, danach den Dienst neu gestartet und einen Testanruf geführt.";
const closed = (over = {}) => ({ status: "geloest", know_entry_id: null, know_dismissed_at: null, ...over });
const staff = (body, over = {}) => ({ author: "a.schmidt", origin: null, body, internal: false, ...over });

test("Schwelle ist 80 Zeichen", () => {
  assert.equal(MIN_SOLUTION_CHARS, 80);
});

test("Lösungstext: Kommentare der Mitarbeiter, getrimmt und zusammengesetzt", () => {
  assert.equal(solutionText([staff("  Neu gestartet.  "), staff("Danach ging es.")]), "Neu gestartet.\nDanach ging es.");
  assert.equal(solutionText([]), "");
  assert.equal(solutionText(null), "");
});

test("Lösungstext: Kunden-, Portal- und Automatik-Kommentare zählen nicht", () => {
  const comments = [
    staff("Behoben durch Neustart."),
    staff("Danke, hat geklappt, das war wirklich eine schnelle und freundliche Hilfe von euch!", { origin: "portal", author: "melder" }),
    staff("Mail von unbekanntem Absender, nicht verifiziert, aber sehr lang geschrieben um die Schwelle zu reißen.", { origin: "mail_unverified" }),
    staff("Automatisch angelegte Notiz der Automatik, die ebenfalls ziemlich lang ausfällt und nichts löst.", { author: "automatik" }),
  ];
  assert.equal(solutionText(comments), "Behoben durch Neustart.");
});

test("Anstoß: gelöst + langer Lösungstext + weder verknüpft noch abgelehnt", () => {
  assert.equal(shouldPromptKnow(closed(), [staff(LONG)]), true);
  assert.equal(shouldPromptKnow(closed({ status: "geschlossen" }), [staff(LONG)]), true);
});

test("Anstoß: Länge genau an der Schwelle", () => {
  assert.equal(shouldPromptKnow(closed(), [staff("x".repeat(79))]), false);
  assert.equal(shouldPromptKnow(closed(), [staff("x".repeat(80))]), true);
});

test("Anstoß: die Länge zählt über alle Kommentare zusammen", () => {
  assert.equal(shouldPromptKnow(closed(), [staff("a".repeat(40)), staff("b".repeat(40))]), true, "40 + 1 Zeilenumbruch + 40 = 81");
  assert.equal(shouldPromptKnow(closed(), [staff("a".repeat(30)), staff("b".repeat(30))]), false);
});

test("Anstoß: nur bei gelöst/geschlossen", () => {
  for (const status of ["neu", "offen", "wartet_kunde", ""]) {
    assert.equal(shouldPromptKnow(closed({ status }), [staff(LONG)]), false, status);
  }
});

test("Anstoß: nicht mit schon verknüpftem Wissenseintrag", () => {
  assert.equal(shouldPromptKnow(closed({ know_entry_id: 900 }), [staff(LONG)]), false);
});

test("Anstoß: nicht, wenn für dieses Ticket abgelehnt", () => {
  assert.equal(shouldPromptKnow(closed({ know_dismissed_at: 1760000000000 }), [staff(LONG)]), false);
});

test("Anstoß: ohne Kommentare oder nur mit kurzen Notizen kein Vorschlag", () => {
  assert.equal(shouldPromptKnow(closed(), []), false);
  assert.equal(shouldPromptKnow(closed(), [staff("Erledigt.")]), false);
  assert.equal(shouldPromptKnow(null, [staff(LONG)]), false);
});

test("Migration 49: Spalte know_dismissed_at, Versionsliste aufsteigend und ohne Doppel", () => {
  const db = getDb();
  const cols = db.prepare("PRAGMA table_info(tickets)").all().map((c) => c.name);
  assert.ok(cols.includes("know_dismissed_at"), "Spalte fehlt");
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 49").get());
  const list = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(list, [...list].sort((a, b) => a - b));
  assert.equal(new Set(list).size, list.length);
});

test("Migration 49: bestehende Tickets bleiben unberührt (NULL = nicht abgelehnt)", () => {
  const db = getDb();
  const now = Date.now();
  db.prepare("INSERT INTO customers (name, active, created_at) VALUES ('Prompt GmbH', 1, ?)").run(now);
  const customerId = db.prepare("SELECT id FROM customers WHERE name = 'Prompt GmbH'").get().id;
  db.prepare("INSERT INTO tickets (number, customer_id, title, status, created_at, updated_at) VALUES (9001, ?, 'Alt', 'geloest', ?, ?)").run(customerId, now, now);
  assert.equal(db.prepare("SELECT know_dismissed_at AS d FROM tickets WHERE number = 9001").get().d, null);
});
