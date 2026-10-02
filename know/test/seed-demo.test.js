const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDemoEntries, runSeed, insertIfNew } = require("../seed-demo");

// Wichtig: require("../seed-demo") allein darf keine DB-Verbindung aufbauen (pg wird im Skript
// erst innerhalb von main()/nur im Nicht-Dry-Run-Zweig geladen) -- sonst würde schon dieses Require
// ohne laufende Datenbank fehlschlagen. Der Test hier ruft nie main() auf, nur die reinen
// Datenfunktionen.

test("buildDemoEntries liefert rund 10 allgemeine IT-Support-Einträge mit vollständigen Feldern", () => {
  const entries = buildDemoEntries();
  assert.ok(entries.length >= 8 && entries.length <= 12, `erwartet ~10 Einträge, war ${entries.length}`);
  for (const e of entries) {
    assert.equal(typeof e.title, "string");
    assert.ok(e.title.length > 0);
    assert.equal(typeof e.category, "string");
    assert.ok(Array.isArray(e.tags));
    assert.ok(e.tags.length >= 3 && e.tags.length <= 6, `${e.title}: erwartet 3-6 Tags, war ${e.tags.length}`);
    assert.equal(typeof e.context, "string");
    assert.ok(e.context.length > 0);
    assert.ok(Array.isArray(e.solution_steps));
    assert.ok(e.solution_steps.length > 0);
    // Genau ein Eintrag trägt den Kundenbezug (Musterbau GmbH, siehe seed-demo-kundenbezug.test.js),
    // alle anderen sind allgemein.
    if (e.title === "Drucker druckt nicht mehr (Druckaufträge stapeln sich)") {
      assert.equal(e.visibility, "kunde");
      assert.equal(e.customer, "Musterbau GmbH");
    } else {
      assert.equal(e.visibility, "intern");
      assert.equal(e.customer, "");
    }
    assert.equal(typeof e.template, "string");
  }
});

test("buildDemoEntries hat eindeutige Titel (case-insensitive)", () => {
  const entries = buildDemoEntries();
  const lower = entries.map((e) => e.title.toLowerCase());
  assert.equal(new Set(lower).size, lower.length);
});

test("runSeed mit dryRun braucht keinen pool und liefert nur die Titelliste", async () => {
  const result = await runSeed(null, { dryRun: true });
  assert.equal(result.dryRun, true);
  const entries = buildDemoEntries();
  assert.deepEqual(result.titles, entries.map((e) => e.title));
});

// Postgres-App (siehe Rahmen-Vorgabe D): kein echter DB-Test hier, aber insertIfNew wird gegen ein
// minimales Fake-Pool geprüft, das dieselbe Query-Schnittstelle wie `pg` bereitstellt -- so ist
// zumindest die Insert-/Duplikat-Logik ohne echte Datenbank abgedeckt.
function makeFakePool(existingTitlesLower) {
  const inserted = [];
  return {
    inserted,
    async query(sql, params) {
      if (sql.includes("SELECT 1 FROM entries")) {
        const title = String(params[0]).toLowerCase();
        return { rows: existingTitlesLower.has(title) ? [{ "?column?": 1 }] : [] };
      }
      if (sql.includes("INSERT INTO entries")) {
        inserted.push(params);
        return { rows: [] };
      }
      throw new Error(`unerwartete Query im Fake-Pool: ${sql}`);
    },
  };
}

test("insertIfNew legt einen neuen Titel an", async () => {
  const pool = makeFakePool(new Set());
  const [entry] = buildDemoEntries();
  const created = await insertIfNew(pool, entry);
  assert.equal(created, true);
  assert.equal(pool.inserted.length, 1);
  assert.equal(pool.inserted[0][0], entry.title);
});

test("insertIfNew überspringt einen bereits vorhandenen Titel (case-insensitive) und ändert ihn nicht", async () => {
  const [entry] = buildDemoEntries();
  const pool = makeFakePool(new Set([entry.title.toLowerCase()]));
  const created = await insertIfNew(pool, entry);
  assert.equal(created, false);
  assert.equal(pool.inserted.length, 0);
});

test("runSeed (ohne dryRun) ist idempotent: zweiter Lauf gegen den bereits gefüllten Fake-Pool legt nichts mehr an", async () => {
  const entries = buildDemoEntries();
  const existing = new Set();
  const pool = makeFakePool(existing);
  const first = await runSeed(pool, { dryRun: false });
  assert.equal(first.created, entries.length);
  assert.equal(first.skipped, 0);

  // Fake-Pool so tun lassen, als wären jetzt alle Titel schon vorhanden (wie nach einem echten
  // ersten Lauf) -- der zweite Aufruf darf dann nichts mehr einfügen.
  for (const e of entries) existing.add(e.title.toLowerCase());
  const second = await runSeed(pool, { dryRun: false });
  assert.equal(second.created, 0);
  assert.equal(second.skipped, entries.length);
});
