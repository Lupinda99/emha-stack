const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Eigene, isolierte SQLite-Datei/eigenes Verzeichnis statt des echten /data/library-Pfads —
// SPEAK_LIBRARY_DIR wird von seed-demo.js beim ersten require gelesen, muss also vor dem require
// unten gesetzt sein.
process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-seed-demo-"));

const { createDb } = require("../db");
const { buildDemoData, runSeed, findCustomer, findLibraryItemByName, LIBRARY_DIR, DB_PATH } = require("../seed-demo");

const DEMO_CUSTOMERS = buildDemoData();
const ANNOUNCEMENTS_PER_CUSTOMER = 2; // Begrüßung, Außerhalb der Geschäftszeiten

// Stub statt echtem Piper/ffmpeg — der Testlauf braucht keine Binärdateien, prüft aber, dass die
// Pipeline mit genau den erwarteten Optionen (Engine "piper", die im Image vorhandene Stimme)
// aufgerufen wird, und legt eine Platzhalter-Datei an derselben Stelle ab wie die echte Synthese.
function makeSynthStub() {
  const calls = [];
  return {
    calls,
    async synthesizePhoneAnnouncement(opts, finalPath) {
      calls.push({ opts, finalPath });
      fs.writeFileSync(finalPath, "stub-wav-bytes");
      return { codec_name: "pcm_s16le", sample_rate: "8000", channels: 1 };
    },
  };
}

test("--dry-run reports what would be created without writing anything", async () => {
  const db = createDb(DB_PATH);
  const synth = makeSynthStub();
  const summary = await runSeed(db, synth, { dryRun: true });

  assert.equal(summary.customersCreated, DEMO_CUSTOMERS.length);
  assert.equal(summary.announcementsCreated, DEMO_CUSTOMERS.length * ANNOUNCEMENTS_PER_CUSTOMER);
  assert.equal(synth.calls.length, 0, "dry-run darf keine Audiosynthese auslösen");

  for (const c of DEMO_CUSTOMERS) {
    assert.equal(findCustomer(db, c.name), undefined, "dry-run darf keinen Kunden anlegen");
  }
});

test("first real run creates all demo data with rendered audio, second run is a no-op", async () => {
  const db = createDb(DB_PATH);
  const synth = makeSynthStub();

  const first = await runSeed(db, synth, { dryRun: false });
  assert.equal(first.customersCreated, DEMO_CUSTOMERS.length);
  assert.equal(first.announcementsCreated, DEMO_CUSTOMERS.length * ANNOUNCEMENTS_PER_CUSTOMER);
  assert.equal(synth.calls.length, DEMO_CUSTOMERS.length * ANNOUNCEMENTS_PER_CUSTOMER);
  for (const call of synth.calls) {
    assert.equal(call.opts.engine, "piper");
    assert.equal(call.opts.voice, "de_DE-thorsten-high");
  }

  for (const c of DEMO_CUSTOMERS) {
    const customer = findCustomer(db, c.name);
    assert.ok(customer, `Kunde ${c.name} wurde angelegt`);
    for (const ann of c.announcements) {
      const item = findLibraryItemByName(db, customer.id, ann.title);
      assert.ok(item, `Ansage "${ann.title}" für ${c.name} wurde angelegt`);
      assert.equal(item.text, ann.text);
      assert.equal(item.engine, "piper");
      assert.ok(item.tags.includes("demo"));
      assert.ok(fs.existsSync(path.join(LIBRARY_DIR, `${item.id}.wav`)), "WAV-Datei wurde geschrieben");
    }
  }

  const customersBefore = db.prepare("SELECT COUNT(*) as n FROM customers").get().n;
  const libraryBefore = db.prepare("SELECT COUNT(*) as n FROM library").get().n;

  const second = await runSeed(db, synth, { dryRun: false });
  assert.equal(second.customersCreated, 0);
  assert.equal(second.customersExisting, DEMO_CUSTOMERS.length);
  assert.equal(second.announcementsCreated, 0);
  assert.equal(second.announcementsExisting, DEMO_CUSTOMERS.length * ANNOUNCEMENTS_PER_CUSTOMER);
  // Kein zusätzlicher Synth-Aufruf beim zweiten Lauf.
  assert.equal(synth.calls.length, DEMO_CUSTOMERS.length * ANNOUNCEMENTS_PER_CUSTOMER);

  assert.equal(db.prepare("SELECT COUNT(*) as n FROM customers").get().n, customersBefore, "Bestand unverändert");
  assert.equal(db.prepare("SELECT COUNT(*) as n FROM library").get().n, libraryBefore, "Bestand unverändert");
});
