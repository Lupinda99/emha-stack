// Endgültiges Löschen der know-Einträge eines Kunden, den der Kundenstamm endgültig gelöscht hat
// (`purgedAt`, Audit E6, 2026-12-02). Vorher blieben kundenspezifische Einträge mit raw_input,
// Versionen, Freigabelinks und Anhängen (auch auf der Platte) dauerhaft liegen.
//
// „Gehört dem Kunden" heißt in know genau: visibility = 'kunde' UND customer_central_id = eine
// Kennung aus purgedIds() (lib/customersProxy.js, purgedIdsOf aus @emha/stack-core/customers-sync).
// Nur bei 'kunde' ist die Kennung überhaupt gesetzt (lib/visibility.js normalizeCustomerCentralId);
// ein Eintrag mit 'alle' oder 'intern' ist geteiltes Wissen und bleibt — auch mit einer stehen
// gebliebenen Kennung. Ebenso Einträge mit nur einem Freitext-Kundennamen (keine Kennung).
//
// Mit dem Eintrag gehen per ON DELETE CASCADE: attachments, entry_versions, share_links,
// entry_feedback, entry_links, customer_link_issues, entry_review_notices. Danach die Anhang-
// Dateien in UPLOAD_DIR (nur reine Dateinamen, nie ein Pfad). entry_events (ohne Fremdschlüssel)
// bekommt je Eintrag eine Zeile „customer_purged" ohne Titel und ohne Kundennamen; frühere Zeilen
// dieser Einträge werden geschwärzt (Titel leer, detail = {"redacted": true}).
// Erst die Datenbank (eine Transaktion), dann die Dateien — wie DELETE /api/entries/:id.
// Idempotent: ein zweiter Lauf findet nichts mehr.
"use strict";
const path = require("path");
const fsDefault = require("fs");

const PURGE_ACTOR = "Kundenstamm (endgültig gelöscht)";
const REDACTED_DETAIL = `'{"redacted": true}'::jsonb`;

// Nur ein reiner Dateiname aus der Tabelle wird gelöscht (multer vergibt UUID + Endung).
function safeFileName(name) {
  const s = String(name || "");
  if (!s || s !== path.basename(s) || s === "." || s === ".." || s.includes("/") || s.includes("\\")) return null;
  return s;
}

async function purgeCustomerEntries({ pool, purged, uploadDir, fs = fsDefault, log = console } = {}) {
  const ids = [...(purged || [])].map(String).filter(Boolean);
  const total = { customers: 0, entries: 0, attachments: 0, files: 0 };
  if (ids.length === 0) return total;
  const files = [];
  const perCustomer = new Map();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const entries = await client.query(
      `SELECT id, customer_central_id FROM entries
        WHERE visibility = 'kunde' AND customer_central_id = ANY($1::text[])
        FOR UPDATE`,
      [ids]
    );
    if (entries.rows.length === 0) {
      await client.query("ROLLBACK");
      return total;
    }
    const entryIds = entries.rows.map((r) => r.id);
    const atts = await client.query(`SELECT entry_id, filename FROM attachments WHERE entry_id = ANY($1::int[])`, [entryIds]);
    const attCount = new Map();
    for (const a of atts.rows) {
      files.push(a.filename);
      attCount.set(a.entry_id, (attCount.get(a.entry_id) || 0) + 1);
    }
    await client.query(`DELETE FROM entries WHERE id = ANY($1::int[]) AND visibility = 'kunde' AND customer_central_id = ANY($2::text[])`, [entryIds, ids]);
    // Frühere Protokollzeilen dieser Einträge tragen Titel und oft den Kundennamen im detail —
    // sie bleiben als Zeile (wer, wann, was), aber ohne Inhalt (Nutzerentscheidung 2026-12-03).
    await client.query(`UPDATE entry_events SET entry_title = '', detail = ${REDACTED_DETAIL} WHERE entry_id = ANY($1::int[]) AND action <> 'customer_purged'`, [entryIds]);
    for (const e of entries.rows) {
      await client.query(`INSERT INTO entry_events (entry_id, entry_title, action, detail, actor) VALUES ($1, $2, $3, $4, $5)`, [
        e.id,
        "",
        "customer_purged",
        JSON.stringify({ customerCentralId: String(e.customer_central_id), attachments: attCount.get(e.id) || 0 }),
        PURGE_ACTOR,
      ]);
      const key = String(e.customer_central_id);
      perCustomer.set(key, (perCustomer.get(key) || 0) + 1);
    }
    await client.query("COMMIT");
    total.entries = entryIds.length;
    total.attachments = atts.rows.length;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  for (const f of files) {
    const name = safeFileName(f);
    if (!name) {
      log.error(`know: Kunden-Purge: unzulässiger Anhang-Dateiname nicht gelöscht: ${f}`);
      continue;
    }
    try {
      fs.unlinkSync(path.join(uploadDir, name));
      total.files += 1;
    } catch (err) {
      if (err && err.code !== "ENOENT") log.error(`know: Kunden-Purge konnte Anhang nicht löschen: ${name}`, err.message);
    }
  }
  total.customers = perCustomer.size;
  for (const [id, n] of perCustomer) log.log(`know: ${n} Eintrag/Einträge des endgültig gelöschten Kunden ${id} entfernt`);
  log.log(`know: Kunden-Purge: ${total.entries} Einträge, ${total.attachments} Anhänge (${total.files} Dateien) gelöscht`);
  return total;
}

module.exports = { purgeCustomerEntries, safeFileName, PURGE_ACTOR };
