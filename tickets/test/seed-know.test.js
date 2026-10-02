// Live-Check 2026-10-01: Demo-Ticket T-1005 verwies auf know-Eintrag 47, den es nicht gab (der Verweis
// stand in der Datenbank, nicht im Seed), und kein Eintrag hatte ein verknüpftes Ticket — der Chip
// „Verknüpft“ an den Wissenseinträgen blieb überall leer. Der Seed verknüpft jetzt ein Demo-Ticket mit dem
// passenden Demo-Eintrag von know, aber nur, wenn es ihn gibt: die Liste holt der Aufruf vorab aus know
// (Suche nach dem Titel des know-Seeds), ohne Treffer gibt es keinen Verweis. Idempotent, `--dry-run`
// schreibt nichts, ein Ticket, das nicht dem Demo-Text entspricht, bleibt unberührt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-seed-know-"));
process.env.INTERNAL_SECRET = "test";

const SEED = require("../seed-demo");
const { run } = SEED;
const { getDb } = require("../lib/db");

const TITLE = "Drucker im Bauleiterbüro druckt nicht";
const ENTRY = "Drucker druckt nicht mehr (Druckaufträge stapeln sich)";
const ENTRIES = [
  { id: 41, title: "Outlook startet nicht mehr", url: "https://know.example.test/?entry=41" },
  { id: 42, title: ENTRY, url: "https://know.example.test/?entry=42" },
];
const row = () => getDb().prepare("SELECT id, know_entry_id, know_entry_url, description FROM tickets WHERE title = ?").get(TITLE);
const knowEvents = (id) => getDb().prepare("SELECT COUNT(*) AS n FROM ticket_events WHERE ticket_id = ? AND kind = 'know_entry'").get(id).n;

test("Ohne Liste aus know oder ohne passenden Titel bleibt das Demo-Ticket ohne Verweis", () => {
  assert.equal(run({}).knowLinksSet, 0);
  assert.equal(row().know_entry_id, null);
  assert.equal(run({ knowEntries: null }).knowLinksSet, 0);
  assert.equal(run({ knowEntries: [] }).knowLinksSet, 0);
  assert.equal(run({ knowEntries: [ENTRIES[0]] }).knowLinksSet, 0, "know ist da, hat den Drucker-Eintrag aber nicht");
  assert.equal(row().know_entry_id, null, "nie ein Verweis ins Leere");
});

test("Trockenlauf zählt, schreibt aber nichts", () => {
  assert.equal(run({ dryRun: true, knowEntries: ENTRIES }).knowLinksSet, 1);
  assert.equal(row().know_entry_id, null);
});

test("Mit dem Demo-Eintrag aus know: Verweis auf Eintrag und Adresse (Groß/klein egal), sonst nichts", () => {
  const s = run({ knowEntries: ENTRIES.map((e) => ({ ...e, title: e.title.toUpperCase() })) });
  assert.equal(s.knowLinksSet, 1);
  const t = row();
  assert.equal(t.know_entry_id, 42);
  assert.equal(t.know_entry_url, "https://know.example.test/?entry=42");
  assert.equal(knowEvents(t.id), 0, "kein Verlaufseintrag „als Wissensartikel übernommen“ — der Eintrag stammt nicht aus dem Ticket");
  const others = getDb().prepare("SELECT COUNT(*) AS n FROM tickets WHERE know_entry_id IS NOT NULL").get().n;
  assert.equal(others, 1, "kein weiteres Demo-Ticket ist verknüpft (die gelösten behalten die Karte „Wissen sichern?“)");
});

test("Idempotent: ein zweiter Lauf ändert nichts", () => {
  const before = JSON.stringify(row());
  assert.equal(run({ knowEntries: ENTRIES }).knowLinksSet, 0);
  assert.equal(JSON.stringify(row()), before);
});

test("Ein Verweis auf einen Eintrag, den es nicht gibt (47), wird durch den vorhandenen Demo-Eintrag ersetzt — ohne Liste bleibt er", () => {
  const db = getDb();
  db.prepare("UPDATE tickets SET know_entry_id = 47, know_entry_url = 'https://know.example.test/?entry=47' WHERE title = ?").run(TITLE);
  assert.equal(run({ knowEntries: null }).knowLinksSet, 0);
  assert.equal(row().know_entry_id, 47, "know nicht erreichbar: nichts raten, nichts ändern");
  assert.equal(run({ knowEntries: [ENTRIES[0]] }).knowLinksSet, 0);
  assert.equal(row().know_entry_id, 47, "kein passender Demo-Eintrag: unverändert");
  assert.equal(run({ knowEntries: ENTRIES }).knowLinksSet, 1);
  assert.equal(row().know_entry_id, 42);
  assert.equal(row().know_entry_url, "https://know.example.test/?entry=42");
});

test("Ein Ticket, das nicht mehr dem Demo-Text entspricht, fasst der Seed nicht an", () => {
  const db = getDb();
  db.prepare("UPDATE tickets SET know_entry_id = NULL, know_entry_url = NULL, description = 'echte Beschreibung' WHERE title = ?").run(TITLE);
  assert.equal(run({ knowEntries: ENTRIES }).knowLinksSet, 0);
  assert.equal(row().know_entry_id, null);
});

test("Die Titel der Verknüpfungen sind Einträge, die der know-Seed anlegt (Wortlaut in tickets/seed-demo.js)", () => {
  assert.ok(SEED.DEMO_KNOW_TICKETS.length >= 1);
  for (const spec of SEED.DEMO_KNOW_TICKETS) {
    assert.ok(SEED.demoTickets().some((t) => t.customer === spec.customer && t.title === spec.title), `Demo-Ticket ${spec.title}`);
    assert.ok(spec.entry.length > 5);
  }
});
