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
  // bauen würde — hier von Hand, weil server.js sich nicht isoliert importieren lässt. urlSegment ist
  // reine Test-Verdrahtung (registerDeleteRoute unten), kein Teil des trash.js-Vertrags.
  const registry = [
    { table: "general_devices", urlSegment: "general-devices", entityType: "general_device", entityLabel: "Gerät", nameField: "name", taggable: "general_device", relationType: trash.RELATION_TYPE_BY_TABLE.general_devices },
    { table: "it_users", urlSegment: "users", entityType: "it_user", entityLabel: "Benutzer", nameField: "benutzer", taggable: "it_user", relationType: trash.RELATION_TYPE_BY_TABLE.it_users },
    { table: "access_credentials", urlSegment: "access-credentials", entityType: "access_credential", entityLabel: "Zugang", nameField: "anwendung", taggable: "access_credential", relationType: trash.RELATION_TYPE_BY_TABLE.access_credentials },
    { table: "licenses", urlSegment: "licenses", entityType: "license", entityLabel: "Lizenz", nameField: "produkt", taggable: "license", relationType: trash.RELATION_TYPE_BY_TABLE.licenses },
    { table: "vlans", urlSegment: "vlans", entityType: "vlan", entityLabel: "VLAN", nameField: "vlan_id", taggable: null, relationType: trash.RELATION_TYPE_BY_TABLE.vlans },
  ];

  function registerDeleteRoute(app) {
    app.delete("/api/:urlSegment/:id", async (req, res) => {
      const rt = registry.find((r) => r.urlSegment === req.params.urlSegment);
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
  async function softDeleteCustomer(id) {
    await db.pool.query(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [id]);
  }
  async function location(customerId, name) {
    const { rows } = await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, name]);
    return rows[0].id;
  }
  async function rack(customerId, name) {
    const { rows } = await db.pool.query(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, $2, 42) RETURNING id`, [customerId, name]);
    return rows[0].id;
  }
  async function rackDevice(rackId, name) {
    const { rows } = await db.pool.query(
      `INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, $2, 'switch', 1) RETURNING id`,
      [rackId, name]
    );
    return rows[0].id;
  }
  async function generalDevice(customerId, name) {
    const { rows } = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`,
      [customerId, name]
    );
    return rows[0].id;
  }
  async function itUser(customerId, benutzer, linkedGeneralDeviceId) {
    const { rows } = await db.pool.query(
      `INSERT INTO it_users (customer_id, benutzer, linked_general_device_id) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, benutzer, linkedGeneralDeviceId ? String(linkedGeneralDeviceId) : ""]
    );
    return rows[0].id;
  }
  async function license(customerId, produkt) {
    const { rows } = await db.pool.query(`INSERT INTO licenses (customer_id, produkt) VALUES ($1, $2) RETURNING id`, [customerId, produkt]);
    return rows[0].id;
  }
  async function vlan(customerId, vlanId) {
    const { rows } = await db.pool.query(`INSERT INTO vlans (customer_id, vlan_id) VALUES ($1, $2) RETURNING id`, [customerId, vlanId]);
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
  async function deviceRelation(generalDeviceId, relatedDeviceId, label) {
    await db.pool.query(
      `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by) VALUES ($1,$2,$3,'tester')`,
      [generalDeviceId, relatedDeviceId, label]
    );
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

  test("GET /api/customers/:id/trash listet den Eintrag mit Typ, Name und Löschangaben — nie den vollen Payload", async () => {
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
    // Minor 6: die Liste trägt nur die Anzeigefelder, nie tags/relations/attachments/das Chiffrat.
    assert.deepEqual(Object.keys(eintrag).sort(), ["deleted_at", "deleted_by", "entity_label", "id", "name", "record_id", "table_name"]);
  });

  test("GET .../trash liefert 404 für einen unbekannten oder (soft-)gelöschten Kunden", async () => {
    const unbekannt = await json("GET", "/api/customers/999999/trash");
    assert.equal(unbekannt.status, 404);
    assert.equal(unbekannt.body.error, "Kunde nicht gefunden");

    const kundeWeg = await customer("Kunde wird gleich gelöscht");
    await softDeleteCustomer(kundeWeg);
    const geloescht = await json("GET", `/api/customers/${kundeWeg}/trash`);
    assert.equal(geloescht.status, 404);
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
    assert.equal(eintrag.customerName, "Kunde Papierkorb", "Minor 7: customerName fehlt im Restore-Audit");
    assert.equal(eintrag.detail, "RMM-Bezüge (Checks, Vorschläge, Agent-Zuordnung) werden dabei nicht wiederhergestellt.");
  });

  test("ein zweites Mal wiederherstellen liefert 404", async () => {
    const nochmal = await json("POST", `/api/trash/${fixture.trashA}/restore`);
    assert.equal(nochmal.status, 404);
  });

  // --- Kritisch 1: zwei Papierkorbeinträge für dieselbe (table_name, record_id) --------------------

  test("zwei Papierkorbeinträge für dieselbe id bleiben BEIDE erhalten (keine UNIQUE-Beschränkung mehr)", async () => {
    const geraetE = await generalDevice(fixture.kunde, "SRV-E01");
    const weg1 = await json("DELETE", `/api/general-devices/${geraetE}`);
    assert.equal(weg1.status, 204);
    const trashAlt = (await db.pool.query(
      `SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetE]
    )).rows[0].id;

    // Die id wird (hier absichtlich per direktem INSERT simuliert) neu vergeben, bevor der ältere
    // Papierkorbeintrag wiederhergestellt wird — restore muss das als "id ist gerade belegt" (409)
    // erkennen, nicht den älteren Eintrag stillschweigend verwerfen oder überschreiben.
    await db.pool.query(`INSERT INTO general_devices (id, customer_id, name) VALUES ($1, $2, $3)`, [
      geraetE, fixture.kunde, "Neu vergeben",
    ]);
    const kollision = await json("POST", `/api/trash/${trashAlt}/restore`);
    assert.equal(kollision.status, 409);
    assert.equal(kollision.body.error, "Die Kennung ist inzwischen neu vergeben");

    const weg2 = await json("DELETE", `/api/general-devices/${geraetE}`);
    assert.equal(weg2.status, 204);
    const alleTrashZeilen = await db.pool.query(
      `SELECT id, payload FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1 ORDER BY id`,
      [geraetE]
    );
    assert.equal(alleTrashZeilen.rows.length, 2, "beide Löschungen müssen als eigene Papierkorbzeilen erhalten bleiben");
    assert.equal(alleTrashZeilen.rows[0].id, trashAlt);
    assert.equal(alleTrashZeilen.rows[0].payload.row.name, "SRV-E01", "der ältere Eintrag darf nicht überschrieben worden sein");
    const trashNeu = alleTrashZeilen.rows[1].id;
    assert.equal(alleTrashZeilen.rows[1].payload.row.name, "Neu vergeben");

    // Die id ist jetzt wieder frei — der neuere Eintrag lässt sich ohne weiteres Löschen wiederherstellen.
    const zurueckNeu = await json("POST", `/api/trash/${trashNeu}/restore`);
    assert.equal(zurueckNeu.status, 200);
    const wieder = await db.pool.query(`SELECT name FROM general_devices WHERE id = $1`, [geraetE]);
    assert.equal(wieder.rows[0].name, "Neu vergeben");

    // Und der ÄLTERE Eintrag ist immer noch da und liefert (die id ist jetzt wieder belegt) 409 —
    // er wurde beim vorigen restore weder verworfen noch stillschweigend gelöscht.
    const nochEinmal = await json("POST", `/api/trash/${trashAlt}/restore`);
    assert.equal(nochEinmal.status, 409);
  });

  // --- Wichtig 3: die Sequenz wird beim Wiederherstellen nie nach unten gesetzt --------------------

  test("die id-Sequenz wird beim Wiederherstellen nie erniedrigt — eine neue Zeile bekommt nie eine noch im Papierkorb wartende id", async () => {
    const kundeSeq = await customer("Kunde Sequenz");
    const idN = await generalDevice(kundeSeq, "SEQ-N");
    const idM = await generalDevice(kundeSeq, "SEQ-M"); // idM > idN, direkt danach angelegt
    assert.ok(idM > idN);

    assert.equal((await json("DELETE", `/api/general-devices/${idN}`)).status, 204);
    assert.equal((await json("DELETE", `/api/general-devices/${idM}`)).status, 204);

    const trashN = (await db.pool.query(
      `SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [idN]
    )).rows[0].id;
    const trashM = (await db.pool.query(
      `SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [idM]
    )).rows[0].id;

    // idN (die NIEDRIGERE id) zuerst wiederherstellen — ein naives setval(max(id)) setzte die
    // Sequenz hier auf idN zurück, obwohl idM noch aussteht.
    assert.equal((await json("POST", `/api/trash/${trashN}/restore`)).status, 200);

    const idNeu = await generalDevice(kundeSeq, "SEQ-NEU");
    assert.equal(idNeu, idM + 1, "die neue Zeile darf nicht die noch im Papierkorb wartende id idM bekommen");

    // idM ist immer noch frei (idNeu hat sich idM+1 geholt) — Wiederherstellen muss jetzt gelingen.
    const zurueckM = await json("POST", `/api/trash/${trashM}/restore`);
    assert.equal(zurueckM.status, 200);
    assert.equal(zurueckM.body.record_id, idM);
  });

  // --- Wichtig 4: hängende Verweise dürfen die Wiederherstellung nicht mit 500 abbrechen -----------

  test("Wiederherstellen übersteht einen inzwischen gelöschten Standort, Tag, Rack-Gerät und verwaiste Kanten", async () => {
    const kunde3 = await customer("Kunde Robustheit");
    const standort = await location(kunde3, "Serverraum");
    const rackId = await rack(kunde3, "Rack 1");
    const rackDev = await rackDevice(rackId, "SW-01");

    const geraetH = await generalDevice(kunde3, "SRV-H");
    await db.pool.query(`UPDATE general_devices SET location_id = $1, linked_device_id = $2 WHERE id = $3`, [
      standort, String(rackDev), geraetH,
    ]);
    const tagH = await tag(kunde3, "wird-geloescht", "general_device", geraetH);
    const geraetI = await generalDevice(kunde3, "SRV-I"); // "anderes Ende" einer relations-Kante
    const geraetJ = await generalDevice(kunde3, "SRV-J"); // "anderes Ende" einer device_relations-Kante
    await relation(kunde3, "general_device", geraetH, "general_device", geraetI, "verbunden");
    await deviceRelation(geraetH, geraetJ, "hostet");

    const weg = await json("DELETE", `/api/general-devices/${geraetH}`);
    assert.equal(weg.status, 204);
    const trashRow = await db.pool.query(`SELECT * FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetH]);
    const payload = trashRow.rows[0].payload;
    assert.equal(payload.row.location_id, standort);
    assert.equal(payload.row.linked_device_id, String(rackDev));
    assert.deepEqual(payload.tags, [tagH]);
    assert.equal(payload.relations.length, 1);
    assert.equal(payload.deviceRelations.length, 1);
    const trashH = trashRow.rows[0].id;

    // Alles, worauf die Zeile verweist, verschwindet, während sie im Papierkorb liegt.
    await db.pool.query(`DELETE FROM tags WHERE id = $1`, [tagH]);
    await db.pool.query(`DELETE FROM locations WHERE id = $1`, [standort]);
    await db.pool.query(`DELETE FROM racks WHERE id = $1`, [rackId]); // nimmt rackDev per CASCADE mit
    await db.pool.query(`DELETE FROM general_devices WHERE id = $1`, [geraetI]); // permanent, nicht über den Papierkorb
    await db.pool.query(`DELETE FROM general_devices WHERE id = $1`, [geraetJ]);

    const zurueck = await json("POST", `/api/trash/${trashH}/restore`);
    assert.equal(zurueck.status, 200, "ein hängender Verweis darf die Wiederherstellung nicht mit 500 abbrechen");

    const wieder = await db.pool.query(`SELECT * FROM general_devices WHERE id = $1`, [geraetH]);
    assert.equal(wieder.rows.length, 1);
    assert.equal(wieder.rows[0].location_id, null, "location_id muss geleert sein");
    assert.equal(wieder.rows[0].linked_device_id, "", "linked_device_id muss geleert sein");

    const tagAssignWieder = await db.pool.query(`SELECT * FROM tag_assignments WHERE entity_type = 'general_device' AND entity_id = $1`, [geraetH]);
    assert.equal(tagAssignWieder.rows.length, 0, "der gelöschte Tag darf nicht wieder auftauchen");

    const relWieder = await db.pool.query(`SELECT * FROM relations WHERE a_type = 'general_device' AND a_id = $1`, [geraetH]);
    assert.equal(relWieder.rows.length, 0, "eine Kante zu einem verschwundenen Ziel darf nicht wieder angelegt werden");

    const drWieder = await db.pool.query(`SELECT * FROM device_relations WHERE general_device_id = $1`, [geraetH]);
    assert.equal(drWieder.rows.length, 0, "eine device_relations-Kante zu einem verschwundenen Ziel darf nicht wieder angelegt werden");
  });

  test("it_users: ein gelöschtes verlinktes Gerät wird beim Wiederherstellen geleert, nicht als 500 abgelehnt", async () => {
    const kunde4 = await customer("Kunde Robustheit Benutzer");
    const geraetK = await generalDevice(kunde4, "SRV-K");
    const userL = await itUser(kunde4, "Nutzer L", geraetK);

    assert.equal((await json("DELETE", `/api/users/${userL}`)).status, 204);
    const trashRow = await db.pool.query(`SELECT id, payload FROM record_trash WHERE table_name = 'it_users' AND record_id = $1`, [userL]);
    assert.equal(trashRow.rows[0].payload.row.linked_general_device_id, String(geraetK));

    await db.pool.query(`DELETE FROM general_devices WHERE id = $1`, [geraetK]);

    const zurueck = await json("POST", `/api/trash/${trashRow.rows[0].id}/restore`);
    assert.equal(zurueck.status, 200);
    const wieder = await db.pool.query(`SELECT linked_general_device_id FROM it_users WHERE id = $1`, [userL]);
    assert.equal(wieder.rows[0].linked_general_device_id, "");
  });

  // --- Wichtig 5: device_relations reisen mit ------------------------------------------------------

  test("device_relations kommen mit derselben id-Zuordnung zurück (beide Richtungen)", async () => {
    const kunde5 = await customer("Kunde device_relations");
    const hostM = await generalDevice(kunde5, "HOST-M");
    const vmN = await generalDevice(kunde5, "VM-N");
    await deviceRelation(hostM, vmN, "hostet");

    const wegM = await json("DELETE", `/api/general-devices/${hostM}`);
    assert.equal(wegM.status, 204);
    const nachLoeschenM = await db.pool.query(`SELECT * FROM device_relations WHERE general_device_id = $1 OR related_device_id = $1`, [hostM]);
    assert.equal(nachLoeschenM.rows.length, 0, "device_relations muss per CASCADE mitgelöscht worden sein");
    const trashM = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [hostM])).rows[0].id;

    assert.equal((await json("POST", `/api/trash/${trashM}/restore`)).status, 200);
    const wiederM = await db.pool.query(`SELECT * FROM device_relations WHERE general_device_id = $1 AND related_device_id = $2`, [hostM, vmN]);
    assert.equal(wiederM.rows.length, 1);
    assert.equal(wiederM.rows[0].label, "hostet");

    // Dieselbe Kante von der ANDEREN Seite gelöscht (related_device_id statt general_device_id) —
    // dieselbe Erfassung/Abfrage (WHERE general_device_id=$1 OR related_device_id=$1) muss auch hier greifen.
    const hostP = await generalDevice(kunde5, "HOST-P");
    const vmQ = await generalDevice(kunde5, "VM-Q");
    await deviceRelation(hostP, vmQ, "hängt an");
    assert.equal((await json("DELETE", `/api/general-devices/${vmQ}`)).status, 204);
    const trashQ = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [vmQ])).rows[0].id;
    assert.equal((await json("POST", `/api/trash/${trashQ}/restore`)).status, 200);
    const wiederQ = await db.pool.query(`SELECT * FROM device_relations WHERE general_device_id = $1 AND related_device_id = $2`, [hostP, vmQ]);
    assert.equal(wiederQ.rows.length, 1);
    assert.equal(wiederQ.rows[0].label, "hängt an");
  });

  // --- Restore nach gelöschtem Kunden --------------------------------------------------------------

  test("Wiederherstellen liefert 404, wenn der Kunde zwischenzeitlich (soft-)gelöscht wurde", async () => {
    const kunde6 = await customer("Kunde verschwindet");
    const geraetR = await generalDevice(kunde6, "SRV-R");
    assert.equal((await json("DELETE", `/api/general-devices/${geraetR}`)).status, 204);
    const trashR = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetR])).rows[0].id;

    await softDeleteCustomer(kunde6);

    const zurueck = await json("POST", `/api/trash/${trashR}/restore`);
    assert.equal(zurueck.status, 404);
  });

  // --- it_users / licenses / vlans: derselbe Ablauf wie general_devices ----------------------------

  test("it_users: löschen und wiederherstellen mit derselben id", async () => {
    const kundeU = await customer("Kunde Benutzer");
    const userS = await itUser(kundeU, "Nutzer S", null);
    assert.equal((await json("DELETE", `/api/users/${userS}`)).status, 204);
    const liste = await json("GET", `/api/customers/${kundeU}/trash`);
    const eintrag = liste.body.find((e) => e.record_id === userS);
    assert.equal(eintrag.table_name, "it_users");
    assert.equal(eintrag.entity_label, "Benutzer");
    assert.equal(eintrag.name, "Nutzer S");
    const zurueck = await json("POST", `/api/trash/${eintrag.id}/restore`);
    assert.equal(zurueck.status, 200);
    assert.deepEqual(zurueck.body, { table_name: "it_users", record_id: userS });
    const wieder = await db.pool.query(`SELECT * FROM it_users WHERE id = $1`, [userS]);
    assert.equal(wieder.rows[0].benutzer, "Nutzer S");
  });

  test("licenses: löschen und wiederherstellen mit derselben id", async () => {
    const kundeL = await customer("Kunde Lizenzen");
    const lizT = await license(kundeL, "Office 365");
    assert.equal((await json("DELETE", `/api/licenses/${lizT}`)).status, 204);
    const liste = await json("GET", `/api/customers/${kundeL}/trash`);
    const eintrag = liste.body.find((e) => e.record_id === lizT);
    assert.equal(eintrag.table_name, "licenses");
    assert.equal(eintrag.entity_label, "Lizenz");
    assert.equal(eintrag.name, "Office 365");
    const zurueck = await json("POST", `/api/trash/${eintrag.id}/restore`);
    assert.equal(zurueck.status, 200);
    const wieder = await db.pool.query(`SELECT * FROM licenses WHERE id = $1`, [lizT]);
    assert.equal(wieder.rows[0].produkt, "Office 365");
  });

  test("vlans: löschen und wiederherstellen mit derselben id (kein taggable, keine relations)", async () => {
    const kundeV = await customer("Kunde VLANs");
    const vlanU = await vlan(kundeV, "10");
    assert.equal((await json("DELETE", `/api/vlans/${vlanU}`)).status, 204);
    const liste = await json("GET", `/api/customers/${kundeV}/trash`);
    const eintrag = liste.body.find((e) => e.record_id === vlanU);
    assert.equal(eintrag.table_name, "vlans");
    assert.equal(eintrag.entity_label, "VLAN");
    assert.equal(eintrag.name, "10");
    const zurueck = await json("POST", `/api/trash/${eintrag.id}/restore`);
    assert.equal(zurueck.status, 200);
    const wieder = await db.pool.query(`SELECT * FROM vlans WHERE id = $1`, [vlanU]);
    assert.equal(wieder.rows[0].vlan_id, "10");
  });

  // --- Zugänge: relations-Typ "credential" weicht vom Tag-Typ "access_credential" ab ---------------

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

  test("purgeTrash entfernt Einträge älter als 30 Tage samt mitgeführter Anhang-Dateien (path.basename gegen Pfad-Ausbruch)", async () => {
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

    // Minor 11: ein Dateiname mit Pfad-Anteil ("../") darf beim Aufräumen nicht aus uploadsDir
    // ausbrechen — path.basename() muss ihn vorher auf den reinen Dateinamen kürzen.
    const geraetBoesePfad = await generalDevice(kunde2, "BOESER-PFAD");
    await attachment("general_device", geraetBoesePfad, "../../evil.txt");
    const client4 = await db.pool.connect();
    await client4.query("BEGIN");
    await trash.moveToTrash(client4, {
      table: "general_devices", id: geraetBoesePfad, customerId: kunde2, taggable: "general_device", entityType: "general_device", actor: "tester",
    });
    await client4.query("COMMIT");
    client4.release();
    const trashRowBoesePfad = await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetBoesePfad]);
    await db.pool.query(`UPDATE record_trash SET deleted_at = now() - interval '31 days' WHERE id = $1`, [trashRowBoesePfad.rows[0].id]);

    const purged = await trash.purgeTrash(db.pool, 30, uploadsDir);
    assert.equal(purged, 3, "die drei alten Einträge (inkl. fehlender und bösartiger Datei) müssen geräumt werden");

    const altWeg = await db.pool.query(`SELECT 1 FROM record_trash WHERE id = $1`, [trashId]);
    assert.equal(altWeg.rows.length, 0);
    assert.ok(!fs.existsSync(path.join(uploadsDir, "alt.txt")), "die Anhang-Datei muss entfernt sein");

    const ohneDateiWeg = await db.pool.query(`SELECT 1 FROM record_trash WHERE id = $1`, [trashRowOhneDatei.rows[0].id]);
    assert.equal(ohneDateiWeg.rows.length, 0);

    const boesePfadWeg = await db.pool.query(`SELECT 1 FROM record_trash WHERE id = $1`, [trashRowBoesePfad.rows[0].id]);
    assert.equal(boesePfadWeg.rows.length, 0);

    const frischBleibt = await db.pool.query(`SELECT 1 FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraetFrisch]);
    assert.equal(frischBleibt.rows.length, 1, "ein frischer Eintrag darf nicht geräumt werden");
  });

  // Review Runde 3, Befund M4: ein unlink-Fehler jenseits von ENOENT flog bis Runde 3 aus
  // purgeTrash heraus und riss den ganzen Lauf mit — alle noch nicht besuchten Einträge blieben
  // über ihre 30 Tage hinaus liegen, und der nächste Lauf stolperte über dieselbe Datei wieder.
  // Nachgestellt mit einem Verzeichnis anstelle der Anhang-Datei: unlink() darauf scheitert mit
  // EISDIR/EPERM, und zwar auch als root (ein chmod täte das nicht).
  test("purgeTrash: eine nicht löschbare Anhang-Datei stoppt den Lauf nicht", async () => {
    const kunde3 = await customer("Kunde Klemmende Datei");

    async function alterEintrag(name, dateiname) {
      const geraet = await generalDevice(kunde3, name);
      await attachment("general_device", geraet, dateiname);
      const client = await db.pool.connect();
      await client.query("BEGIN");
      await trash.moveToTrash(client, {
        table: "general_devices", id: geraet, customerId: kunde3, taggable: "general_device",
        entityType: "general_device", actor: "tester",
      });
      await client.query("COMMIT");
      client.release();
      const { rows } = await db.pool.query(
        `SELECT id FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [geraet]);
      await db.pool.query(`UPDATE record_trash SET deleted_at = now() - interval '31 days' WHERE id = $1`, [rows[0].id]);
      return rows[0].id;
    }

    fs.mkdirSync(path.join(uploadsDir, "klemmt.txt"));
    const klemmend = await alterEintrag("KLEMMT-01", "klemmt.txt");
    writeUploadFile("danach.txt", "muss trotzdem weg");
    const danach = await alterEintrag("DANACH-01", "danach.txt");

    const purged = await trash.purgeTrash(db.pool, 30, uploadsDir);
    assert.equal(purged, 2, "beide Einträge müssen geräumt sein, trotz der klemmenden Datei");

    const { rows } = await db.pool.query(`SELECT id FROM record_trash WHERE id = ANY($1::int[])`, [[klemmend, danach]]);
    assert.equal(rows.length, 0, "auch der Eintrag mit der klemmenden Datei verschwindet — die Zeile ist das Datenschutz-Problem");
    assert.ok(!fs.existsSync(path.join(uploadsDir, "danach.txt")), "der Eintrag nach dem Fehler wurde übersprungen");

    fs.rmSync(path.join(uploadsDir, "klemmt.txt"), { recursive: true, force: true });
  });
}
