// Bibliotheksskript für den Server selbst bereitstellen (Tiefen-Audit A8, P1-1/P1-6).
//
// Vorlagen mit Prüfskripten (checks.js, library: "…") und der Vorfall-Modus (incident-routes.js:
// isolate-device, unisolate-device, incident-snapshot) brauchen eine Skriptversion in
// rmm_script_versions — ausgeführt wird nie direkt aus der Bibliothek (script-library.js), sondern
// immer eine übernommene, versionierte, gehashte Fassung.
//
// ensureLibraryVersion() sucht das GLOBALE (customer_id NULL), nicht archivierte Skript mit dieser
// library_id. Gibt es keins, wird es angelegt (wie „Übernehmen" in script-library-routes.js); ist
// die übernommene Fassung älter als die Bibliothek, wird eine neue Version veröffentlicht — außer
// die letzte Version hat schon denselben Text (dann nur library_version nachziehen). Kundeneigene
// Übernahmen bleiben unberührt. Nebenläufig sicher über eine Advisory-Sperre je Bibliotheks-ID.
"use strict";
const library = require("../rmm/script-library");
const scripts = require("../rmm/scripts");

const LOCK_BASE = 7745000;

function lockKey(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 100000;
  return LOCK_BASE + h;
}

// Liefert { scriptId, versionId, sha256, version, parameters, name } oder { error }.
async function ensureLibraryVersion(pool, libraryId, { actor = "system", logAudit = null } = {}) {
  let entry;
  try { entry = library.get(String(libraryId)); } catch (err) { return { error: `Skriptbibliothek nicht lesbar: ${err.message}` }; }
  if (!entry) return { error: `Bibliothekseintrag „${libraryId}" fehlt.` };
  const v = scripts.validateVersionInput({ language: entry.language, body: entry.body, parameters: entry.parameters, timeoutSeconds: entry.timeoutSeconds });
  if (v.error) return { error: `Bibliothekseintrag „${libraryId}" ungültig: ${v.error}` };

  const client = await pool.connect();
  let out;
  let audit = null;
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock($1)`, [lockKey(entry.id)]);
    let s = (await client.query(
      `SELECT * FROM rmm_scripts WHERE library_id = $1 AND customer_id IS NULL AND archived_at IS NULL ORDER BY id LIMIT 1`, [entry.id])).rows[0];
    if (!s) {
      s = (await client.query(
        `INSERT INTO rmm_scripts (customer_id, name, description, language, category, created_by, library_id, library_version)
         VALUES (NULL, $1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [entry.name.slice(0, 120), entry.description.slice(0, 2000), entry.language, entry.category.slice(0, 60), actor, entry.id, entry.version])).rows[0];
      audit = { entityName: entry.name, action: "adopted-from-library", detail: `Automatisch übernommen: Bibliothek „${entry.id}"@${entry.version}` };
    }
    let last = (await client.query(
      `SELECT id, version, sha256, parameters, timeout_seconds FROM rmm_script_versions WHERE script_id = $1 ORDER BY version DESC LIMIT 1`, [s.id])).rows[0];
    const same = last && last.sha256 === v.sha256 && JSON.stringify(last.parameters) === JSON.stringify(v.parameters) && last.timeout_seconds === v.timeoutSeconds;
    if (!same) {
      last = (await client.query(
        `INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters, timeout_seconds, note, published_by)
         VALUES ($1, (SELECT COALESCE(max(version), 0) + 1 FROM rmm_script_versions WHERE script_id = $1), $2, $3, $4, $5, $6, $7)
         RETURNING id, version, sha256, parameters, timeout_seconds`,
        [s.id, v.body, v.sha256, JSON.stringify(v.parameters), v.timeoutSeconds, `Aus Bibliothek „${entry.name}" (${entry.id}@${entry.version})`, actor])).rows[0];
      if (!audit) audit = { entityName: s.name, action: "library-version-adopted", detail: `Automatisch: Bibliothek „${entry.id}"@${entry.version} → Version ${last.version}` };
    }
    if (s.library_version !== entry.version) await client.query(`UPDATE rmm_scripts SET library_version = $2 WHERE id = $1`, [s.id, entry.version]);
    await client.query("COMMIT");
    out = { scriptId: s.id, versionId: last.id, sha256: last.sha256, version: last.version, parameters: last.parameters || v.parameters, name: s.name };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    return { error: `Bibliotheksskript „${libraryId}" nicht bereitgestellt: ${err.message}` };
  } finally {
    client.release();
  }
  if (audit && logAudit) await logAudit(pool, { entityType: "rmm_scripts", ...audit, actor }).catch(() => {});
  return out;
}

module.exports = { ensureLibraryVersion };
