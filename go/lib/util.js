const crypto = require("crypto");

const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const BASE_URL = process.env.BASE_URL || `https://go.${DOMAIN}`;
const RESERVED_CODES = new Set(["app", "api", "pixel.js", "t.js", "gps-redirect.js", "interstitial.js", "healthz", "favicon.ico", "px", "i", "f", "d", "datenschutz", "settings"]);
const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;
const CODE_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}
function escapeHtml(str) {
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function randomCode(len = 7) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}
function isValidTargetUrl(u) {
  try {
    const p = new URL(u);
    return (p.protocol === "http:" || p.protocol === "https:") && u.length <= 2048;
  } catch {
    return false;
  }
}
// Vorschaubild-URLs (OG-Tags, Ausbau 2026-09-24 Paket H) duerfen nur https sein — das Bild landet
// unverändert in og:image, ein http-Link würde dort als gemischter Inhalt scheitern oder abgelehnt.
function isValidHttpsUrl(u) {
  try {
    const p = new URL(u);
    return p.protocol === "https:" && u.length <= 2048;
  } catch {
    return false;
  }
}
function appendParam(targetUrl, key, value) {
  const u = new URL(targetUrl);
  u.searchParams.set(key, value);
  return u.toString();
}
function parseIntOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}
function trimOrNull(v, max = 500) {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
}

module.exports = { DOMAIN, BRAND_NAME, BASE_URL, RESERVED_CODES, CODE_RE, headerUtf8, currentUser, escapeHtml, randomCode, isValidTargetUrl, isValidHttpsUrl, appendParam, parseIntOrNull, trimOrNull };
