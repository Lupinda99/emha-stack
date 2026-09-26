// Passwort-Historie (Migration 036, Paket doku-passwort).
//
// Beim Ändern eines Passworts wandert das bisherige Chiffrat unverändert in `secret_history` —
// dieselben Bytes, dieselbe AAD-Bindung (fieldAad(table, field, customer)). Gelesen wird eine
// frühere Fassung ausschließlich über den Einzelabruf in secret-routes.js (Recht + Verlauf).
//
// Tabellen- und Spaltennamen kommen nur aus TARGETS, nie aus einer Anfrage.
"use strict";

const { decryptField, encryptField, fieldAad, isDecryptFailure } = require("../crypto-fields");

const KEEP = 10;

// Welche Geheimnisse eine Historie haben und wie ihre Zeile heißt. `key` ist die Spalte, die in
// secret_history.record_id landet (network_overview hat keine id, sein Schlüssel ist location_id).
const TARGETS = {
  access_credentials: { key: "id", fields: ["passwort"] },
  general_devices: { key: "id", fields: ["passwort"] },
  it_users: { key: "id", fields: ["passwort"] },
  licenses: { key: "id", fields: ["bemerkung_user_passwort"] },
  wlans: { key: "id", fields: ["passwort"] },
  network_overview: { key: "location_id", fields: ["domaenen_admin_passwort"] },
};

function assertTarget(table, field) {
  const t = TARGETS[table];
  if (!t || !t.fields.includes(field)) throw new Error(`secret-history: ${table}.${field} ist kein bekanntes Geheimnis`);
  return t;
}

// Legt die bisherige Fassung ab, wenn sich der Wert wirklich ändert. `oldEnc` ist das gespeicherte
// Chiffrat VOR dem Schreiben, `newPlain` der neue Klartext. Rückgabe: true, wenn eine Fassung
// abgelegt wurde. Ein leeres altes Passwort hat keine Fassung; ein unverändert zurückgeschicktes
// Passwort ebenso wenig. Ein nicht entschlüsselbarer Altwert wird trotzdem abgelegt — er ist das,
// was vorher da war, und ein später wieder eingespielter alter Schlüssel kann ihn noch lesen.
//
// `db` ist ein Pool oder ein Client in einer laufenden Transaktion (dann gehört die Fassung zur
// selben Transaktion wie das UPDATE des Datensatzes).
async function recordChange(db, { customerId, table, recordId, field, oldEnc, newPlain, actor }) {
  assertTarget(table, field);
  if (!oldEnc) return false;
  const oldPlain = decryptField(oldEnc, fieldAad(table, field, customerId));
  if (!isDecryptFailure(oldPlain) && oldPlain === String(newPlain ?? "")) return false;
  await db.query(
    `INSERT INTO secret_history (customer_id, table_name, record_id, field, value_enc, replaced_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [customerId, table, recordId, field, oldEnc, actor || ""]
  );
  await prune(db, table, recordId, field);
  // Neuer Wert gespeichert → „rotieren empfohlen" (Offboarding, Migration 045) ist erledigt.
  await db.query(
    `UPDATE secret_rotation_flags SET cleared_at = now(), cleared_by = $4
      WHERE table_name = $1 AND record_id = $2 AND field = $3 AND cleared_at IS NULL`,
    [table, recordId, field, actor ? `${actor} (neuer Wert)` : "neuer Wert"]
  );
  return true;
}

// Nur die neuesten KEEP Fassungen je Datensatz und Feld bleiben.
async function prune(db, table, recordId, field, keep = KEEP) {
  await db.query(
    `DELETE FROM secret_history
      WHERE table_name = $1 AND record_id = $2 AND field = $3
        AND id NOT IN (SELECT id FROM secret_history
                        WHERE table_name = $1 AND record_id = $2 AND field = $3
                        ORDER BY replaced_at DESC, id DESC LIMIT $4)`,
    [table, recordId, field, keep]
  );
}

// Nur die Metadaten — nie das Chiffrat, auch nicht verschlüsselt: die Liste geht an den Browser.
async function list(db, table, recordId, field) {
  assertTarget(table, field);
  const { rows } = await db.query(
    `SELECT id, replaced_at, replaced_by FROM secret_history
      WHERE table_name = $1 AND record_id = $2 AND field = $3
      ORDER BY replaced_at DESC, id DESC`,
    [table, recordId, field]
  );
  return rows;
}

async function get(db, id) {
  const { rows } = await db.query(`SELECT * FROM secret_history WHERE id = $1`, [id]);
  return rows[0] || null;
}

// Aufräumen (stündlich, nach trash.purgeTrash): Fassungen, deren Datensatz es weder in der
// Fachtabelle noch im Papierkorb gibt, verschwinden. Deckt jeden Weg ab, auf dem eine Zeile
// endgültig geht — Papierkorb-Ablauf, Gerätezusammenführung, künftige Löschpfade — ohne dass
// jeder davon an die Historie denken muss. WLANs und die Netzwerkübersicht liegen im Papierkorb
// auch als Kind eines Standorts (payload.children), der Standort-Eintrag hält sie mit fest.
// „Gibt es den Datensatz noch?" — live in der Fachtabelle ODER im Papierkorb (auch als Kind eines
// Standorts). Dieselbe Bedingung für purgeOrphans und für den Einzelabruf einer früheren Fassung
// (secret-routes.js): eine Fassung eines endgültig gelöschten Datensatzes ist sofort nicht mehr
// aufdeckbar, nicht erst nach dem nächsten Aufräumlauf (Sicherheits-Review doku-passwort).
// Liefert einen SQL-Ausdruck über den Alias h (h.table_name/h.record_id).
function parentAliveSql(table) {
  const t = TARGETS[table];
  const locationChild =
    table === "wlans"
      ? `OR EXISTS (SELECT 1 FROM record_trash rt WHERE rt.table_name = 'locations'
                      AND rt.payload->'children'->'wlans' @> jsonb_build_array(jsonb_build_object('id', h.record_id)))`
      : table === "network_overview"
        ? `OR EXISTS (SELECT 1 FROM record_trash rt WHERE rt.table_name = 'locations' AND rt.record_id = h.record_id)`
        : "";
  return `(EXISTS (SELECT 1 FROM ${table} x WHERE x.${t.key} = h.record_id)
           OR EXISTS (SELECT 1 FROM record_trash rt WHERE rt.table_name = h.table_name AND rt.record_id = h.record_id)
           ${locationChild})`;
}

async function parentExists(db, historyId) {
  const h = await get(db, historyId);
  if (!h || !TARGETS[h.table_name]) return false;
  const { rows } = await db.query(
    `SELECT ${parentAliveSql(h.table_name)} AS alive FROM secret_history h WHERE h.id = $1`,
    [historyId]
  );
  return !!(rows[0] && rows[0].alive);
}

async function purgeOrphans(db) {
  let removed = 0;
  for (const table of Object.keys(TARGETS)) {
    const { rowCount } = await db.query(
      `DELETE FROM secret_history h WHERE h.table_name = $1 AND NOT ${parentAliveSql(table)}`,
      [table]
    );
    removed += rowCount;
  }
  return removed;
}

// Kundenübernahme: vor dem generischen Umhängen der customer_id (server.js takeoverTables) jede
// Fassung auf den Zielkunden umschlüsseln — die AAD enthält die Kunden-ID. Wie beim Papierkorb
// bricht eine unlesbare alte Fassung die Übernahme NICHT ab; sie wird gezählt und bleibt, wie sie
// ist (sie war schon vorher nicht lesbar).
async function rekeyForTakeover(client, sourceId, targetId) {
  const { rows } = await client.query(
    `SELECT id, table_name, field, value_enc FROM secret_history WHERE customer_id = $1`,
    [sourceId]
  );
  let rekeyed = 0;
  let skipped = 0;
  for (const r of rows) {
    if (!TARGETS[r.table_name]) {
      skipped += 1;
      continue;
    }
    const plain = decryptField(r.value_enc, fieldAad(r.table_name, r.field, sourceId));
    if (isDecryptFailure(plain)) {
      skipped += 1;
      continue;
    }
    await client.query(`UPDATE secret_history SET value_enc = $1 WHERE id = $2`, [
      encryptField(plain, fieldAad(r.table_name, r.field, targetId)),
      r.id,
    ]);
    rekeyed += 1;
  }
  return { rekeyed, skipped };
}

module.exports = { KEEP, TARGETS, recordChange, prune, list, get, parentExists, purgeOrphans, rekeyForTakeover };
