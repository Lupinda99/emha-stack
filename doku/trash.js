// Papierkorb (Migration 021, Spezifikation 2026-09-22-doku-runde3 §4.2 "Papierkorb").
//
// Die fünf flachen Datensatztypen (general_devices, it_users, access_credentials, licenses, vlans)
// haben KEINE deleted_at-Spalte — die vielen Abfragen in server.js müssten sie sonst alle filtern,
// und eine vergessene Stelle zeigte gelöschte Daten wieder an. Stattdessen zieht `DELETE
// /api/<segment>/:id` die Zeile samt Tag-Zuweisungen, relations-Kanten und Anhang-Metadaten in eine
// eigene Ablage (record_trash), löscht sie aus der Haupttabelle und stellt sie auf Zuruf wieder her
// — mit derselben id (die Zeile könnte von anderswo verlinkt sein, z. B. einer relations-Kante, die
// selbst nicht mitgelöscht ist, weil sie an einem zweiten, noch existierenden Datensatz hängt).
//
// Tabellenwissen (Namensfeld, relations-Typname, Tag-Kategorie) lebt bewusst HIER und nicht beim
// Aufrufer: der Payload (siehe payload-Form unten) trägt nur, was pro Zeile unterschiedlich ist
// (die Spaltenwerte, die Tag-ids, die Kanten, die Anhang-Zeilen) — alles, was aus dem Tabellennamen
// folgt, wird beim Wiederherstellen aus derselben festen Zuordnung neu abgeleitet, nie aus dem
// Payload selbst gelesen. Das hält den Payload klein und macht eine kaputte/alte Payload-Form
// harmlos nachvollziehbar (Tabellenname bleibt die einzige Quelle der Wahrheit für die Struktur).
"use strict";

const fs = require("fs");
const path = require("path");
const { alive } = require("./lib/alive-customer");

// Tabellenname → { nameField, relationType, taggable }. Ausschließlich diese fünf — nie aus der
// Anfrage übernommen (weder table_name aus record_trash noch ein Pfadparameter fließt ungeprüft in
// SQL-Text ein; jede Stelle unten geht über TABLE_META).
//
// relationType ist der a_type/b_type-Wert aus relations (Migration 015) für diese Tabelle:
// general_devices→general_device, access_credentials→credential (!), licenses→license,
// it_users→it_user, vlans→ kein Eintrag (VLANs sind nicht Teil des relations-Systems).
// taggable ist der entity_type-Wert aus tag_assignments (server.js TAGGABLE_TYPES) — vlans sind
// auch dort nicht dabei.
const TABLE_META = {
  general_devices: { nameField: "name", relationType: "general_device", taggable: "general_device" },
  it_users: { nameField: "benutzer", relationType: "it_user", taggable: "it_user" },
  access_credentials: { nameField: "anwendung", relationType: "credential", taggable: "access_credential" },
  licenses: { nameField: "produkt", relationType: "license", taggable: "license" },
  vlans: { nameField: "vlan_id", relationType: null, taggable: null },
};
const ALLOWED_TABLES = Object.keys(TABLE_META);
const RELATION_TYPE_BY_TABLE = Object.fromEntries(
  Object.entries(TABLE_META).map(([table, meta]) => [table, meta.relationType])
);

function assertAllowedTable(table) {
  if (!Object.prototype.hasOwnProperty.call(TABLE_META, table)) {
    throw new Error(`Tabelle nicht im Papierkorb-Allowlist: ${table}`);
  }
  return TABLE_META[table];
}

// Typisierte Fehler, damit die Route sie an der einzigen Stelle (registerTrashRoutes) auf 404/409
// abbildet, statt dass jeder Aufrufer den Fehlertext selbst interpretieren müsste.
class TrashNotFoundError extends Error {}
class TrashConflictError extends Error {}

// Löscht Zeile `id` aus `table` und legt sie vorher vollständig (samt Tags/Kanten/Anhang-Zeilen) in
// record_trash ab — alles in der Transaktion des übergebenen `client` (der Aufrufer entscheidet über
// BEGIN/COMMIT, siehe server.js' DELETE-Route). `taggable`/`entityType` kommen vom Aufrufer, weil
// sie dort ohnehin schon aus der RECORD_TYPE_REGISTRY bekannt sind (taggable für tag_assignments,
// entityType für attachments) — table-eigenes Wissen (nameField, relationType) zieht dieses Modul
// selbst aus TABLE_META.
//
// Gibt `null` zurück, wenn die Zeile gar nicht (mehr) existiert (derselbe "204, nichts zu tun"-Fall
// wie im bisherigen DELETE-Handler), sonst den geschriebenen Payload.
async function moveToTrash(client, { table, id, customerId, taggable, entityType, actor }) {
  const meta = assertAllowedTable(table);

  const { rows } = await client.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  if (rows.length === 0) return null;
  const row = rows[0];

  let tags = [];
  if (taggable) {
    const tagRes = await client.query(
      `SELECT tag_id FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2`,
      [taggable, id]
    );
    tags = tagRes.rows.map((r) => r.tag_id);
  }

  let relations = [];
  if (meta.relationType) {
    const relRes = await client.query(
      `SELECT a_type, a_id, b_type, b_id, label, created_by, created_at FROM relations
        WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)`,
      [meta.relationType, id]
    );
    relations = relRes.rows;
  }

  let attachments = [];
  if (entityType) {
    const attRes = await client.query(
      `SELECT entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_at, created_by
         FROM attachments WHERE entity_type = $1 AND entity_id = $2`,
      [entityType, id]
    );
    attachments = attRes.rows;
  }

  const payload = { row, tags, relations, attachments, nameField: meta.nameField };

  // ON CONFLICT als reine Vorsicht (UNIQUE (table_name, record_id)): im normalen Ablauf existiert
  // für eine gerade erst gelöschte Zeile noch kein Eintrag, aber eine wiederholte Zustellung
  // desselben Requests (z. B. ein erneuter Versuch nach einem Netzwerkfehler auf dem Rückweg) soll
  // nicht mit einem 500 aus einer verletzten UNIQUE-Beschränkung scheitern.
  await client.query(
    `INSERT INTO record_trash (customer_id, table_name, record_id, payload, deleted_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (table_name, record_id) DO UPDATE
       SET payload = EXCLUDED.payload, deleted_at = now(), deleted_by = EXCLUDED.deleted_by,
           customer_id = EXCLUDED.customer_id`,
    [customerId, table, id, JSON.stringify(payload), actor || ""]
  );

  if (taggable) {
    await client.query(`DELETE FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2`, [taggable, id]);
  }
  if (meta.relationType) {
    await client.query(
      `DELETE FROM relations WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)`,
      [meta.relationType, id]
    );
  }
  if (entityType) {
    await client.query(`DELETE FROM attachments WHERE entity_type = $1 AND entity_id = $2`, [entityType, id]);
  }
  await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);

  return payload;
}

// Stellt einen Papierkorb-Eintrag wieder her — INSERT mit derselben id (SERIAL erlaubt das ohne
// OVERRIDING SYSTEM VALUE, das wäre nur für GENERATED ALWAYS AS IDENTITY nötig), setval() auf die
// Sequenz, Tags/Kanten/Anhang-Zeilen zurück, Trash-Zeile weg. Läuft in der Transaktion des
// übergebenen `client` — die Route (registerTrashRoutes) öffnet/schließt sie.
//
// Wirft TrashNotFoundError (→ 404) wenn der Eintrag fehlt oder sein Kunde inzwischen (soft-)gelöscht
// ist, TrashConflictError (→ 409) wenn die id inzwischen neu vergeben wurde.
async function restoreFromTrash(client, trashId) {
  const { rows } = await client.query(`SELECT * FROM record_trash WHERE id = $1 FOR UPDATE`, [trashId]);
  if (rows.length === 0) throw new TrashNotFoundError("Papierkorb-Eintrag nicht gefunden");
  const trashRow = rows[0];
  const meta = assertAllowedTable(trashRow.table_name);

  const custRes = await client.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
    trashRow.customer_id,
  ]);
  if (custRes.rows.length === 0) throw new TrashNotFoundError("Papierkorb-Eintrag nicht gefunden");

  const table = trashRow.table_name;
  const recordId = trashRow.record_id;
  const payload = trashRow.payload;
  const row = payload.row;
  const tags = payload.tags || [];
  const relations = payload.relations || [];
  const attachments = payload.attachments || [];
  const nameField = payload.nameField || meta.nameField;

  const collision = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [recordId]);
  if (collision.rows.length > 0) {
    throw new TrashConflictError("Die Kennung ist inzwischen neu vergeben");
  }

  const columns = Object.keys(row);
  const placeholders = columns.map((_, i) => `$${i + 1}`);
  await client.query(
    `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${placeholders.join(", ")})`,
    columns.map((c) => row[c])
  );
  // GREATEST(..., 1): eine leere Tabelle (letzte Zeile gerade erst gelöscht und wiederhergestellt)
  // liefert max(id) selbst nicht NULL mehr (die Zeile ist ja jetzt wieder da) — die Absicherung
  // bleibt trotzdem, falls setval hier künftig einmal vor dem INSERT liefe.
  await client.query(
    `SELECT setval(pg_get_serial_sequence($1, 'id'), GREATEST((SELECT max(id) FROM ${table}), 1))`,
    [table]
  );

  for (const tagId of tags) {
    await client.query(
      `INSERT INTO tag_assignments (tag_id, entity_type, entity_id) VALUES ($1, $2, $3)
       ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
      [tagId, meta.taggable, recordId]
    );
  }

  for (const rel of relations) {
    await client.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [trashRow.customer_id, rel.a_type, rel.a_id, rel.b_type, rel.b_id, rel.label || "", rel.created_by || "", rel.created_at]
    );
  }

  for (const att of attachments) {
    await client.query(
      `INSERT INTO attachments (entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [att.entity_type, att.entity_id, att.filename, att.original_name, att.mime_type, att.size_bytes, att.created_at, att.created_by]
    );
  }

  await client.query(`DELETE FROM record_trash WHERE id = $1`, [trashId]);

  return {
    table_name: table,
    record_id: recordId,
    customerId: trashRow.customer_id,
    name: row[nameField] || "",
  };
}

// Papierkorb-Liste eines Kunden, neueste zuerst — nur wenn der Kunde existiert und nicht
// (soft-)gelöscht ist (derselbe Textbaustein wie überall sonst, lib/alive-customer.js).
async function listTrash(pool, customerId) {
  const { rows } = await pool.query(
    `SELECT * FROM record_trash WHERE customer_id = $1 AND ${alive("customer_id")} ORDER BY deleted_at DESC`,
    [customerId]
  );
  return rows;
}

// Räumt Papierkorb-Einträge älter als `days` weg und entfernt dabei die im Payload mitgeführten
// Anhang-Dateien aus `uploadsDir` (ENOENT wird ignoriert — die Zeile ist trotzdem weg, eine bereits
// fehlende Datei ist kein Fehler dieses Laufs). Gibt die Zahl der entfernten Papierkorb-Zeilen
// zurück.
async function purgeTrash(pool, days = 30, uploadsDir) {
  const { rows } = await pool.query(
    `SELECT id, payload FROM record_trash WHERE deleted_at < now() - ($1 || ' days')::interval`,
    [String(days)]
  );
  let purged = 0;
  for (const r of rows) {
    const attachments = (r.payload && r.payload.attachments) || [];
    for (const att of attachments) {
      if (!att.filename) continue;
      try {
        fs.unlinkSync(path.join(uploadsDir, att.filename));
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    }
    await pool.query(`DELETE FROM record_trash WHERE id = $1`, [r.id]);
    purged++;
  }
  return purged;
}

// Routen. `deps.registry` ist eine vom Aufrufer (server.js) aus RECORD_TYPE_REGISTRY abgeleitete
// Liste von { table, entityType, entityLabel, nameField, taggable, relationType } — dieses Modul
// selbst kennt nur, was zum Wiederherstellen/Aufräumen nötig ist (TABLE_META oben); entityLabel für
// die Anzeige lebt bewusst dort, wo auch die anderen Anzeige-Texte der Datensatztypen stehen.
function registerTrashRoutes(app, { pool, logAudit, currentUser, registry }) {
  const byTable = new Map((registry || []).map((r) => [r.table, r]));

  app.get("/api/customers/:id/trash", async (req, res) => {
    const rows = await listTrash(pool, req.params.id);
    res.json(
      rows.map((t) => {
        const meta = byTable.get(t.table_name);
        const payload = t.payload || {};
        const row = payload.row || {};
        const nameField = payload.nameField || (meta ? meta.nameField : null);
        return {
          id: t.id,
          table_name: t.table_name,
          entity_label: meta ? meta.entityLabel : t.table_name,
          record_id: t.record_id,
          name: nameField ? row[nameField] || "" : "",
          deleted_at: t.deleted_at,
          deleted_by: t.deleted_by,
        };
      })
    );
  });

  app.post("/api/trash/:id/restore", async (req, res) => {
    const client = await pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      result = await restoreFromTrash(client, req.params.id);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof TrashNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof TrashConflictError) return res.status(409).json({ error: err.message });
      throw err;
    } finally {
      client.release();
    }
    const meta = byTable.get(result.table_name);
    // Auditdetail trägt NUR den Namenswert (nie das Chiffrat, nie die ganze Zeile) — dieselbe
    // Zurückhaltung wie bei "updated" im bisherigen registerRecordType.
    await logAudit(pool, {
      customerId: result.customerId,
      entityType: meta ? meta.entityType : result.table_name,
      entityName: result.name || (meta ? meta.entityLabel : ""),
      action: "restored",
      actor: currentUser(req),
    });
    res.status(200).json({ table_name: result.table_name, record_id: result.record_id });
  });
}

module.exports = {
  ALLOWED_TABLES,
  RELATION_TYPE_BY_TABLE,
  TrashNotFoundError,
  TrashConflictError,
  moveToTrash,
  restoreFromTrash,
  listTrash,
  purgeTrash,
  registerTrashRoutes,
};
