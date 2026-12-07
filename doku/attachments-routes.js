// Datei-Anhänge (Spezifikation Runde 3 §4.2) — eigenes Modul, damit server.js' eigene DB-Tests die
// ECHTE Funktion laden, statt sie (wie bis Review Runde 1) ein zweites Mal nachzubauen: ein Tippfehler
// an einer registerRecordType()-Aufrufstelle wäre dort nie aufgefallen.
//
// server.js ruft `makeAttachmentRoutes(app, deps)` genau EINMAL auf und bekommt die
// `registerAttachmentRoutes(urlPrefix, entityType, ownerLookup, entityLabel)`-Funktion zurück, die
// es dann für jeden Datensatztyp selbst aufruft (Racks/Rack-Geräte direkt, die fünf
// registerRecordType()-Typen aus derselben Funktion heraus, Dokumente/Assets über
// documents-routes.js/assets-routes.js, denen sie über deps durchgereicht wird). Download/Löschen
// eines einzelnen Anhangs ist global (ein Anhang trägt seine eigene id, der Weg dorthin ist für
// jeden Datensatztyp derselbe) und wird hier einmal mit registriert.
"use strict";

const path = require("path");
const fs = require("fs");
const nodeCrypto = require("crypto");

const MAX_ATTACHMENTS_TOTAL = 5 * 1024 * 1024 * 1024; // 5 GB über alle Anhänge zusammen
const MIN_FREE_DISK_ATTACH = 2 * 1024 * 1024 * 1024;
// Fester, beliebiger Schlüssel für pg_advisory_xact_lock unten — muss nur innerhalb der
// Advisory-Lock-Nutzung dieser App eindeutig sein (keine andere gibt es), nicht global.
const ATTACHMENT_QUOTA_LOCK_KEY = 727001;
const SECRETS_ERROR = "Anhänge von Zugängen sieht nur, wer Passwörter sehen darf.";

function freeDiskBytes(uploadDir) {
  const stat = fs.statfsSync(uploadDir);
  return stat.bavail * stat.bsize;
}

// path.basename() VOR dem Verbinden mit uploadDir: der Dateiname ist unsere eigene erzeugte UUID,
// kommt nie aus einer Anfrage — aber ein Papierkorb-Payload (record_trash.payload) ist JSONB einer
// möglicherweise älteren Fassung dieser Tabelle, und die eine Zeile Verteidigung in der Tiefe
// kostet nichts. ENOENT ist kein Fehler: die Zeile/der Payload-Eintrag ist so oder so weg — eine
// bereits fehlende Datei bedeutet nur, dass nichts mehr zu entfernen war.
function unlinkAttachmentFile(uploadDir, filename) {
  if (!filename) return;
  try {
    fs.unlinkSync(path.join(uploadDir, path.basename(filename)));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

// Von den Anhang-Routen selbst benutzt (DELETE eines Datensatzes räumt seine Anhänge vorher weg —
// server.js' racks/devices-Routen) UND von purgeDeletedCustomers(): Anhänge haben KEINEN
// Fremdschlüssel auf ihren Datensatz (entity_type/entity_id ist reine eigene Buchführung), beim
// endgültigen Löschen eines Kunden räumt also nichts das automatisch weg — das muss von Hand
// passieren, bevor die Kundenzeile (und mit ihr per CASCADE der Datensatz) verschwindet.
async function deleteAttachmentsFor(pool, uploadDir, entityType, entityId) {
  const { rows } = await pool.query(`SELECT filename FROM attachments WHERE entity_type = $1 AND entity_id = $2`, [
    entityType, entityId,
  ]);
  for (const a of rows) unlinkAttachmentFile(uploadDir, a.filename);
  await pool.query(`DELETE FROM attachments WHERE entity_type = $1 AND entity_id = $2`, [entityType, entityId]);
}

function makeAttachmentRoutes(app, { pool, uploadDir, currentUser, logAudit, customerNameOf, canViewSecrets = () => true }) {
  // multer erst hier laden, nicht im Modulkopf: attachments-routes.test.js prüft
  // unlinkAttachmentFile() und die server.js-Aufrufstellen in der CI im nackten node:20-alpine
  // OHNE node_modules — ein Top-Level-require würde diese Tests mit MODULE_NOT_FOUND kippen.
  const multer = require("multer");
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
  const uploadAttachment = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, uploadDir),
      filename: (req, file, cb) => {
        const safeExt = path.extname(file.originalname).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, "");
        cb(null, `${nodeCrypto.randomUUID()}${safeExt}`);
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  // entityType -> { ownerLookup, entityLabel }, von jedem registerAttachmentRoutes()-Aufruf gefüllt.
  // Die globale Löschroute unten kennt nur die id des Anhangs (nicht, über welchen urlPrefix er
  // einmal angelegt wurde), braucht für den Verlaufseintrag aber Kunde und Name des Datensatzes —
  // deshalb dieser kleine Nachschlagepfad über den entity_type der Anhang-Zeile selbst.
  const byEntityType = new Map();

  // Verlaufseintrag für Anlegen/Löschen eines Anhangs. entityName ist IMMER der Name des
  // DATENSATZES (nie der Dateiinhalt, nie ausschließlich der Dateiname) — der Dateiname landet
  // separat im detail, das ist unbedenklich (kein Geheimnis, kein Chiffrat) und hilft beim
  // Nachvollziehen, ohne den Datensatznamen aus dem entityName zu verdrängen.
  async function auditAttachment(action, entityType, owner, entityLabel, actor, filename) {
    await logAudit(pool, {
      customerId: owner ? owner.customer_id : null,
      customerName: owner && owner.customer_id != null ? await customerNameOf(owner.customer_id) : "",
      entityType,
      entityName: (owner && owner.name) || entityLabel || "",
      action,
      detail: filename ? `Datei „${filename}"` : "",
      actor,
    });
  }

  // urlPrefix/entityType: wie überall sonst (registerRecordType, TAGGABLE_TYPES) — Konstanten aus
  // unserer eigenen Konfiguration, nie aus der Anfrage. ownerLookup(id) prüft, ob der Datensatz
  // überhaupt existiert (404 sonst — ein Anhang lässt sich weder auflisten noch anlegen, wenn es die
  // Zeile nicht gibt) und liefert im Erfolgsfall { customer_id, name } für Scoping und Verlauf.
  // entityLabel ist der Anzeigename des Datensatztyps, Rückfalltext für den Verlauf, wenn der
  // Datensatz (noch) keinen Namen trägt.
  //
  // `secretsOnly` (Audit 2026-09-23, entschieden 2026-09-25): Anhänge eines Zugangs sind so
  // vertraulich wie sein Passwort (Screenshot mit Zugangsdaten, Wiederherstellungscodes …) —
  // auflisten, hochladen, herunterladen und löschen nur mit dem Recht, Passwörter zu sehen.
  function registerAttachmentRoutes(urlPrefix, entityType, ownerLookup, entityLabel, { secretsOnly = false } = {}) {
    byEntityType.set(entityType, { ownerLookup, entityLabel, secretsOnly });

    app.get(`/api/${urlPrefix}/:id/attachments`, async (req, res) => {
      if (secretsOnly && !canViewSecrets(req)) return res.status(403).json({ error: SECRETS_ERROR });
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
      if (secretsOnly && !canViewSecrets(req)) return res.status(403).json({ error: SECRETS_ERROR });
      const owner = await ownerLookup(req.params.id);
      if (!owner) return res.status(404).json({ error: "Nicht gefunden" });
      const declaredSize = Number(req.header("content-length")) || 0;
      const { rows } = await pool.query(`SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total FROM attachments`);
      if (Number(rows[0].total) + declaredSize > MAX_ATTACHMENTS_TOTAL || declaredSize > freeDiskBytes(uploadDir) - MIN_FREE_DISK_ATTACH) {
        return res.status(507).json({ error: "Speicherplatz für Anhänge ist erschöpft." });
      }
      uploadAttachment.single("file")(req, res, async (err) => {
        if (err) {
          const msg = err.code === "LIMIT_FILE_SIZE" ? "Datei ist größer als 25 MB." : "Upload fehlgeschlagen.";
          return res.status(400).json({ error: msg });
        }
        if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
        // The pre-upload check above is just an early-reject optimization (racy, and fine to be —
        // it only ever lets a request *proceed* to actually uploading, never grants storage). This
        // second check is the one that actually counts against the quota, so it runs inside a
        // transaction holding a single fixed advisory lock: concurrent uploads serialize here, so
        // two requests can never both read "there's still room" for the same free space and both
        // commit.
        // pool.connect() steht mit im Fehlerpfad (Audit 2026-09-23): außerhalb des try wäre eine
        // nicht erreichbare Datenbank hier eine lose Ablehnung — die Anfrage hinge, die Datei bliebe.
        let client;
        let committed = false;
        try {
          client = await pool.connect();
        } catch (e) {
          fs.unlink(req.file.path, () => {});
          console.error("attachment upload error", e);
          return res.status(503).json({ error: "Upload fehlgeschlagen." });
        }
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock($1)", [ATTACHMENT_QUOTA_LOCK_KEY]);
          const { rows: after } = await client.query(`SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total FROM attachments`);
          if (Number(after[0].total) + req.file.size > MAX_ATTACHMENTS_TOTAL || freeDiskBytes(uploadDir) < MIN_FREE_DISK_ATTACH) {
            await client.query("ROLLBACK");
            fs.unlink(req.file.path, () => {});
            return res.status(507).json({ error: "Speicherplatz für Anhänge ist erschöpft." });
          }
          const result = await client.query(
            `INSERT INTO attachments (entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, original_name, mime_type, size_bytes, created_at, created_by`,
            [entityType, req.params.id, req.file.filename, req.file.originalname, req.file.mimetype, req.file.size, currentUser(req)]
          );
          await client.query("COMMIT");
          committed = true;
          await auditAttachment("attached", entityType, owner, entityLabel, currentUser(req), req.file.originalname);
          res.status(201).json(result.rows[0]);
        } catch (e) {
          // Runs inside multer's own callback, not the outer async route handler — a rethrow here
          // would become a detached, un-awaited rejection the Express error pipeline never sees
          // (the request would just hang), so this has to answer the response itself.
          await client.query("ROLLBACK").catch(() => {});
          // Ohne Zeile in attachments ist die Datei ein Waisenkind, das die Quote nie mehr sieht.
          // Nach einem COMMIT (Fehler erst im Verlauf) bleibt sie dagegen liegen — sie gehört dann zur Zeile.
          if (!committed) fs.unlink(req.file.path, () => {});
          console.error("attachment upload error", e);
          if (!res.headersSent) res.status(500).json({ error: "Upload fehlgeschlagen." });
        } finally {
          client.release();
        }
      });
    });
  }

  // Ein einzelner Anhang wird über seinen Datensatz geprüft: gibt es ihn noch, lebt sein Kunde (nicht
  // im Papierkorb), und darf der Nutzer bei einem Zugang Geheimnisse sehen? Vorher reichte die
  // Anhang-ID allein (Audit 2026-09-23).
  async function checkAttachmentAccess(req, att) {
    const meta = byEntityType.get(att.entity_type);
    if (!meta) return { status: 404 };
    if (meta.secretsOnly && !canViewSecrets(req)) return { status: 403 };
    const owner = await meta.ownerLookup(att.entity_id).catch(() => null);
    if (!owner) return { status: 404 };
    if (owner.customer_id != null) {
      const { rows } = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [owner.customer_id]);
      if (rows.length === 0) return { status: 404 };
    }
    return { meta, owner };
  }

  app.get("/api/attachments/:id/download", async (req, res) => {
    const result = await pool.query(`SELECT * FROM attachments WHERE id = $1`, [req.params.id]);
    if (result.rows.length === 0) return res.status(404).send("nicht gefunden");
    const att = result.rows[0];
    const access = await checkAttachmentAccess(req, att);
    if (access.status === 403) return res.status(403).send(SECRETS_ERROR);
    if (access.status) return res.status(404).send("nicht gefunden");
    // Ein Upload darf im Browser nie ausgeführt statt heruntergeladen werden. Content-Disposition:
    // attachment allein reicht nicht immer (manche Kombinationen leiten den Typ trotzdem aus dem
    // Inhalt her) — deshalb fest application/octet-stream + nosniff statt des gespeicherten
    // mime_type, unabhängig davon, was der Uploader als Content-Type mitgeschickt hat. `send`
    // (Express' res.download/res.sendFile) setzt Content-Type nur, wenn noch keiner gesetzt ist —
    // hier gesetzt VOR dem Aufruf, damit es dabei bleibt.
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.download(path.join(uploadDir, path.basename(att.filename)), att.original_name);
  });

  app.delete("/api/attachments/:id", async (req, res) => {
    const result = await pool.query(`SELECT * FROM attachments WHERE id = $1`, [req.params.id]);
    if (result.rows.length === 0) return res.status(204).end();
    const att = result.rows[0];
    const access = await checkAttachmentAccess(req, att);
    if (access.status === 403) return res.status(403).json({ error: SECRETS_ERROR });
    if (access.status) return res.status(404).json({ error: "Nicht gefunden" });
    unlinkAttachmentFile(uploadDir, att.filename);
    await pool.query(`DELETE FROM attachments WHERE id = $1`, [req.params.id]);
    await auditAttachment("detached", att.entity_type, access.owner, access.meta.entityLabel, currentUser(req), att.original_name);
    res.status(204).end();
  });

  // Kundenkreis (lib/scope-map.js): Anhang-ID → Kunde über den Datensatz, wie checkAttachmentAccess.
  // null = Anhang oder Datensatz unbekannt (für Beschränkte dieselbe 404 wie ein fremder Kunde).
  registerAttachmentRoutes.customerOf = async (attachmentId) => {
    const n = Number(attachmentId);
    if (!Number.isInteger(n) || n < 1 || n > 2147483647) return null;
    const { rows } = await pool.query(`SELECT entity_type, entity_id FROM attachments WHERE id = $1`, [n]);
    const meta = rows[0] && byEntityType.get(rows[0].entity_type);
    if (!meta) return null;
    const owner = await meta.ownerLookup(rows[0].entity_id).catch(() => null);
    return owner && owner.customer_id != null ? Number(owner.customer_id) : null;
  };

  return registerAttachmentRoutes;
}

module.exports = { makeAttachmentRoutes, deleteAttachmentsFor, unlinkAttachmentFile, freeDiskBytes, MAX_ATTACHMENTS_TOTAL, MIN_FREE_DISK_ATTACH };
