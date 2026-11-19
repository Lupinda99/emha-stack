const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const { migratePostgres } = require("@emha/stack-core/migrate");
const crypto = require("crypto");
const { parseUa, detectEmailClient, detectBot } = require("./ua");

const pool = new Pool({
  host: process.env.PGHOST || "postgresql",
  user: process.env.PGUSER || "go",
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE || "go",
});

async function tableExists(client, name) {
  const { rows } = await client.query("SELECT to_regclass($1) AS t", [`public.${name}`]);
  return !!rows[0].t;
}
async function columnExists(client, table, column) {
  const { rows } = await client.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2",
    [table, column]
  );
  return rows.length > 0;
}

// One-off v1->v2 data migration: clicks + pixel_opens -> hits, conversions.click_id -> hit_id,
// links.gps_enabled -> capture_mode. Runs inside one transaction, verifies row counts before
// dropping anything, and is a no-op once the v1 tables are gone.
async function migrateV2() {
  const client = await pool.connect();
  try {
    if (!(await tableExists(client, "clicks"))) return { migrated: false };
    await client.query("BEGIN");
    const clicks = (await client.query("SELECT * FROM clicks ORDER BY id")).rows;
    const opens = (await tableExists(client, "pixel_opens")) ? (await client.query("SELECT * FROM pixel_opens ORDER BY id")).rows : [];
    const idMap = new Map();
    const insertHit = async (h) => {
      const p = parseUa(h.user_agent);
      const ec = detectEmailClient(h.user_agent);
      const bot = detectBot({ ua: h.user_agent, method: "GET", parsed: p });
      const { rows } = await client.query(
        `INSERT INTO hits (carrier_type, carrier_id, event, occurred_at, token, country, region, city, referrer, user_agent,
           browser, browser_version, os, os_version, device_type, device_vendor, device_model, email_client, is_bot, bot_reason, proxied,
           utm_source, utm_medium, utm_campaign, utm_term, utm_content, gps_lat, gps_lng, gps_accuracy_m, gps_captured_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30) RETURNING id`,
        [h.carrier_type, h.carrier_id, h.event, h.occurred_at, h.token || null, h.country, h.region, h.city, h.referrer || null, h.user_agent,
          p.browser, p.browser_version, p.os, p.os_version, p.device_type, p.device_vendor, p.device_model, ec.email_client, bot.is_bot, bot.bot_reason, ec.proxied,
          h.utm_source || null, h.utm_medium || null, h.utm_campaign || null, h.utm_term || null, h.utm_content || null,
          h.gps_lat ?? null, h.gps_lng ?? null, h.gps_accuracy_m ?? null, h.gps_captured_at ?? null]
      );
      return rows[0].id;
    };
    for (const c of clicks) idMap.set(c.id, await insertHit({ ...c, carrier_type: "link", carrier_id: c.link_id, event: "click", occurred_at: c.clicked_at }));
    for (const o of opens) await insertHit({ ...o, carrier_type: "pixel", carrier_id: o.pixel_id, event: "open", occurred_at: o.opened_at, token: null });

    if (await columnExists(client, "conversions", "click_id")) {
      const convs = (await client.query("SELECT id, click_id FROM conversions")).rows;
      for (const cv of convs) {
        const hitId = idMap.get(cv.click_id);
        if (!hitId) throw new Error(`conversion ${cv.id} references unknown click ${cv.click_id}`);
        await client.query("UPDATE conversions SET hit_id = $1 WHERE id = $2", [hitId, cv.id]);
      }
      await client.query("ALTER TABLE conversions DROP COLUMN click_id");
    }
    const hitCount = (await client.query("SELECT COUNT(*)::int AS n FROM hits")).rows[0].n;
    if (hitCount < clicks.length + opens.length) throw new Error(`hit count ${hitCount} < expected ${clicks.length + opens.length}`);

    if (await columnExists(client, "links", "gps_enabled")) {
      await client.query("UPDATE links SET capture_mode = 'gps' WHERE gps_enabled = true");
      await client.query("ALTER TABLE links DROP COLUMN gps_enabled");
    }
    await client.query("DROP TABLE clicks");
    await client.query("DROP TABLE IF EXISTS pixel_opens");
    await client.query("COMMIT");
    console.log(`migrateV2: ${clicks.length} clicks + ${opens.length} opens -> hits`);
    return { migrated: true, clicks: clicks.length, opens: opens.length };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8");
  await pool.query(schema);
  const result = await migrateV2();
  // schema.sql und migrateV2 sind eingefroren (Architektur-Review M3): neue Schemaänderungen als
  // Datei in go/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  await migratePostgres(pool, { dir: path.join(__dirname, "..", "migrations") });
  return result;
}

async function getSetting(key, fallback = "") {
  const { rows } = await pool.query("SELECT value FROM settings WHERE key = $1", [key]);
  return rows.length ? rows[0].value : fallback;
}
async function setSetting(key, value) {
  await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [key, String(value)]);
}

module.exports = { pool, initDb, migrateV2, getSetting, setSetting, newToken: () => crypto.randomBytes(16).toString("hex") };
