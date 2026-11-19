// Kundenlogos (Ausbau-Playbook 2026-09-24, Paket A): ein Logo je Kunde für PDFs und Druckansichten
// aller Apps (lib/stack-branding.js holt es über GET /api/internal/customers/:id/logo).
//
// Eigene Tabelle statt einer Spalte an `customers`: die Kundenzeile wird von jeder App im Takt
// gezogen (Sync), ein Bild darin würde jeden Abgleich aufblähen.
//   - Zusammengeführt: der Lesepfad folgt merged_into bis zum Endkunden; hat der keins, gilt das
//     Logo eines zusammengeführten Quellkunden (so geht beim Zusammenführen nichts verloren).
//   - Papierkorb: nicht ausgeliefert (404); endgültig gelöscht: das Logo wird mit entfernt.
"use strict";
const { checkLogo } = require("@emha/stack-core/stack-branding");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS customer_logos (
  customer_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  data BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
`;

function ensureSchema(db) {
  db.exec(SCHEMA);
}

function info(db, customerId) {
  ensureSchema(db);
  const row = db.prepare("SELECT type, width, height, updated_at FROM customer_logos WHERE customer_id = ?").get(customerId);
  return row ? { set: true, type: row.type, width: row.width, height: row.height, updatedAt: row.updated_at } : { set: false };
}

function get(db, customerId) {
  ensureSchema(db);
  const row = db.prepare("SELECT type, width, height, data, updated_at FROM customer_logos WHERE customer_id = ?").get(customerId);
  return row ? { type: row.type, width: row.width, height: row.height, data: Buffer.from(row.data), updatedAt: row.updated_at } : null;
}

function save(db, customerId, buf, actor) {
  const check = checkLogo(buf);
  if (check.error) return { error: check.error };
  ensureSchema(db);
  db.prepare(
    `INSERT INTO customer_logos (customer_id, type, width, height, data, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(customer_id) DO UPDATE SET type = excluded.type, width = excluded.width, height = excluded.height,
       data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(customerId, check.type, check.width, check.height, buf, Date.now(), actor || null);
  return { logo: info(db, customerId) };
}

function remove(db, customerId) {
  ensureSchema(db);
  db.prepare("DELETE FROM customer_logos WHERE customer_id = ?").run(customerId);
}

// Für die Apps: Endkunde nach Zusammenführungen; Papierkorb/gelöscht → null.
function resolveForApps(db, customerId) {
  let row = db.prepare("SELECT id, merged_into, deleted_at, purged_at FROM customers WHERE id = ?").get(customerId);
  for (let hops = 0; row && row.merged_into && hops < 20; hops++) {
    row = db.prepare("SELECT id, merged_into, deleted_at, purged_at FROM customers WHERE id = ?").get(row.merged_into);
  }
  if (!row || row.deleted_at || row.purged_at) return null;
  const own = get(db, row.id);
  if (own) return own;
  const sources = db.prepare("SELECT id FROM customers WHERE merged_into = ? ORDER BY updated_at DESC").all(row.id);
  for (const s of sources) {
    const l = get(db, s.id);
    if (l) return l;
  }
  return null;
}

module.exports = { ensureSchema, info, get, save, remove, resolveForApps };
