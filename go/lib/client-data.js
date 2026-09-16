// Whitelist validators for everything a browser sends us (t.js pageviews, interstitial client
// data, engagement pings). Only known keys survive, every value is coerced and clamped, and the
// result is what lands in hits.client / hits.engagement (JSONB) — never the raw body.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuid(s) {
  return typeof s === "string" && UUID_RE.test(s);
}

const int = (min, max) => (v) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const num = (min, max) => (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const str = (max) => (v) => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : undefined);
const bool = (v) => (typeof v === "boolean" ? v : v === "1" || v === 1 ? true : v === "0" || v === 0 ? false : undefined);
const strArr = (max, maxLen) => (v) => {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x) => typeof x === "string" && x).slice(0, max).map((x) => x.slice(0, maxLen));
  return out.length ? out : undefined;
};
const uuid = (v) => (isUuid(v) ? v.toLowerCase() : undefined);

const CLIENT_SCHEMA = {
  screen_w: int(0, 100000), screen_h: int(0, 100000), viewport_w: int(0, 100000), viewport_h: int(0, 100000),
  dpr: num(0, 100), tz: str(100), lang: str(50), langs: strArr(10, 200), platform: str(100), touch: bool,
  connection: str(30), dark: bool, cores: int(0, 1024), memory_gb: num(0, 4096), cookies_enabled: bool, dnt: bool, sv: uuid,
};

function sanitizeWith(schema, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const out = {};
  for (const key of Object.keys(schema)) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const v = schema[key](input[key]);
    if (v !== undefined) out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeClient(input) {
  return sanitizeWith(CLIENT_SCHEMA, input);
}

function sanitizeEngagement(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const clamp = (v, max) => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0;
  };
  return { duration_ms: clamp(input.duration_ms, 86400000), scroll_pct: clamp(input.scroll_pct, 100), clicks: clamp(input.clicks, 10000) };
}

function parseJsonBody(body) {
  if (body && typeof body === "object" && !Array.isArray(body)) return body;
  if (typeof body !== "string") return null;
  try {
    const v = JSON.parse(body);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

module.exports = { sanitizeClient, sanitizeEngagement, isUuid, parseJsonBody };
