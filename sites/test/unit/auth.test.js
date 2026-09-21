'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, createVerifyCache, parseBasicAuth } = require('../../lib/auth');

test('hashPassword produces a verifiable hash (async verify)', async () => {
  const stored = hashPassword('correct horse battery staple');
  assert.equal(await verifyPassword('correct horse battery staple', stored), true);
  assert.equal(await verifyPassword('wrong password', stored), false);
});

test('verifyPassword rejects malformed stored values and non-string passwords', async () => {
  assert.equal(await verifyPassword('x', 'not-a-hash'), false);
  assert.equal(await verifyPassword('x', ''), false);
  assert.equal(await verifyPassword('x', null), false);
  assert.equal(await verifyPassword(undefined, hashPassword('x')), false);
});

test('verify cache: second successful check is served from cache, failures are never cached', async () => {
  let t = 1_000_000;
  const cache = createVerifyCache({ ttlMs: 10 * 60 * 1000, maxEntries: 3, now: () => t });
  const stored = hashPassword('sehr-geheimes-passwort');
  assert.equal(await cache.verify('kunde', 'sehr-geheimes-passwort', stored), true);
  assert.equal(cache.size, 1);
  assert.equal(await cache.verify('kunde', 'sehr-geheimes-passwort', stored), true);
  assert.equal(cache.size, 1);
  assert.equal(await cache.verify('kunde', 'falsch', stored), false);
  assert.equal(cache.size, 1, 'failed verification must not be cached');
  // Anderer Slug mit gleichem Hash = eigener Eintrag
  assert.equal(await cache.verify('anderer', 'sehr-geheimes-passwort', stored), true);
  assert.equal(cache.size, 2);
  // TTL abgelaufen -> Eintrag faellt raus, Pruefung bleibt korrekt
  t += 10 * 60 * 1000 + 1;
  assert.equal(await cache.verify('kunde', 'sehr-geheimes-passwort', stored), true);
  assert.equal(await cache.verify('kunde', 'falsch', stored), false);
});

test('verify cache: evicts the oldest entry beyond maxEntries and never stores the plaintext', async () => {
  const cache = createVerifyCache({ maxEntries: 2 });
  const stored = hashPassword('pw');
  await cache.verify('a', 'pw', stored);
  await cache.verify('b', 'pw', stored);
  await cache.verify('c', 'pw', stored);
  assert.equal(cache.size, 2);
  // Kein Cache-Schluessel enthaelt das Klartext-Passwort, nur slug|storedHash|hmac
  const keys = cache.keys();
  assert.equal(keys.length, 2);
  for (const k of keys) {
    const parts = k.split('|');
    assert.equal(parts.length, 3);
    assert.equal(parts[1], stored);
    assert.match(parts[2], /^[0-9a-f]{64}$/);
    assert.notEqual(parts[2], 'pw');
  }
  assert.deepEqual(keys.map((k) => k.split('|')[0]), ['b', 'c'], 'oldest entry evicted');
});

test('parseBasicAuth decodes user:pass, keeping colons in the password', () => {
  const header = 'Basic ' + Buffer.from('user:secret:with:colons').toString('base64');
  const creds = parseBasicAuth(header);
  assert.equal(creds.user, 'user');
  assert.equal(creds.password, 'secret:with:colons');
});

test('parseBasicAuth rejects missing/invalid header', () => {
  assert.equal(parseBasicAuth(undefined), null);
  assert.equal(parseBasicAuth('Bearer xyz'), null);
});
