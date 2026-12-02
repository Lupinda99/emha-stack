// Papierkorb-Frist und endgültiges Löschen — reine lib-Ebene, kein HTTP (Muster wie db.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.CUSTOMERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "customers-trash-"));
process.env.INTERNAL_SECRET = "test";

const { getDb, nextVersion, newId, logChange } = require("../lib/db");
const { normalizeName } = require("../lib/normalize");
const {
  TRASH_DAYS_MIN, TRASH_DAYS_MAX,
  trashDays, validateTrashDays, setTrashDays,
  purgeCustomerRow, purgeExpired,
} = require("../lib/trash");

const db = getDb();
const DAY_MS = 24 * 60 * 60 * 1000;

function insertCustomer({ name, deletedAt = null, mergedInto = null, notes = null, email = null }) {
  const id = newId();
  const now = Date.now();
  db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, status, country, notes, email, phone, street, zip, city,
       tags_json, custom_json, created_at, updated_at, deleted_at, merged_into, version)
     VALUES (?, ?, ?, ?, 'aktiv', 'DE', ?, ?, '0731 000', 'Musterweg 1', '89073', 'Ulm', '[]', '{}', ?, ?, ?, ?, ?)`
  ).run(id, `K-${Math.floor(Math.random() * 1e9)}`, name, normalizeName(name), notes, email, now, now, deletedAt, mergedInto, nextVersion(db));
  return id;
}
function insertContact(customerId, name) {
  const id = newId();
  const now = Date.now();
  db.prepare(
    `INSERT INTO contacts (id, customer_id, name, is_primary, created_at, updated_at, version) VALUES (?, ?, ?, 0, ?, ?, ?)`
  ).run(id, customerId, name, now, now, nextVersion(db));
  return id;
}
function row(id) {
  return db.prepare("SELECT * FROM customers WHERE id = ?").get(id);
}

test("trashDays: Vorgabe ist 30 Tage, solange nichts eingestellt ist", () => {
  const fresh = getDb(); // dieselbe Instanz, meta.trash_days ist zu Beginn dieser Datei noch leer
  assert.equal(trashDays(fresh), 30);
});

test("validateTrashDays: 7 und 365 gültig, 6 und 366 abgelehnt, setTrashDays wirkt auf trashDays", () => {
  assert.equal(validateTrashDays(TRASH_DAYS_MIN).value, 7);
  assert.equal(validateTrashDays(TRASH_DAYS_MAX).value, 365);
  assert.ok(validateTrashDays(TRASH_DAYS_MIN - 1).error);
  assert.ok(validateTrashDays(TRASH_DAYS_MAX + 1).error);
  assert.ok(validateTrashDays("zehn").error);
  assert.ok(setTrashDays(db, 60).value);
  assert.equal(trashDays(db), 60);
  setTrashDays(db, 30); // zurücksetzen für die folgenden Tests
});

test("purgeExpired lässt einen Kunden innerhalb der Frist unangetastet (Grenze: genau auf der Frist noch nicht fällig)", () => {
  const now = Date.now();
  const cutoff = now - trashDays(db) * DAY_MS;
  const insideId = insertCustomer({ name: "Innerhalb Frist GmbH", deletedAt: cutoff + 1000 });
  const boundaryId = insertCustomer({ name: "Genau auf der Grenze GmbH", deletedAt: cutoff });

  purgeExpired(db, now);

  assert.equal(row(insideId).purged_at, null);
  assert.equal(row(boundaryId).purged_at, null);
});

test("purgeExpired purged einen Kunden, dessen Frist abgelaufen ist", () => {
  const now = Date.now();
  const cutoff = now - trashDays(db) * DAY_MS;
  const overdueId = insertCustomer({ name: "Abgelaufene Frist GmbH", deletedAt: cutoff - 1000 });

  const result = purgeExpired(db, now);

  assert.ok(result.purged >= 1);
  assert.ok(row(overdueId).purged_at > 0);
});

test("purgeExpired lässt zusammengeführte Kunden (merged_into) nie purgen", () => {
  const now = Date.now();
  const cutoff = now - trashDays(db) * DAY_MS;
  const target = insertCustomer({ name: "Zielkunde GmbH" });
  const mergedId = insertCustomer({ name: "Dublette GmbH", deletedAt: cutoff - 10000, mergedInto: target });

  purgeExpired(db, now);

  assert.equal(row(mergedId).purged_at, null);
});

test("purgeExpired löscht die Kontakte des Kunden hart", () => {
  const now = Date.now();
  const cutoff = now - trashDays(db) * DAY_MS;
  const id = insertCustomer({ name: "Kontaktreiche Firma GmbH", deletedAt: cutoff - 5000 });
  insertContact(id, "Erika Musterfrau");
  insertContact(id, "Max Mustermann");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(id).n, 2);

  purgeExpired(db, now);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(id).n, 0);
});

test("purgeExpired leert Notizen, Adresse, E-Mail und Telefon; Name und Nummer bleiben als Tombstone", () => {
  const now = Date.now();
  const cutoff = now - trashDays(db) * DAY_MS;
  const id = insertCustomer({ name: "Alte Firma GmbH", deletedAt: cutoff - 5000, notes: "Geheime Notiz", email: "alt@firma.example" });
  const before = row(id);

  purgeExpired(db, now);

  const after = row(id);
  assert.equal(after.name, before.name);
  assert.equal(after.number, before.number);
  assert.equal(after.notes, null);
  assert.equal(after.custom_json, "{}");
  assert.equal(after.street, null);
  assert.equal(after.zip, null);
  assert.equal(after.city, null);
  assert.equal(after.country, null);
  assert.equal(after.email, null);
  assert.equal(after.phone, null);
});

test("purgeExpired erhöht die Version und schreibt „Endgültig gelöscht“ ins Protokoll", () => {
  const now = Date.now();
  const cutoff = now - trashDays(db) * DAY_MS;
  const id = insertCustomer({ name: "Protokoll Firma GmbH", deletedAt: cutoff - 5000 });
  const before = row(id).version;

  purgeExpired(db, now);

  const after = row(id);
  assert.ok(after.version > before);
  assert.ok(after.purged_at > 0);
  const change = db.prepare("SELECT * FROM changes WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(id);
  assert.equal(change.summary, "Endgültig gelöscht");
});

test("purgeCustomerRow (manueller Purge) tut dasselbe für genau eine Zeile, unabhängig von der Frist", () => {
  const id = insertCustomer({ name: "Manuell Gepurgt GmbH", deletedAt: Date.now(), notes: "Wird gleich weg sein" });
  insertContact(id, "Petra Beispiel");
  const before = row(id).version;

  const updated = db.transaction(() => purgeCustomerRow(db, row(id), { actor: "a.schmidt", app: "customers" }))();

  assert.ok(updated.purged_at > 0);
  assert.equal(updated.notes, null);
  assert.ok(updated.version > before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(id).n, 0);
});

// Review 2026-09-24, Befund 9: beim ENDGÜLTIGEN Löschen eines Kunden verlor jeder seiner Kontakte
// bisher NIE seine Spuren im Kundenportal -- purgeCustomerRow rief das Portal für keinen einzigen
// Kontakt auf. Jetzt trägt es jeden Kontakt in `pending_portal_purges` ein (der eigentliche
// Portal-Aufruf läuft asynchron außerhalb dieser synchronen Transaktion, siehe server.js und
// lib/portal-purge-queue.js).
test("purgeCustomerRow trägt jeden Kontakt des Kunden in pending_portal_purges ein", () => {
  const id = insertCustomer({ name: "Mit Kontakten GmbH", deletedAt: Date.now() });
  const c1 = insertContact(id, "Erika Musterfrau");
  const c2 = insertContact(id, "Max Mustermann");

  db.transaction(() => purgeCustomerRow(db, row(id), { actor: "a.schmidt", app: "customers" }))();

  const pending = db.prepare("SELECT contact_central_id FROM pending_portal_purges WHERE contact_central_id IN (?, ?)").all(c1, c2);
  assert.equal(pending.length, 2, "beide Kontakte müssen für den Portal-Purge vorgemerkt sein");
});

test("purgeCustomerRow nimmt die in das Ziel zusammengeführten Quellen mit, auch über mehrere Stufen (Audit E4)", () => {
  const now = Date.now();
  const target = insertCustomer({ name: "Ziel E4 GmbH", deletedAt: now - 1000 });
  const a = insertCustomer({ name: "Quelle A E4", deletedAt: now - 5000, mergedInto: target, notes: "Notiz A", email: "a@quelle.example" });
  const aa = insertCustomer({ name: "Quelle AA E4", deletedAt: now - 9000, mergedInto: a, notes: "Notiz AA", email: "aa@quelle.example" });
  const other = insertCustomer({ name: "Fremd E4", deletedAt: now - 5000, mergedInto: insertCustomer({ name: "Anderes Ziel E4" }), email: "x@fremd.example" });
  require("../lib/customer-logos").ensureSchema(db);
  db.prepare("INSERT INTO customer_logos (customer_id, type, width, height, data, updated_at) VALUES (?, 'png', 1, 1, ?, ?)").run(a, Buffer.from("png"), now);
  const versionBefore = row(a).version;

  db.transaction(() => purgeCustomerRow(db, row(target), { actor: "a.schmidt", app: "customers" }))();

  for (const id of [a, aa]) {
    const r = row(id);
    assert.ok(r.purged_at, "Quelle gilt als endgültig gelöscht");
    assert.equal(r.email, null);
    assert.equal(r.notes, null);
    assert.equal(r.street, null);
    assert.equal(r.phone, null);
    assert.ok(r.merged_into, "die Weiche auf das Ziel bleibt");
    assert.ok(r.name, "Name bleibt als Tombstone");
  }
  assert.ok(row(a).version > versionBefore, "neue Version, damit die Apps den Tombstone abholen");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_logos WHERE customer_id = ?").get(a).n, 0, "Logo der Quelle geht mit");
  assert.equal(row(other).email, "x@fremd.example", "fremde Zusammenführungen bleiben unberührt");
  assert.equal(row(other).purged_at, null);
});
