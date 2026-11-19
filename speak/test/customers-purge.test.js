// Endgültiges Löschen (Auftrag 2026-09-21): central hat den Papierkorb nach 30 Tagen ausgeräumt
// und liefert den Kunden im nächsten Pull mit `purgedAt` — customers-sync.js' sqliteAdapter.purge()
// löscht dann in EINER Transaktion erst alle Zeilen aus den in `refs` genannten Tabellen, danach
// den Kunden selbst (siehe lib/customers-sync.js, NICHT verändert — kanonische Kopie).
//
// `refs` für speak (server.js): [["library", "customer_id"]] — library ist die einzige Tabelle
// mit customer_id (per grep geprüft, siehe Abgabe-Notiz); sie deckt automatisch auch alle
// Versionen einer Ansage ab, weil jede Version (parent_id-Kette) denselben customer_id trägt wie
// die erste. Kein Kind ohne eigene customer_id, also keine zusätzliche Kaskade/Migration nötig.
//
// Dieser Test geht bewusst NICHT über den HTTP-Stub (customers-stub.js kennt kein purgedAt),
// sondern injiziert `fetchImpl` direkt in createCustomerSync() — genau der dafür vorgesehene Weg
// laut lib/customers-sync.js, ohne die kanonische Datei oder den Stub anzufassen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const libraryDb = require("../library");
const { createCustomerSync, sqliteAdapter } = require("@emha/stack-core/customers-sync");

function freshDb() {
  return createDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-purge-")), "speak.db"));
}

function baseEntry(overrides = {}) {
  return {
    name: "Begrüßung",
    text: "Willkommen.",
    engine: "azure",
    voice: "de-DE-ConradNeural",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
    ...overrides,
  };
}

// Ein sqliteAdapter().insert() geht von einer INTEGER-PRIMARY-KEY-Tabelle aus (siehe Kommentar in
// server.js) — für diesen Test unerheblich, purge() nutzt nur DELETE und braucht das nicht.
function makeAdapter(db) {
  return sqliteAdapter(db, { table: "customers", refs: [["library", "customer_id"]] });
}

function fakePullResponse(customers) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: 99, customers, contacts: [] }),
  });
}

test("Purge über den Pull entfernt den Kunden und alle seine Ansagen (alle Versionen), lässt andere Kunden unberührt", async () => {
  const db = freshDb();
  const toPurge = libraryDb.createCustomer(db, "Wird gelöscht GmbH");
  db.prepare("UPDATE customers SET central_id = ?, active = 1, central_version = 1 WHERE id = ?").run("central-purge-1", toPurge.id);
  const v1 = libraryDb.insertLibraryItem(db, baseEntry({ customerId: toPurge.id }));
  libraryDb.insertLibraryItem(db, baseEntry({ customerId: toPurge.id, parentId: v1.id, text: "Version 2" }));

  const kept = libraryDb.createCustomer(db, "Bleibt GmbH");
  db.prepare("UPDATE customers SET central_id = ?, active = 1, central_version = 1 WHERE id = ?").run("central-keep-1", kept.id);
  libraryDb.insertLibraryItem(db, baseEntry({ customerId: kept.id }));

  const before = {
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    library: db.prepare("SELECT COUNT(*) AS n FROM library").get().n,
    libraryOfPurged: db.prepare("SELECT COUNT(*) AS n FROM library WHERE customer_id = ?").get(toPurge.id).n,
  };
  assert.equal(before.customers, 2);
  assert.equal(before.library, 3);
  assert.equal(before.libraryOfPurged, 2, "beide Versionen der Ansage müssen vor dem Purge da sein");

  const sync = createCustomerSync({
    app: "speak",
    adapter: makeAdapter(db),
    fetchImpl: fakePullResponse([{ id: "central-purge-1", purgedAt: new Date().toISOString(), version: 99 }]),
  });
  const result = await sync.pull();
  assert.equal(result.purges, 1);

  const after = {
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    library: db.prepare("SELECT COUNT(*) AS n FROM library").get().n,
  };
  assert.equal(after.customers, 1, "nur der gepurgte Kunde darf verschwunden sein");
  assert.equal(after.library, 1, "beide Ansagen-Versionen des gepurgten Kunden müssen weg sein");

  assert.equal(db.prepare("SELECT * FROM customers WHERE id = ?").get(toPurge.id), undefined);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM library WHERE customer_id = ?").get(toPurge.id).n, 0);

  // Der andere Kunde und seine Ansage bleiben unverändert stehen.
  assert.ok(db.prepare("SELECT * FROM customers WHERE id = ?").get(kept.id));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM library WHERE customer_id = ?").get(kept.id).n, 1);
});

test("Purge eines lokal unbekannten Kunden (central_id nie gesehen) ist ein No-Op, kein Fehler", async () => {
  const db = freshDb();
  const sync = createCustomerSync({
    app: "speak",
    adapter: makeAdapter(db),
    fetchImpl: fakePullResponse([{ id: "central-unbekannt", purgedAt: new Date().toISOString(), version: 1 }]),
  });
  const result = await sync.pull();
  assert.equal(result.purges, 0);
});
