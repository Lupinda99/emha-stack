// Campaigns group carriers of any type (links, pixels, images, files, sites) + mailings for
// combined reporting. Aggregates non-bot hits across all of them.
const { pool } = require("../lib/db");
const { sharedCustomersProxy } = require("../lib/customers");
const { trashClause, guardRow, hiddenIds, presentRow } = require("../lib/customer-trash");
const { CARRIER_TABLE, CARRIER_LABEL } = require("../lib/hits");
const { BASE_URL, currentUser, trimOrNull } = require("../lib/util");

const CARRIER_ORDER = ["link", "pixel", "image", "file", "site"];

async function carrierHitCount(campaignId) {
  // Sum non-bot hits across all carrier tables belonging to this campaign, in one pass per type.
  let total = 0;
  for (const type of CARRIER_ORDER) {
    const table = CARRIER_TABLE[type];
    const { rows } = await pool.query(
      `SELECT COUNT(h.id)::int AS n FROM ${table} c JOIN hits h ON h.carrier_type = $1 AND h.carrier_id = c.id AND h.is_bot = false WHERE c.campaign_id = $2`,
      [type, campaignId]
    );
    total += rows[0].n;
  }
  return total;
}

function withoutPasswordHash(row) {
  if (!Object.prototype.hasOwnProperty.call(row, "password_hash")) return row;
  const { password_hash, ...rest } = row;
  return { ...rest, password_set: Boolean(password_hash) };
}

function mount(app) {
  app.get("/api/campaigns", async (req, res) => {
    const centralId = req.query.customer_central_id ? String(req.query.customer_central_id) : null;
    // Kampagnen von Kunden im zentralen Papierkorb erscheinen nicht (lib/customer-trash.js), die
    // inaktiver Kunden nur mit ?inactive=1 oder gewähltem Kunden.
    const proxy = sharedCustomersProxy();
    const dir = await proxy.directory();
    const hidden = hiddenIds(await proxy.trashedIds(), dir, req.query.inactive === "1" || Boolean(centralId));
    const trash = trashClause(hidden, centralId ? 2 : 1);
    const camps = (
      await pool.query(
        centralId
          ? `SELECT * FROM campaigns WHERE customer_central_id = $1 AND ${trash.sql} ORDER BY created_at DESC`
          : `SELECT * FROM campaigns WHERE ${trash.sql} ORDER BY created_at DESC`,
        centralId ? [centralId, ...trash.params] : trash.params
      )
    ).rows;
    const items = [];
    for (const c of camps) items.push({ ...presentRow(c, dir), hit_count: await carrierHitCount(c.id) });
    res.json({ items });
  });

  app.post("/api/campaigns", async (req, res) => {
    const name = String((req.body || {}).name || "").trim();
    if (!name) return res.status(400).json({ error: "Name ist erforderlich" });
    const { rows } = await pool.query(
      "INSERT INTO campaigns (name, created_by, customer_central_id, customer_name) VALUES ($1,$2,$3,$4) RETURNING *",
      [name, currentUser(req), trimOrNull(req.body.customer_central_id), trimOrNull(req.body.customer_name)]
    );
    res.status(201).json({ item: rows[0] });
  });

  app.get("/api/campaigns/:id", async (req, res) => {
    const c = await pool.query("SELECT * FROM campaigns WHERE id = $1", [req.params.id]);
    if (c.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const trashed = await sharedCustomersProxy().trashedIds();
    if (!guardRow(c.rows[0], trashed, res)) return;
    const carriers = {};
    for (const type of CARRIER_ORDER) {
      const table = CARRIER_TABLE[type];
      const trash = trashClause(trashed, 3, "c.customer_central_id");
      const { rows } = await pool.query(
        `SELECT c.*, COUNT(h.id)::int AS hit_count FROM ${table} c
         LEFT JOIN hits h ON h.carrier_type = $1 AND h.carrier_id = c.id AND h.is_bot = false
         WHERE c.campaign_id = $2 AND c.archived_at IS NULL AND ${trash.sql} GROUP BY c.id ORDER BY c.created_at DESC`,
        [type, req.params.id, ...trash.params]
      );
      // Nie den Passwort-Hash passwortgeschützter Links ausliefern (Audit C12, wie decorate() in
      // routes/carriers.js): nur ob eins gesetzt ist.
      carriers[type] = { label: CARRIER_LABEL[type], items: rows.map(withoutPasswordHash) };
    }
    const mailings = (await pool.query("SELECT id, name FROM mailings WHERE campaign_id = $1 AND archived_at IS NULL ORDER BY created_at DESC", [req.params.id])).rows;
    res.json({ item: c.rows[0], carriers, mailings });
  });

  app.delete("/api/campaigns/:id", async (req, res) => {
    const { rowCount } = await pool.query("DELETE FROM campaigns WHERE id = $1", [req.params.id]);
    if (rowCount === 0) return res.status(404).json({ error: "Nicht gefunden" });
    res.status(204).end();
  });
}

module.exports = { mount, withoutPasswordHash };
