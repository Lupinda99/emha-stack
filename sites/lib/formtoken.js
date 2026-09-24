'use strict';
const crypto = require('crypto');

// Spam-Schutz fuer das Kontaktformular (Ziel 2) OHNE Fremddienst: ein signierter Zeitstempel
// belegt eine Mindest-Ausfuellzeit, ganz ohne Session/Cookie -- die Sites sind statische Dateien,
// es gibt keinen Server-Render-Schritt, der einen Wert ins Formular einbetten koennte. Die Seite
// holt sich den Token stattdessen per GET /__form/token (siehe lib/app.js) und traegt ihn in ein
// verstecktes Feld ein, bevor abgeschickt werden kann.
//
// Der Schluessel lebt nur im Prozessspeicher (wie createVerifyCache in lib/auth.js): ein Neustart
// entwertet ausgegebene Tokens, das ist unproblematisch -- die Seite fordert beim naechsten Laden
// einfach einen neuen an.
const MIN_FILL_MS = 3000; // Bots senden das Formular typischerweise binnen Millisekunden ab.
const MAX_TOKEN_AGE_MS = 30 * 60 * 1000; // 30 Minuten: ein liegen gelassener Tab bleibt gueltig.
const NONCE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SIG_RE = /^[0-9a-f]{64}$/;

function createFormTokens({ now = Date.now, minFillMs = MIN_FILL_MS, maxAgeMs = MAX_TOKEN_AGE_MS } = {}) {
  const key = crypto.randomBytes(32);
  const usedNonces = new Map(); // nonce -> verfaellt bei

  function sweep() {
    const t = now();
    for (const [n, exp] of usedNonces) {
      if (exp <= t) usedNonces.delete(n);
    }
  }

  function sign(slug, ts, nonce) {
    return crypto.createHmac('sha256', key).update(`${slug}|${ts}|${nonce}`).digest('hex');
  }

  function issue(slug) {
    const ts = now();
    const nonce = crypto.randomBytes(9).toString('base64url');
    return `${ts}.${nonce}.${sign(slug, ts, nonce)}`;
  }

  // { ok:true } | { ok:false, reason }
  function verify(slug, token) {
    if (typeof token !== 'string' || token.length > 300) return { ok: false, reason: 'ungueltig' };
    const parts = token.split('.');
    if (parts.length !== 3) return { ok: false, reason: 'ungueltig' };
    const [tsStr, nonce, sig] = parts;
    const ts = Number(tsStr);
    if (!Number.isFinite(ts) || !NONCE_RE.test(nonce) || !SIG_RE.test(sig)) {
      return { ok: false, reason: 'ungueltig' };
    }
    const expected = sign(slug, ts, nonce);
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'signatur' };
    const t = now();
    if (t - ts < minFillMs) return { ok: false, reason: 'zu-schnell' };
    if (t - ts > maxAgeMs) return { ok: false, reason: 'abgelaufen' };
    sweep();
    if (usedNonces.has(nonce)) return { ok: false, reason: 'bereits-verwendet' };
    usedNonces.set(nonce, t + maxAgeMs);
    return { ok: true };
  }

  return { issue, verify, get size() { return usedNonces.size; } };
}

module.exports = { createFormTokens, MIN_FILL_MS, MAX_TOKEN_AGE_MS };
