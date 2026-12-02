// Endgültiges Löschen der go-Daten eines Kunden, den der Kundenstamm endgültig gelöscht hat
// (`purgedAt`, Audit E6, 2026-12-02). Vorher blieben Links, Pixel, Bilder, Dateien (samt Upload auf
// der Platte), Websites, Mailings mit Empfängerlisten und alle Treffer dauerhaft liegen.
//
// „Gehört dem Kunden" heißt in go genau: die Zeile trägt selbst `customer_central_id` = eine
// Kennung aus purgedIds() (lib/customers.js, purgedIdsOf aus @emha/stack-core/customers-sync).
//   - Träger (links, pixels, images, files, sites) dieses Kunden mit ALLEN ihren Treffern
//     (hits; conversions hängen per ON DELETE CASCADE daran) — wie das Löschen von Hand
//     (routes/carriers.js deleteCarrier).
//   - Mailings dieses Kunden; mailing_recipients gehen per CASCADE mit. Treffer, die einem dieser
//     Empfänger zugeordnet sind (recipient_id), werden vorher gelöscht — sie beschreiben genau
//     diese Empfänger (sonst blieben sie mit recipient_id NULL, aber Adresse/Gerät stehen).
//   - Kampagnen dieses Kunden — nur, wenn danach kein Träger und kein Mailing mehr an ihnen hängt.
//     Hängt dort noch etwas eines anderen (oder keines) Kunden, bleibt die Kampagne stehen und
//     wird im Protokoll gezählt (im Zweifel nicht löschen).
// Unangetastet bleiben: Zeilen ohne central_id (Freitext-Kunde, Altdaten mit nur customer_id),
// Besucher (visitors; geteilt über alle Träger, lib/retention.js räumt sie nach Frist), Einstellungen.
//
// Erst die Datenbank (eine Transaktion), dann die Upload-Dateien — wie deleteCarrier. Gelöscht wird
// nur, was unter UPLOAD_ROOT liegt. Idempotent: ein zweiter Lauf findet nichts mehr.
"use strict";
const path = require("path");
const fsDefault = require("fs");
const { CARRIER_TABLES } = require("./customer-trash");

function within(root, p) {
  if (!p) return false;
  const r = path.resolve(root);
  const abs = path.resolve(String(p));
  return abs.startsWith(r + path.sep);
}

function countBy(rows, out, key) {
  for (const r of rows) {
    const id = String(r.customer_central_id);
    if (!out.has(id)) out.set(id, {});
    const o = out.get(id);
    o[key] = (o[key] || 0) + 1;
  }
}

async function purgeCustomerData({ pool, purged, uploadRoot, fs = fsDefault, log = console } = {}) {
  const ids = [...(purged || [])].map(String).filter(Boolean);
  const total = { customers: 0, carriers: 0, hits: 0, mailings: 0, campaigns: 0, campaignsKept: 0, files: 0 };
  if (ids.length === 0) return total;
  const perCustomer = new Map();
  const paths = [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const [type, table] of Object.entries(CARRIER_TABLES)) {
      const withPath = table === "images" || table === "files";
      const del = await client.query(
        `DELETE FROM ${table} WHERE customer_central_id = ANY($1::text[]) RETURNING id, customer_central_id${withPath ? ", storage_path" : ""}`,
        [ids]
      );
      if (del.rows.length === 0) continue;
      countBy(del.rows, perCustomer, table);
      total.carriers += del.rows.length;
      const hits = await client.query("DELETE FROM hits WHERE carrier_type = $1 AND carrier_id = ANY($2::int[])", [type, del.rows.map((r) => r.id)]);
      total.hits += hits.rowCount || 0;
      if (withPath) for (const r of del.rows) if (r.storage_path) paths.push(r.storage_path);
    }
    const recipientHits = await client.query(
      `DELETE FROM hits WHERE recipient_id IN (
         SELECT r.id FROM mailing_recipients r JOIN mailings m ON m.id = r.mailing_id
          WHERE m.customer_central_id = ANY($1::text[]))`,
      [ids]
    );
    total.hits += recipientHits.rowCount || 0;
    const mailings = await client.query("DELETE FROM mailings WHERE customer_central_id = ANY($1::text[]) RETURNING id, customer_central_id", [ids]);
    countBy(mailings.rows, perCustomer, "mailings");
    total.mailings += mailings.rows.length;
    const campaigns = await client.query(
      `DELETE FROM campaigns c WHERE c.customer_central_id = ANY($1::text[])
         AND NOT EXISTS (SELECT 1 FROM links WHERE campaign_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM pixels WHERE campaign_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM images WHERE campaign_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM files WHERE campaign_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM sites WHERE campaign_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM mailings WHERE campaign_id = c.id)
       RETURNING id, customer_central_id`,
      [ids]
    );
    countBy(campaigns.rows, perCustomer, "campaigns");
    total.campaigns += campaigns.rows.length;
    const kept = await client.query("SELECT COUNT(*)::int AS n FROM campaigns WHERE customer_central_id = ANY($1::text[])", [ids]);
    total.campaignsKept = (kept.rows[0] && kept.rows[0].n) || 0;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  for (const p of paths) {
    if (!within(uploadRoot, p)) {
      log.error(`go: Kunden-Purge: Upload außerhalb von ${uploadRoot} nicht gelöscht: ${p}`);
      continue;
    }
    try {
      fs.unlinkSync(path.resolve(String(p)));
      total.files += 1;
    } catch (err) {
      if (err && err.code !== "ENOENT") log.error(`go: Kunden-Purge konnte Datei nicht löschen: ${p}`, err.message);
    }
  }

  total.customers = perCustomer.size;
  for (const [id, counts] of perCustomer) {
    const parts = Object.entries(counts).map(([k, n]) => `${k}=${n}`).join(", ");
    log.log(`go: Daten des endgültig gelöschten Kunden ${id} entfernt (${parts})`);
  }
  // Nur bei einem Lauf mit Befund — sonst stünde eine behaltene Kampagne jede Stunde im Log.
  if (total.customers) {
    log.log(
      `go: Kunden-Purge: ${total.carriers} Träger, ${total.hits} Treffer, ${total.mailings} Mailings, ${total.campaigns} Kampagnen, ${total.files} Dateien gelöscht` +
        (total.campaignsKept ? `; ${total.campaignsKept} Kampagne(n) behalten, weil noch Einträge daran hängen` : "")
    );
  }
  return total;
}

module.exports = { purgeCustomerData, within };
