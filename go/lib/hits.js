const crypto = require("crypto");
const { enrich } = require("./enrich");
const { touchVisitor } = require("./visitors");

const CARRIER_TYPES = ["link", "pixel", "image", "file", "site"];
const CARRIER_TABLE = { link: "links", pixel: "pixels", image: "images", file: "files", site: "sites" };
const CARRIER_LABEL = { link: "Link", pixel: "Pixel", image: "Bild", file: "Datei", site: "Website" };

const RECIPIENT_TOKEN_RE = /^[A-Za-z0-9]{8,32}$/;
async function resolveRecipient(pool, req) {
  const r = req.query && typeof req.query.r === "string" ? req.query.r : null;
  if (!r || !RECIPIENT_TOKEN_RE.test(r)) return null;
  const { rows } = await pool.query("SELECT id FROM mailing_recipients WHERE token = $1", [r]);
  return rows.length ? rows[0].id : null;
}

// The single write path for every tracked event. `extra` may carry utm_*, page_url, page_title,
// client (already sanitized), source_hit_id, referrer override. Returns {id, token}.
async function recordHit(pool, { req, res, carrierType, carrierId, event, extra = {}, visitorId = null, setCookie = true }) {
  if (!CARRIER_TYPES.includes(carrierType)) throw new Error(`unknown carrier type ${carrierType}`);
  const e = enrich(req, { carrierType });
  const token = crypto.randomUUID();
  const recipientId = await resolveRecipient(pool, req);
  let vid = visitorId;
  if (!vid && setCookie) vid = await touchVisitor(pool, { req, res, ip: e.ip });
  const cols = {
    carrier_type: carrierType, carrier_id: carrierId, event, token,
    ip: e.ip, ip_asn: e.ip_asn, ip_org: e.ip_org, ip_type: e.ip_type,
    country: e.country, region: e.region, city: e.city, lat: e.lat, lng: e.lng, timezone: e.timezone,
    referrer: extra.referrer !== undefined ? extra.referrer : e.referrer,
    referrer_host: extra.referrer_host !== undefined ? extra.referrer_host : e.referrer_host,
    user_agent: e.user_agent, browser: e.browser, browser_version: e.browser_version, os: e.os, os_version: e.os_version,
    device_type: e.device_type, device_vendor: e.device_vendor, device_model: e.device_model,
    email_client: e.email_client, language: e.language, is_bot: e.is_bot, bot_reason: e.bot_reason, proxied: e.proxied,
    visitor_id: vid, recipient_id: recipientId,
    utm_source: extra.utm_source ?? null, utm_medium: extra.utm_medium ?? null, utm_campaign: extra.utm_campaign ?? null,
    utm_term: extra.utm_term ?? null, utm_content: extra.utm_content ?? null,
    page_url: extra.page_url ?? null, page_title: extra.page_title ?? null,
    client: extra.client ? JSON.stringify(extra.client) : null,
    source_hit_id: extra.source_hit_id ?? null,
  };
  const keys = Object.keys(cols);
  const { rows } = await pool.query(
    `INSERT INTO hits (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id, token`,
    keys.map((k) => cols[k])
  );
  return rows[0];
}

module.exports = { recordHit, CARRIER_TYPES, CARRIER_TABLE, CARRIER_LABEL, resolveRecipient };
