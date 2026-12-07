// Skript-Vorlagenbibliothek — Lesen und Übernehmen (Paket M, Masterplan Kap. 86-88). Die
// Bibliothek selbst kommt aus script-library.js (Dateien im Repo, read-only); "Übernehmen" legt
// über dieselbe Prüfung wie jedes andere Skript (scripts.js) ein eigenes rmm_scripts-Objekt an
// oder veröffentlicht eine neue Version eines bereits übernommenen.
//
//   rmm.view          Bibliothek durchsuchen (Metadaten) — nicht den Code
//   rmm.script.run    Code einer Vorlage lesen (wie bei einem eigenen Skript)
//   rmm.scripts.edit  Übernehmen (neu anlegen oder als neue Version eines eigenen Skripts)
"use strict";
const library = require("./script-library");
const scripts = require("./scripts");
const { scopeOf, allows, unrestricted } = require("../lib/rmm-scope");

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  // Welche eigenen Skripte stammen aus dieser Bibliothek, mit Name/Kunde/übernommener Fassung —
  // für den Hinweis "Neue Bibliotheksversion verfügbar" auf der Übersicht und der Detailseite.
  // sc: Kundenkreis — „übernommen von" nennt nur globale Skripte und Skripte sichtbarer Kunden.
  async function adoptedFor(libraryIds, sc) {
    if (!libraryIds.length) return new Map();
    const { rows } = await pool.query(
      `SELECT s.id, s.name, s.library_id, s.library_version, s.customer_id, c.name AS customer_name, s.archived_at
         FROM rmm_scripts s LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.library_id = ANY($1::text[]) AND ${sc.sqlOrGlobal("s.customer_id")}`,
      [libraryIds]
    );
    const byLib = new Map();
    for (const r of rows) {
      if (!byLib.has(r.library_id)) byLib.set(r.library_id, []);
      byLib.get(r.library_id).push({
        scriptId: r.id, name: r.name, customerId: r.customer_id, customerName: r.customer_name,
        libraryVersion: r.library_version, archived: !!r.archived_at,
      });
    }
    return byLib;
  }

  app.get("/api/rmm/script-library", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    let items;
    try {
      items = library.list();
    } catch (err) {
      return res.status(500).json({ error: `Skriptbibliothek nicht lesbar: ${err.message}` });
    }
    const adopted = await adoptedFor(items.map((e) => e.id), scopeOf(req));
    res.json({
      items: items.map((e) => ({
        ...e,
        adopted: (adopted.get(e.id) || []).map((a) => ({ ...a, outdated: library.isOutdated(a.libraryVersion, e.version) })),
      })),
      languages: scripts.LANGUAGES,
      paramTypes: scripts.PARAM_TYPES,
    });
  });

  app.get("/api/rmm/script-library/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    let entry;
    try {
      entry = library.get(String(req.params.id || ""));
    } catch (err) {
      return res.status(500).json({ error: `Skriptbibliothek nicht lesbar: ${err.message}` });
    }
    if (!entry) return res.status(404).json({ error: "Bibliothekseintrag nicht gefunden." });
    const mayRead = hasPermission(req, "rmm.script.run") || hasPermission(req, "rmm.scripts.edit");
    const adopted = (await adoptedFor([entry.id], scopeOf(req))).get(entry.id) || [];
    const { body, ...meta } = entry;
    res.json({
      ...meta,
      body: mayRead ? body : undefined,
      bodyVisible: mayRead,
      adopted: adopted.map((a) => ({ ...a, outdated: library.isOutdated(a.libraryVersion, entry.version) })),
      languages: scripts.LANGUAGES,
      paramTypes: scripts.PARAM_TYPES,
    });
  });

  // Übernehmen: neues Skript ODER (mit targetScriptId) neue Version eines bereits übernommenen
  // eigenen Skripts. Beides läuft durch dieselbe Prüfung wie ein von Hand eingegebenes Skript
  // (scripts.validateVersionInput) — die Bibliothek selbst wurde das zwar schon beim Laden, aber
  // ein zweiter, unabhängiger Check an der Stelle, die tatsächlich in die Datenbank schreibt, ist
  // billig und schützt davor, dass ein Library-Ladefehler (z. B. nach einem Deploy) unbemerkt
  // durchrutscht.
  app.post("/api/rmm/script-library/:id/adopt", async (req, res) => {
    if (!requirePermission(req, res, "rmm.scripts.edit")) return;
    let entry;
    try {
      entry = library.get(String(req.params.id || ""));
    } catch (err) {
      return res.status(500).json({ error: `Skriptbibliothek nicht lesbar: ${err.message}` });
    }
    if (!entry) return res.status(404).json({ error: "Bibliothekseintrag nicht gefunden." });

    const v = scripts.validateVersionInput({
      language: entry.language, body: entry.body, parameters: entry.parameters, timeoutSeconds: entry.timeoutSeconds,
    });
    if (v.error) return res.status(500).json({ error: `Bibliothekseintrag ungültig: ${v.error}` });

    const b = req.body || {};
    const targetId = intId(b.targetScriptId);

    if (targetId) {
      const target = (await pool.query(`SELECT * FROM rmm_scripts WHERE id = $1 AND ${scopeOf(req).sqlOrGlobal("customer_id")}`, [targetId])).rows[0];
      if (!target) return res.status(404).json({ error: "Skript nicht gefunden." });
      if (!target.customer_id && !unrestricted(scopeOf(req), "global-aendern")) return res.status(403).json({ error: "Ein Skript für alle Kunden ändert nur ein Konto ohne Kundenbeschränkung." });
      if (target.library_id !== entry.id) {
        return res.status(409).json({ error: "Dieses Skript stammt nicht aus diesem Bibliothekseintrag." });
      }
      const last = (await pool.query(
        `SELECT sha256, parameters, timeout_seconds FROM rmm_script_versions WHERE script_id = $1 ORDER BY version DESC LIMIT 1`,
        [targetId]
      )).rows[0];
      if (last && last.sha256 === v.sha256 && JSON.stringify(last.parameters) === JSON.stringify(v.parameters) && last.timeout_seconds === v.timeoutSeconds) {
        return res.status(409).json({ error: "Nichts geändert — die übernommene Fassung entspricht bereits der Bibliothek." });
      }
      const client = await pool.connect();
      let ver;
      try {
        await client.query("BEGIN");
        await client.query(`SELECT id FROM rmm_scripts WHERE id = $1 FOR UPDATE`, [targetId]);
        ver = (await client.query(
          `INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters, timeout_seconds, note, published_by)
           VALUES ($1, (SELECT COALESCE(max(version), 0) + 1 FROM rmm_script_versions WHERE script_id = $1), $2, $3, $4, $5, $6, $7)
           RETURNING id, version, sha256`,
          [targetId, v.body, v.sha256, JSON.stringify(v.parameters), v.timeoutSeconds,
           `Aus Bibliothek „${entry.name}" (${entry.id}@${entry.version})`, currentUser(req)]
        )).rows[0];
        await client.query(`UPDATE rmm_scripts SET library_version = $2 WHERE id = $1`, [targetId, entry.version]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await logAudit(pool, {
        customerId: target.customer_id || undefined, entityType: "rmm_scripts", entityName: target.name,
        action: "library-version-adopted",
        detail: `Bibliothek „${entry.id}"@${entry.version} → Version ${ver.version}`, actor: currentUser(req),
      });
      return res.json({ id: targetId, version: ver, libraryId: entry.id, libraryVersion: entry.version });
    }

    // Neues Skript.
    const name = String(b.name || entry.name || "").trim().slice(0, 120);
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const customerId = intId(b.customerId);
    if (!allows(scopeOf(req), customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    if (customerId) {
      const c = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
      if (!c.rowCount) return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    const client = await pool.connect();
    let s, ver;
    try {
      await client.query("BEGIN");
      s = (await client.query(
        `INSERT INTO rmm_scripts (customer_id, name, description, language, category, created_by, library_id, library_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [customerId, name, String(b.description || entry.description || "").slice(0, 2000), entry.language,
         String(b.category || entry.category || "").trim().slice(0, 60), currentUser(req), entry.id, entry.version]
      )).rows[0];
      ver = (await client.query(
        `INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters, timeout_seconds, note, published_by)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7) RETURNING id, version, sha256`,
        [s.id, v.body, v.sha256, JSON.stringify(v.parameters), v.timeoutSeconds,
         `Aus Bibliothek „${entry.name}" (${entry.id}@${entry.version})`, currentUser(req)]
      )).rows[0];
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await logAudit(pool, {
      customerId: customerId || undefined, entityType: "rmm_scripts", entityName: name, action: "adopted-from-library",
      detail: `Aus Bibliothek „${entry.id}"@${entry.version} (${scripts.LANGUAGES[entry.language]})`, actor: currentUser(req),
    });
    res.json({ id: s.id, version: ver, libraryId: entry.id, libraryVersion: entry.version });
  });
}

module.exports = { register };
