// Analytics endpoints. Every aggregate goes through buildHitWhere so the bot filter and time
// window are applied uniformly. All time bucketing is done in Europe/Berlin.
const { pool } = require("../lib/db");
const { parseRange, buildHitWhere, csvEscape } = require("../lib/stats");
const { CARRIER_TABLE, CARRIER_LABEL } = require("../lib/hits");
const { parseIntOrNull } = require("../lib/util");
const { sharedCustomersProxy } = require("../lib/customers");
const { hitsTrashClause, TRASH_MESSAGE, CARRIER_TABLES } = require("../lib/customer-trash");

// Kennungen der Kunden im zentralen Papierkorb: ihre Treffer fehlen in allen Kennzahlen.
const trashedIds = () => sharedCustomersProxy().trashedIds();

const TZ = "Europe/Berlin";

async function breakdown(col, where, limit = 10) {
  const { clause, params } = where;
  const { rows } = await pool.query(
    `SELECT COALESCE(${col}::text, 'Unbekannt') AS label, COUNT(*)::int AS count FROM hits ${clause} GROUP BY 1 ORDER BY count DESC LIMIT ${limit}`,
    params
  );
  return rows;
}

async function overviewPayload(req, { carrierType, carrierId } = {}) {
  const range = parseRange(req.query);
  const bots = req.query.bots === "1";
  const base = { carrierType, carrierId, range, bots, trashed: await trashedIds() };
  const where = buildHitWhere(base);
  const wBots = buildHitWhere({ ...base, bots: true });

  const totals = (await pool.query(`SELECT COUNT(*)::int AS hits, COUNT(DISTINCT visitor_id)::int AS unique_visitors FROM hits ${where.clause}`, where.params)).rows[0];
  const botCount = (await pool.query(`SELECT COUNT(*)::int AS n FROM hits ${wBots.clause} ${wBots.clause ? "AND" : "WHERE"} is_bot = true`, wBots.params)).rows[0].n;
  // conversions has none of the columns buildHitWhere references (carrier_type/carrier_id/
  // occurred_at/is_bot), so the bare column names resolve unambiguously to hits in this join.
  const conv = (await pool.query(
    `SELECT COUNT(*)::int AS count, COALESCE(SUM(value),0)::float AS total_value FROM conversions co JOIN hits h ON h.id = co.hit_id ${where.clause}`,
    where.params
  )).rows[0];

  const series = (await pool.query(
    `SELECT date_trunc('${range.bucket}', occurred_at AT TIME ZONE '${TZ}') AS bucket, COUNT(*)::int AS count FROM hits ${where.clause} GROUP BY 1 ORDER BY 1`,
    where.params
  )).rows;
  const heatmap = (await pool.query(
    `SELECT EXTRACT(DOW FROM occurred_at AT TIME ZONE '${TZ}')::int AS dow, EXTRACT(HOUR FROM occurred_at AT TIME ZONE '${TZ}')::int AS hour, COUNT(*)::int AS count FROM hits ${where.clause} GROUP BY 1,2`,
    where.params
  )).rows;

  return {
    range: { label: range.label, bucket: range.bucket, from: range.from, to: range.to },
    totals: { hits: totals.hits, unique_visitors: totals.unique_visitors, bot_count: botCount, conversions: conv.count, conversion_value: conv.total_value },
    series,
    heatmap,
    by_country: await breakdown("country", where),
    by_city: await breakdown("city", where),
    by_referrer_host: await breakdown("referrer_host", where),
    by_browser: await breakdown("browser", where),
    by_os: await breakdown("os", where),
    by_device_type: await breakdown("device_type", where),
    by_email_client: await breakdown("email_client", where),
    by_ip_type: await breakdown("ip_type", where),
  };
}

function mount(app) {
  app.get("/api/stats/overview", async (req, res) => {
    try {
      const payload = await overviewPayload(req, {});
      // Top carriers (non-bot) across all types.
      const range = parseRange(req.query);
      const bots = req.query.bots === "1";
      const trashed = await trashedIds();
      const top = [];
      for (const type of ["link", "pixel", "image", "file", "site"]) {
        const table = CARRIER_TABLE[type];
        const w = buildHitWhere({ carrierType: type, range, bots, trashed }, 1);
        const { rows } = await pool.query(
          `SELECT c.id, ${type === "link" ? "c.short_code AS name" : "c.name"}, COUNT(h.id)::int AS count
           FROM hits h JOIN ${table} c ON c.id = h.carrier_id ${w.clause} ${w.clause ? "AND" : "WHERE"} h.carrier_type = $${w.next}
           GROUP BY c.id, name ORDER BY count DESC LIMIT 5`,
          [...w.params, type]
        ).catch(() => ({ rows: [] }));
        rows.forEach((r) => top.push({ type, label: CARRIER_LABEL[type], id: r.id, name: r.name, count: r.count }));
      }
      top.sort((a, b) => b.count - a.count);
      payload.top_carriers = top.slice(0, 10);
      res.json(payload);
    } catch (err) {
      // Nie err.message nach außen (SQL-Fragmente, Interna) — ins Log, dem Client eine feste Meldung.
      console.error("stats overview failed", err);
      res.status(500).json({ error: "Statistik konnte nicht berechnet werden." });
    }
  });

  app.get("/api/stats/carrier/:type/:id", async (req, res) => {
    try {
      const type = req.params.type;
      if (!CARRIER_TABLE[type]) return res.status(404).json({ error: "Unbekannter Typ" });
      const owner = await pool.query(`SELECT customer_central_id FROM ${CARRIER_TABLES[type]} WHERE id = $1`, [parseIntOrNull(req.params.id)]);
      const trashed = await trashedIds();
      if (owner.rows[0] && owner.rows[0].customer_central_id && trashed.has(String(owner.rows[0].customer_central_id))) {
        return res.status(404).json({ error: TRASH_MESSAGE });
      }
      const payload = await overviewPayload(req, { carrierType: type, carrierId: parseIntOrNull(req.params.id) });
      res.json(payload);
    } catch (err) {
      console.error("stats carrier failed", err);
      res.status(500).json({ error: "Statistik konnte nicht berechnet werden." });
    }
  });

  // Paginated raw hits.
  app.get("/api/hits", async (req, res) => {
    const page = Math.max(1, parseIntOrNull(req.query.page) || 1);
    const perPage = 50;
    const range = parseRange(req.query);
    const bots = req.query.bots === "1";
    const where = buildHitWhere({ carrierType: req.query.carrier_type || null, carrierId: parseIntOrNull(req.query.carrier_id), range, bots, trashed: await trashedIds() });
    const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM hits ${where.clause}`, where.params)).rows[0].n;
    const { rows } = await pool.query(
      `SELECT id, carrier_type, carrier_id, event, occurred_at, ip::text, ip_asn, ip_org, ip_type, country, region, city, timezone,
        referrer_host, user_agent, browser, browser_version, os, os_version, device_type, device_vendor, device_model, email_client,
        language, is_bot, bot_reason, proxied, visitor_id, recipient_id, page_url, page_title
       FROM hits ${where.clause} ORDER BY occurred_at DESC LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`,
      where.params
    );
    res.json({ items: rows, page, per_page: perPage, total });
  });

  app.get("/api/hits/:id", async (req, res) => {
    const t = hitsTrashClause(await trashedIds(), 2);
    const { rows } = await pool.query(`SELECT *, ip::text AS ip FROM hits WHERE id = $1 AND ${t.sql}`, [req.params.id, ...t.params]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ item: rows[0] });
  });

  app.get("/api/visitors/:id", async (req, res) => {
    const v = await pool.query("SELECT *, first_ip::text AS first_ip, last_ip::text AS last_ip FROM visitors WHERE id = $1", [req.params.id]);
    if (v.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const t = hitsTrashClause(await trashedIds(), 2);
    const hits = await pool.query(
      `SELECT id, carrier_type, carrier_id, event, occurred_at, country, city, os, browser, device_type, email_client, is_bot
       FROM hits WHERE visitor_id = $1 AND ${t.sql} ORDER BY occurred_at DESC LIMIT 500`,
      [req.params.id, ...t.params]
    );
    res.json({ visitor: v.rows[0], hits: hits.rows });
  });

  app.get("/api/live", async (req, res) => {
    const bots = req.query.bots === "1";
    const t = hitsTrashClause(await trashedIds(), 1);
    const { rows } = await pool.query(
      `SELECT id, carrier_type, carrier_id, event, occurred_at, country, city, os, browser, device_type, email_client, is_bot, bot_reason, ip_type
       FROM hits WHERE ${t.sql} ${bots ? "" : "AND is_bot = false"} ORDER BY occurred_at DESC LIMIT 100`,
      t.params
    );
    res.json({ items: rows });
  });

  app.get("/api/hits.csv", async (req, res) => {
    const range = parseRange(req.query);
    const bots = req.query.bots === "1";
    const where = buildHitWhere({ carrierType: req.query.carrier_type || null, carrierId: parseIntOrNull(req.query.carrier_id), range, bots, trashed: await trashedIds() });
    const { rows } = await pool.query(
      `SELECT id, carrier_type, carrier_id, event, occurred_at, ip::text AS ip, ip_asn, ip_org, ip_type, country, region, city,
        referrer_host, browser, browser_version, os, os_version, device_type, device_vendor, device_model, email_client, language, is_bot, bot_reason, proxied
       FROM hits ${where.clause} ORDER BY occurred_at DESC LIMIT 100000`,
      where.params
    );
    const cols = ["id", "carrier_type", "carrier_id", "event", "occurred_at", "ip", "ip_asn", "ip_org", "ip_type", "country", "region", "city", "referrer_host", "browser", "browser_version", "os", "os_version", "device_type", "device_vendor", "device_model", "email_client", "language", "is_bot", "bot_reason", "proxied"];
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="hits.csv"');
    res.write("﻿" + cols.join(",") + "\r\n");
    for (const r of rows) res.write(cols.map((c) => csvEscape(r[c])).join(",") + "\r\n");
    res.end();
  });
}

module.exports = { mount };
