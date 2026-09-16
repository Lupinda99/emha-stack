// Everything derivable from the bare HTTP request, for every carrier. One function so links,
// pixels, images, files and site beacons can never drift apart in what they record.
const geoip = require("geoip-lite");
const { lookupAsn } = require("./asn");
const { parseUa, detectEmailClient, detectBot } = require("./ua");

function normalizeIp(ip) {
  if (!ip) return null;
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1] : ip;
}
function referrerHost(ref) {
  if (!ref) return null;
  try {
    return new URL(ref).hostname || null;
  } catch {
    return null;
  }
}

function enrich(req, { carrierType } = {}) {
  const ip = normalizeIp(req.ip || "");
  const ua = req.header("user-agent") || "";
  const acceptLanguage = req.header("accept-language") || "";
  const referrer = req.header("referer") || null;
  const geo = (ip && geoip.lookup(ip)) || {};
  const asn = ip ? lookupAsn(ip) : null;
  const parsed = parseUa(ua);
  const mail = detectEmailClient(ua);
  const bot = detectBot({ ua, method: req.method, asn: asn ? asn.asn : null, acceptLanguage, parsed });
  let proxied = mail.proxied;
  if (!proxied && (carrierType === "pixel" || carrierType === "image") && mail.email_client === "Apple Mail" && asn && /apple|icloud|akamai|cloudflare/i.test(asn.org)) {
    proxied = true; // Apple Mail Privacy Protection / iCloud Private Relay egress
  }
  return {
    ip,
    ip_asn: asn ? asn.asn : null,
    ip_org: asn ? asn.org : null,
    ip_type: asn ? asn.type : null,
    country: geo.country || null,
    region: geo.region || null,
    city: geo.city || null,
    lat: Array.isArray(geo.ll) ? geo.ll[0] : null,
    lng: Array.isArray(geo.ll) ? geo.ll[1] : null,
    timezone: geo.timezone || null,
    referrer: referrer ? referrer.slice(0, 2048) : null,
    referrer_host: referrerHost(referrer),
    user_agent: ua.slice(0, 1024) || null,
    ...parsed,
    email_client: mail.email_client,
    language: acceptLanguage ? acceptLanguage.split(",")[0].trim().slice(0, 35) || null : null,
    is_bot: bot.is_bot,
    bot_reason: bot.bot_reason,
    proxied,
  };
}

module.exports = { enrich, normalizeIp };
