// User-agent breakdown (ua-parser-js 1.x, MIT) plus two layers it doesn't have: mail-client
// detection for pixel/image opens, and bot/scanner detection so link previews (Teams, WhatsApp,
// Slack), mail security scanners (SafeLinks, Barracuda, Mimecast, Proofpoint) and crawlers don't
// count as humans. Bots are still stored — is_bot only steers the default filter.
const UAParser = require("ua-parser-js");

function parseUa(ua) {
  ua = ua || "";
  if (!ua.trim()) {
    return { browser: null, browser_version: null, os: null, os_version: null, device_type: "Sonstige", device_vendor: null, device_model: null };
  }
  const r = new UAParser(ua).getResult();
  let device_type = "Desktop";
  if (r.device.type === "mobile") device_type = "Mobile";
  else if (r.device.type === "tablet") device_type = "Tablet";
  else if (r.device.type) device_type = "Sonstige";
  else if (!r.browser.name && !r.os.name) device_type = "Sonstige";
  return {
    browser: r.browser.name || null,
    browser_version: r.browser.version || null,
    os: r.os.name || null,
    os_version: r.os.version || null,
    device_type,
    device_vendor: r.device.vendor || null,
    device_model: r.device.model || null,
  };
}

function detectEmailClient(ua) {
  ua = ua || "";
  if (/GoogleImageProxy/i.test(ua)) return { email_client: "Gmail", proxied: true };
  if (/YahooMailProxy/i.test(ua)) return { email_client: "Yahoo", proxied: true };
  if (/Microsoft Outlook|MSOffice|Outlook-iOS|Outlook-Android|Microsoft Office/i.test(ua)) return { email_client: "Outlook", proxied: false };
  if (/Thunderbird/i.test(ua)) return { email_client: "Thunderbird", proxied: false };
  if (/^Mail\//.test(ua)) return { email_client: "Apple Mail", proxied: false };
  // Apple Mail (incl. Mail Privacy Protection prefetch): WebKit UA with no browser token at all.
  if (/AppleWebKit/.test(ua) && /Macintosh|iPhone|iPad/.test(ua) && !/Safari\/|Chrome|CriOS|FxiOS|EdgiOS|Version\/|OPiOS/.test(ua)) {
    return { email_client: "Apple Mail", proxied: false };
  }
  return { email_client: null, proxied: false };
}

const BOT_PATTERNS = [
  "SkypeUriPreview", "Teams", "WhatsApp", "Slackbot", "LinkedInBot", "facebookexternalhit", "Twitterbot", "TelegramBot", "Discordbot",
  "Barracuda", "Mimecast", "Proofpoint", "SafeLinks", "Symantec", "TrendMicro", "Sophos", "FireEye", "Cisco", "Fortinet",
  "HeadlessChrome", "PhantomJS", "python-requests", "curl/", "wget", "Go-http-client", "okhttp", "Java/", "libwww", "axios",
  "bot", "crawler", "spider", "preview", "scan", "fetch", "monitor",
];
const BOT_RE = new RegExp(BOT_PATTERNS.map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|"), "i");

function detectBot({ ua, method, asn, acceptLanguage, parsed }) {
  ua = ua || "";
  if ((method || "GET").toUpperCase() === "HEAD") return { is_bot: true, bot_reason: "head-request" };
  if (!ua.trim()) return { is_bot: true, bot_reason: "empty-ua" };
  // Gmail's image proxy is a real human open behind a proxy, not a bot.
  if (/GoogleImageProxy|YahooMailProxy/i.test(ua)) return { is_bot: false, bot_reason: null };
  const m = BOT_RE.exec(ua);
  if (m) {
    const canonical = BOT_PATTERNS.find((p) => p.toLowerCase() === m[0].toLowerCase()) || m[0];
    return { is_bot: true, bot_reason: canonical };
  }
  const p = parsed || parseUa(ua);
  if (Number(asn) === 8075 && p.os === "Windows" && p.device_type === "Desktop" && !(acceptLanguage || "").trim()) {
    return { is_bot: true, bot_reason: "safelinks-suspect" };
  }
  return { is_bot: false, bot_reason: null };
}

module.exports = { parseUa, detectEmailClient, detectBot };
