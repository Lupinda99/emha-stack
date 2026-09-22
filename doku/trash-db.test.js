// API-Tests für den Papierkorb (trash.js) gegen eine Wegwerf-Datenbank (Muster: assets-db.test.js,
// central-db.test.js). server.js selbst lädt sich nicht isoliert (verbindet beim Import zur echten
// Datenbank) — dieser Test verdrahtet deshalb eine eigene, kleine Express-App mit
// registerTrashRoutes() plus einer schlanken DELETE-Route, die dieselbe Reihenfolge wie server.js'
// registerRecordType() nachbildet (moveToTrash in derselben Transaktion wie das Löschen).
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres; sonst übersprungen (siehe test-db.js).
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf nur einzelne Testdateien — diese
// Datei braucht dort eine eigene Zeile.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Papierkorb (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const trash = require("./trash");

  let db, server, base, uploadsDir;
  const audit = [];
  const fixture = {};

  // Dieselbe Registry-Form wie server.js sie aus RECORD_TYPE_REGISTRY + trash.RELATION_TYPE_BY_TABLE
  // bauen würde — hier von Hand, weil server.js sich nicht isoliert importieren lässt.
  const registry = [
    { table: "general_devices", entityType: "general_device", entityLabel: "Gerät", nameField: "name", taggable: "general_device", relationType: trash.RELATION_TYPE_BY_TABLE.general_devices },
    { table: "access_credentials", entityType: "access_credential", entityLabel: "Zugang", nameField: "anwendung", taggable: "access_credential", relationType: trash.RELATION_TYPE_BY_TABLE.access_credentials },
    { table: "vlans", entityType: "vlan", entityLabel: "VLAN", nameField: "vlan_id", taggable: null, relationType: trash.RELATION_TYPE_BY_TABLE.vlans },
  ];
  const byTable = new Map(registry.map((r) => [r.table, r]));

  function registerDeleteRoute(app) {
    app.delete("/api/:urlSegment/:id", async (req, res) => {
      const rt = registry.find((r) => `${r.table.replace(/_/g, "-")}` === req.params.urlSegment);
      if (!rt) return res.status(404).json({ error: "Unbekannter Datentyp" });
      const existingRes = await db.pool.query(`SELECT * FROM ${rt.table} WHERE id = $1`, [req.params.id]);
      if (existingRes.rows.length === 0) return res.status(204).end();
      const existing = existingRes.rows[0];
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        await trash.moveToTrash(client, {
          table: rt.table,
          id: req.params.id,
          customerId: existing.customer_id,
          taggable: rt.taggable,
          entityType: rt.entityType,
          actor: req.header("x-test-user") || "tester",
        });
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      res.status(204).end();
    });
  }

  before(async () => {
    db = await freshDb();
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-trash-test-"));

    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    registerDeleteRoute(app);
    trash.registerTrashRoutes(app, {
      pool: db.pool,
      logAudit: async (_pool, entry) => { audit.push(entry); },
      currentUser: (req) => req.header("x-test-user") || "tester",
      registry,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    fixture.kunde = await customer("Kunde Papierkorb");
    fixture.geraetA = await generalDevice(fixture.kunde, "SRV-A01");
    fixture.geraetB = await generalDevice(fixture.kunde, "SRV-B01");
    fixture.tagA = await tag(fixture.kunde, "kritisch", "general_device", fixture.geraetA);
    fixture.relA = await relation(fixture.kunde, "general_device", fixture.geraetA, "general_device", fixture.geraetB, "verbunden");
    writeUploadFile("geraetA.txt", "Inhalt A");
    fixture.attA = await attachment("general_device", fixture.geraetA, "geraetA.txt");
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  // --- Hilfen -----------------------------------------------------------------------------------

  const req = (method, path_, body) =>
    fetch(base + path_, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (method, path_, body) => {
    const res = await req(method, path_, body);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };

  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function generalDevice(customerId, name) {
    const { rows } = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`,
      [customerId, name]
    );
    return rows[0].id;
  }
  async function tag(customerId, name, entityType, entityId) {
    const t = await db.pool.query(`INSERT INTO tags (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, name]);
    await db.pool.query(`INSERT INTO tag_assignments (tag_id, entity_type, entity_id) VALUES ($1, $2, $3)`, [
      t.rows[0].id, entityType, entityId,
    ]);
    return t.rows[0].id;
  }
  async function relation(customerId, aType, aId, bType, bId, label) {
    const { rows } = await db.pool.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label, created_by) VALUES ($1,$2,$3,$4,$5,$6,'tester') RETURNING id`,
      [customerId, aType, aId, bType, bId, label]
    );
    return rows[0].id;
  }
  function writeUploadFile(name, content) {
    fs.writeFileSync(path.join(uploadsDir, name), content);
  }
  async function attachment(entityType, entityId, filename) {
    const { rows } = await db.pool.query(
      `INSERT INTO attachments (entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'tester') RETURNING id`,
      [entityType, entityId, filename, filename, "text/plain", 1]
    );
    return rows[0].id;
  }

  // --- Löschen legt in den Papierkorb ---------------------------------------------------------

  test("Löschen räumt die Zeile samt Tags/Kanten/Anhang-Zeilen weg und legt sie in record_trash ab", async () => {
    const weg = await json("DELETE", `/api/general-devices/${fixture.geraetA}`);
    assert.equal(weg.status, 204);

    const geraet = await db.pool.query(`SELECT * FROM general_devices WHERE id = $1`, [fixture.geraetA]);
    assert.equal(geraet.rows.length, 0, "die Hauptzeile muss weg sein");

    const tagAssign = await db.pool.query(
      `SELECT * FROM tag_assignments WHERE entity_type = 'general_device' AND entity_id = $1`,
      [fixture.geraetA]
    );
    assert.equal(tagAssign.rows.length, 0, "die Tag-Zuweisung muss weg sein");

    const rel = await db.pool.query(`SELECT * FROM relations WHERE id = $1`, [fixture.relA]);
    assert.equal(rel.rows.length, 0, "die Kante muss weg sein");

    const att = await db.pool.query(`SELECT * FROM attachments WHERE id = $1`, [fixture.attA]);
    assert.equal(att.rows.length, 0, "die Anhang-Zeile muss weg sein");
    // Die Datei selbst bleibt liegen (Spezifikation §4.2) — erst purgeTrash entfernt sie.
    assert.ok(fs.existsSync(path.join(uploadsDir, "geraetA.txt")), "die Anhang-Datei darf beim Löschen nicht verschwinden");

    const trashRow = await db.pool.query(`SELECT * FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [fixture.geraetA]);
    assert.equal(trashRow.rows.length, 1);
    const payload = trashRow.rows[0].payload;
    assert.equal(payload.row.name, "SRV-A01");
    assert.deepEqual(payload.tags, [fixture.tagA]);
    assert.equal(payload.relations.length, 1);
    assert.equal(payload.relations[0].label, "verbunden");
    assert.equal(payload.attachments.length, 1);
    assert.equal(payload.attachments[0].filename, "geraetA.txt");
    assert.equal(payload.nameField, "name");
    fixture.trashA = trashRow.rows[0].id;
  });

  test("GET /api/customers/:id/trash listet den Eintrag mit Typ, Name und Löschangaben", async () => {
    const liste = await json("GET", `/api/customers/${fixture.kunde}/trash`);
    assert.equal(liste.status, 200);
    const eintrag = liste.body.find((e) => e.id === fixture.trashA);
    assert.ok(eintrag, "der Eintrag fehlt in der Liste");
    assert.equal(eintrag.table_name, "general_devices");
    assert.equal(eintrag.entity_label, "Gerät");
    assert.equal(eintrag.record_id, fixture.geraetA);
    assert.equal(eintrag.name, "SRV-A01");
    assert.equal(eintrag.deleted_by, "tester");
    assert.ok(eintrag.deleted_at);
  });

  // --- Wiederherstellen -------------------------------------------------------------------------

  test("Wiederherstellen bringt Zeile, Tags, Kante und Anhang mit derselben id zurück und räumt den Papierkorb", async () => {
    const zurueck = await json("POST", `/api/trash/${fixture.trashA}/restore`);
    assert.equal(zurueck.status, 200);
    assert.deepEqual(zurueck.body, { table_name: "general_devices", record_id: fixture.geraetA });

    const geraet = await db.pool.query(`SELECT * FROM general_devices WHERE id = $1`, [fixture.geraetA]);
    assert.equal(geraet.rows.length, 1);
    assert.equal(geraet.rows[0].name, "SRV-A01");

    const tagAssign = await db.pool.query(
      `SELECT * FROM tag_assignments WHERE entity_type = 'general_device' AND entity_id = $1`,
      [fixture.geraetA]
    );
    assert.equal(tagAssign.rows.length, 1);
    assert.equal(tagAssign.rows[0].tag_id, fixture.tagA);

    const rel = await db.pool.query(
      `SELECT * FROM relations WHERE a_type = 'general_device' AND a_id = $1 AND b_type = 'general_device' AND b_id = $2`,
      [fixture.geraetA, fixture.geraetB]
    );
    assert.equal(rel.rows.length, 1);
    assert.equal(rel.rows[0].label, "verbunden");

    const att = await db.pool.query(`SELECT * FROM attachments WHERE entity_type = 'general_device' AND entity_id = $1`, [fixture.geraetA]);
    assert.equal(att.rows.length, 1);
    assert.equal(att.rows[0].filename, "geraetA.txt");

    const trashLeer = await db.pool.query(`SELECT * FROM record_trash WHERE id = $1`, [fixture.trashA]);
    assert.equal(trashLeer.rows.length, 0, "der Trash-Eintrag muss weg sein");

    const eintrag = audit.find((a) => a.action === "restored" && a.entityType === "general_device");
    assert.ok(eintrag, "das Wiederherstellen fehlt im Verlauf");
    assert.equal(eintrag.entityName, "SRV-A01");
  });

  test("ein zweites Mal wiederherstellen liefert 404", async () => {
    const nochmal = await json("POST", `/api/trash/${fixture.trashA}/restore`);
    assert.equal(nochmal.status, 404);
  });

  test("eine neu vergebene id beim Wiederherstellen liefert 409", async () => {
    const weg = await json("DELETE", `/api/general-devices/${fixture.geraetA}`);
    assert.equal(weg.status, 204);
    const trashRow = await db.pool.query(
      `SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`,
      [fixture.geraetA]
    );
    const trashId2 = trashRow.rows[0].id;

    // Die id ist inzwischen frei — eine neue Zeile bekommt sie zugewiesen, bevor wiederhergestellt wird.
    await db.pool.query(`INSERT INTO general_devices (id, customer_id, name) VALUES ($1, $2, $3)`, [
      fixture.geraetA, fixture.kunde, "Neu vergeben",
    ]);

    const kollision = await json("POST", `/api/trash/${trashId2}/restore`);
    assert.equal(kollision.status, 409);
    assert.equal(kollision.body.error, "Die Kennung ist inzwischen neu vergeben");

    // Die Trash-Zeile bleibt (nicht verloren) — nur nicht automatisch anwendbar.
    const stillThere = await db.pool.query(`SELECT 1 FROM record_trash WHERE id = $1`, [trashId2]);
    assert.equal(stillThere.rows.length, 1);
  });

  // --- access_credentials: relations-Typ "credential" weicht vom Tag-Typ "access_credential" ab ---

  test("Zugänge: relations-Typname 'credential' (nicht 'access_credential') übersteht Löschen und Wiederherstellen, Chiffrat bleibt unverändert", async () => {
    const cred = await db.pool.query(
      `INSERT INTO access_credentials (customer_id, anwendung, portal, benutzer, passwort, bemerkung, kategorie, kundennummer)
       VALUES ($1, 'TestPortal', 'https://portal.example', 'admin', 'chiffrat:xyz==', '', 'anwendung', '') RETURNING id`,
      [fixture.kunde]
    );
    const credId = cred.rows[0].id;
    await tag(fixture.kunde, "wichtig", "access_credential", credId);
    await relation(fixture.kunde, "credential", credId, "general_device", fixture.geraetB, "gehört zu");

    const weg = await json("DELETE", `/api/access-credentials/${credId}`);
    assert.equal(weg.status, 204);

    const relWeg = await db.pool.query(`SELECT * FROM relations WHERE a_type = 'credential' AND a_id = $1`, [credId]);
    assert.equal(relWeg.rows.length, 0);

    const trashRow = await db.pool.query(
      `SELECT * FROM record_trash WHERE table_name = 'access_credentials' AND record_id = $1`,
      [credId]
    );
    assert.equal(trashRow.rows.length, 1);
    assert.equal(trashRow.rows[0].payload.row.passwort, "chiffrat:xyz==", "das Chiffrat darf sich nicht ändern");
    assert.equal(trashRow.rows[0].payload.relations[0].a_type, "credential");
    const trashId = trashRow.rows[0].id;

    const liste = await json("GET", `/api/customers/${fixture.kunde}/trash`);
    const eintrag = liste.body.find((e) => e.id === trashId);
    assert.equal(eintrag.entity_label, "Zugang");
    assert.equal(eintrag.name, "TestPortal");

    const zurueck = await json("POST", `/api/trash/${trashId}/restore`);
    assert.equal(zurueck.status, 200);
    assert.deepEqual(zurueck.body, { table_name: "access_credentials", record_id: credId });

    const wieder = await db.pool.query(`SELECT * FROM access_credentials WHERE id = $1`, [credId]);
    assert.equal(wieder.rows[0].passwort, "chiffrat:xyz==");
    const relWieder = await db.pool.query(`SELECT * FROM relations WHERE a_type = 'credential' AND a_id = $1`, [credId]);
    assert.equal(relWieder.rows.length, 1);
    assert.equal(relWieder.rows[0].label, "gehört zu");

    const restoreAudit = audit.filter((a) => a.action === "restored" && a.entityType === "access_credential");
    assert.ok(restoreAudit.length > 0);
    for (const a of restoreAudit) {
      assert.equal(a.entityName, "TestPortal");
      assert.ok(!JSON.stringify(a).includes("chiffrat:xyz=="), "das Chiffrat darf nie im Verlauf stehen");
    }
  });

  // --- purgeTrash ---------------------------------------------------------------------------------

  test("purgeTrash entfernt Einträge älter als 30 Tage samt mitgeführter Anhang-Dateien", async () => {
    const kunde2 = await customer("Kunde Aufräumen");
    const geraet = await generalDevice(kunde2, "ALT-01");
    writeUploadFile("alt.txt", "wird gelöscht");
    await attachment("general_device", geraet, "alt.txt");

    const client = await db.pool.connect();
    await client.query("BEGIN");
    await trash.moveToTrash(client, {
      table: "general_devices", id: geraet, customerId: kunde2, taggable: "general_device", entityType: "general_device", actor: "tester",
    });
    await client.query("COMMIT");
    client.release();

    const trashRow = await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraet]);
    const trashId = trashRow.rows[0].id;
    await db.pool.query(`UPDATE record_trash SET deleted_at = now() - interval '31 days' WHERE id = $1`, [trashId]);

    // Ein zweiter, frischer Eintrag (< 30 Tage) darf nicht mitgeräumt werden.
    const geraetFrisch = await generalDevice(kunde2, "FRISCH-01");
    const client2 = await db.pool.connect();
    await client2.query("BEGIN");
    await trash.moveToTrash(client2, {
      table: "general_devices", id: geraetFrisch, customerId: kunde2, taggable: "general_device", entityType: "general_device", actor: "tester",
    });
    await client2.query("COMMIT");
    client2.release();

    // Ein Eintrag mit einer bereits fehlenden Anhang-Datei darf den Lauf nicht abbrechen (ENOENT).
    const geraetOhneDatei = await generalDevice(kunde2, "OHNE-DATEI");
    await attachment("general_device", geraetOhneDatei, "existiert-nicht.txt");
    const client3 = await db.pool.connect();
    await client3.query("BEGIN");
    await trash.moveToTrash(client3, {
      table: "general_devices", id: geraetOhneDatei, customerId: kunde2, taggable: "general_device", entityType: "general_device", actor: "tester",
    });
    await client3.query("COMMIT");
    client3.release();
    const trashRowOhneDatei = await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetOhneDatei]);
    await db.pool.query(`UPDATE record_trash SET deleted_at = now() - interval '31 days' WHERE id = $1`, [trashRowOhneDatei.rows[0].id]);

    const purged = await trash.purgeTrash(db.pool, 30, uploadsDir);
    assert.equal(purged, 2, "nur die beiden altén Einträge dürfen geräumt werden");

    const altWeg = await db.pool.query(`SELECT 1 FROM record_trash WHERE id = $1`, [trashId]);
    assert.equal(altWeg.rows.length, 0);
    assert.ok(!fs.existsSync(path.join(uploadsDir, "alt.txt")), "die Anhang-Datei muss entfernt sein");

    const ohneDateiWeg = await db.pool.query(`SELECT 1 FROM record_trash WHERE id = $1`, [trashRowOhneDatei.rows[0].id]);
    assert.equal(ohneDateiWeg.rows.length, 0);

    const frischBleibt = await db.pool.query(`SELECT 1 FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetFrisch]);
    assert.equal(frischBleibt.rows.length, 1, "ein frischer Eintrag darf nicht geräumt werden");
  });
}
