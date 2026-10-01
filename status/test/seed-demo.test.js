const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Eigene, isolierte SQLite-Datei statt des echten /data-Pfads — STATUS_DATA_DIR wird von
// lib/db.js beim ersten require gelesen, muss also vor dem require unten gesetzt sein.
process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-seed-demo-"));

const { getDb } = require("../lib/db");
const { run, DEMO_CUSTOMERS, demoMonitors, HEARTBEAT_NAME } = require("../seed-demo");

const MONITORS_PER_CUSTOMER = demoMonitors().length; // Website, Mailserver, Zertifikat, Blacklist, Domain, E-Mail-Sicherheit, DNS-Änderung, SMTP

test("--dry-run reports what would be created without writing anything", async () => {
  const db = getDb();
  const summary = await run({ dryRun: true });
  assert.equal(summary.customersCreated, DEMO_CUSTOMERS.length);
  assert.equal(summary.monitorsCreated, DEMO_CUSTOMERS.length * MONITORS_PER_CUSTOMER);
  assert.equal(summary.heartbeatsCreated, DEMO_CUSTOMERS.length);
  assert.equal(summary.pagesCreated, DEMO_CUSTOMERS.length);

  for (const c of DEMO_CUSTOMERS) {
    const row = db.prepare("SELECT * FROM customers WHERE name = ?").get(c.name);
    assert.equal(row, undefined, "dry-run darf keinen Kunden anlegen");
  }
});

test("first real run creates all demo data, second run is a no-op", async () => {
  const db = getDb();

  const first = await run({ dryRun: false });
  assert.equal(first.customersCreated, DEMO_CUSTOMERS.length);
  assert.equal(first.monitorsCreated, DEMO_CUSTOMERS.length * MONITORS_PER_CUSTOMER);
  assert.equal(first.heartbeatsCreated, DEMO_CUSTOMERS.length);
  assert.equal(first.pagesCreated, DEMO_CUSTOMERS.length);

  for (const c of DEMO_CUSTOMERS) {
    const customer = db.prepare("SELECT * FROM customers WHERE name = ?").get(c.name);
    assert.ok(customer, `Kunde ${c.name} wurde angelegt`);

    const monitors = db.prepare("SELECT * FROM monitors WHERE customer_id = ?").all(customer.id);
    assert.equal(monitors.length, MONITORS_PER_CUSTOMER + 1); // + Backup-Heartbeat

    const heartbeat = monitors.find((m) => m.name === HEARTBEAT_NAME);
    assert.ok(heartbeat, "Backup-Heartbeat wurde angelegt");
    assert.equal(heartbeat.kind, "heartbeat");
    assert.equal(heartbeat.active, 0, "Backup-Heartbeat startet inaktiv");

    const page = db.prepare("SELECT * FROM public_pages WHERE customer_id = ?").get(customer.id);
    assert.ok(page, "öffentliche Statusseite wurde angelegt");
    assert.equal(page.title, c.publicTitle);
    const links = db.prepare("SELECT * FROM public_page_monitors WHERE public_page_id = ?").all(page.id);
    assert.equal(links.length, MONITORS_PER_CUSTOMER, "Statusseite zeigt alle aktiven Demo-Monitore, nicht den Heartbeat");
  }

  const customersBefore = db.prepare("SELECT COUNT(*) as n FROM customers").get().n;
  const monitorsBefore = db.prepare("SELECT COUNT(*) as n FROM monitors").get().n;
  const pagesBefore = db.prepare("SELECT COUNT(*) as n FROM public_pages").get().n;

  const second = await run({ dryRun: false });
  assert.equal(second.customersCreated, 0);
  assert.equal(second.customersExisting, DEMO_CUSTOMERS.length);
  assert.equal(second.monitorsCreated, 0);
  assert.equal(second.monitorsExisting, DEMO_CUSTOMERS.length * MONITORS_PER_CUSTOMER);
  assert.equal(second.heartbeatsCreated, 0);
  assert.equal(second.heartbeatsExisting, DEMO_CUSTOMERS.length);
  assert.equal(second.pagesCreated, 0);
  assert.equal(second.pagesExisting, DEMO_CUSTOMERS.length);

  assert.equal(db.prepare("SELECT COUNT(*) as n FROM customers").get().n, customersBefore, "Bestand unverändert");
  assert.equal(db.prepare("SELECT COUNT(*) as n FROM monitors").get().n, monitorsBefore, "Bestand unverändert");
  assert.equal(db.prepare("SELECT COUNT(*) as n FROM public_pages").get().n, pagesBefore, "Bestand unverändert");
  assert.equal(second.portalMarked, 0, "Portal-Markierung idempotent");
});

test("P9: genau zwei Musterbau-Monitore erscheinen im Kundenportal, mit Anzeigenamen", () => {
  const db = getDb();
  const visible = db.prepare("SELECT m.name, m.portal_name, c.name AS customer FROM monitors m JOIN customers c ON c.id = m.customer_id WHERE m.portal_visible = 1 ORDER BY m.name").all();
  assert.deepEqual(visible, [
    { name: "Mailserver", portal_name: "E-Mail-Server", customer: "Musterbau GmbH" },
    { name: "Website", portal_name: "Website", customer: "Musterbau GmbH" },
  ]);
});

test("Musterbau bekommt Verfügbarkeitsverlauf und zwei Störungen im Vormonat (Kundenbericht), zweiter Lauf ändert nichts", async () => {
  const db = getDb();
  const MR = require("../lib/monthly-report");
  const A = require("../lib/availability");
  const muster = db.prepare("SELECT id, central_id, name FROM customers WHERE name = 'Musterbau GmbH'").get();
  const key = MR.previousMonthKey();
  const b = MR.berlinMonthBounds(key);
  A.setWatermark(db, Date.now()); // wie nach dem ersten Verdichtungslauf: Stundenzeilen vor „jetzt“ zählen
  const r = MR.buildMonthlyAvailability(db, muster, key);
  assert.deepEqual(r.monitors.map((m) => m.name), ["Mailserver", "Website"]);
  for (const m of r.monitors) {
    assert.ok(m.availabilityPercent > 99 && m.availabilityPercent < 100, `${m.name}: ${m.availabilityPercent}`);
    assert.equal(m.incidents, 1);
    assert.ok(m.downMinutes > 0);
  }
  assert.ok(r.total.availabilityPercent > 99 && r.total.availabilityPercent < 100);
  // andere Kunden bleiben ohne künstlichen Verlauf
  const other = db.prepare("SELECT id, central_id, name FROM customers WHERE name = 'Zahnarztpraxis Dr. Beispiel'").get();
  assert.deepEqual(MR.buildMonthlyAvailability(db, other, key).monitors, []);
  const rows = () => db.prepare("SELECT COUNT(*) AS n FROM checks_hourly WHERE hour_ts >= ? AND hour_ts < ?").get(b.start, b.end).n;
  const before = rows();
  await run({ dryRun: false });
  assert.equal(rows(), before, "idempotent");
});
