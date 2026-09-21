'use strict';
const crypto = require('crypto');

// Nur fuer Tests/Skripte hier; im Gateway wird nie gehasht, nur geprueft. Synchron ist hier
// deshalb unproblematisch.
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

function parseStored(stored) {
  if (typeof stored !== 'string') return null;
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return null;
  const [, saltHex, hashHex] = parts;
  let salt, expected;
  try {
    salt = Buffer.from(saltHex, 'hex');
    expected = Buffer.from(hashHex, 'hex');
  } catch {
    return null;
  }
  if (salt.length === 0 || expected.length === 0) return null;
  return { salt, expected };
}

function scryptAsync(password, salt, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

// Asynchron (Threadpool statt Event-Loop): ein Schwall falscher Authorization-Header blockiert so
// nicht mehr alle anderen Kundensites im einzigen Gateway-Prozess (Audit 2026-09-21, M1).
async function verifyPassword(password, stored) {
  const parsed = parseStored(stored);
  if (!parsed || typeof password !== 'string') return false;
  const actual = await scryptAsync(password, parsed.salt, parsed.expected.length);
  return crypto.timingSafeEqual(actual, parsed.expected);
}

// Cache erfolgreicher Pruefungen, damit ein legitimer Besucher nicht fuer jedes Asset erneut
// scrypt kostet. Der Schluessel enthaelt nie das Klartext-Passwort, sondern einen HMAC-SHA256
// mit einem zufaelligen Prozess-Schluessel; ein Speicherabzug verraet damit weder Passwort noch
// einen offline pruefbaren Hash. Nur positive Ergebnisse werden gemerkt, negative nie.
function createVerifyCache({ ttlMs = 10 * 60 * 1000, maxEntries = 1000, now = Date.now } = {}) {
  const hmacKey = crypto.randomBytes(32);
  const entries = new Map(); // key -> expiresAt (Einfuegereihenfolge = Alter)

  function keyFor(slug, storedHash, password) {
    const digest = crypto.createHmac('sha256', hmacKey).update(password, 'utf8').digest('hex');
    return `${slug}|${storedHash}|${digest}`;
  }

  async function verify(slug, password, storedHash) {
    if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
    const key = keyFor(slug, storedHash, password);
    const expiresAt = entries.get(key);
    if (expiresAt !== undefined) {
      if (expiresAt > now()) return true;
      entries.delete(key);
    }
    const ok = await verifyPassword(password, storedHash);
    if (!ok) return false;
    if (entries.size >= maxEntries) {
      entries.delete(entries.keys().next().value);
    }
    entries.set(key, now() + ttlMs);
    return true;
  }

  return {
    verify,
    get size() { return entries.size; },
    keys: () => [...entries.keys()],
    clear: () => entries.clear(),
  };
}

function parseBasicAuth(header) {
  if (typeof header !== 'string') return null;
  const spaceIdx = header.indexOf(' ');
  if (spaceIdx === -1) return null;
  const scheme = header.slice(0, spaceIdx);
  const encoded = header.slice(spaceIdx + 1);
  if (scheme !== 'Basic' || !encoded) return null;
  let decoded;
  try {
    decoded = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    return null;
  }
  const sepIdx = decoded.indexOf(':');
  if (sepIdx === -1) return { user: decoded, password: '' };
  return { user: decoded.slice(0, sepIdx), password: decoded.slice(sepIdx + 1) };
}

module.exports = { hashPassword, verifyPassword, createVerifyCache, parseBasicAuth };
