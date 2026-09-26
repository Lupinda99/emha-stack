const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-seed-"));

const { getDb } = require("../lib/db");
const { run, DEMO_CUSTOMERS } = require("../seed-demo");
const { computeCompleteness } = require("../lib/completeness");

function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

test("--dry-run zählt, schreibt aber nichts", () => {
  const db = getDb();
  const summary = run({ dryRun: true });
  assert.equal(summary.customersCreated, 3);
  assert.equal(summary.contactsCreated, 10);
  assert.equal(count(db, "customers"), 0);
});

test("erster Lauf legt alles an, zweiter Lauf ändert nichts", () => {
  const db = getDb();
  const first = run();
  assert.equal(first.customersCreated, 3);
  assert.equal(first.customersExisting, 0);

  const names = db.prepare("SELECT name FROM customers ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(names, ["Kanzlei Muster & Partner", "Musterbau GmbH", "Zahnarztpraxis Dr. Beispiel"]);

  const load = (name) => {
    const c = db.prepare("SELECT * FROM customers WHERE name = ?").get(name);
    return {
      contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ?").all(c.id),
      systems: db.prepare("SELECT * FROM systems WHERE customer_id = ?").all(c.id),
      scenarios: db.prepare("SELECT * FROM scenarios WHERE customer_id = ?").all(c.id),
      meta: db.prepare("SELECT * FROM handbook_meta WHERE customer_id = ?").get(c.id),
    };
  };
  const musterbau = computeCompleteness(load("Musterbau GmbH"));
  assert.equal(musterbau.percent, 100, "Musterbau ist vollständig");
  // E1: Musterbau ist freigegeben, und die Freigabe entspricht dem angelegten Stand.
  const releases = require("../lib/releases");
  const mb = db.prepare("SELECT * FROM customers WHERE name = ?").get("Musterbau GmbH");
  const rel = db.prepare("SELECT * FROM handbook_releases WHERE customer_id = ?").all(mb.id);
  assert.equal(rel.length, 1);
  assert.equal(rel[0].version_label, "2.1");
  // Prüfsumme wie der Server (lib/content.js) — seit emergency-tiefe inkl. Meldepflichten/Alarmierung/Prozesse.
  const data = require("../lib/content").createContentLoader(db).load(mb.id);
  assert.equal(releases.releaseStatus(rel[0], releases.contentHash({ customer: mb, ...data })).current, true);
  const praxis = computeCompleteness(load("Zahnarztpraxis Dr. Beispiel"));
  assert.ok(praxis.percent >= 50 && praxis.percent <= 70, `Praxis etwa 60 %, ist ${praxis.percent}`);
  const kanzlei = load("Kanzlei Muster & Partner");
  assert.equal(kanzlei.systems.length, 0);
  assert.equal(kanzlei.scenarios.length, 0);
  assert.equal(kanzlei.contacts.length, 2);
  assert.ok(kanzlei.meta, "Meta-Zeile existiert auch ohne Angaben");

  const before = { customers: count(db, "customers"), contacts: count(db, "contacts"), systems: count(db, "systems"), scenarios: count(db, "scenarios"), revisions: count(db, "revisions") };
  const second = run();
  assert.equal(second.customersCreated, 0);
  assert.equal(second.customersExisting, DEMO_CUSTOMERS.length);
  assert.deepEqual({ customers: count(db, "customers"), contacts: count(db, "contacts"), systems: count(db, "systems"), scenarios: count(db, "scenarios"), revisions: count(db, "revisions") }, before);
});

test("Teilzustand: fehlender Demo-Kunde wird nachgelegt, manuell angelegter Namensvetter bleibt unangetastet", () => {
  const db = getDb();
  const kanzlei = db.prepare("SELECT id FROM customers WHERE name = ?").get("Kanzlei Muster & Partner");
  db.prepare("DELETE FROM customers WHERE id = ?").run(kanzlei.id);
  assert.equal(count(db, "customers"), 2);

  const refill = run();
  assert.equal(refill.customersCreated, 1);
  assert.equal(refill.customersExisting, 2);
  assert.equal(count(db, "customers"), 3);

  // Kunde mit Demo-Namen, aber ohne Meta-Zeile und ohne Kontakte (z. B. von Hand angelegt): der Seed
  // erkennt ihn am Namen, schreibt nichts hinein und bricht nicht ab.
  const again = db.prepare("SELECT id FROM customers WHERE name = ?").get("Kanzlei Muster & Partner");
  db.prepare("DELETE FROM customers WHERE id = ?").run(again.id);
  const manualId = Number(db.prepare("INSERT INTO customers (name, address, notes, created_at) VALUES (?, '', '', ?)").run("Kanzlei Muster & Partner", Date.now()).lastInsertRowid);
  const third = run();
  assert.equal(third.customersCreated, 0);
  assert.equal(third.customersExisting, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(manualId).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM handbook_meta WHERE customer_id = ?").get(manualId).n, 0);
});

test("Demo-Telefonnummern sind erfunden (0800/07xx/08xx/01xx-Muster, .example-Domains)", () => {
  for (const c of DEMO_CUSTOMERS) {
    for (const k of c.contacts) {
      assert.match(k.phone, /^(0800|07\d\d|08\d\d|01\d\d) /, `${k.phone}`);
      if (k.email) assert.match(k.email, /\.example$/);
    }
  }
});

test("emergency-tiefe: Musterbau mit Einstufung, Matrix, Alarmierung, Prozessen, Übungen; Freigabe bleibt aktuell; Ergänzung idempotent", () => {
  const db = getDb();
  const releases = require("../lib/releases");
  const { createContentLoader } = require("../lib/content");
  const content = createContentLoader(db);
  const mb = db.prepare("SELECT * FROM customers WHERE name = ?").get("Musterbau GmbH");
  const full = content.load(mb.id);
  assert.equal(full.profile.nis2_class, "wichtig");
  assert.equal(full.duties.length, 8);
  assert.equal(full.alarm.find((l) => l.level === "notfall").chain.length, 3);
  assert.equal(full.processes.length, 2);
  assert.ok(full.processLinks.length >= 5);
  assert.equal(full.exercises.length, 2);
  const comp = computeCompleteness({ ...full, release: null });
  assert.equal(comp.items.find((i) => i.key === "bia_process").ok, true);
  assert.equal(comp.items.find((i) => i.key === "exercise_recent").ok, true);
  const latest = () => db.prepare("SELECT * FROM handbook_releases WHERE customer_id = ? ORDER BY version_no DESC, id DESC LIMIT 1").get(mb.id);
  assert.equal(releases.releaseStatus(latest(), releases.contentHash({ customer: mb, ...content.load(mb.id) })).current, true);

  // Bestehender Demo-Kunde ohne BSI-Daten (Stand vor dem Deploy): wird ergänzt, Freigabe neu.
  for (const t of ["notification_profile", "notification_duties", "alarm_chain", "alarm_levels", "processes", "exercises"]) db.prepare(`DELETE FROM ${t} WHERE customer_id = ?`).run(mb.id);
  const before = latest().version_no;
  const hash = releases.contentHash({ customer: mb, ...content.load(mb.id) });
  db.prepare("UPDATE handbook_releases SET content_hash = ? WHERE id = ?").run(hash, latest().id); // war aktuell
  assert.equal(run({ dryRun: true }).bsiAdded, 1);
  assert.equal(run().bsiAdded, 1);
  assert.ok(latest().version_no > before, "neue Demo-Freigabe");
  assert.equal(latest().note, "Demo-Freigabe (BSI-Ergänzung)");
  assert.equal(releases.releaseStatus(latest(), releases.contentHash({ customer: mb, ...content.load(mb.id) })).current, true);
  assert.equal(run().bsiAdded, 0, "zweiter Lauf ergänzt nichts");
});
