// Passwortschutz, Klick-Limit und Geraet/Land-Weiterleitung fuer Kurzlinks (Ausbau 2026-09-24,
// Paket H). Reine Funktionen ohne DB-Zugriff, damit sie sich ohne Testdatenbank pruefen lassen;
// die Drossel je IP+Link ist In-Memory wie lib/ratelimit.js (ein Prozess, kein geteilter Zustand
// noetig). Passwoerter werden NIE im Klartext gespeichert oder geloggt.
const crypto = require("crypto");
const { isValidTargetUrl } = require("./util");

const SCRYPT_KEYLEN = 64;

// "scrypt:<salt-hex>:<hash-hex>" — ein einzelnes TEXT-Feld reicht fuer Algorithmus + Parameter,
// falls hier je ein zweiter Algorithmus dazukommt.
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string") return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  try {
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    if (expected.length === 0) return false;
    const got = crypto.scryptSync(String(password || ""), salt, expected.length);
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

// Entsperr-Cookie: statt eines eigenen Sitzungsspeichers ein HMAC ueber (Link-Id, Passwort-Hash)
// mit go's INTERNAL_SECRET als Schluessel (kein neues Geheimnis). Aendert sich das Passwort, aendert
// sich der Hash und damit der Schluessel — alte Cookies entsperren dann nichts mehr, ohne dass der
// Server je einen Token fuehren muss.
function unlockToken(secret, linkId, passwordHash) {
  return crypto.createHmac("sha256", String(secret || "")).update(`${linkId}:${passwordHash || ""}`).digest("hex");
}
function isUnlocked(secret, linkId, passwordHash, cookieValue) {
  if (!cookieValue || !secret || !passwordHash) return false;
  const want = Buffer.from(unlockToken(secret, linkId, passwordHash), "utf8");
  const got = Buffer.from(String(cookieValue), "utf8");
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const UNLOCK_MAX_AGE = 86400; // 24h — danach wieder Passwort eingeben
function unlockCookieName(linkId) {
  return `_gpw${linkId}`;
}
function readUnlockCookie(req, linkId) {
  const raw = req.header("cookie") || "";
  const m = new RegExp(`(?:^|;\\s*)${unlockCookieName(linkId)}=([0-9a-f]{64})`).exec(raw);
  return m ? m[1] : null;
}
function setUnlockCookie(res, linkId, token, code) {
  res.append("Set-Cookie", `${unlockCookieName(linkId)}=${token}; Path=/${encodeURIComponent(code)}; Max-Age=${UNLOCK_MAX_AGE}; Secure; HttpOnly; SameSite=Lax`);
}

// Drossel je (IP, Link): Standard 5 Fehlversuche pro 10 Minuten, danach 429 statt weiterer
// Passwortpruefung — das Scrypt selbst ist schon absichtlich langsam, die Drossel verhindert
// trotzdem verteiltes Ausprobieren ueber viele Anfragen.
function createAttemptLimiter(max = 5, windowMs = 10 * 60 * 1000) {
  const buckets = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (b.resetAt < now) buckets.delete(k);
  }, windowMs);
  if (typeof timer.unref === "function") timer.unref();
  return {
    allow(key, now = Date.now()) {
      let b = buckets.get(key);
      if (!b || b.resetAt < now) {
        b = { count: 0, resetAt: now + windowMs };
        buckets.set(key, b);
      }
      b.count++;
      return b.count <= max;
    },
  };
}

// Geraetebucket aus lib/ua.js#parseUa-Ergebnis: mobile/desktop/ios/android. Tablet zaehlt als
// mobile (kein eigener Bucket verlangt).
function deviceBuckets(parsed) {
  const buckets = new Set();
  const p = parsed || {};
  if (p.device_type === "Mobile" || p.device_type === "Tablet") buckets.add("mobile");
  else if (p.device_type === "Desktop") buckets.add("desktop");
  const os = String(p.os || "").toLowerCase();
  if (os === "ios") buckets.add("ios");
  if (os === "android") buckets.add("android");
  return buckets;
}

// Klick-Limit erreicht? Eigene, testbare Funktion statt der Bedingung inline in routes/public.js —
// `clickLimit` ist entweder eine positive Zahl (dann greift sie) oder null/undefined (kein Limit).
function clickLimitReached(clickLimit, count) {
  return Number.isInteger(clickLimit) && clickLimit > 0 && Number(count) >= clickLimit;
}

const RULE_DEVICES = new Set(["mobile", "desktop", "ios", "android"]);

// Erste passende Regel gewinnt, sonst null (Aufrufer faellt dann auf target_url zurueck). Regel:
// { device?: "mobile"|"desktop"|"ios"|"android", country?: "DE", target_url }. Sind Geraet UND
// Land gesetzt, muessen beide passen.
function matchRule(rules, { parsed, country } = {}) {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  const devices = deviceBuckets(parsed);
  const cc = country ? String(country).toUpperCase() : null;
  for (const rule of rules) {
    if (!rule || typeof rule.target_url !== "string") continue;
    if (rule.device && !devices.has(rule.device)) continue;
    if (rule.country && rule.country.toUpperCase() !== cc) continue;
    if (!rule.device && !rule.country) continue; // Regel ohne Bedingung greift nie
    return rule.target_url;
  }
  return null;
}

// Ablehnender Schritt vor dem Persistieren (Bauregel 16): unbekannte Felder werden verworfen,
// jede Regel braucht mindestens eine Bedingung und eine gueltige http(s)-Ziel-URL.
function sanitizeRules(input) {
  if (input === undefined || input === null) return { rules: [], error: null };
  if (!Array.isArray(input)) return { rules: null, error: "Weiterleitungsregeln müssen eine Liste sein." };
  if (input.length > 20) return { rules: null, error: "Höchstens 20 Weiterleitungsregeln je Link." };
  const rules = [];
  for (const r of input) {
    if (!r || typeof r !== "object") continue;
    const device = typeof r.device === "string" && RULE_DEVICES.has(r.device) ? r.device : null;
    const country = typeof r.country === "string" && /^[A-Za-z]{2}$/.test(r.country.trim()) ? r.country.trim().toUpperCase() : null;
    if (!device && !country) continue;
    const targetUrl = typeof r.target_url === "string" ? r.target_url.trim() : "";
    if (!isValidTargetUrl(targetUrl)) return { rules: null, error: "Ziel-URL einer Weiterleitungsregel muss mit http:// oder https:// beginnen und gültig sein." };
    rules.push({ device, country, target_url: targetUrl });
  }
  return { rules, error: null };
}

module.exports = {
  hashPassword, verifyPassword,
  unlockToken, isUnlocked, unlockCookieName, readUnlockCookie, setUnlockCookie, UNLOCK_MAX_AGE,
  createAttemptLimiter,
  clickLimitReached,
  deviceBuckets, matchRule, sanitizeRules, RULE_DEVICES,
};
