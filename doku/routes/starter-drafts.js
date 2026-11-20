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

const { encryptField, decryptField, fieldAad, isDecryptFailure } = require("../crypto-fields");
const { secretPaths } = require("../public/starter-fields");
const { validateDraft } = require("../lib/starter-validate");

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

// Geheimnisse gehören nie in den payload: steht dort doch eines (älterer Client, eingefügte
// Zeile), wandert es in `secrets` und wird aus dem payload entfernt. Danach bleiben nur Schlüssel,
// die zu einer vorhandenen Zeile gehören; leere Werte fallen weg; die Maske übernimmt den
// gespeicherten Wert.
function normalize(payload, submitted, stored) {
  const secrets = {};
  const paths = secretPaths(payload);
  for (const path of paths) {
    const hit = locate(payload, path);
    let value = isPlainObject(submitted) ? submitted[path] : undefined;
    if (hit && hit[0][hit[1]] !== undefined) {
      if (value === undefined || value === "") value = hit[0][hit[1]];
      delete hit[0][hit[1]];
    }
    if (value === MASK) value = stored[path];
    const text = value === undefined || value === null ? "" : String(value);
    if (text) secrets[path] = text;
  }
  return secrets;
}

function titleOf(payload) {
  const name = isPlainObject(payload.kunde) ? String(payload.kunde.name || "").trim() : "";
  return name ? name.slice(0, 200) : null;
}

async function purgeOldDrafts(pool) {
  const { rowCount } = await pool.query(`DELETE FROM starter_drafts WHERE updated_at < now() - make_interval(days => $1)`, [MAX_AGE_DAYS]);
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
    const secrets = normalize(payload, (req.body || {}).secrets, {});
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
    const secrets = normalize(payload, req.body.secrets, decryptSecrets(draft));
    const { rows } = await pool.query(
      `UPDATE starter_drafts SET payload = $1, secrets_enc = $2, title = $3, version = version + 1, updated_at = now()
        WHERE id = $4 AND created_by = $5 AND version = $6 RETURNING version`,
      [JSON.stringify(payload), encryptSecrets(draft.id, secrets), titleOf(payload), draft.id, currentUser(req), version]
    );
    if (rows.length === 0) {
      const cur = await pool.query(`SELECT version FROM starter_drafts WHERE id = $1`, [draft.id]);
      if (!cur.rows[0]) return res.status(404).json({ error: "Entwurf nicht gefunden" });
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

  return { purgeOldDrafts: () => purgeOldDrafts(pool), decryptSecrets };
}

module.exports = register;
module.exports.purgeOldDrafts = purgeOldDrafts;
module.exports.decryptSecrets = decryptSecrets;
module.exports.MASK = MASK;
