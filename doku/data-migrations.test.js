// Tests für den JS-Datenschritt (data-migrations.js) gegen eine Wegwerf-Datenbank.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen, damit
// `node --test` auch im nackten node:20-alpine ohne Datenbank durchläuft.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf nur einzelne Testdateien. Diese
// Datei braucht dort eine eigene -v-Zeile UND einen Eintrag in der `node --test …`-Liste.
//
// Warum das überhaupt testbar ist: freshDb() wendet alle Migrationen an, 021 also auch — die
// Legacy-Tabellen (providers_legacy, notes_legacy, note_steps_legacy) existieren danach und sind
// leer. Der Test füllt sie und lässt erst dann runDataMigrations() laufen. Genau deshalb steht die
// Notizen-Überführung im JS-Schritt und nicht in der SQL-Datei: in SQL liefe sie beim Anlegen der
// Testdatenbank über leere Tabellen und wäre nie prüfbar.
//
// Passwörter: im Test stehen bewusst nur Wegwerf-Klartexte ("geheim"). Weder Klartext noch
// Chiffrat wird je ausgegeben — assert vergleicht, es druckt nicht.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Datenschritt 021 (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  // Vor dem Laden von crypto-fields: encryptField() liest den Schlüssel bei jedem Aufruf aus der
  // Umgebung, aber so ist auch ein späteres Modul-Laden gedeckt.
  process.env.DOKU_ENCRYPTION_KEY = "a".repeat(64);

  const { encryptField, decryptField, fieldAad } = require("./crypto-fields");
  const { runDataMigrations } = require("./data-migrations");

  let db;
  const audit = [];
  const fixture = {};

  // Der Ersatz für server.js' logAudit: gleiche Aufrufform (db zuerst), schreibt aber nur mit.
  async function logAudit(client, entry) {
    assert.ok(client && typeof client.query === "function", "logAudit bekommt einen Client");
    audit.push(entry);
  }

  const deps = () => ({ encryptField, decryptField, fieldAad, logAudit });

  before(async () => {
    db = await freshDb();
    const q = (sql, params) => db.pool.query(sql, params);

    const c1 = await q(`INSERT INTO customers (name) VALUES ('Kunde Eins') RETURNING id`);
    const c2 = await q(`INSERT INTO customers (name) VALUES ('Kunde Zwei') RETURNING id`);
    fixture.c1 = c1.rows[0].id;
    fixture.c2 = c2.rows[0].id;

    // (a) ein vollständiger Provider mit ordentlich verschlüsseltem Passwort.
    const p1 = await q(
      `INSERT INTO providers_legacy (customer_id, anbieter, benutzername, passwort, kundennummer, sonstiges, link, created_by, created_at)
       VALUES ($1, 'Telekom', 'kunde@example.test', $2, '4711', 'Anschluss DSL 250', 'https://portal.example.test', 'MOH', '2026-01-02T10:00:00Z')
       RETURNING id`,
      [fixture.c1, encryptField("geheim", fieldAad("providers", "passwort", fixture.c1))]
    );
    fixture.p1 = p1.rows[0].id;

    // (c) ein Provider, dessen Chiffrat nicht zum Schlüssel passt (hier: schlicht Unsinn mit
    // gültiger Key-ID). decryptField() gibt dafür den Sentinel zurück, kein Wurf.
    const p2 = await q(
      `INSERT INTO providers_legacy (customer_id, anbieter, benutzername, passwort, kundennummer, sonstiges, link, created_by)
       VALUES ($1, 'Kaputt AG', 'nutzer', $2, '', 'Altbestand', '', 'MOH')
       RETURNING id`,
      [fixture.c2, "v1:" + Buffer.from("das ist kein gueltiges chiffrat").toString("base64")]
    );
    fixture.p2 = p2.rows[0].id;

    // (d) zwei gleichnamige Notizen desselben Kunden (Slug-Kollision) und eine ohne Titel.
    const n1 = await q(
      `INSERT INTO notes_legacy (customer_id, titel, inhalt, created_by, created_at, updated_at)
       VALUES ($1, 'Serverraum aufräumen', 'Bitte vor dem Umbau erledigen.', 'MOH', '2026-02-03T08:00:00Z', '2026-02-04T09:00:00Z')
       RETURNING id`,
      [fixture.c1]
    );
    fixture.n1 = n1.rows[0].id;
    await q(
      `INSERT INTO note_steps_legacy (note_id, position, text, done, done_by, done_at) VALUES
         ($1, 0, 'Kabel beschriften', false, '', NULL),
         ($1, 1, 'Patchfeld prüfen', true, 'MOH', '2026-02-04T09:00:00Z'),
         ($1, 2, 'Fotos machen', false, '', NULL)`,
      [fixture.n1]
    );
    const n2 = await q(
      `INSERT INTO notes_legacy (customer_id, titel, inhalt, created_by) VALUES ($1, 'Serverraum aufräumen', 'Zweite Notiz gleichen Namens.', 'MOH') RETURNING id`,
      [fixture.c1]
    );
    fixture.n2 = n2.rows[0].id;
    const n3 = await q(
      `INSERT INTO notes_legacy (customer_id, titel, inhalt, created_by, created_at) VALUES ($1, '', 'Notiz ohne Titel.', 'MOH', '2026-03-05T07:00:00Z') RETURNING id`,
      [fixture.c2]
    );
    fixture.n3 = n3.rows[0].id;
    // 22:30 UTC Ende Juni ist in Mitteleuropa bereits der Folgetag (Sommerzeit, +2). Ohne
    // AT TIME ZONE stünde hier der 30.06. — und auf einer anders gestellten Maschine wieder etwas
    // anderes.
    const n4 = await q(
      `INSERT INTO notes_legacy (customer_id, titel, inhalt, created_by, created_at) VALUES ($1, '', 'Späte Notiz.', 'MOH', '2026-06-30T22:30:00Z') RETURNING id`,
      [fixture.c1]
    );
    fixture.n4 = n4.rows[0].id;

    fixture.firstRun = await runDataMigrations(db.pool, deps());
  });

  after(async () => {
    await db.drop();
  });

  // --- (a) Provider → Zugang ---------------------------------------------------------------------

  test("Provider wird zum Zugang mit kategorie='provider' und allen Feldern", async () => {
    const { rows } = await db.pool.query(`SELECT * FROM access_credentials WHERE provider_legacy_id = $1`, [fixture.p1]);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.customer_id, fixture.c1);
    assert.equal(row.kategorie, "provider");
    assert.equal(row.anwendung, "Telekom");
    assert.equal(row.benutzer, "kunde@example.test");
    assert.equal(row.portal, "https://portal.example.test");
    assert.equal(row.bemerkung, "Anschluss DSL 250");
    assert.equal(row.kundennummer, "4711");
    assert.equal(row.created_by, "MOH");
    assert.equal(row.created_at.toISOString(), "2026-01-02T10:00:00.000Z");
    // last_rotated_at = created_at: nie rotiert, aber das Ablauf-Dashboard braucht einen Anker.
    assert.equal(row.last_rotated_at.toISOString(), "2026-01-02T10:00:00.000Z");
  });

  test("Passwort ist unter der NEUEN AAD (Tabelle access_credentials) entschlüsselbar", async () => {
    const { rows } = await db.pool.query(`SELECT passwort FROM access_credentials WHERE provider_legacy_id = $1`, [fixture.p1]);
    const klartext = decryptField(rows[0].passwort, fieldAad("access_credentials", "passwort", fixture.c1));
    assert.equal(klartext, "geheim");
  });

  test("Ein Audit-Eintrag je Kunde mit der Anzahl", () => {
    const provider = audit.filter((e) => e.detail && e.detail.includes("Provider in Zugänge überführt"));
    assert.equal(provider.length, 2, "je Kunde ein Eintrag");
    const eins = provider.find((e) => e.customerId === fixture.c1);
    assert.ok(eins, "Eintrag für Kunde Eins");
    assert.equal(eins.customerName, "Kunde Eins");
    assert.match(eins.detail, /\(1 Datensatz/);
    // Kein Passwort und kein Chiffrat im Verlauf.
    for (const e of audit) assert.ok(!JSON.stringify(e).includes("geheim"), "kein Klartext im Audit");
  });

  // --- (c) kaputtes Chiffrat ---------------------------------------------------------------------

  test("Kaputtes Chiffrat: Zeile wird angelegt, Passwort leer, Hinweis in der Bemerkung", async () => {
    const { rows } = await db.pool.query(`SELECT * FROM access_credentials WHERE provider_legacy_id = $1`, [fixture.p2]);
    assert.equal(rows.length, 1, "kein Abbruch, kein Datenverlust");
    assert.equal(rows[0].passwort, "");
    assert.match(rows[0].bemerkung, /nicht entschlüsselbar/);
    // Der ursprüngliche Bemerkungstext bleibt erhalten, der Hinweis kommt dazu.
    assert.match(rows[0].bemerkung, /Altbestand/);
  });

  test("Die Legacy-Tabelle bleibt unangetastet", async () => {
    const { rows } = await db.pool.query(`SELECT count(*)::int AS n FROM providers_legacy`);
    assert.equal(rows[0].n, 2);
  });

  // --- (d) Notizen → Dokumente -------------------------------------------------------------------

  test("Notiz wird Dokument mit Aufgabenliste, Ordner und Tag", async () => {
    const { rows } = await db.pool.query(
      `SELECT * FROM documents WHERE customer_id = $1 AND title = 'Serverraum aufräumen' ORDER BY id`,
      [fixture.c1]
    );
    assert.equal(rows.length, 2);
    const doc = rows[0];
    assert.equal(doc.folder, "Notizen");
    assert.deepEqual(doc.tags_json, ["Notiz"]);
    assert.equal(doc.version, 1);
    assert.equal(doc.created_by, "MOH");
    assert.equal(doc.updated_by, "MOH");
    assert.equal(doc.created_at.toISOString(), "2026-02-03T08:00:00.000Z");
    assert.equal(doc.updated_at.toISOString(), "2026-02-04T09:00:00.000Z");
    assert.match(doc.body_md, /^Bitte vor dem Umbau erledigen\./);
    assert.match(doc.body_md, /- \[ \] Kabel beschriften/);
    assert.match(doc.body_md, /- \[x\] Patchfeld prüfen _\(erledigt von MOH am 04\.02\.2026\)_/);
    assert.match(doc.body_md, /- \[ \] Fotos machen/);
    // Reihenfolge nach position, nicht nach id-Zufall.
    assert.ok(doc.body_md.indexOf("Kabel beschriften") < doc.body_md.indexOf("Patchfeld prüfen"));
    assert.ok(doc.body_md.indexOf("Patchfeld prüfen") < doc.body_md.indexOf("Fotos machen"));
  });

  test("Gleichnamige Notizen bekommen eindeutige Slugs", async () => {
    const { rows } = await db.pool.query(
      `SELECT slug FROM documents WHERE customer_id = $1 AND title = 'Serverraum aufräumen' ORDER BY id`,
      [fixture.c1]
    );
    assert.equal(rows[0].slug, "serverraum-aufraeumen");
    assert.equal(rows[1].slug, "serverraum-aufraeumen-2");
  });

  test("Notiz ohne Titel bekommt 'Notiz vom <Datum>'", async () => {
    const { rows } = await db.pool.query(`SELECT * FROM documents WHERE customer_id = $1`, [fixture.c2]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, "Notiz vom 05.03.2026");
    assert.equal(rows[0].body_md, "Notiz ohne Titel.");
    assert.equal(rows[0].slug, "notiz-vom-05-03-2026");
  });

  test("Das Datum im Titel ist das mitteleuropäische, nicht das der Serverzeitzone", async () => {
    const { rows } = await db.pool.query(
      `SELECT title FROM documents WHERE customer_id = $1 AND body_md = 'Späte Notiz.'`, [fixture.c1]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, "Notiz vom 01.07.2026");
  });

  // --- (e) Bookkeeping ---------------------------------------------------------------------------

  test("schema_migrations enthält beide JS-Versionen", async () => {
    const { rows } = await db.pool.query(
      `SELECT version, checksum FROM schema_migrations WHERE version LIKE '%.js' ORDER BY version`
    );
    assert.deepEqual(rows.map((r) => r.version), ["021_notes_data.js", "021_providers_data.js", "034_dates_data.js", "034_orphan_links_data.js"]);
    for (const r of rows) assert.match(r.checksum, /^[0-9a-f]{64}$/);
    assert.deepEqual(fixture.firstRun.applied, ["021_providers_data.js", "021_notes_data.js", "034_orphan_links_data.js", "034_dates_data.js"]);
  });

  // --- (b) Zweiter Lauf --------------------------------------------------------------------------

  test("Zweiter Lauf legt nichts doppelt an", async () => {
    const before = await db.pool.query(
      `SELECT (SELECT count(*)::int FROM access_credentials) AS zugaenge, (SELECT count(*)::int FROM documents) AS dokumente`
    );
    const auditVorher = audit.length;
    const result = await runDataMigrations(db.pool, deps());
    assert.deepEqual(result.applied, []);
    const after = await db.pool.query(
      `SELECT (SELECT count(*)::int FROM access_credentials) AS zugaenge, (SELECT count(*)::int FROM documents) AS dokumente`
    );
    assert.deepEqual(after.rows[0], before.rows[0]);
    assert.equal(audit.length, auditVorher, "kein zweiter Verlaufseintrag");
  });

  // --- Ein Schritt, der mittendrin wirft ----------------------------------------------------------

  // Der Fall, auf den es ankommt: ein Datenschritt hat schon Zeilen geschrieben und scheitert dann.
  // Es darf danach weder die halbe Überführung in der Tabelle stehen noch ein Eintrag in
  // schema_migrations — sonst hielte der nächste Start den Schritt für erledigt und der
  // Zwischenstand bliebe für immer stehen. Der Schritt wird über den Testparameter eingeschleust;
  // die App ruft immer mit den echten STEPS auf.
  test("ein Schritt, der mitten in der Transaktion wirft, hinterlässt nichts", async () => {
    const vorher = await db.pool.query(`SELECT count(*)::int AS n FROM access_credentials`);
    const kaputt = [{
      version: "999_absichtlich_kaputt.js",
      run: async (client) => {
        await client.query(
          `INSERT INTO access_credentials (customer_id, anwendung, kategorie) VALUES ($1, 'Halber Zwischenstand', 'sonstiges')`,
          [fixture.c1]
        );
        throw new Error("absichtlicher Fehler im Datenschritt");
      },
    }];

    await assert.rejects(
      () => runDataMigrations(db.pool, deps(), kaputt),
      /999_absichtlich_kaputt\.js fehlgeschlagen: absichtlicher Fehler im Datenschritt/
    );

    const nachher = await db.pool.query(`SELECT count(*)::int AS n FROM access_credentials`);
    assert.equal(nachher.rows[0].n, vorher.rows[0].n, "die Zeile des gescheiterten Schritts steht noch da");
    const buch = await db.pool.query(`SELECT 1 FROM schema_migrations WHERE version = '999_absichtlich_kaputt.js'`);
    assert.equal(buch.rows.length, 0, "ein gescheiterter Schritt darf nicht als angewendet gelten");
    const halb = await db.pool.query(`SELECT 1 FROM access_credentials WHERE anwendung = 'Halber Zwischenstand'`);
    assert.equal(halb.rows.length, 0);
  });

  // --- (f) Idempotenz auf Datenebene (Review Runde 3, Befund M1) ----------------------------------

  // Bis Runde 3 hing die Einmaligkeit der Notizen-Überführung allein am schema_migrations-Eintrag.
  // Fehlt der (von Hand entfernt, aus einer älteren Sicherung eingespielt, zweiter Lauf gegen
  // dieselbe Datenbank), legte der Schritt jede Notiz ein zweites Mal an — und der automatisch
  // durchnummerierte Slug ließ das nicht einmal auffallen. documents.note_legacy_id ist dagegen
  // die Sperre in den DATEN selbst.
  test("Jedes überführte Dokument trägt seine note_legacy_id", async () => {
    const { rows } = await db.pool.query(
      `SELECT note_legacy_id FROM documents WHERE folder = 'Notizen' ORDER BY note_legacy_id`
    );
    assert.deepEqual(
      rows.map((r) => r.note_legacy_id).sort((a, b) => a - b),
      [fixture.n1, fixture.n2, fixture.n3, fixture.n4].sort((a, b) => a - b)
    );
  });

  test("Ohne Buchungszeile läuft der Notizen-Schritt erneut — und legt trotzdem nichts doppelt an", async () => {
    const vorher = await db.pool.query(`SELECT count(*)::int AS n FROM documents`);
    const auditVorher = audit.length;
    await db.pool.query(`DELETE FROM schema_migrations WHERE version = '021_notes_data.js'`);

    const result = await runDataMigrations(db.pool, deps());
    assert.deepEqual(result.applied, ["021_notes_data.js"], "der Schritt lief erneut");

    const nachher = await db.pool.query(`SELECT count(*)::int AS n FROM documents`);
    assert.equal(nachher.rows[0].n, vorher.rows[0].n, "kein zweites Dokument je Notiz");
    assert.equal(audit.length, auditVorher, "und kein zweiter Verlaufseintrag");
    // Die Buchungszeile steht danach wieder da, damit die folgenden Tests unverändert gelten.
    const buch = await db.pool.query(`SELECT 1 FROM schema_migrations WHERE version = '021_notes_data.js'`);
    assert.equal(buch.rows.length, 1);
  });

  test("Die Prüfsumme gehört zum Schritt, nicht zur Datei", async () => {
    const { rows } = await db.pool.query(
      `SELECT version, checksum FROM schema_migrations WHERE version LIKE '021%.js' ORDER BY version`
    );
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].checksum, rows[1].checksum, "zwei Schritte mit derselben Prüfsumme wären die Dateiprüfsumme");
  });

  // --- (g) Frische Installation (Review Runde 3, Befund M2) ---------------------------------------

  // Der Weg, den jede Neuinstallation nach der späteren Aufräum-Migration geht: beide Legacy-
  // Tabellen sind weg. Der Datenschritt darf dann nicht werfen (ein Abbruch beim Start machte eine
  // Datenbank mit echten Kundendaten unerreichbar), sondern muss sich schlicht als erledigt
  // eintragen. Eigene Wegwerf-Datenbank, weil die oben gerade die Legacy-Tabellen braucht.
  test("Frische Installation: beide Legacy-Tabellen fehlen — beide Schritte gelten als angewendet, nichts wird geschrieben", async () => {
    const frisch = await freshDb();
    try {
      await frisch.pool.query(`DROP TABLE IF EXISTS note_steps_legacy`);
      await frisch.pool.query(`DROP TABLE IF EXISTS notes_legacy`);
      await frisch.pool.query(`DROP TABLE IF EXISTS providers_legacy`);

      const result = await runDataMigrations(frisch.pool, deps());
      assert.deepEqual(result.applied, ["021_providers_data.js", "021_notes_data.js", "034_orphan_links_data.js", "034_dates_data.js"]);

      const { rows } = await frisch.pool.query(
        `SELECT (SELECT count(*)::int FROM access_credentials) AS zugaenge,
                (SELECT count(*)::int FROM documents) AS dokumente`
      );
      assert.deepEqual(rows[0], { zugaenge: 0, dokumente: 0 });

      // Und beim nächsten Start passiert gar nichts mehr.
      assert.deepEqual((await runDataMigrations(frisch.pool, deps())).applied, []);
    } finally {
      await frisch.drop();
    }
  });

  // --- 034: verwaiste Verknüpfungen und deutsche Datumsangaben (Tiefen-Audit A1) -----------------

  test("034_orphan_links: Waisen weg, Verweise auf Papierkorb-Einträge und lebende Ziele bleiben", async () => {
    const { removeOrphanLinks } = require("./data-migrations");
    const frisch = await freshDb();
    try {
      const q = (sql, params) => frisch.pool.query(sql, params);
      const c = (await q(`INSERT INTO customers (name) VALUES ('Waisen') RETURNING id`)).rows[0].id;
      const gd = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'SRV') RETURNING id`, [c])).rows[0].id;
      const doc = (await q(`INSERT INTO documents (customer_id, title, slug) VALUES ($1, 'Doku', 'doku') RETURNING id`, [c])).rows[0].id;
      // Standort 9001 gibt es nicht (früher endgültig gelöscht); Gerät 9002 liegt im Papierkorb.
      await q(`INSERT INTO record_trash (customer_id, table_name, record_id, payload) VALUES ($1, 'general_devices', 9002, '{"row":{}}')`, [c]);
      await q(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id) VALUES ($1, 'general_device', $2, 'location', 9001)`, [c, gd]);
      await q(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id) VALUES ($1, 'general_device', $2, 'general_device', 9002)`, [c, gd]);
      await q(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id) VALUES ($1, 'document', $2, 'general_device', $3)`, [c, doc, gd]);
      await q(`INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, 'device', 9003)`, [doc]);
      await q(`INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, 'general_device', $2)`, [doc, gd]);

      await removeOrphanLinks(frisch.pool);

      const rel = await q(`SELECT a_type, b_type, b_id FROM relations ORDER BY id`);
      assert.deepEqual(rel.rows.map((r) => `${r.a_type}->${r.b_type}`), ["general_device->general_device", "document->general_device"]);
      const links = await q(`SELECT entity_type FROM document_links ORDER BY id`);
      assert.deepEqual(links.rows.map((r) => r.entity_type), ["general_device"]);
    } finally {
      await frisch.drop();
    }
  });

  test("034_dates: TT.MM.JJJJ wird ISO, Unmögliches und Freitext bleiben stehen", async () => {
    const { normalizeGermanDates } = require("./data-migrations");
    const frisch = await freshDb();
    const seen = [];
    try {
      const q = (sql, params) => frisch.pool.query(sql, params);
      const c = (await q(`INSERT INTO customers (name) VALUES ('Daten') RETURNING id`)).rows[0].id;
      for (const v of ["31.12.2026", "30.02.2026", "demnächst", "2026-05-01"]) {
        await q(`INSERT INTO licenses (customer_id, produkt, ablaufdatum) VALUES ($1, $2, $2)`, [c, v]);
      }
      await q(`INSERT INTO general_devices (customer_id, name, warranty_until) VALUES ($1, 'NAS', ' 1.3.2027 ')`, [c]);

      await normalizeGermanDates(frisch.pool, { logAudit: async (_db, e) => seen.push(e) });

      const lic = await q(`SELECT produkt, ablaufdatum FROM licenses ORDER BY id`);
      assert.deepEqual(lic.rows.map((r) => r.ablaufdatum), ["2026-12-31", "30.02.2026", "demnächst", "2026-05-01"]);
      const gd = await q(`SELECT warranty_until FROM general_devices`);
      assert.equal(gd.rows[0].warranty_until, "2027-03-01");
      assert.equal(seen.length, 1, "ein Verlaufseintrag je Kunde");
      assert.match(seen[0].detail, /2 Daten/);
    } finally {
      await frisch.drop();
    }
  });

  test("safeDateSql: Altbestand mit 2026-02-30, Freitext und leer ergibt keinen Fehler, nur echte Daten zählen", async () => {
    const { safeDateSql } = require("./lib/field-validate");
    const frisch = await freshDb();
    try {
      const q = (sql, params) => frisch.pool.query(sql, params);
      const c = (await q(`INSERT INTO customers (name) VALUES ('Fristen') RETURNING id`)).rows[0].id;
      for (const v of ["2026-02-30", "demnächst", "", "2000-01-01", "2999-12-31"]) {
        await q(`INSERT INTO licenses (customer_id, produkt, ablaufdatum) VALUES ($1, $2, $2)`, [c, v]);
      }
      await q(`INSERT INTO general_devices (customer_id, name, warranty_until) VALUES ($1, 'A', '2026-02-30'), ($1, 'B', '2001-05-05')`, [c]);
      const lic = await q(`SELECT count(*)::int AS n FROM licenses l WHERE l.customer_id = $1 AND ${safeDateSql("l.ablaufdatum")} <= CURRENT_DATE`, [c]);
      assert.equal(lic.rows[0].n, 1, "nur 2000-01-01 ist abgelaufen");
      const gd = await q(`SELECT count(*)::int AS n FROM general_devices gd WHERE gd.customer_id = $1 AND ${safeDateSql("gd.warranty_until")} < CURRENT_DATE`, [c]);
      assert.equal(gd.rows[0].n, 1);
    } finally {
      await frisch.drop();
    }
  });
}
