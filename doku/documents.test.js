// API-Tests für die Kundendokumente gegen eine Wegwerf-Datenbank (Muster: agent-api.test.js).
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen, damit
// `node --test` auch im nackten node:20-alpine ohne Datenbank durchläuft.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf bisher nur agent-api.test.js.
// Diese Datei braucht eine eigene Zeile dort (siehe Abgabe-Hinweis) — ohne sie läuft sie nie.
//
// Nicht getestet, weil nicht hier zuhause: die globale Schreibsperre für "doku-readonly" (sitzt
// als Middleware in server.js, geprüft in permissions.test.js) und die ID-Prüfung von app.param
// (id-param.test.js). Getestet wird, was documents-routes.js selbst entscheidet.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Kundendokumente (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const documentsRoutes = require("./documents-routes");
  const multer = require("multer");
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const nodeCrypto = require("crypto");

  let db, server, base, uploadsDir;
  const audit = [];
  let currentGroups = "admins";

  // Nachbau von registerAttachmentRoutes aus server.js (server.js selbst lässt sich nicht isoliert
  // laden — Muster: registerDeleteRoute in trash-db.test.js). Genau die Signatur, die
  // documents-routes.js über deps.registerAttachmentRoutes bekommt — dieser Test übt also den
  // echten Verdrahtungspfad, nicht nur eine Nachbildung davon.
  function makeAttachmentRoutes(app, pool) {
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-documents-attach-test-"));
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
    documentsRoutes.register(app, {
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
      pdf: pdfStub(),
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
    if (uploadsDir) fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  // Dieselben Hilfen wie in server.js, hier nachgebaut: server.js selbst lässt sich nicht laden
  // (es verbindet beim Import zur echten Datenbank und startet einen Listener).
  function pdfStub() {
    const PDFDocument = require("pdfkit");
    const fs = require("node:fs");
    const FONT_DIR = "/usr/share/fonts/dejavu";
    const haveFonts = fs.existsSync(`${FONT_DIR}/DejaVuSans.ttf`);
    return {
      margin: 40,
      colors: { accent: "#1f4e79", accentLight: "#cfe0ee", text: "#171b20", muted: "#5b6167", border: "#d3d6cf" },
      newDoc(layout) {
        const doc = new PDFDocument({ size: "A4", layout: layout || "landscape", margin: 40, bufferPages: true });
        if (haveFonts) {
          doc.registerFont("Body", `${FONT_DIR}/DejaVuSans.ttf`);
          doc.registerFont("Body-Bold", `${FONT_DIR}/DejaVuSans-Bold.ttf`);
        } else {
          doc.registerFont("Body", "Helvetica");
          doc.registerFont("Body-Bold", "Helvetica-Bold");
        }
        return doc;
      },
      headerBand(doc, title) { doc.font("Body-Bold").fontSize(16).text(String(title), 40, 60); },
      footer() {},
      toBuffer(doc) {
        return new Promise((resolve, reject) => {
          const chunks = [];
          doc.on("data", (c) => chunks.push(c));
          doc.on("end", () => resolve(Buffer.concat(chunks)));
          doc.on("error", reject);
        });
      },
    };
  }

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

  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }

  // --- Vorlagen aus der Migration ------------------------------------------------------------

  test("die Migration liefert sechs Vorlagen mit Inhalt mit", async () => {
    const { status, body } = await json("GET", "/api/document-templates");
    assert.equal(status, 200);
    assert.equal(body.items.length, 6);
    const names = body.items.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "Backup-Konzept", "Netzwerkübersicht", "Notfall-Kontakte",
      "Onboarding neuer Mitarbeiter", "Standort-Beschreibung", "Wartungsvertrag & SLA",
    ].sort());
    for (const t of body.items) assert.ok(t.body_md.length > 100, `Vorlage ohne Inhalt: ${t.name}`);
    // Die Verweise aus der Aufgabenstellung stehen wirklich drin.
    assert.match(body.items.find((t) => t.name === "Notfall-Kontakte").body_md, /emergency/);
    assert.match(body.items.find((t) => t.name === "Onboarding neuer Mitarbeiter").body_md, /runbooks/);
  });

  test("Vorlagen bearbeiten darf nur ein Administrator", async () => {
    const before = await json("GET", "/api/document-templates");
    const id = before.body.items[0].id;
    currentGroups = "doku-no-secrets";
    const denied = await json("PATCH", `/api/document-templates/${id}`, { description: "geändert" });
    assert.equal(denied.status, 403);
    assert.ok(audit.some((a) => a.result === "denied" && /Vorlagen/.test(a.detail)), "Ablehnung fehlt im Verlauf");
    currentGroups = "admins";
    const ok = await json("PATCH", `/api/document-templates/${id}`, { description: "geändert" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.template.description, "geändert");
  });

  // --- Anlegen, Liste, Slug ------------------------------------------------------------------

  test("aus einer Vorlage angelegt übernimmt Titel, Ordner und Text", async () => {
    const cid = await customer("Doku-Test Vorlage");
    const tpl = (await json("GET", "/api/document-templates")).body.items.find((t) => t.name === "Backup-Konzept");
    const { status, body } = await json("POST", `/api/customers/${cid}/documents`, { template_id: tpl.id });
    assert.equal(status, 201);
    assert.equal(body.document.title, "Backup-Konzept");
    assert.equal(body.document.folder, "Betrieb");
    assert.equal(body.document.version, 1);
    assert.equal(body.document.slug, "backup-konzept");
    assert.ok(body.document.body_md.includes("Rückspieltest"));

    const versions = await json("GET", `/api/documents/${body.document.id}/versions`);
    assert.equal(versions.body.items.length, 1);
    assert.match(versions.body.items[0].summary, /Vorlage/);
    assert.ok(audit.some((a) => a.entityType === "document" && a.action === "created" && a.entityName === "Backup-Konzept"));
  });

  test("zwei Dokumente gleichen Titels bekommen unterschiedliche Slugs", async () => {
    const cid = await customer("Doku-Test Slug");
    const a = await json("POST", `/api/customers/${cid}/documents`, { title: "Netzwerk Übersicht" });
    const b = await json("POST", `/api/customers/${cid}/documents`, { title: "Netzwerk Übersicht" });
    assert.equal(a.body.document.slug, "netzwerk-uebersicht");
    assert.equal(b.body.document.slug, "netzwerk-uebersicht-2");
  });

  test("ohne Titel wird nichts angelegt", async () => {
    const cid = await customer("Doku-Test ohne Titel");
    const { status, body } = await json("POST", `/api/customers/${cid}/documents`, { title: "   " });
    assert.equal(status, 400);
    assert.match(body.error, /Titel/);
  });

  test("die Liste bringt Ordnerbaum, Schlagworte und Auszug mit — aber nicht den Volltext", async () => {
    const cid = await customer("Doku-Test Liste");
    await json("POST", `/api/customers/${cid}/documents`, {
      title: "Standort Ulm", folder: "Standorte/Ulm", tags: ["Netzwerk", "Ulm"],
      body_md: "# Standort Ulm\n\nDer **Serverraum** liegt im Untergeschoss.",
    });
    await json("POST", `/api/customers/${cid}/documents`, { title: "Angepinnt", pinned: true, tags: ["Netzwerk"] });

    const { body } = await json("GET", `/api/customers/${cid}/documents`);
    assert.equal(body.items.length, 2);
    assert.equal(body.items[0].title, "Angepinnt", "angepinnte Dokumente stehen oben");
    assert.equal(body.items[0].body_md, undefined, "die Liste darf den Volltext nicht ausliefern");
    const ulm = body.items.find((d) => d.title === "Standort Ulm");
    assert.ok(ulm.excerpt.includes("Serverraum"));
    assert.ok(!ulm.excerpt.includes("**"), "der Auszug muss Klartext sein");
    assert.deepEqual(body.folders.map((f) => f.path), ["Standorte", "Standorte/Ulm"]);
    assert.equal(body.tags.find((t) => t.name === "Netzwerk").count, 2);

    const gefiltert = await json("GET", `/api/customers/${cid}/documents?folder=Standorte`);
    assert.equal(gefiltert.body.items.length, 1);
    const nachTag = await json("GET", `/api/customers/${cid}/documents?tag=Ulm`);
    assert.equal(nachTag.body.items.length, 1);
    const suche = await json("GET", `/api/customers/${cid}/documents?q=Serverraum`);
    assert.equal(suche.body.items.length, 1);
    assert.equal(suche.body.items[0].title, "Standort Ulm");
  });

  // --- Bearbeiten und Fassungen ---------------------------------------------------------------

  test("eine Textänderung erhöht die Fassung und legt eine Kopie ab", async () => {
    const cid = await customer("Doku-Test Fassungen");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Wartung", body_md: "Zeile A\nZeile B" })).body.document;

    const upd = await json("PATCH", `/api/documents/${doc.id}`, { body_md: "Zeile A\nZeile B\nZeile C" });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.document.version, 2);

    const versions = await json("GET", `/api/documents/${doc.id}/versions`);
    assert.equal(versions.body.items.length, 2);
    assert.equal(versions.body.current, 2);
    assert.equal(versions.body.items[0].version, 2);
    assert.match(versions.body.items[0].summary, /1 Zeile ergänzt/, "die Zusammenfassung entsteht automatisch");

    const mitText = await json("GET", `/api/document-versions/${versions.body.items[1].id}`);
    assert.equal(mitText.body.version.body_md, "Zeile A\nZeile B");
  });

  test("eine eigene Änderungszusammenfassung gewinnt gegen die automatische", async () => {
    const cid = await customer("Doku-Test Zusammenfassung");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "X", body_md: "alt" })).body.document;
    await json("PATCH", `/api/documents/${doc.id}`, { body_md: "neu", summary: "Nach Umstellung auf Veeam 13" });
    const versions = await json("GET", `/api/documents/${doc.id}/versions`);
    assert.equal(versions.body.items[0].summary, "Nach Umstellung auf Veeam 13");
  });

  test("Anpinnen und Verschlagworten erzeugen keine neue Fassung", async () => {
    const cid = await customer("Doku-Test Pin");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Y", body_md: "bleibt" })).body.document;
    const upd = await json("PATCH", `/api/documents/${doc.id}`, { pinned: true, tags: ["a"], folder: "Neu" });
    assert.equal(upd.body.document.version, 1);
    assert.equal(upd.body.document.pinned, true);
    assert.equal(upd.body.document.folder, "Neu");
    assert.equal((await json("GET", `/api/documents/${doc.id}/versions`)).body.items.length, 1);
  });

  test("eine alte Fassung wird als neue Fassung wiederhergestellt, nichts geht verloren", async () => {
    const cid = await customer("Doku-Test Rücksprung");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Z", body_md: "erste Fassung" })).body.document;
    await json("PATCH", `/api/documents/${doc.id}`, { body_md: "zweite Fassung" });
    const zurueck = await json("POST", `/api/documents/${doc.id}/restore-version`, { version: 1 });
    assert.equal(zurueck.status, 200);
    assert.equal(zurueck.body.document.version, 3);
    assert.equal(zurueck.body.document.body_md, "erste Fassung");
    const versions = await json("GET", `/api/documents/${doc.id}/versions`);
    assert.deepEqual(versions.body.items.map((v) => v.version), [3, 2, 1]);
    assert.match(versions.body.items[0].summary, /wiederhergestellt/);

    const unbekannt = await json("POST", `/api/documents/${doc.id}/restore-version`, { version: 99 });
    assert.equal(unbekannt.status, 404);
  });

  // --- Papierkorb ------------------------------------------------------------------------------

  test("Löschen markiert nur; Wiederherstellen bringt das Dokument zurück", async () => {
    const cid = await customer("Doku-Test Papierkorb");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Vertraulich" })).body.document;

    assert.equal((await req("DELETE", `/api/documents/${doc.id}`)).status, 204);
    const liste = await json("GET", `/api/customers/${cid}/documents`);
    assert.equal(liste.body.items.length, 0);
    assert.equal(liste.body.deletedCount, 1);

    const papierkorb = await json("GET", `/api/customers/${cid}/documents?deleted=1`);
    assert.equal(papierkorb.body.items.length, 1);

    const { rows } = await db.pool.query(`SELECT deleted_at, deleted_by FROM documents WHERE id = $1`, [doc.id]);
    assert.ok(rows[0].deleted_at, "die Zeile muss erhalten bleiben");
    assert.equal(rows[0].deleted_by, "tester");

    const zurueck = await json("POST", `/api/documents/${doc.id}/restore`);
    assert.equal(zurueck.status, 200);
    assert.equal((await json("GET", `/api/customers/${cid}/documents`)).body.items.length, 1);
  });

  test("ein wiederhergestelltes Dokument weicht dem inzwischen vergebenen Slug aus", async () => {
    const cid = await customer("Doku-Test Slug-Kollision");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Notfall" })).body.document;
    await req("DELETE", `/api/documents/${doc.id}`);
    const neu = await json("POST", `/api/customers/${cid}/documents`, { title: "Notfall" });
    assert.equal(neu.body.document.slug, "notfall");
    const zurueck = await json("POST", `/api/documents/${doc.id}/restore`);
    assert.equal(zurueck.status, 200);
    assert.equal(zurueck.body.document.slug, "notfall-2");
  });

  // --- Verknüpfungen ---------------------------------------------------------------------------

  test("Verknüpfungen bleiben innerhalb desselben Kunden und funktionieren in beide Richtungen", async () => {
    const cidA = await customer("Doku-Test Verknüpfung A");
    const cidB = await customer("Doku-Test Verknüpfung B");
    const geraetA = (await db.pool.query(
      `INSERT INTO general_devices (customer_id, name) VALUES ($1, 'SRV-DC01') RETURNING id`, [cidA]
    )).rows[0].id;
    const geraetB = (await db.pool.query(
      `INSERT INTO general_devices (customer_id, name) VALUES ($1, 'FREMD') RETURNING id`, [cidB]
    )).rows[0].id;
    const doc = (await json("POST", `/api/customers/${cidA}/documents`, { title: "Serverdoku" })).body.document;

    const fremd = await json("POST", `/api/documents/${doc.id}/links`, { entity_type: "general_device", entity_id: geraetB });
    assert.equal(fremd.status, 400);
    assert.match(fremd.body.error, /anderen Kunden/);

    const falscherTyp = await json("POST", `/api/documents/${doc.id}/links`, { entity_type: "server", entity_id: geraetA });
    assert.equal(falscherTyp.status, 400);

    const selbst = await json("POST", `/api/documents/${doc.id}/links`, { entity_type: "document", entity_id: doc.id });
    assert.equal(selbst.status, 400);

    const ok = await json("POST", `/api/documents/${doc.id}/links`, { entity_type: "general_device", entity_id: geraetA });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.items.length, 1);
    assert.equal(ok.body.items[0].name, "SRV-DC01");
    assert.equal(ok.body.items[0].label, "Gerät");

    // Zweimal dasselbe legt keine zweite Zeile an.
    await json("POST", `/api/documents/${doc.id}/links`, { entity_type: "general_device", entity_id: geraetA });
    assert.equal((await json("GET", `/api/documents/${doc.id}/links`)).body.items.length, 1);

    const gegenrichtung = await json("GET", `/api/general-devices/${geraetA}/documents`);
    assert.equal(gegenrichtung.body.items.length, 1);
    assert.equal(gegenrichtung.body.items[0].title, "Serverdoku");
    assert.deepEqual((await documentsRoutes.documentsFor(db.pool, "general_device", geraetA)).map((d) => d.title), ["Serverdoku"]);

    // Ein gelöschtes Dokument taucht in der Gegenrichtung nicht mehr auf.
    await req("DELETE", `/api/documents/${doc.id}`);
    assert.equal((await json("GET", `/api/general-devices/${geraetA}/documents`)).body.items.length, 0);
  });

  test("eine Verknüpfung lässt sich wieder lösen", async () => {
    const cid = await customer("Doku-Test Verknüpfung lösen");
    const loc = (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Ulm') RETURNING id`, [cid])).rows[0].id;
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Standortdoku" })).body.document;
    const link = (await json("POST", `/api/documents/${doc.id}/links`, { entity_type: "location", entity_id: loc })).body.items[0];
    assert.equal((await req("DELETE", `/api/document-links/${link.id}`)).status, 204);
    assert.equal((await json("GET", `/api/documents/${doc.id}/links`)).body.items.length, 0);
  });

  // --- Volltextsuche für die globale Suche ------------------------------------------------------

  test("die globale Suche findet Dokumente über Titel und Text", async () => {
    const cid = await customer("Doku-Test Suche");
    await json("POST", `/api/customers/${cid}/documents`, {
      title: "Datensicherung", body_md: "Die Wechselplatte wird freitags getauscht.",
    });
    const treffer = await documentsRoutes.searchDocuments(db.pool, "Wechselplatte", 10);
    assert.equal(treffer.length, 1);
    assert.equal(treffer[0].type, "Dokument");
    assert.equal(treffer[0].label, "Datensicherung");
    assert.equal(treffer[0].customerName, "Doku-Test Suche");
    assert.match(treffer[0].link, /^\/kunden\/\d+\/dokumente\/\d+$/);

    // Die deutsche Wortstammbildung greift: "freitags" findet man auch über "Freitag", und der
    // Plural "Wechselplatten" findet den Singular im Text.
    // (Kein Beispiel mit Partizip: der deutsche Snowball-Stemmer entfernt die Vorsilbe "ge-" NICHT
    // — "getauscht" bleibt "getauscht", während "tauschen" zu "tausch" wird; die beiden finden
    // sich also nicht gegenseitig.)
    assert.ok((await documentsRoutes.searchDocuments(db.pool, "Freitag", 10)).length >= 1);
    assert.ok((await documentsRoutes.searchDocuments(db.pool, "Wechselplatten", 10)).length >= 1);
    // Gelöschte Dokumente tauchen nicht auf.
    const doc = (await json("GET", `/api/customers/${cid}/documents`)).body.items[0];
    await req("DELETE", `/api/documents/${doc.id}`);
    assert.equal((await documentsRoutes.searchDocuments(db.pool, "Wechselplatte", 10)).length, 0);
  });

  // --- Export ------------------------------------------------------------------------------------

  test("der Markdown-Export liefert eine Datei mit Kopfangaben", async () => {
    const cid = await customer("Doku-Test Export MD");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Backup-Konzept", folder: "Betrieb", tags: ["SLA"], body_md: "# Backup-Konzept\n\nTäglich 22:00.",
    })).body.document;
    const res = await req("GET", `/api/documents/${doc.id}/export.md`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/markdown/);
    assert.match(res.headers.get("content-disposition"), /filename="Backup-Konzept\.md"/);
    const text = await res.text();
    assert.match(text, /^# Backup-Konzept/);
    assert.match(text, /> Kunde: Doku-Test Export MD/);
    assert.match(text, /> Ordner: Betrieb/);
    assert.match(text, /Täglich 22:00\./);
    // Die H1 aus dem Text wird nicht doppelt gesetzt.
    assert.equal((text.match(/^# Backup-Konzept/gm) || []).length, 1);
  });

  test("der PDF-Export liefert ein echtes PDF, auch mit Tabellen, Listen und Zitaten", async () => {
    const cid = await customer("Doku-Test Export PDF");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Netzübersicht",
      body_md: [
        "# Überblick", "", "Ein Absatz mit **fett** und `code`.", "",
        "## Segmente", "", "| VLAN | Zweck |", "|---|---|", "| 10 | Clients |", "",
        "- Punkt eins", "- Punkt zwei", "", "> Hinweis", "", "```", "ping 10.0.0.1", "```", "", "---", "", "Ende.",
      ].join("\n"),
    })).body.document;
    const res = await req("GET", `/api/documents/${doc.id}/export.pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(buf.length > 800, "das PDF ist verdächtig klein");
  });

  // --- Aufgaben (Checkboxen im Dokument) -------------------------------------------------------

  test("eine Aufgabe abhaken legt eine neue Fassung an, ein zweites Mal öffnet sie wieder", async () => {
    const cid = await customer("Doku-Test Aufgaben");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Checkliste", body_md: "# Checkliste\n\n- [ ] Erstens\n- [ ] Zweitens",
    })).body.document;
    assert.equal(doc.version, 1);

    const on = await json("POST", `/api/documents/${doc.id}/task`, { index: 0, checked: true });
    assert.equal(on.status, 200);
    assert.equal(on.body.document.version, 2);
    assert.ok(on.body.document.body_md.includes("- [x] Erstens"));
    assert.ok(on.body.document.body_md.includes("- [ ] Zweitens"), "die andere Aufgabe bleibt unberührt");
    assert.ok(Array.isArray(on.body.links), "die Antwort sieht aus wie GET /api/documents/:id");
    assert.equal(typeof on.body.versionCount, "number");

    const versionsAfterOn = await json("GET", `/api/documents/${doc.id}/versions`);
    assert.equal(versionsAfterOn.body.items.length, 2);
    assert.match(versionsAfterOn.body.items[0].summary, /abgehakt/);

    const off = await json("POST", `/api/documents/${doc.id}/task`, { index: 0, checked: false });
    assert.equal(off.status, 200);
    assert.equal(off.body.document.version, 3);
    assert.ok(off.body.document.body_md.includes("- [ ] Erstens"));

    const versionsAfterOff = await json("GET", `/api/documents/${doc.id}/versions`);
    assert.equal(versionsAfterOff.body.items.length, 3);
    assert.match(versionsAfterOff.body.items[0].summary, /geöffnet/);
    assert.ok(audit.some((a) => a.entityName === "Checkliste" && a.action === "updated" && /abgehakt/.test(a.detail)));
  });

  test("ein Index außerhalb der vorhandenen Aufgaben ist ein 404", async () => {
    const cid = await customer("Doku-Test Aufgaben außerhalb");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Ohne Aufgaben", body_md: "Nur Text, keine Aufgabe.",
    })).body.document;
    const zuHoch = await json("POST", `/api/documents/${doc.id}/task`, { index: 0, checked: true });
    assert.equal(zuHoch.status, 404);

    const mitEiner = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Eine Aufgabe", body_md: "- [ ] Einzige",
    })).body.document;
    const zweiteFehlt = await json("POST", `/api/documents/${mitEiner.id}/task`, { index: 1, checked: true });
    assert.equal(zweiteFehlt.status, 404);
  });

  test("ein ungültiger Body an /task ist ein 400", async () => {
    const cid = await customer("Doku-Test Aufgaben ungültig");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Mit Aufgabe", body_md: "- [ ] Eins",
    })).body.document;
    assert.equal((await json("POST", `/api/documents/${doc.id}/task`, { checked: true })).status, 400);
    assert.equal((await json("POST", `/api/documents/${doc.id}/task`, { index: "0", checked: true })).status, 400);
    assert.equal((await json("POST", `/api/documents/${doc.id}/task`, { index: 0 })).status, 400);
    assert.equal((await json("POST", `/api/documents/${doc.id}/task`, { index: -1, checked: true })).status, 400);
    assert.equal((await json("POST", `/api/documents/${doc.id}/task`, { index: 0, checked: "ja" })).status, 400);
  });

  test("ein unbekanntes Dokument ist bei /task ein 404", async () => {
    assert.equal((await json("POST", "/api/documents/999999/task", { index: 0, checked: true })).status, 404);
  });

  // Fix Runde 1: ein Codezaun darf keine "Aufgabe" beisteuern (der Renderer zeigt diese Zeile nie
  // als Checkbox an, /task darf sie also auch nie treffen), und ein nummerierter Marker zählt
  // genauso wie "-"/"*"/"+".
  test("/task trifft trotz Codezaun und nummerierter Liste dieselbe Zeile wie der Renderer", async () => {
    const cid = await customer("Doku-Test Aufgaben Codezaun");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Mit Codezaun",
      body_md: "- [ ] a\n\n```\n- [ ] fake\n```\n\n1. [ ] b\n2. [x] c",
    })).body.document;

    const b = await json("POST", `/api/documents/${doc.id}/task`, { index: 1, checked: true });
    assert.equal(b.status, 200);
    assert.ok(b.body.document.body_md.includes("1. [x] b"), "Index 1 muss 'b' treffen, nicht die Codezaun-Zeile");
    assert.ok(b.body.document.body_md.includes("- [ ] fake"), "der Codezaun-Inhalt bleibt unverändert");

    const a = await json("POST", `/api/documents/${doc.id}/task`, { index: 0, checked: true });
    assert.ok(a.body.document.body_md.includes("- [x] a"));
    assert.ok(a.body.document.body_md.includes("- [ ] fake"));
  });

  // Fix Runde 2: derselbe Fehlertyp wie Runde 1, diesmal bei Aufgaben in einem Blockzitat (auch
  // doppelt verschachtelt "> > "). Der "> "-Marker steht nur im Rohtext, render() zeigt ihn nicht
  // mehr an (die Zitat-Rekursion hat ihn abgestreift) — /task muss ihn trotzdem unverändert stehen
  // lassen, wenn es nur das Kästchen umschaltet.
  test("/task trifft die richtige Zeile auch in einem Zitat, und lässt das '>'-Präfix unangetastet", async () => {
    const cid = await customer("Doku-Test Aufgaben Zitat");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, {
      title: "Mit Zitat",
      body_md: "- [ ] a\n\n> - [ ] quoted\n\n> > - [ ] nested quoted",
    })).body.document;

    const quoted = await json("POST", `/api/documents/${doc.id}/task`, { index: 1, checked: true });
    assert.equal(quoted.status, 200);
    assert.ok(quoted.body.document.body_md.includes("> - [x] quoted"), "der '>'-Marker muss erhalten bleiben");
    assert.ok(quoted.body.document.body_md.includes("- [ ] a"), "die andere Aufgabe bleibt unberührt");

    const nested = await json("POST", `/api/documents/${quoted.body.document.id}/task`, { index: 2, checked: true });
    assert.equal(nested.status, 200);
    assert.ok(nested.body.document.body_md.includes("> > - [x] nested quoted"), "beide '>'-Marker müssen erhalten bleiben");
    assert.ok(nested.body.document.body_md.includes("> - [x] quoted"), "die vorher gesetzte Aufgabe bleibt gesetzt");
  });

  // --- Verlauf -------------------------------------------------------------------------------------

  test("jede Änderung steht im Verlauf — angelegt, geändert, gelöscht, exportiert", async () => {
    const cid = await customer("Doku-Test Verlauf");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Verlaufsdoku" })).body.document;
    await json("PATCH", `/api/documents/${doc.id}`, { body_md: "geändert" });
    await req("GET", `/api/documents/${doc.id}/export.md`);
    await req("DELETE", `/api/documents/${doc.id}`);
    const eigene = audit.filter((a) => a.entityName === "Verlaufsdoku");
    assert.deepEqual(eigene.map((a) => a.action), ["created", "updated", "exported", "deleted"]);
    for (const e of eigene) {
      assert.equal(e.entityType, "document");
      assert.equal(e.customerName, "Doku-Test Verlauf");
      assert.equal(e.actor, "tester");
    }
  });

  test("ein unbekanntes Dokument ist ein 404, kein Absturz", async () => {
    assert.equal((await json("GET", "/api/documents/999999")).status, 404);
    assert.equal((await json("PATCH", "/api/documents/999999", { title: "x" })).status, 404);
    assert.equal((await req("DELETE", "/api/documents/999999")).status, 204);
    assert.equal((await json("GET", "/api/documents/999999/versions")).status, 404);
  });

  // --- Anhänge (Spezifikation Runde 3 §4.2) -----------------------------------------------------
  //
  // Läuft über die echte Verdrahtung in documents-routes.js (deps.registerAttachmentRoutes) —
  // kein Nachbau daneben.

  async function uploadAttachment(urlPath, filename, content) {
    const form = new FormData();
    form.append("file", new Blob([content], { type: "text/plain" }), filename);
    const res = await fetch(base + urlPath, { method: "POST", body: form });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }

  test("Anhang an einem Dokument: Hochladen, Liste, Download, Löschen", async () => {
    const cid = await customer("Doku-Test Anhänge");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Mit Anhang" })).body.document;

    const hoch = await uploadAttachment(`/api/documents/${doc.id}/attachments`, "notiz.txt", "Dokument-Notiz");
    assert.equal(hoch.status, 201);
    assert.equal(hoch.body.original_name, "notiz.txt");
    assert.ok(hoch.body.id);

    const liste = await json("GET", `/api/documents/${doc.id}/attachments`);
    assert.equal(liste.status, 200);
    assert.equal(liste.body.items.length, 1);
    assert.equal(liste.body.items[0].id, hoch.body.id);

    const runter = await req("GET", `/api/attachments/${hoch.body.id}/download`);
    assert.equal(runter.status, 200);
    assert.match(runter.headers.get("content-disposition"), /attachment/, "muss zum Herunterladen zwingen, nicht zum Ausführen im Browser");
    assert.equal(await runter.text(), "Dokument-Notiz");

    const weg = await json("DELETE", `/api/attachments/${hoch.body.id}`);
    assert.equal(weg.status, 204);
    const nachher = await json("GET", `/api/documents/${doc.id}/attachments`);
    assert.equal(nachher.body.items.length, 0);
  });

  test("Anhang an einem unbekannten oder gelöschten Dokument ist weder anzulegen noch aufzulisten", async () => {
    const unbekannt = await uploadAttachment(`/api/documents/999999/attachments`, "x.txt", "x");
    assert.equal(unbekannt.status, 404);
    assert.equal((await json("GET", "/api/documents/999999/attachments")).status, 404);

    const cid = await customer("Doku-Test Anhänge gelöscht");
    const doc = (await json("POST", `/api/customers/${cid}/documents`, { title: "Wird gelöscht" })).body.document;
    await req("DELETE", `/api/documents/${doc.id}`);
    const geloescht = await uploadAttachment(`/api/documents/${doc.id}/attachments`, "x.txt", "x");
    assert.equal(geloescht.status, 404, "ein Dokument im Papierkorb nimmt keine neuen Anhänge mehr an");
  });
}
