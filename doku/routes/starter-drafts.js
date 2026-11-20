// Kunden-Starter: Entwürfe (Plan 2026-11-20-kunden-starter, Task 2).
//
// Ein Entwurf gehört genau seinem Ersteller (currentUser) — jeder andere bekommt 404, nicht 403,
// damit nicht einmal die Existenz fremder Entwürfe sichtbar wird. Inhalt als jsonb, alle
// Geheimnisse eines Entwurfs als EIN verschlüsselter Blob (secrets_enc, AAD
// starter_drafts:secrets_enc:<id>). `version` schützt vor stillem Überschreiben aus einem zweiten
// Tab: ein PUT mit veralteter Version ist ein 409 mit der aktuellen Version.
//
// Schreibrecht (doku.write) prüft die globale Schreibsperre in server.js; Geheimnisse im Klartext
// sieht nur, wer doku.secrets hat, sonst "••••". Eine zurückgeschickte Maske lässt den
// gespeicherten Wert stehen.
"use strict";

const crypto = require("crypto");
const { encryptField, decryptField, fieldAad, isDecryptFailure } = require("../crypto-fields");
const { secretPaths } = require("../public/starter-fields");
const { validateDraft } = require("../lib/starter-validate");
const { createStarterRun } = require("../lib/starter-run");
const { applyWorkbook, TARGET_FIELDS } = require("../lib/starter-workbook");
const rateLimit = require("../rate-limit");

const MASK = "••••";
const MAX_AGE_DAYS = 30;

const secretsAad = (id) => fieldAad("starter_drafts", "secrets_enc", id);

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function decryptSecrets(row) {
  if (!row.secrets_enc) return {};
  const plain = decryptField(row.secrets_enc, secretsAad(row.id));
  if (!plain || isDecryptFailure(plain)) return {};
  try {
    const parsed = JSON.parse(plain);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function encryptSecrets(id, secrets) {
  const keys = Object.keys(secrets);
  return keys.length ? encryptField(JSON.stringify(secrets), secretsAad(id)) : null;
}

// Pfad "zugaenge.2.passwort" im payload auflösen: [Elternobjekt, Schlüssel] oder null.
function locate(payload, path) {
  const parts = path.split(".");
  let cur = payload;
  for (const part of parts.slice(0, -1)) {
    if (cur === null || typeof cur !== "object") return null;
    cur = cur[part];
  }
  return cur && typeof cur === "object" ? [cur, parts[parts.length - 1]] : null;
}

const newRowKey = () => crypto.randomBytes(6).toString("hex");

// Geheimnisse gehören nie in den payload: steht dort doch eines (älterer Client, eingefügte
// Zeile), wandert es in `secrets` und wird aus dem payload entfernt. Danach bleiben nur Schlüssel,
// die zu einer vorhandenen Zeile gehören.
//
// Jede Zeile mit Geheimnis trägt eine feste Kennung `_key` (vergibt der Server, der Client schickt
// sie unverändert zurück). Fehlt ein Wert (undefined) oder kommt die Maske zurück, gilt der
// gespeicherte Wert DERSELBEN Zeile — gesucht über `_key` im alten Stand, nicht über den Index.
// Sonst würde nach Löschen/Umsortieren einer Zeile ein Passwort an der Nachbarzeile landen.
// Nur "" löscht ausdrücklich.
function normalize(payload, submitted, stored, oldPayload) {
  const storedByKey = new Map();
  for (const [path, v] of Object.entries(stored)) {
    const old = locate(oldPayload || {}, path);
    if (old && old[0]._key) storedByKey.set(`${old[0]._key}.${old[1]}`, v);
  }
  const secrets = {};
  for (const path of secretPaths(payload)) {
    const hit = locate(payload, path);
    if (!hit) continue;
    const [row, field] = hit;
    if (typeof row._key !== "string" || !/^[0-9a-f]{12}$/.test(row._key)) row._key = newRowKey();
    let value = isPlainObject(submitted) ? submitted[path] : undefined;
    if (row[field] !== undefined) {
      if (value === undefined || value === "") value = row[field];
      delete row[field];
    }
    if (value === undefined || value === MASK) value = storedByKey.get(`${row._key}.${field}`);
    const text = value === undefined || value === null ? "" : String(value);
    if (text) secrets[path] = text;
  }
  return secrets;
}

function titleOf(payload) {
  const name = isPlainObject(payload.kunde) ? String(payload.kunde.name || "").trim() : "";
  return name ? name.slice(0, 200) : null;
}

// Nur unfertige Entwürfe verfallen; einer mit offener Nacharbeit bleibt, bis sie erledigt ist.
async function purgeOldDrafts(pool) {
  const { rowCount } = await pool.query(
    `DELETE FROM starter_drafts WHERE status = 'entwurf' AND updated_at < now() - make_interval(days => $1)`,
    [MAX_AGE_DAYS]
  );
  return rowCount;
}

function register(app, deps) {
  const { pool, currentUser, hasPermission } = deps;

  async function ownDraft(req) {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return null;
    const { rows } = await pool.query(`SELECT * FROM starter_drafts WHERE id = $1 AND created_by = $2`, [id, currentUser(req)]);
    return rows[0] || null;
  }

  function bodyPayload(req, res) {
    const payload = (req.body || {}).payload === undefined ? {} : req.body.payload;
    if (!isPlainObject(payload)) {
      res.status(400).json({ error: "Entwurf muss ein Objekt sein." });
      return null;
    }
    return payload;
  }

  app.get("/api/starter/drafts", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, title, status, updated_at FROM starter_drafts WHERE created_by = $1 ORDER BY updated_at DESC`,
      [currentUser(req)]
    );
    res.json({ drafts: rows });
  });

  app.post("/api/starter/drafts", async (req, res) => {
    const payload = bodyPayload(req, res);
    if (!payload) return;
    // Die ID vorab ziehen: sie steckt in der AAD des verschlüsselten Blobs.
    const { rows: [{ id }] } = await pool.query(`SELECT nextval('starter_drafts_id_seq')::int AS id`);
    const secrets = normalize(payload, (req.body || {}).secrets, {}, {});
    const { rows } = await pool.query(
      `INSERT INTO starter_drafts (id, created_by, title, payload, secrets_enc) VALUES ($1, $2, $3, $4, $5) RETURNING id, version`,
      [id, currentUser(req), titleOf(payload), JSON.stringify(payload), encryptSecrets(id, secrets)]
    );
    res.status(201).json(rows[0]);
  });

  app.get("/api/starter/drafts/:id", async (req, res) => {
    const draft = await ownDraft(req);
    if (!draft) return res.status(404).json({ error: "Entwurf nicht gefunden" });
    let secrets = decryptSecrets(draft);
    if (!hasPermission(req, "doku.secrets")) secrets = Object.fromEntries(Object.keys(secrets).map((k) => [k, MASK]));
    res.json({ id: draft.id, payload: draft.payload, secrets, status: draft.status, result: draft.result, version: draft.version });
  });

  app.put("/api/starter/drafts/:id", async (req, res) => {
    const draft = await ownDraft(req);
    if (!draft) return res.status(404).json({ error: "Entwurf nicht gefunden" });
    const version = (req.body || {}).version;
    if (!Number.isInteger(version)) return res.status(400).json({ error: "version fehlt" });
    if (draft.status !== "entwurf") return res.status(409).json({ error: "Dieser Kunde ist schon angelegt — der Entwurf lässt sich nicht mehr ändern.", version: draft.version });
    const payload = bodyPayload(req, res);
    if (!payload) return;
    const secrets = normalize(payload, req.body.secrets, decryptSecrets(draft), draft.payload);
    // status im WHERE: ein „Alles anlegen“ zwischen Lesen und Schreiben darf nicht überschrieben werden.
    const { rows } = await pool.query(
      `UPDATE starter_drafts SET payload = $1, secrets_enc = $2, title = $3, version = version + 1, updated_at = now()
        WHERE id = $4 AND created_by = $5 AND version = $6 AND status = 'entwurf' RETURNING version`,
      [JSON.stringify(payload), encryptSecrets(draft.id, secrets), titleOf(payload), draft.id, currentUser(req), version]
    );
    if (rows.length === 0) {
      const cur = await pool.query(`SELECT version, status FROM starter_drafts WHERE id = $1`, [draft.id]);
      if (!cur.rows[0]) return res.status(404).json({ error: "Entwurf nicht gefunden" });
      if (cur.rows[0].status !== "entwurf") return res.status(409).json({ error: "Dieser Kunde ist schon angelegt — der Entwurf lässt sich nicht mehr ändern.", version: cur.rows[0].version });
      return res.status(409).json({ error: "Der Entwurf wurde inzwischen an anderer Stelle geändert.", version: cur.rows[0].version });
    }
    res.json({ version: rows[0].version });
  });

  app.delete("/api/starter/drafts/:id", async (req, res) => {
    const draft = await ownDraft(req);
    if (!draft) return res.status(404).json({ error: "Entwurf nicht gefunden" });
    await pool.query(`DELETE FROM starter_drafts WHERE id = $1`, [draft.id]);
    res.status(204).end();
  });

  app.post("/api/starter/drafts/:id/validate", async (req, res) => {
    const draft = await ownDraft(req);
    if (!draft) return res.status(404).json({ error: "Entwurf nicht gefunden" });
    res.json(validateDraft(draft.payload, decryptSecrets(draft)));
  });

  // --- Excel-Mappe vorbefüllen (Task 9) ------------------------------------------------------------
  // Liest die Mappe mit demselben Parser wie der Gesamt-Import (bulk-import.js) und ERGÄNZT den Entwurf
  // (lib/starter-workbook.js); nichts wird überschrieben. Gespeichert wird mit derselben Versionsprüfung
  // wie ein PUT, damit ein zweiter Tab nicht still überschrieben wird.
  const upload = deps.uploadScan || require("multer")({ storage: require("multer").memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
  app.post("/api/starter/drafts/:id/import-workbook", rateLimit.perUser(10, "starter-workbook", currentUser), upload.single("file"), async (req, res) => {
    const draft = await ownDraft(req);
    if (!draft) return res.status(404).json({ error: "Entwurf nicht gefunden" });
    if (draft.status !== "entwurf") return res.status(409).json({ error: "Dieser Kunde ist schon angelegt — der Entwurf lässt sich nicht mehr ändern.", version: draft.version });
    if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
    let parsed;
    try {
      parsed = await require("../bulk-import").parseWorkbook(req.file.buffer, TARGET_FIELDS);
    } catch (err) {
      // bulk-import.js markiert eigene, inhaltsfreie Meldungen mit userFacing; alles andere bleibt allgemein.
      console.error("starter import-workbook error", err.userFacing ? err.message : err);
      return res.status(400).json({ error: err.userFacing ? err.message : "Excel-Datei konnte nicht gelesen werden. Ist es eine gültige .xlsx-Datei?" });
    }
    const stored = decryptSecrets(draft);
    const payload = JSON.parse(JSON.stringify(isPlainObject(draft.payload) ? draft.payload : {}));
    const { added, skippedSheets } = applyWorkbook(parsed, payload, stored, { allowSecrets: hasPermission(req, "doku.secrets-edit") });
    const secrets = normalize(payload, {}, stored, draft.payload);
    const { rows } = await pool.query(
      `UPDATE starter_drafts SET payload = $1, secrets_enc = $2, title = $3, version = version + 1, updated_at = now()
        WHERE id = $4 AND created_by = $5 AND version = $6 AND status = 'entwurf' RETURNING version`,
      [JSON.stringify(payload), encryptSecrets(draft.id, secrets), titleOf(payload), draft.id, currentUser(req), draft.version]
    );
    if (rows.length === 0) return res.status(409).json({ error: "Der Entwurf wurde inzwischen an anderer Stelle geändert." });
    const shown = hasPermission(req, "doku.secrets") ? secrets : Object.fromEntries(Object.keys(secrets).map((k) => [k, MASK]));
    res.json({ payload, secrets: shown, version: rows[0].version, added, skippedSheets });
  });

  // Für die Seite: was der Nutzer im Starter darf (Abschnitte sperren statt still übergehen). „Kunde anlegen“
  // ist ein Recht des Kundenstamms und kommt aus dem Rechte-Katalog (lib/starter-run.js), der Rest aus doku.
  app.get("/api/starter/capabilities", async (req, res) => {
    res.json({
      anlegen: await run.canCreateCustomer(req),
      write: hasPermission(req, "doku.write"),
      secretsEdit: hasPermission(req, "doku.secrets-edit"),
      secretsView: hasPermission(req, "doku.secrets"),
      enrollment: hasPermission(req, "rmm.enrollment.manage"),
    });
  });

  // --- „Alles anlegen“ und Nacharbeit (Task 7, lib/starter-run.js) -------------------------------
  const run = createStarterRun(deps);

  // Fachliche Absagen (403/409/422/503) mit ihren Zusatzfeldern; alles andere geht an den
  // allgemeinen Fehlerweg. `path` nennt den Abschnitt, `existing` den gleichnamigen Kunden.
  function sendRunError(res, err) {
    if (!err || !err.expose || !err.status) throw err;
    const body = { error: err.message };
    for (const key of ["path", "permission", "section", "existing", "errors", "warnings"]) if (err[key] !== undefined) body[key] = err[key];
    res.status(err.status).json(body);
  }

  const withDraft = (fn) => async (req, res) => {
    const draft = await ownDraft(req);
    if (!draft) return res.status(404).json({ error: "Entwurf nicht gefunden" });
    try {
      res.json(await fn(req, draft));
    } catch (err) {
      sendRunError(res, err);
    }
  };

  app.post("/api/starter/drafts/:id/commit", withDraft((req, draft) => run.commit(req, draft, decryptSecrets(draft))));
  app.post("/api/starter/drafts/:id/retry/:key", withDraft((req, draft) => run.retry(req, draft, req.params.key)));
  app.post("/api/starter/drafts/:id/dismiss/:key", withDraft((req, draft) => run.dismiss(req, draft, req.params.key)));

  app.get("/api/starter/check-name", async (req, res) => {
    res.json(await run.checkName(req.query.name, currentUser(req)));
  });

  return { purgeOldDrafts: () => purgeOldDrafts(pool), decryptSecrets };
}

module.exports = register;
module.exports.purgeOldDrafts = purgeOldDrafts;
module.exports.decryptSecrets = decryptSecrets;
module.exports.MASK = MASK;
