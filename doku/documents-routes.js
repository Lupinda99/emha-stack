// Kundendokumente — HTTP-Schicht (Masterplan: Modul "Dokumente", Vorbild Hudu Docs / IT Glue
// Documents). Eigenes Modul, damit server.js nicht weiter wächst; Rechteprüfung, Audit und
// Benutzerermittlung kommen wie bei rmm-routes.js von dort herein — es gibt weiterhin genau eine
// Rechteprüfung und genau ein Audit.
//
// Rechte:
//   Lesen     wie jedes andere Kundenlesen (keine Zusatzgruppe). Auch "doku-no-secrets" sieht
//             Dokumente vollständig — in einem Dokument steht kein Geheimnis (siehe 014).
//   Schreiben über die bestehende globale Schreibsperre in server.js: jedes POST/PUT/PATCH/DELETE
//             unter /api/ ist für "doku-readonly" schon dort zu Ende. Deshalb steht hier KEINE
//             zweite Schreibprüfung — eine doppelte wäre eine zweite Stelle, die falsch sein kann.
//   Vorlagen  bearbeiten nur "admins": eine Vorlage wirkt bei allen Kunden.
"use strict";

const docs = require("./documents");
const markdown = require("./public/markdown");
const diff = require("./public/diff");

// Muss WÖRTLICH dem Indexausdruck aus 014_documents.sql entsprechen, sonst liest Postgres die
// Tabelle vollständig statt den GIN-Index zu benutzen.
const DOC_TSVECTOR = `to_tsvector('german', coalesce(d.title, '') || ' ' || coalesce(d.body_md, ''))`;

// Prüfung "gehört dieses Ziel demselben Kunden": ohne sie könnte eine Verknüpfung quer über
// Kundengrenzen zeigen und die Geräteansicht eines Kunden ein fremdes Dokument anzeigen.
const OWNER_SQL = {
  device: `SELECT r.customer_id FROM devices dv JOIN racks r ON r.id = dv.rack_id WHERE dv.id = $1`,
  general_device: `SELECT customer_id FROM general_devices WHERE id = $1`,
  credential: `SELECT customer_id FROM access_credentials WHERE id = $1`,
  license: `SELECT customer_id FROM licenses WHERE id = $1`,
  location: `SELECT customer_id FROM locations WHERE id = $1`,
  document: `SELECT customer_id FROM documents WHERE id = $1 AND deleted_at IS NULL`,
};

// Auflösung der Namen für die Anzeige. Bezeichner stammen ausschließlich aus dieser Konstante.
const NAME_SQL = {
  device: `SELECT dv.id, dv.name, r.id AS rack_id FROM devices dv JOIN racks r ON r.id = dv.rack_id WHERE dv.id = ANY($1::int[])`,
  general_device: `SELECT id, name FROM general_devices WHERE id = ANY($1::int[])`,
  credential: `SELECT id, anwendung AS name FROM access_credentials WHERE id = ANY($1::int[])`,
  license: `SELECT id, produkt AS name FROM licenses WHERE id = ANY($1::int[])`,
  location: `SELECT id, name FROM locations WHERE id = ANY($1::int[])`,
  document: `SELECT id, title AS name, slug FROM documents WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
};

// Gegenrichtung: unter welchem Pfad die Detailansicht eines Dings seine Dokumente abholt.
const REVERSE_SEGMENTS = {
  device: "devices",
  general_device: "general-devices",
  credential: "access-credentials",
  license: "licenses",
  location: "locations",
};

const DOC_LIST_COLUMNS = `d.id, d.customer_id, d.title, d.slug, d.folder, d.tags_json, d.pinned, d.version,
                          d.created_by, d.updated_by, d.created_at, d.updated_at, d.deleted_at, d.deleted_by`;

function register(app, { pool, logAudit, currentUser, isAdminReq, customerNameOf, viaAssistant, pdf, registerAttachmentRoutes }) {
  const via = typeof viaAssistant === "function" ? viaAssistant : (req, detail) => detail;

  // Anhänge (Spezifikation Runde 3 §4.2): dieselbe Registrierung wie bei den fünf Datensatztypen in
  // server.js, hier für Dokumente — entity_type 'document'. Eigene Abfrage statt OWNER_SQL.document
  // (das andere Aufrufer unten für die reine Existenzprüfung brauchen): title AS name zusätzlich,
  // für den Verlaufseintrag der Anhang-Routen (attachments-routes.js). deleted_at IS NULL wie dort
  // — ein Dokument im Papierkorb nimmt keine neuen Anhänge mehr an.
  if (typeof registerAttachmentRoutes === "function") {
    registerAttachmentRoutes(
      "documents", "document",
      (id) => pool.query(
        `SELECT customer_id, title AS name FROM documents WHERE id = $1 AND deleted_at IS NULL`, [id]
      ).then((r) => r.rows[0] || null),
      "Dokument"
    );
  }

  // Wie requirePermission in server.js, nur für die eine Stelle, an der "admins" selbst das Recht
  // ist: die Vorlagen. Antwortet selbst und schreibt die Ablehnung in den Verlauf.
  function requireAdmin(req, res) {
    if (isAdminReq(req)) return true;
    logAudit(pool, {
      entityType: "request", entityName: `${req.method} ${req.path}`, action: "denied",
      detail: "Vorlagen bearbeiten ist Administratoren vorbehalten", actor: currentUser(req), result: "denied",
    }).catch((e) => console.error("audit:", e.message));
    res.status(403).json({ error: "Vorlagen dürfen nur Administratoren bearbeiten." });
    return false;
  }

  async function auditDoc(customerId, title, action, detail, actor) {
    await logAudit(pool, {
      customerId, customerName: await customerNameOf(customerId),
      entityType: "document", entityName: title, action, detail: detail || "", actor,
    });
  }

  // Ein Slug ist je Kunde eindeutig (partieller Index in 014). Kollision heißt: hinten eine Zahl
  // anhängen — nicht ablehnen. Zwei Dokumente "Backup-Konzept" bei einem Kunden sind legitim
  // (z. B. je Standort), und der Slug ist ohnehin nur Kosmetik für Links und Dateinamen.
  async function freeSlug(customerId, title, excludeId) {
    const base = docs.slugify(title);
    for (let n = 1; n <= 50; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      const { rows } = await pool.query(
        `SELECT 1 FROM documents WHERE customer_id = $1 AND slug = $2 AND deleted_at IS NULL AND id <> $3 LIMIT 1`,
        [customerId, candidate, excludeId || 0]
      );
      if (rows.length === 0) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  // Jede gespeicherte Fassung landet hier — auch die gerade aktuelle. Absicht: die Historie ist
  // damit für sich allein vollständig, der Vergleich zweier Fassungen braucht keine Sonderbehandlung
  // für "die neueste steht woanders", und eine Wiederherstellung ist ein ganz normales Speichern.
  async function saveVersion(client, doc, summary, actor) {
    await client.query(
      `INSERT INTO document_versions (document_id, version, title, body_md, saved_by, summary)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (document_id, version) DO NOTHING`,
      [doc.id, doc.version, doc.title, doc.body_md, actor, summary || ""]
    );
  }

  async function loadDocument(id, { includeDeleted } = {}) {
    const { rows } = await pool.query(
      `SELECT d.*, c.name AS customer_name FROM documents d JOIN customers c ON c.id = d.customer_id
        WHERE d.id = $1 ${includeDeleted ? "" : "AND d.deleted_at IS NULL"}`,
      [id]
    );
    return rows[0] || null;
  }

  async function resolveLinks(documentId) {
    const { rows } = await pool.query(
      `SELECT id, entity_type, entity_id, created_at FROM document_links WHERE document_id = $1 ORDER BY entity_type, id`,
      [documentId]
    );
    if (rows.length === 0) return [];
    const byType = new Map();
    for (const r of rows) {
      if (!byType.has(r.entity_type)) byType.set(r.entity_type, []);
      byType.get(r.entity_type).push(r.entity_id);
    }
    const names = new Map();
    for (const [type, ids] of byType) {
      const sql = NAME_SQL[type];
      if (!sql) continue;
      const res = await pool.query(sql, [ids]);
      for (const row of res.rows) names.set(`${type}:${row.id}`, row);
    }
    return rows
      .map((r) => {
        const target = names.get(`${r.entity_type}:${r.entity_id}`);
        if (!target) return null; // Ziel gelöscht: die verwaiste Zeile wird einfach nicht gezeigt
        return {
          id: r.id,
          entity_type: r.entity_type,
          entity_id: r.entity_id,
          label: docs.LINK_TARGETS[r.entity_type].label,
          name: target.name || "",
          rack_id: target.rack_id || null,
        };
      })
      .filter(Boolean);
  }

  // --- Liste je Kunde ---------------------------------------------------------------------------
  //
  // Eine Anfrage liefert Liste, Ordnerbaum und Schlagwortwolke: alle drei entstehen aus demselben
  // Bestand, und drei Endpunkte hätten denselben Tabellendurchlauf dreimal gemacht. body_md wird
  // hier NICHT ausgeliefert — nur ein serverseitig erzeugter Klartextauszug (docs.excerpt).
  app.get("/api/customers/:id/documents", async (req, res) => {
    const customerId = Number(req.params.id);
    const showDeleted = String(req.query.deleted || "") === "1";
    const q = String(req.query.q || "").trim().slice(0, 200);
    const folder = docs.normalizeFolder(req.query.folder);
    const tag = String(req.query.tag || "").trim().slice(0, 40);

    const params = [customerId];
    const where = [`d.customer_id = $1`, showDeleted ? `d.deleted_at IS NOT NULL` : `d.deleted_at IS NULL`];
    if (folder) {
      params.push(folder);
      where.push(`(d.folder = $${params.length} OR d.folder LIKE $${params.length} || '/%')`);
    }
    if (tag) {
      params.push(JSON.stringify([tag]));
      where.push(`d.tags_json @> $${params.length}::jsonb`);
    }
    if (q.length >= 2) {
      params.push(q);
      params.push(`%${q}%`);
      where.push(`(${DOC_TSVECTOR} @@ websearch_to_tsquery('german', $${params.length - 1}) OR d.title ILIKE $${params.length})`);
    }

    const { rows } = await pool.query(
      `SELECT ${DOC_LIST_COLUMNS}, d.body_md FROM documents d
        WHERE ${where.join(" AND ")}
        ORDER BY d.pinned DESC, lower(d.folder), lower(d.title)`,
      params
    );

    // Ordnerbaum und Schlagworte immer über den GESAMTEN Bestand des Kunden — sonst verschwände
    // der Ordner, in dem man gerade filtert, sobald ein Suchbegriff nichts darin findet.
    const all = await pool.query(
      `SELECT folder, tags_json FROM documents WHERE customer_id = $1 AND deleted_at IS NULL`,
      [customerId]
    );
    const deletedCount = await pool.query(
      `SELECT count(*)::int AS n FROM documents WHERE customer_id = $1 AND deleted_at IS NOT NULL`,
      [customerId]
    );

    res.json({
      items: rows.map(({ body_md, ...row }) => ({ ...row, excerpt: docs.excerpt(body_md) })),
      folders: docs.folderTree(all.rows),
      tags: docs.tagList(all.rows),
      total: rows.length,
      deletedCount: deletedCount.rows[0].n,
    });
  });

  // --- Anlegen (leer oder aus einer Vorlage) ----------------------------------------------------
  app.post("/api/customers/:id/documents", async (req, res) => {
    const customerId = Number(req.params.id);
    const customerName = await customerNameOf(customerId);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });

    let template = null;
    const templateId = Number(req.body.template_id);
    if (Number.isInteger(templateId) && templateId > 0) {
      const t = await pool.query(`SELECT * FROM document_templates WHERE id = $1`, [templateId]);
      if (t.rows.length === 0) return res.status(404).json({ error: "Vorlage nicht gefunden" });
      template = t.rows[0];
    }

    const title = docs.normalizeTitle(req.body.title || (template ? template.name : ""));
    if (!title) return res.status(400).json({ error: "Titel fehlt." });
    const folder = docs.normalizeFolder(req.body.folder !== undefined ? req.body.folder : template ? template.folder : "");
    const body = docs.normalizeBody(req.body.body_md !== undefined ? req.body.body_md : template ? template.body_md : "");
    const tags = docs.normalizeTags(req.body.tags);
    const actor = currentUser(req);
    const slug = await freeSlug(customerId, title, null);

    const client = await pool.connect();
    let created;
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `INSERT INTO documents (customer_id, title, slug, body_md, folder, tags_json, pinned, version, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 1, $8, $8) RETURNING *`,
        [customerId, title, slug, body, folder, JSON.stringify(tags), !!req.body.pinned, actor]
      );
      created = ins.rows[0];
      await saveVersion(client, created, template ? `Angelegt aus Vorlage „${template.name}"` : "Angelegt", actor);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await auditDoc(customerId, title, "created", via(req, template ? `aus Vorlage „${template.name}"` : ""), actor);
    res.status(201).json({ document: created });
  });

  // --- Lesen ------------------------------------------------------------------------------------
  app.get("/api/documents/:id", async (req, res) => {
    const doc = await loadDocument(req.params.id, { includeDeleted: true });
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    const [links, versions] = await Promise.all([
      resolveLinks(doc.id),
      pool.query(`SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1`, [doc.id]),
    ]);
    res.json({ document: doc, links, versionCount: versions.rows[0].n });
  });

  // --- Bearbeiten -------------------------------------------------------------------------------
  //
  // Version++ passiert nur bei einer INHALTLICHEN Änderung (Titel oder Text). Ein Klick auf
  // "anpinnen" oder ein zusätzliches Schlagwort soll keine neue Fassung in der Historie erzeugen —
  // sonst besteht die Historie nach einer Woche aus Pinnadeln.
  app.patch("/api/documents/:id", async (req, res) => {
    const doc = await loadDocument(req.params.id);
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });

    const title = req.body.title !== undefined ? docs.normalizeTitle(req.body.title) : doc.title;
    if (!title) return res.status(400).json({ error: "Titel fehlt." });
    const body = req.body.body_md !== undefined ? docs.normalizeBody(req.body.body_md) : doc.body_md;
    const folder = req.body.folder !== undefined ? docs.normalizeFolder(req.body.folder) : doc.folder;
    const tags = req.body.tags !== undefined ? docs.normalizeTags(req.body.tags) : (doc.tags_json || []);
    const pinned = req.body.pinned !== undefined ? !!req.body.pinned : doc.pinned;
    const actor = currentUser(req);

    const contentChanged = title !== doc.title || body !== doc.body_md;
    // Ohne eigene Zusammenfassung zählt der Zeilenvergleich sie aus. Bei einem für den Vergleich
    // zu großen Text ("tooLarge") wären die Zähler 0 — dann darf dort nicht "keine Textänderung"
    // stehen, obwohl sich etwas geändert hat.
    let summary = docs.normalizeSummary(req.body.summary);
    if (!summary && contentChanged) {
      const d = diff.diffLines(doc.body_md, body);
      summary = d.tooLarge ? "Text geändert" : diff.summarize(d.stats);
    }
    const slug = title !== doc.title ? await freeSlug(doc.customer_id, title, doc.id) : doc.slug;
    const nextVersion = contentChanged ? doc.version + 1 : doc.version;

    const client = await pool.connect();
    let updated;
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `UPDATE documents SET title = $1, slug = $2, body_md = $3, folder = $4, tags_json = $5::jsonb,
                              pinned = $6, version = $7, updated_by = $8, updated_at = now()
          WHERE id = $9 RETURNING *`,
        [title, slug, body, folder, JSON.stringify(tags), pinned, nextVersion, actor, doc.id]
      );
      updated = upd.rows[0];
      if (contentChanged) await saveVersion(client, updated, summary, actor);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await auditDoc(
      doc.customer_id, title, "updated",
      via(req, contentChanged ? `Fassung ${nextVersion}${summary ? ` · ${summary}` : ""}` : "Ablage geändert"),
      actor
    );
    res.json({ document: updated });
  });

  // --- Aufgabe abhaken/öffnen ---------------------------------------------------------------------
  //
  // Eigener, schmaler Endpunkt statt über das generische PATCH: die Oberfläche kennt hier nur den
  // Index einer Checkbox (data-task-index aus public/markdown.js), nicht den vollen Text — ein
  // gleichzeitig bearbeitendes zweites Browserfenster soll durch einen Klick auf eine Checkbox
  // nicht den ganzen body_md des anderen Fensters überschreiben. Ändert IMMER body_md (die Zeile
  // mit dem Kästchen), zählt also wie jede inhaltliche Änderung die Fassung hoch — Klicken einer
  // Checkbox ist wie jede andere Textänderung nachvollziehbar in der Historie.
  app.post("/api/documents/:id/task", async (req, res) => {
    const doc = await loadDocument(req.params.id);
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });

    const index = req.body.index;
    const checked = req.body.checked;
    if (!Number.isInteger(index) || index < 0 || typeof checked !== "boolean") {
      return res.status(400).json({ error: "Ungültige Anfrage: index (Zahl ≥ 0) und checked (Ja/Nein) werden gebraucht." });
    }

    const body = docs.toggleTask(doc.body_md, index, checked);
    if (body === null) return res.status(404).json({ error: "Aufgabe nicht gefunden" });

    const actor = currentUser(req);
    const summary = checked ? "Aufgabe abgehakt" : "Aufgabe geöffnet";
    const nextVersion = doc.version + 1;

    const client = await pool.connect();
    let updated;
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `UPDATE documents SET body_md = $1, version = $2, updated_by = $3, updated_at = now()
          WHERE id = $4 RETURNING *`,
        [body, nextVersion, actor, doc.id]
      );
      updated = upd.rows[0];
      await saveVersion(client, updated, summary, actor);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await auditDoc(doc.customer_id, doc.title, "updated", via(req, summary), actor);
    const [links, versions] = await Promise.all([
      resolveLinks(updated.id),
      pool.query(`SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1`, [updated.id]),
    ]);
    res.json({ document: updated, links, versionCount: versions.rows[0].n });
  });

  // --- Löschen und Wiederherstellen -------------------------------------------------------------
  //
  // Gleiches Muster wie beim Kunden seit 012: markieren, nicht entfernen. Ein Dokument ist oft die
  // einzige Aufschreibung eines Zustands — ein Fehlklick darf sie nicht kosten.
  app.delete("/api/documents/:id", async (req, res) => {
    const doc = await loadDocument(req.params.id);
    if (!doc) return res.status(204).end();
    const actor = currentUser(req);
    await pool.query(`UPDATE documents SET deleted_at = now(), deleted_by = $1 WHERE id = $2`, [actor, doc.id]);
    await auditDoc(doc.customer_id, doc.title, "deleted", via(req, "in den Papierkorb"), actor);
    res.status(204).end();
  });

  app.post("/api/documents/:id/restore", async (req, res) => {
    const doc = await loadDocument(req.params.id, { includeDeleted: true });
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    if (!doc.deleted_at) return res.json({ document: doc });
    // Der Slug kann inzwischen vergeben sein (ein neues Dokument gleichen Titels) — dann bekommt
    // das wiederhergestellte einen neuen; sonst schlüge der partielle Unique-Index zu.
    const slug = await freeSlug(doc.customer_id, doc.title, doc.id);
    const actor = currentUser(req);
    const { rows } = await pool.query(
      `UPDATE documents SET deleted_at = NULL, deleted_by = '', slug = $1 WHERE id = $2 RETURNING *`,
      [slug, doc.id]
    );
    await auditDoc(doc.customer_id, doc.title, "restored", via(req, ""), actor);
    res.json({ document: rows[0] });
  });

  // --- Versionen --------------------------------------------------------------------------------
  app.get("/api/documents/:id/versions", async (req, res) => {
    const doc = await loadDocument(req.params.id, { includeDeleted: true });
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    const { rows } = await pool.query(
      `SELECT id, version, title, saved_by, saved_at, summary, length(body_md) AS bytes
         FROM document_versions WHERE document_id = $1 ORDER BY version DESC`,
      [doc.id]
    );
    res.json({ items: rows, current: doc.version });
  });

  // Eine einzelne Fassung im Volltext — die Oberfläche rechnet den Vergleich selbst (public/diff.js),
  // damit ein Wechsel zwischen zwei Fassungen keine weitere Anfrage kostet.
  app.get("/api/document-versions/:id", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT v.*, d.customer_id FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Fassung nicht gefunden" });
    res.json({ version: rows[0] });
  });

  // Wiederherstellen ist ein normales Speichern mit altem Inhalt: die dazwischenliegenden
  // Fassungen bleiben erhalten (ein Zurücksetzen ist selbst eine Änderung, die nachvollziehbar
  // sein muss) und bekommen oben eine neue Fassung aufgesetzt.
  app.post("/api/documents/:id/restore-version", async (req, res) => {
    const doc = await loadDocument(req.params.id);
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    const wanted = Number(req.body.version);
    if (!Number.isInteger(wanted) || wanted < 1) return res.status(400).json({ error: "Ungültige Fassungsnummer." });
    const { rows } = await pool.query(`SELECT * FROM document_versions WHERE document_id = $1 AND version = $2`, [doc.id, wanted]);
    if (rows.length === 0) return res.status(404).json({ error: "Fassung nicht gefunden" });
    const old = rows[0];
    if (old.title === doc.title && old.body_md === doc.body_md) return res.json({ document: doc, unchanged: true });

    const actor = currentUser(req);
    const title = docs.normalizeTitle(old.title) || doc.title;
    const slug = title !== doc.title ? await freeSlug(doc.customer_id, title, doc.id) : doc.slug;
    const summary = `Fassung ${wanted} wiederhergestellt`;
    const client = await pool.connect();
    let updated;
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `UPDATE documents SET title = $1, slug = $2, body_md = $3, version = $4, updated_by = $5, updated_at = now()
          WHERE id = $6 RETURNING *`,
        [title, slug, old.body_md, doc.version + 1, actor, doc.id]
      );
      updated = upd.rows[0];
      await saveVersion(client, updated, summary, actor);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await auditDoc(doc.customer_id, title, "updated", via(req, summary), actor);
    res.json({ document: updated });
  });

  // --- Verknüpfungen ----------------------------------------------------------------------------
  app.get("/api/documents/:id/links", async (req, res) => {
    const doc = await loadDocument(req.params.id, { includeDeleted: true });
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    res.json({ items: await resolveLinks(doc.id) });
  });

  app.post("/api/documents/:id/links", async (req, res) => {
    const doc = await loadDocument(req.params.id);
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    const type = String(req.body.entity_type || "");
    if (!docs.LINK_TYPES.includes(type)) return res.status(400).json({ error: "Unbekannte Art der Verknüpfung." });
    const entityId = Number(req.body.entity_id);
    if (!Number.isInteger(entityId) || entityId < 1) return res.status(400).json({ error: "Ungültiges Ziel." });
    if (type === "document" && entityId === doc.id) return res.status(400).json({ error: "Ein Dokument kann nicht auf sich selbst zeigen." });

    const owner = await pool.query(OWNER_SQL[type], [entityId]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "Ziel nicht gefunden" });
    if (owner.rows[0].customer_id !== doc.customer_id) {
      return res.status(400).json({ error: "Das Ziel gehört zu einem anderen Kunden." });
    }

    await pool.query(
      `INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, $2, $3)
       ON CONFLICT (document_id, entity_type, entity_id) DO NOTHING`,
      [doc.id, type, entityId]
    );
    await auditDoc(doc.customer_id, doc.title, "updated", via(req, `Verknüpfung ergänzt (${docs.LINK_TARGETS[type].label})`), currentUser(req));
    res.status(201).json({ items: await resolveLinks(doc.id) });
  });

  app.delete("/api/document-links/:id", async (req, res) => {
    const { rows } = await pool.query(
      `DELETE FROM document_links WHERE id = $1
       RETURNING document_id, entity_type`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(204).end();
    const doc = await loadDocument(rows[0].document_id, { includeDeleted: true });
    if (doc) {
      await auditDoc(doc.customer_id, doc.title, "updated",
        via(req, `Verknüpfung entfernt (${docs.LINK_TARGETS[rows[0].entity_type].label})`), currentUser(req));
    }
    res.status(204).end();
  });

  // Gegenrichtung, je Zieltyp ein Pfad: /api/general-devices/:id/documents, /api/devices/:id/documents,
  // /api/access-credentials/:id/documents, /api/licenses/:id/documents, /api/locations/:id/documents.
  // Dieselbe Abfrage liefert auch die Geräte-Detailansicht in server.js (documentsFor).
  for (const [type, segment] of Object.entries(REVERSE_SEGMENTS)) {
    app.get(`/api/${segment}/:id/documents`, async (req, res) => {
      res.json({ items: await documentsFor(pool, type, req.params.id) });
    });
  }

  // --- Vorlagen ---------------------------------------------------------------------------------
  app.get("/api/document-templates", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, name, description, folder, body_md, created_by, created_at, updated_at
         FROM document_templates ORDER BY lower(folder), lower(name)`
    );
    res.json({ items: rows, canEdit: isAdminReq(req) });
  });

  app.post("/api/document-templates", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const name = docs.normalizeTitle(req.body.name);
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const actor = currentUser(req);
    const exists = await pool.query(`SELECT 1 FROM document_templates WHERE lower(name) = lower($1)`, [name]);
    if (exists.rows.length > 0) return res.status(409).json({ error: "Eine Vorlage dieses Namens gibt es bereits." });
    const { rows } = await pool.query(
      `INSERT INTO document_templates (name, description, folder, body_md, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [name, docs.normalizeTitle(req.body.description), docs.normalizeFolder(req.body.folder), docs.normalizeBody(req.body.body_md), actor]
    );
    await logAudit(pool, { entityType: "document_template", entityName: name, action: "created", actor });
    res.status(201).json({ template: rows[0] });
  });

  app.patch("/api/document-templates/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const existing = await pool.query(`SELECT * FROM document_templates WHERE id = $1`, [req.params.id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: "Vorlage nicht gefunden" });
    const t = existing.rows[0];
    const name = req.body.name !== undefined ? docs.normalizeTitle(req.body.name) : t.name;
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const clash = await pool.query(`SELECT 1 FROM document_templates WHERE lower(name) = lower($1) AND id <> $2`, [name, t.id]);
    if (clash.rows.length > 0) return res.status(409).json({ error: "Eine Vorlage dieses Namens gibt es bereits." });
    const { rows } = await pool.query(
      `UPDATE document_templates SET name = $1, description = $2, folder = $3, body_md = $4, updated_at = now()
        WHERE id = $5 RETURNING *`,
      [
        name,
        req.body.description !== undefined ? docs.normalizeTitle(req.body.description) : t.description,
        req.body.folder !== undefined ? docs.normalizeFolder(req.body.folder) : t.folder,
        req.body.body_md !== undefined ? docs.normalizeBody(req.body.body_md) : t.body_md,
        t.id,
      ]
    );
    await logAudit(pool, { entityType: "document_template", entityName: name, action: "updated", actor: currentUser(req) });
    res.json({ template: rows[0] });
  });

  app.delete("/api/document-templates/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { rows } = await pool.query(`DELETE FROM document_templates WHERE id = $1 RETURNING name`, [req.params.id]);
    if (rows.length === 0) return res.status(204).end();
    await logAudit(pool, { entityType: "document_template", entityName: rows[0].name, action: "deleted", actor: currentUser(req) });
    res.status(204).end();
  });

  // --- Export -----------------------------------------------------------------------------------
  //
  // Zwei Formate mit unterschiedlichem Zweck: die Markdown-Datei ist der verlustfreie Quelltext
  // (Archiv, Weiterverarbeitung), das PDF ist das, was man einem Kunden schickt.
  app.get("/api/documents/:id/export.md", async (req, res) => {
    const doc = await loadDocument(req.params.id, { includeDeleted: true });
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    const body = docs.toMarkdownFile(doc, doc.customer_name);
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${docs.exportFilename(doc.title, "md")}"`);
    await auditDoc(doc.customer_id, doc.title, "exported", via(req, "als Markdown"), currentUser(req));
    res.send(body);
  });

  app.get("/api/documents/:id/export.pdf", async (req, res) => {
    const doc = await loadDocument(req.params.id, { includeDeleted: true });
    if (!doc) return res.status(404).json({ error: "Dokument nicht gefunden" });
    const buffer = await documentPdfBuffer(pdf, doc, doc.customer_name);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${docs.exportFilename(doc.title, "pdf")}"`);
    await auditDoc(doc.customer_id, doc.title, "exported", via(req, "als PDF"), currentUser(req));
    res.send(buffer);
  });
}

// --- Gegenrichtung als Funktion, damit auch server.js sie benutzen kann -------------------------
// Die Geräte-Detailansicht liefert die verknüpften Dokumente gleich mit; ein zweiter Aufruf aus
// dem Browser wäre eine zusätzliche Wartezeit für drei Zeilen Liste.
async function documentsFor(pool, entityType, entityId) {
  if (!docs.LINK_TYPES.includes(entityType)) return [];
  const { rows } = await pool.query(
    `SELECT d.id, d.title, d.slug, d.folder, d.customer_id, d.updated_at, l.id AS link_id
       FROM document_links l JOIN documents d ON d.id = l.document_id
      WHERE l.entity_type = $1 AND l.entity_id = $2 AND d.deleted_at IS NULL
      ORDER BY d.pinned DESC, lower(d.title)`,
    [entityType, entityId]
  );
  return rows;
}

// --- Volltextsuche für die globale Suche in server.js -------------------------------------------
// Gleicher Rückgabeform wie die übrigen Treffer dort ({ type, label, customerId, customerName, link }).
async function searchDocuments(pool, q, limit) {
  const { rows } = await pool.query(
    `SELECT d.id, d.title, d.customer_id, c.name AS customer_name
       FROM documents d JOIN customers c ON c.id = d.customer_id
      WHERE d.deleted_at IS NULL AND c.deleted_at IS NULL
        AND (${DOC_TSVECTOR} @@ websearch_to_tsquery('german', $1) OR d.title ILIKE $2)
      ORDER BY d.pinned DESC, ts_rank(${DOC_TSVECTOR}, websearch_to_tsquery('german', $1)) DESC
      LIMIT $3`,
    [q, `%${q}%`, Number.isInteger(limit) ? limit : 10]
  );
  return rows.map((r) => ({
    type: "Dokument",
    label: r.title,
    customerId: r.customer_id,
    customerName: r.customer_name,
    link: `/kunden/${r.customer_id}/dokumente/${r.id}`,
  }));
}

// --- PDF ----------------------------------------------------------------------------------------
//
// Hochformat, anders als der Gesamtexport in server.js (der ist quer, weil er breite Tabellen
// enthält) — ein Dokument ist Fließtext, und Fließtext quer über 800 pt liest sich schlecht.
// Gerendert wird aus markdown.blocks(), also aus genau derselben Zerlegung wie die Bildschirm-
// ansicht: was am Bildschirm eine Ebene-2-Überschrift ist, ist es auch auf dem Papier.
async function documentPdfBuffer(pdf, doc, customerName) {
  const { newDoc, headerBand, footer, toBuffer, colors, margin } = pdf;
  const pdfDoc = newDoc("portrait");
  // Die Sammelzusage MUSS vor dem ersten Schreiben stehen: pdfkit schickt Blöcke sofort los, und
  // ein erst nach doc.end() angehängter "data"-Lauscher bekäme ein leeres PDF (dieselbe Reihenfolge
  // wie buildItDokuPdfBuffer in server.js).
  const bufferPromise = toBuffer(pdfDoc);
  const width = pdfDoc.page.width - margin * 2;
  headerBand(pdfDoc, doc.title, `${customerName || ""} · Fassung ${doc.version} · Stand ${new Date(doc.updated_at).toLocaleDateString("de-DE")}`);

  const meta = [doc.folder ? `Ordner: ${doc.folder}` : null,
                Array.isArray(doc.tags_json) && doc.tags_json.length ? `Schlagworte: ${doc.tags_json.join(", ")}` : null,
                doc.updated_by ? `Zuletzt geändert von ${doc.updated_by}` : null].filter(Boolean).join("  ·  ");
  if (meta) {
    pdfDoc.font("Body").fontSize(8).fillColor(colors.muted).text(meta, margin, pdfDoc.y, { width });
    pdfDoc.moveDown(0.6);
  }

  function room(height) {
    if (pdfDoc.y + height > pdfDoc.page.height - pdfDoc.page.margins.bottom - 24) pdfDoc.addPage();
  }

  function writeInline(text, options) {
    // Auszeichnungen innerhalb einer Zeile kann pdfkit nicht stückweise in einem Fluss setzen,
    // ohne die Umbruchberechnung zu verlieren. Fett/kursiv/Code fallen deshalb im PDF auf ihren
    // Klartext zurück; die Gliederung (Überschriften, Listen, Tabellen, Zitate, Codeblöcke) — das,
    // was ein Dokument lesbar macht — bleibt vollständig erhalten.
    pdfDoc.text(markdown.plain(text).replace(/\n/g, " "), options);
  }

  function renderBlocks(list, indent) {
    const x = margin + indent;
    const w = width - indent;
    for (const b of list) {
      switch (b.type) {
        case "heading": {
          const size = Math.max(9, 17 - b.level * 2);
          room(size + 14);
          pdfDoc.moveDown(b.level === 1 ? 0.7 : 0.5);
          pdfDoc.font("Body-Bold").fontSize(size).fillColor(b.level <= 2 ? colors.accent : colors.text);
          writeInline(b.text, { width: w, align: "left" });
          pdfDoc.moveDown(0.25);
          break;
        }
        case "paragraph":
          room(24);
          pdfDoc.font("Body").fontSize(9.5).fillColor(colors.text);
          writeInline(b.text, { width: w, align: "left", indent: 0 });
          pdfDoc.moveDown(0.5);
          break;
        case "code": {
          room(30);
          const lines = String(b.text || "").split("\n");
          const boxTop = pdfDoc.y;
          pdfDoc.font("Body").fontSize(8.5).fillColor(colors.muted);
          for (const line of lines) {
            room(12);
            pdfDoc.text(line || " ", x + 8, pdfDoc.y, { width: w - 16 });
          }
          pdfDoc
            .moveTo(x + 2, boxTop - 2)
            .lineTo(x + 2, pdfDoc.y)
            .strokeColor(colors.border)
            .lineWidth(2)
            .stroke();
          pdfDoc.x = margin;
          pdfDoc.moveDown(0.6);
          break;
        }
        case "hr":
          room(14);
          pdfDoc.moveDown(0.3);
          pdfDoc.moveTo(x, pdfDoc.y).lineTo(x + w, pdfDoc.y).strokeColor(colors.border).lineWidth(0.75).stroke();
          pdfDoc.moveDown(0.6);
          break;
        case "quote": {
          const top = pdfDoc.y;
          renderBlocks(b.blocks, indent + 14);
          pdfDoc
            .moveTo(x + 4, top)
            .lineTo(x + 4, pdfDoc.y - 4)
            .strokeColor(colors.accentLight)
            .lineWidth(2.5)
            .stroke();
          break;
        }
        case "list": {
          b.items.forEach((item, idx) => {
            room(16);
            const bullet = b.ordered ? `${idx + 1}.` : "•";
            pdfDoc.font("Body").fontSize(9.5).fillColor(colors.muted);
            pdfDoc.text(bullet, x, pdfDoc.y, { width: 16, lineBreak: false, continued: false });
            const lineTop = pdfDoc.y;
            pdfDoc.fillColor(colors.text);
            writeInline(item.text, { width: w - 18, align: "left" });
            pdfDoc.y = Math.max(pdfDoc.y, lineTop);
            pdfDoc.x = margin;
            if (item.blocks && item.blocks.length) renderBlocks(item.blocks, indent + 18);
          });
          pdfDoc.moveDown(0.4);
          break;
        }
        case "table": {
          const cols = b.header.length || 1;
          const colWidth = w / cols;
          room(26);
          pdfDoc.font("Body-Bold").fontSize(7.5).fillColor(colors.accent);
          let cx = x;
          b.header.forEach((h) => {
            pdfDoc.text(markdown.plain(h).toUpperCase(), cx, pdfDoc.y, { width: colWidth - 6 });
            cx += colWidth;
          });
          pdfDoc.moveDown(0.4);
          pdfDoc.moveTo(x, pdfDoc.y).lineTo(x + w, pdfDoc.y).strokeColor(colors.border).lineWidth(0.75).stroke();
          pdfDoc.moveDown(0.3);
          for (const row of b.rows) {
            pdfDoc.font("Body").fontSize(8.5).fillColor(colors.text);
            const texts = b.header.map((_h, i) => markdown.plain(row[i] === undefined ? "" : row[i]) || "—");
            const height = Math.max(...texts.map((t) => pdfDoc.heightOfString(t, { width: colWidth - 6 })), 11);
            room(height + 6);
            const top = pdfDoc.y;
            let rx = x;
            texts.forEach((t) => {
              pdfDoc.text(t, rx, top, { width: colWidth - 6 });
              rx += colWidth;
            });
            pdfDoc.y = top + height + 4;
            pdfDoc.x = margin;
          }
          pdfDoc.moveDown(0.6);
          break;
        }
        default:
          break;
      }
      pdfDoc.x = margin;
    }
  }

  renderBlocks(markdown.blocks(doc.body_md, 0), 0);
  footer(pdfDoc);
  pdfDoc.end();
  return bufferPromise;
}

module.exports = { register, documentsFor, searchDocuments, documentPdfBuffer, DOC_TSVECTOR };
