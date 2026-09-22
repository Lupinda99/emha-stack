// API-Tests für flexible Assets, Verknüpfungen und das Ablauf-Dashboard gegen eine
// Wegwerf-Datenbank (Muster: documents.test.js, agent-api.test.js).
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen, damit
// `node --test` auch im nackten node:20-alpine ohne Datenbank durchläuft.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf bisher nur einzelne Testdateien.
// Diese Datei braucht dort eine eigene Zeile (siehe Abgabe-Hinweis) — ohne sie läuft sie nie.
//
// Nicht getestet, weil nicht hier zuhause: die globale Schreibsperre für "doku-readonly"
// (permissions.test.js) und die ID-Prüfung von app.param (id-param.test.js). Getestet wird, was
// assets-routes.js selbst entscheidet — und die mitgelieferten Typen (015 legt acht an, 021 nimmt
// die drei Geräte-Arten wieder heraus; es bleiben fünf).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Assets und Verknüpfungen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const assetsRoutes = require("./assets-routes");
  const multer = require("multer");
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const nodeCrypto = require("crypto");

  let db, server, base, uploadsDir;
  const audit = [];
  let currentGroups = "admins";

  // Die Kennungen der Testdaten, in before() gefüllt.
  const fixture = {};

  // Nachbau von registerAttachmentRoutes aus server.js (server.js selbst lässt sich nicht isoliert
  // laden — Muster: registerDeleteRoute in trash-db.test.js). Liste/Anlegen je Typ über diese
  // Funktion (genau die Signatur, die assets-routes.js über deps.registerAttachmentRoutes bekommt —
  // dieser Test übt also den echten Verdrahtungspfad), Download/Löschen einmal global, wie in
  // server.js.
  function makeAttachmentRoutes(app, pool) {
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-assets-attach-test-"));
    const upload = multer({
      storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, uploadsDir),
        filename: (req, file, cb) => {
          const safeExt = path.extname(file.originalname).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, "");
          cb(null, `${nodeCrypto.randomUUID()}${safeExt}`);
        },
      }),
      limits: { fileSize: 25 * 1024 * 1024 },
    });

    function registerAttachmentRoutes(urlPrefix, entityType, ownerLookup) {
      app.get(`/api/${urlPrefix}/:id/attachments`, async (req, res) => {
        const owner = await ownerLookup(req.params.id);
        if (!owner) return res.status(404).json({ error: "Nicht gefunden" });
        const { rows } = await pool.query(
          `SELECT id, original_name, mime_type, size_bytes, created_at, created_by FROM attachments
           WHERE entity_type = $1 AND entity_id = $2 ORDER BY created_at`,
          [entityType, req.params.id]
        );
        res.json({ items: rows });
      });

      app.post(`/api/${urlPrefix}/:id/attachments`, async (req, res) => {
        const owner = await ownerLookup(req.params.id);
        if (!owner) return res.status(404).json({ error: "Nicht gefunden" });
        upload.single("file")(req, res, async (err) => {
          if (err) return res.status(400).json({ error: "Upload fehlgeschlagen." });
          if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
          const { rows } = await pool.query(
            `INSERT INTO attachments (entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, original_name, mime_type, size_bytes, created_at, created_by`,
            [entityType, req.params.id, req.file.filename, req.file.originalname, req.file.mimetype, req.file.size, req.header("x-test-user") || "tester"]
          );
          res.status(201).json(rows[0]);
        });
      });
    }

    app.get("/api/attachments/:id/download", async (req, res) => {
      const result = await pool.query(`SELECT * FROM attachments WHERE id = $1`, [req.params.id]);
      if (result.rows.length === 0) return res.status(404).send("nicht gefunden");
      const att = result.rows[0];
      res.download(path.join(uploadsDir, att.filename), att.original_name);
    });

    app.delete("/api/attachments/:id", async (req, res) => {
      const result = await pool.query(`SELECT * FROM attachments WHERE id = $1`, [req.params.id]);
      if (result.rows.length === 0) return res.status(204).end();
      const att = result.rows[0];
      const fp = path.join(uploadsDir, att.filename);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
      await pool.query(`DELETE FROM attachments WHERE id = $1`, [req.params.id]);
      res.status(204).end();
    });

    return registerAttachmentRoutes;
  }

  before(async () => {
    db = await freshDb();
    const app = express();
    // Dieselbe Umhüllung wie in server.js: ohne sie bliebe eine abgewiesene Zusage in einem
    // Handler als hängende Anfrage stehen, und ein kaputter Test liefe in einen Zeitablauf statt
    // in eine Fehlermeldung.
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    const registerAttachmentRoutes = makeAttachmentRoutes(app, db.pool);
    assetsRoutes.register(app, {
      pool: db.pool,
      logAudit: async (_db, entry) => { audit.push(entry); },
      currentUser: (req) => req.header("x-test-user") || "tester",
      isAdminReq: () => currentGroups.split("|").includes("admins"),
      customerNameOf: async (id) => {
        const { rows } = await db.pool.query(`SELECT name FROM customers WHERE id = $1`, [id]);
        return rows[0] ? rows[0].name : "";
      },
      viaAssistant: (_req, detail) => detail,
      registerAttachmentRoutes,
      // Dieselbe Abfrage wie expiringLicenseRows in server.js — der Test reicht sie herein, weil
      // server.js selbst sich nicht laden lässt (es verbindet beim Import zur echten Datenbank).
      expiringLicenses: async (days, customerId) => {
        const params = [days];
        let filter = "";
        if (customerId) { params.push(customerId); filter = ` AND l.customer_id = $${params.length}`; }
        const { rows } = await db.pool.query(
          `SELECT l.id, l.produkt, l.lizenz, l.ablaufdatum, l.installiert_auf, c.id AS customer_id, c.name AS customer_name
             FROM licenses l JOIN customers c ON c.id = l.customer_id
            WHERE l.ablaufdatum ~ '^\\d{4}-\\d{2}-\\d{2}$'
              AND l.ablaufdatum::date <= (now() + ($1 || ' days')::interval)::date
              AND c.deleted_at IS NULL${filter}
            ORDER BY l.ablaufdatum ASC`,
          params
        );
        return rows;
      },
    });
    // Zugangsdaten sind ein registerRecordType()-Datensatztyp (server.js), keine assets-routes.js-
    // Sache — hier von Hand genau wie registerRecordType es täte: urlSegment "access-credentials",
    // entityType "access_credential" (derselbe Wert, den Tags und der Papierkorb für dieselbe Zeile
    // benutzen), ownerLookup prüft nur Existenz.
    registerAttachmentRoutes(
      "access-credentials", "access_credential",
      (id) => db.pool.query(`SELECT customer_id FROM access_credentials WHERE id = $1`, [id]).then((r) => r.rows[0] || null)
    );
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    fixture.kundeA = await customer("Kunde A");
    fixture.kundeB = await customer("Kunde B");
    fixture.geraetA = await generalDevice(fixture.kundeA, "SRV-A01");
    fixture.geraetB = await generalDevice(fixture.kundeB, "SRV-B01");
    fixture.dokumentA = await document(fixture.kundeA, "Backup-Konzept");
    fixture.lizenzA = await license(fixture.kundeA, "Veeam Backup Essentials", inTagen(20));
    await license(fixture.kundeA, "Uralt-Lizenz", inTagen(-400));
    await license(fixture.kundeA, "Kaputtes Datum", "irgendwann");
    fixture.credA = await credential(fixture.kundeA, "TestPortal");
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
    if (uploadsDir) fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  // --- Hilfen -----------------------------------------------------------------------------------

  const req = (method, path, body) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (method, path, body) => {
    const res = await req(method, path, body);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };

  function inTagen(n) {
    return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  }

  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function generalDevice(customerId, name) {
    const { rows } = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, name]);
    return rows[0].id;
  }
  async function document(customerId, title) {
    const { rows } = await db.pool.query(
      `INSERT INTO documents (customer_id, title, slug) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, title, title.toLowerCase()]);
    return rows[0].id;
  }
  async function license(customerId, produkt, ablaufdatum) {
    const { rows } = await db.pool.query(
      `INSERT INTO licenses (customer_id, produkt, ablaufdatum) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, produkt, ablaufdatum]);
    return rows[0].id;
  }
  async function credential(customerId, anwendung) {
    const { rows } = await db.pool.query(
      `INSERT INTO access_credentials (customer_id, anwendung, portal, benutzer, passwort, bemerkung, kategorie, kundennummer)
       VALUES ($1, $2, '', '', '', '', 'anwendung', '') RETURNING id`,
      [customerId, anwendung]
    );
    return rows[0].id;
  }
  async function typeByName(name) {
    const { body } = await json("GET", "/api/asset-types?archived=1");
    return body.items.find((t) => t.name === name);
  }

  // --- Mitgelieferte Typen aus der Migration ------------------------------------------------------

  // Acht Arten liefert 015; Drucker/MFP, Firewall und Telefonanlage nimmt 021 wieder heraus —
  // das sind Geräte und gehören ins Inventar, nicht in die flexiblen Assets (Spec Runde 3 §4.2).
  test("die Migration liefert fünf Asset-Typen, jeder mit Feldern und einem Ablauffeld", async () => {
    const { status, body } = await json("GET", "/api/asset-types");
    assert.equal(status, 200);
    assert.equal(body.items.length, 5);
    assert.deepEqual(
      body.items.map((t) => t.name).sort(),
      ["Backup-Job", "Domain", "Microsoft-365-Tenant", "SSL-Zertifikat", "Wartungsvertrag"].sort()
    );
    for (const t of body.items) {
      assert.ok(t.fields_json.length >= 5, `Typ ohne genug Felder: ${t.name}`);
      assert.ok(t.fields_json.some((f) => f.expires && f.type === "date"), `Typ ohne Ablauffeld: ${t.name}`);
      assert.ok(t.fields_json.some((f) => f.show_in_list), `Typ ohne Listenfeld: ${t.name}`);
      // Symbolnamen stammen aus dem festen Satz — sonst zeichnete die Oberfläche nur Kästchen.
      assert.ok(require("./assets").ASSET_ICONS.includes(t.icon), `unbekanntes Symbol: ${t.icon}`);
    }
  });

  test("Asset-Typen bearbeiten darf nur ein Administrator", async () => {
    const typ = await typeByName("Domain");
    currentGroups = "doku-no-secrets";
    const denied = await json("PATCH", `/api/asset-types/${typ.id}`, { description: "geändert" });
    assert.equal(denied.status, 403);
    assert.ok(audit.some((a) => a.result === "denied" && /Asset-Typen/.test(a.detail)), "Ablehnung fehlt im Verlauf");
    currentGroups = "admins";
    const ok = await json("PATCH", `/api/asset-types/${typ.id}`, { description: "geändert" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.type.description, "geändert");
  });

  test("ein Typ mit kaputter Felddefinition wird abgelehnt, bevor etwas gespeichert wird", async () => {
    const vorher = await json("GET", "/api/asset-types");
    const res = await json("POST", "/api/asset-types", {
      name: "USV", fields: [{ label: "Kapazität", type: "number", expires: true }],
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Nur Datumsfelder/);
    const nachher = await json("GET", "/api/asset-types");
    assert.equal(nachher.body.items.length, vorher.body.items.length);
  });

  // --- Assets anlegen und prüfen ------------------------------------------------------------------

  test("ein Asset ohne Pflichtfeld wird abgelehnt, mit gültigen Werten angelegt", async () => {
    const typ = await typeByName("Domain");
    const fehlt = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: typ.id, name: "kunde-a.example", values: { registrar: "Beispiel" },
    });
    assert.equal(fehlt.status, 400);
    assert.match(fehlt.body.error, /Pflichtfeld/);

    const ok = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: typ.id,
      name: "kunde-a.example",
      values: { domain: "kunde-a.example", registrar: "Beispiel-Registrar", ablauf: inTagen(40), auto_verlaengerung: true },
      tags: ["Ablauf prüfen", "Ablauf prüfen"],
      notes: "Demo",
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.asset.values_json.domain, "kunde-a.example");
    assert.equal(ok.body.asset.values_json.auto_verlaengerung, true);
    assert.deepEqual(ok.body.asset.tags_json, ["Ablauf prüfen"], "doppelte Schlagworte werden zusammengefasst");
    assert.ok(audit.some((a) => a.entityType === "asset" && a.action === "created" && a.entityName === "kunde-a.example"));
    fixture.domainA = ok.body.asset.id;
  });

  test("ein Verweis auf ein Gerät eines ANDEREN Kunden wird abgelehnt", async () => {
    const typ = await typeByName("Backup-Job");
    const fremd = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: typ.id, name: "BKP-A", values: { quelle: "Veeam", geraet: `general_device:${fixture.geraetB}` },
    });
    assert.equal(fremd.status, 400);
    assert.match(fremd.body.error, /anderen Kunden/);

    const eigen = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: typ.id,
      name: "BKP-A",
      values: { quelle: "Veeam", ziel: "NAS-A01", geraet: `general_device:${fixture.geraetA}`, naechster_rueckspieltest: inTagen(200) },
    });
    assert.equal(eigen.status, 201);
    fixture.backupA = eigen.body.asset.id;
  });

  test("ein Verweis auf ein Ziel, das es nicht gibt, wird abgelehnt", async () => {
    const typ = await typeByName("Backup-Job");
    const res = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: typ.id, name: "Sicherung", values: { quelle: "SRV-A01", konzept: 999999 },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /gibt es nicht/);
  });

  test("GET /api/assets/:id löst Verweise mit Namen und Sprungziel auf", async () => {
    const { status, body } = await json("GET", `/api/assets/${fixture.backupA}`);
    assert.equal(status, 200);
    assert.equal(body.asset.name, "BKP-A");
    assert.equal(body.type.name, "Backup-Job");
    assert.equal(body.refs.geraet.name, "SRV-A01");
    assert.equal(body.refs.geraet.href, `#/kunden/${fixture.kundeA}/geraete/${fixture.geraetA}`);
    assert.equal(body.expiries.length, 1);
    assert.equal(body.expiries[0].label, "Nächster Rückspieltest");
  });

  test("die Kundenliste filtert nach Art, Schlagwort und Volltext über die Feldwerte", async () => {
    const domainTyp = await typeByName("Domain");
    const alle = await json("GET", `/api/customers/${fixture.kundeA}/assets`);
    assert.equal(alle.status, 200);
    assert.equal(alle.body.items.length, 2);
    // Die Typliste trägt Zähler und Listenfelder mit, damit die Oberfläche die Tabelle bauen kann.
    const domainEintrag = alle.body.types.find((t) => t.id === domainTyp.id);
    assert.equal(domainEintrag.count, 1);
    assert.ok(domainEintrag.listFields.length > 0);

    const nachTyp = await json("GET", `/api/customers/${fixture.kundeA}/assets?type=${domainTyp.id}`);
    assert.equal(nachTyp.body.items.length, 1);

    const nachTag = await json("GET", `/api/customers/${fixture.kundeA}/assets?tag=${encodeURIComponent("Ablauf prüfen")}`);
    assert.equal(nachTag.body.items.length, 1);

    // Volltext über values_json: "Veeam" steht in keinem Namen, nur in einem Feldwert.
    const volltext = await json("GET", `/api/customers/${fixture.kundeA}/assets?q=Veeam`);
    assert.equal(volltext.body.items.length, 1);
    assert.equal(volltext.body.items[0].name, "BKP-A");

    // Fremde Kunden bleiben außen vor.
    const kundeB = await json("GET", `/api/customers/${fixture.kundeB}/assets`);
    assert.equal(kundeB.body.items.length, 0);
  });

  test("die globale Suche findet ein Asset über einen Feldwert", async () => {
    const treffer = await assetsRoutes.searchAssets(db.pool, "Veeam", 10);
    assert.equal(treffer.length, 1);
    assert.equal(treffer[0].type, "Asset");
    assert.equal(treffer[0].customerId, fixture.kundeA);
    assert.equal(treffer[0].link, `/kunden/${fixture.kundeA}/assets/${fixture.backupA}`);
  });

  test("PATCH ändert einzelne Werte, ohne die übrigen zu verlieren", async () => {
    const res = await json("PATCH", `/api/assets/${fixture.backupA}`, { values: { zeitplan: "täglich 22:00" } });
    assert.equal(res.status, 200);
    assert.equal(res.body.asset.values_json.zeitplan, "täglich 22:00");
    assert.equal(res.body.asset.values_json.quelle, "Veeam", "der nicht mitgeschickte Wert ist verloren gegangen");
    assert.equal(res.body.asset.values_json.geraet, `general_device:${fixture.geraetA}`);
  });

  test("Löschen legt in den Papierkorb, Wiederherstellen holt zurück", async () => {
    const weg = await json("DELETE", `/api/assets/${fixture.domainA}`);
    assert.equal(weg.status, 204);
    const liste = await json("GET", `/api/customers/${fixture.kundeA}/assets`);
    assert.equal(liste.body.items.length, 1);
    assert.equal(liste.body.deletedCount, 1);

    const papierkorb = await json("GET", `/api/customers/${fixture.kundeA}/assets?deleted=1`);
    assert.equal(papierkorb.body.items.length, 1);

    const zurueck = await json("POST", `/api/assets/${fixture.domainA}/restore`);
    assert.equal(zurueck.status, 200);
    assert.equal(zurueck.body.asset.deleted_at, null);
    const wieder = await json("GET", `/api/customers/${fixture.kundeA}/assets`);
    assert.equal(wieder.body.items.length, 2);
  });

  test("ein Typ mit Assets lässt sich nicht löschen, aber archivieren", async () => {
    const typ = await typeByName("Domain");
    const abgelehnt = await json("DELETE", `/api/asset-types/${typ.id}`);
    assert.equal(abgelehnt.status, 409);
    assert.match(abgelehnt.body.error, /archivieren/);

    const archiviert = await json("PATCH", `/api/asset-types/${typ.id}`, { archived: true });
    assert.equal(archiviert.status, 200);
    assert.equal(archiviert.body.type.archived, true);
    // Archiviert heißt: nicht mehr in der Auswahl …
    const auswahl = await json("GET", "/api/asset-types");
    assert.ok(!auswahl.body.items.some((t) => t.id === typ.id));
    // … aber weiterhin als Filter sichtbar, solange der Kunde ein Asset davon hat.
    const liste = await json("GET", `/api/customers/${fixture.kundeA}/assets`);
    assert.ok(liste.body.types.some((t) => t.id === typ.id && t.archived));
    // Und kein neues Asset mehr.
    const neu = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: typ.id, name: "zweite.example", values: { domain: "zweite.example", ablauf: inTagen(10) },
    });
    assert.equal(neu.status, 400);
    assert.match(neu.body.error, /archiviert/);

    await json("PATCH", `/api/asset-types/${typ.id}`, { archived: false });
  });

  test("ein Typ ohne Assets lässt sich löschen", async () => {
    const angelegt = await json("POST", "/api/asset-types", {
      name: "USV", icon: "server", description: "Unterbrechungsfreie Stromversorgung",
      fields: [{ label: "Hersteller", type: "text", show_in_list: true }, { label: "Akku bis", type: "date", expires: true }],
    });
    assert.equal(angelegt.status, 201);
    assert.deepEqual(angelegt.body.type.fields_json.map((f) => f.key), ["hersteller", "akku_bis"]);
    const doppelt = await json("POST", "/api/asset-types", { name: "usv", fields: [] });
    assert.equal(doppelt.status, 409);
    const weg = await json("DELETE", `/api/asset-types/${angelegt.body.type.id}`);
    assert.equal(weg.status, 204);
  });

  // --- Ablauf-Dashboard ----------------------------------------------------------------------------

  test("/api/ablauf mischt Assets und Lizenzen, nach Datum sortiert", async () => {
    const { status, body } = await json("GET", "/api/ablauf?days=90");
    assert.equal(status, 200);
    const arten = new Set(body.items.map((i) => i.kind));
    assert.ok(arten.has("asset"), "kein Asset-Termin dabei");
    assert.ok(arten.has("license"), "kein Lizenz-Termin dabei");
    // Sortierung nach Datum, aufsteigend.
    const daten = body.items.map((i) => i.date);
    assert.deepEqual(daten, [...daten].sort());
    // Die Lizenz mit dem unbrauchbaren Datum darf die Ansicht nicht mitnehmen.
    assert.ok(!body.items.some((i) => i.title === "Kaputtes Datum"));
    // Jede Zeile trägt ihren Zustand als Wort.
    for (const i of body.items) assert.ok(i.word.length > 0, `Zeile ohne Zustandswort: ${i.title}`);

    const domain = body.items.find((i) => i.title === "kunde-a.example");
    assert.equal(domain.kind, "asset");
    assert.equal(domain.field, "Läuft ab am");
    assert.equal(domain.daysLeft, 40);
    assert.equal(domain.url, `/kunden/${fixture.kundeA}/assets/${fixture.domainA}`);

    const abgelaufen = body.items.find((i) => i.title === "Uralt-Lizenz");
    assert.ok(abgelaufen, "eine längst abgelaufene Lizenz gehört in die Liste, nicht erst ein künftiger Termin");
    assert.equal(abgelaufen.level, "abgelaufen");
  });

  test("/api/ablauf lässt sich nach Zeitraum, Kunde und Art einschränken", async () => {
    const kurz = await json("GET", "/api/ablauf?days=30");
    assert.ok(!kurz.body.items.some((i) => i.daysLeft > 30));
    assert.ok(kurz.body.items.some((i) => i.title === "Veeam Backup Essentials"));

    const nurAssets = await json("GET", "/api/ablauf?days=365&art=asset");
    assert.ok(nurAssets.body.items.every((i) => i.kind === "asset"));

    const nurLizenzen = await json("GET", "/api/ablauf?days=365&art=license");
    assert.ok(nurLizenzen.body.items.every((i) => i.kind === "license"));

    const fremd = await json("GET", `/api/ablauf?days=365&customerId=${fixture.kundeB}`);
    assert.equal(fremd.body.items.length, 0);
  });

  test("expiringAssets liest nur Typen mit Ablauffeld und respektiert den Zeitraum", async () => {
    const weit = await assetsRoutes.expiringAssets(db.pool, { days: 365, customerId: fixture.kundeA });
    const eng = await assetsRoutes.expiringAssets(db.pool, { days: 30, customerId: fixture.kundeA });
    assert.ok(weit.length > eng.length, "der engere Zeitraum muss weniger liefern");
    assert.ok(weit.every((i) => i.customerId === fixture.kundeA));
  });

  // --- Verknüpfungen --------------------------------------------------------------------------------

  test("eine Verknüpfung ist ungerichtet: sie erscheint an beiden Enden gleich", async () => {
    const angelegt = await json("POST", "/api/relations", {
      a_type: "asset", a_id: fixture.backupA,
      b_type: "general_device", b_id: fixture.geraetA,
      label: "läuft auf",
    });
    assert.equal(angelegt.status, 201);
    fixture.relation = angelegt.body.relation.id;

    const vomAsset = await json("GET", `/api/related?type=asset&id=${fixture.backupA}`);
    assert.equal(vomAsset.status, 200);
    const zumGeraet = vomAsset.body.items.find((i) => i.type === "general_device");
    assert.equal(zumGeraet.name, "SRV-A01");
    assert.equal(zumGeraet.label, "läuft auf");
    assert.equal(zumGeraet.source, "relation");
    assert.equal(zumGeraet.href, `#/kunden/${fixture.kundeA}/geraete/${fixture.geraetA}`);

    const vomGeraet = await json("GET", `/api/related?type=general_device&id=${fixture.geraetA}`);
    const zumAsset = vomGeraet.body.items.find((i) => i.type === "asset");
    assert.equal(zumAsset.name, "BKP-A");
    assert.equal(zumAsset.href, `#/kunden/${fixture.kundeA}/assets/${fixture.backupA}`);
  });

  test("dieselbe Verknüpfung ein zweites Mal — auch andersherum — wird abgelehnt", async () => {
    const nochmal = await json("POST", "/api/relations", {
      a_type: "general_device", a_id: fixture.geraetA, b_type: "asset", b_id: fixture.backupA,
    });
    assert.equal(nochmal.status, 409);
    const items = (await json("GET", `/api/related?type=asset&id=${fixture.backupA}`)).body.items;
    assert.equal(items.filter((i) => i.type === "general_device").length, 1);
  });

  test("eine Verknüpfung über Kundengrenzen oder auf sich selbst wird abgelehnt", async () => {
    const fremd = await json("POST", "/api/relations", {
      a_type: "asset", a_id: fixture.backupA, b_type: "general_device", b_id: fixture.geraetB,
    });
    assert.equal(fremd.status, 400);
    assert.match(fremd.body.error, /verschiedenen Kunden/);

    const selbst = await json("POST", "/api/relations", {
      a_type: "asset", a_id: fixture.backupA, b_type: "asset", b_id: fixture.backupA,
    });
    assert.equal(selbst.status, 400);
    assert.match(selbst.body.error, /sich selbst/);

    const unbekannt = await json("POST", "/api/relations", {
      a_type: "zauberei", a_id: 1, b_type: "asset", b_id: fixture.backupA,
    });
    assert.equal(unbekannt.status, 400);
  });

  test("bestehende document_links erscheinen in /api/related mit — ohne Datenumzug", async () => {
    await db.pool.query(
      `INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, 'general_device', $2)`,
      [fixture.dokumentA, fixture.geraetA]
    );
    const amGeraet = await json("GET", `/api/related?type=general_device&id=${fixture.geraetA}`);
    const dokument = amGeraet.body.items.find((i) => i.type === "document");
    assert.ok(dokument, "die alte Dokumentverknüpfung fehlt");
    assert.equal(dokument.source, "document_link");
    assert.equal(dokument.name, "Backup-Konzept");

    // Dieselbe Aussage noch einmal als neue Kante: abgelehnt, statt doppelt geführt.
    const doppelt = await json("POST", "/api/relations", {
      a_type: "document", a_id: fixture.dokumentA, b_type: "general_device", b_id: fixture.geraetA,
    });
    assert.equal(doppelt.status, 409);
    assert.match(doppelt.body.error, /Dokumentverknüpfung/);
  });

  test("ein gelöschtes Ziel verschwindet still aus der Liste, statt sie kaputtzumachen", async () => {
    const asset = await json("POST", `/api/customers/${fixture.kundeA}/assets`, {
      type_id: (await typeByName("Wartungsvertrag")).id,
      name: "Vertrag zum Wegwerfen", values: { anbieter: "Beispiel" },
    });
    await json("POST", "/api/relations", {
      a_type: "asset", a_id: asset.body.asset.id, b_type: "general_device", b_id: fixture.geraetA,
    });
    await json("DELETE", `/api/assets/${asset.body.asset.id}`);

    const amGeraet = await json("GET", `/api/related?type=general_device&id=${fixture.geraetA}`);
    assert.ok(!amGeraet.body.items.some((i) => i.name === "Vertrag zum Wegwerfen"));
    // Die Kante selbst ist noch da — wiederhergestellt taucht sie wieder auf.
    await json("POST", `/api/assets/${asset.body.asset.id}/restore`);
    const wieder = await json("GET", `/api/related?type=general_device&id=${fixture.geraetA}`);
    assert.ok(wieder.body.items.some((i) => i.name === "Vertrag zum Wegwerfen"));
    await json("DELETE", `/api/assets/${asset.body.asset.id}`);
  });

  test("eine Verknüpfung entfernen schreibt in den Verlauf und lässt die Gegenstelle leer", async () => {
    const weg = await json("DELETE", `/api/relations/${fixture.relation}`);
    assert.equal(weg.status, 204);
    assert.ok(audit.some((a) => a.entityType === "relation" && a.action === "deleted"));
    const items = (await json("GET", `/api/related?type=asset&id=${fixture.backupA}`)).body.items;
    assert.ok(!items.some((i) => i.type === "general_device" && i.name === "SRV-A01"));
    // Zweimal löschen ist kein Fehler (der Knopf kann doppelt geklickt werden).
    assert.equal((await json("DELETE", `/api/relations/${fixture.relation}`)).status, 204);
  });

  test("/api/related lehnt eine unbekannte Art und eine unbekannte ID ab", async () => {
    assert.equal((await json("GET", "/api/related?type=zauberei&id=1")).status, 400);
    assert.equal((await json("GET", `/api/related?type=asset&id=0`)).status, 400);
    assert.equal((await json("GET", `/api/related?type=asset&id=999999`)).status, 404);
  });

  // --- CSV ------------------------------------------------------------------------------------------

  test("der CSV-Export je Typ und Kunde liefert eine Datei mit aufgelösten Verweisen", async () => {
    const typ = await typeByName("Backup-Job");
    const res = await req("GET", `/api/customers/${fixture.kundeA}/assets/export.csv?type=${typ.id}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/csv/);
    assert.match(res.headers.get("content-disposition"), /filename="Kunde A - Backup-Job\.csv"/);
    // Die Byte-Reihenfolge-Marke muss über die rohen Bytes geprüft werden: res.text() dekodiert
    // nach UTF-8 und entfernt dabei laut Fetch-Norm eine führende BOM — sie fehlt dort also
    // immer, auch wenn der Server sie mitschickt (Excel braucht sie für die Umlaute).
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([bytes[0], bytes[1], bytes[2]], [0xef, 0xbb, 0xbf], "der CSV-Datei fehlt die BOM für Excel");
    const text = new TextDecoder("utf-8").decode(bytes);
    assert.match(text, /"BKP-A"/);
    assert.match(text, /"SRV-A01"/, "der Geräteverweis steht als Kennung statt als Name in der Datei");
    assert.ok(audit.some((a) => a.action === "exported" && a.entityName === "Backup-Job"));

    const ohneTyp = await json("GET", `/api/customers/${fixture.kundeA}/assets/export.csv`);
    assert.equal(ohneTyp.status, 400);
  });

  // --- Anhänge (Spezifikation Runde 3 §4.2) -----------------------------------------------------
  //
  // Zwei Datensatztypen decken beide Registrierungswege ab: "asset" läuft über die echte
  // Verdrahtung in assets-routes.js (deps.registerAttachmentRoutes), "access_credential" steht
  // stellvertretend für die fünf registerRecordType()-Typen aus server.js (gleiche Funktion, von
  // Hand aufgerufen — s. before()).

  async function uploadAttachment(urlPath, filename, content) {
    const form = new FormData();
    form.append("file", new Blob([content], { type: "text/plain" }), filename);
    const res = await fetch(base + urlPath, { method: "POST", body: form });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }

  test("Anhang an einem Asset: Hochladen, Liste, Download, Löschen", async () => {
    const hoch = await uploadAttachment(`/api/assets/${fixture.domainA}/attachments`, "hinweis.txt", "Domain-Notiz");
    assert.equal(hoch.status, 201);
    assert.equal(hoch.body.original_name, "hinweis.txt");
    assert.ok(hoch.body.id);

    const liste = await json("GET", `/api/assets/${fixture.domainA}/attachments`);
    assert.equal(liste.status, 200);
    assert.equal(liste.body.items.length, 1);
    assert.equal(liste.body.items[0].id, hoch.body.id);

    const runter = await req("GET", `/api/attachments/${hoch.body.id}/download`);
    assert.equal(runter.status, 200);
    assert.match(runter.headers.get("content-disposition"), /attachment/, "muss zum Herunterladen zwingen, nicht zum Ausführen im Browser");
    assert.equal(await runter.text(), "Domain-Notiz");

    const weg = await json("DELETE", `/api/attachments/${hoch.body.id}`);
    assert.equal(weg.status, 204);
    const nachher = await json("GET", `/api/assets/${fixture.domainA}/attachments`);
    assert.equal(nachher.body.items.length, 0);
  });

  test("Anhang an einem unbekannten Asset ist weder anzulegen noch aufzulisten", async () => {
    const hoch = await uploadAttachment(`/api/assets/999999/attachments`, "x.txt", "x");
    assert.equal(hoch.status, 404);
    const liste = await json("GET", `/api/assets/999999/attachments`);
    assert.equal(liste.status, 404);
  });

  test("Anhang an einem Zugang (registerRecordType-Datensatztyp): Hochladen, Liste, Download, Löschen", async () => {
    const hoch = await uploadAttachment(`/api/access-credentials/${fixture.credA}/attachments`, "zugang.txt", "Geheimnisfreie Notiz");
    assert.equal(hoch.status, 201);

    const liste = await json("GET", `/api/access-credentials/${fixture.credA}/attachments`);
    assert.equal(liste.status, 200);
    assert.equal(liste.body.items.length, 1);

    const runter = await req("GET", `/api/attachments/${hoch.body.id}/download`);
    assert.equal(runter.status, 200);
    assert.equal(await runter.text(), "Geheimnisfreie Notiz");

    const weg = await json("DELETE", `/api/attachments/${hoch.body.id}`);
    assert.equal(weg.status, 204);
  });

  test("Anhang an einem unbekannten Zugang ist weder anzulegen noch aufzulisten", async () => {
    const hoch = await uploadAttachment(`/api/access-credentials/999999/attachments`, "x.txt", "x");
    assert.equal(hoch.status, 404);
    const liste = await json("GET", `/api/access-credentials/999999/attachments`);
    assert.equal(liste.status, 404);
  });
}
