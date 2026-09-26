'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../../lib/app');
const { hashPassword, createVerifyCache } = require('../../lib/auth');
const { createFailureLimiter } = require('../../lib/ratelimit');

const SUFFIX = '.sites.test';
const PASSWORD = 'richtiges-passwort-123';
let server, port, dataDir, limiter, clock;

function basic(pw, user = 'x') {
  return 'Basic ' + Buffer.from(`${user}:${pw}`).toString('base64');
}

// http.request statt fetch: fetch verbietet das Setzen des Host-Headers, der hier den Slug traegt.
function request(urlPath, { host, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: { Host: host || `x${SUFFIX}`, ...headers } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-app-test-'));
  fs.mkdirSync(path.join(dataDir, 'offen'));
  fs.writeFileSync(path.join(dataDir, 'offen', 'index.html'), '<h1>offen</h1>');
  // Re-Audit R4 Paket sites-1: .avif wurde als application/octet-stream ausgeliefert (Express
  // 4 / send@mime1 kennt den Typ nicht) — Browser weigerten sich, es als Bild zu rendern.
  fs.writeFileSync(path.join(dataDir, 'offen', 'bild.avif'), Buffer.from([0, 0, 0, 0]));
  fs.mkdirSync(path.join(dataDir, 'geheim'));
  fs.writeFileSync(path.join(dataDir, 'geheim', 'index.html'), '<h1>geheim</h1>');
  fs.writeFileSync(
    path.join(dataDir, 'registry.json'),
    JSON.stringify({
      offen: { label: 'Offen', passwordHash: null },
      geheim: { label: 'Geheim', passwordHash: hashPassword(PASSWORD) },
    })
  );
  clock = 1_000_000;
  limiter = createFailureLimiter({ windowMs: 10 * 60 * 1000, max: 3, now: () => clock });
  const app = createApp({
    dataDir,
    siteSuffix: SUFFIX,
    delegateSuffix: '',
    delegateDataDir: '',
    limiter,
    verifyCache: createVerifyCache({ now: () => clock }),
  });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  limiter.stop();
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('/ask answers only without X-Forwarded-For (internal Caddy call)', async () => {
  let r = await request(`/ask?domain=offen${SUFFIX}`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 200);
  r = await request(`/ask?domain=fehlt${SUFFIX}`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 404);
  r = await request(`/ask?domain=constructor${SUFFIX}`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 404, 'prototype key must not look like an existing slug');
  r = await request(`/ask?domain=__proto__${SUFFIX}`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 400);
  r = await request(`/ask?domain=offen${SUFFIX}`, { host: 'sites-gateway:3000', headers: { 'X-Forwarded-For': '203.0.113.5' } });
  assert.equal(r.status, 404, 'proxied request must not act as an oracle');
  r = await request(`/ask?domain=offen${SUFFIX}`, { host: `irgendwas${SUFFIX}`, headers: { 'X-Forwarded-For': '203.0.113.5' } });
  assert.equal(r.status, 404);
});

test('public site is served with public cache header; unknown/prototype hosts are 404', async () => {
  let r = await request('/', { host: `offen${SUFFIX}` });
  assert.equal(r.status, 200);
  assert.match(r.body, /offen/);
  assert.match(r.headers['cache-control'], /^public, max-age=300$/);
  r = await request('/', { host: `fehlt${SUFFIX}` });
  assert.equal(r.status, 404);
  r = await request('/', { host: `constructor${SUFFIX}` });
  assert.equal(r.status, 404);
  r = await request('/', { host: 'evil.example' });
  assert.equal(r.status, 404);
});

test('.avif Assets bekommen image/avif statt application/octet-stream', async () => {
  const r = await request('/bild.avif', { host: `offen${SUFFIX}` });
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^image\/avif/);
});

test('protected site: 401 without/with wrong credentials, 200 + private no-store with the right one', async () => {
  let r = await request('/', { host: `geheim${SUFFIX}` });
  assert.equal(r.status, 401);
  assert.equal(r.headers['www-authenticate'], 'Basic realm="site"');
  r = await request('/', { host: `geheim${SUFFIX}`, headers: { Authorization: basic('falsch') } });
  assert.equal(r.status, 401);
  r = await request('/', { host: `geheim${SUFFIX}`, headers: { Authorization: basic(PASSWORD) } });
  assert.equal(r.status, 200);
  assert.match(r.body, /geheim/);
  assert.equal(r.headers['cache-control'], 'private, no-store');
  // Zweiter Aufruf (Cache-Treffer) traegt denselben Header
  r = await request('/index.html', { host: `geheim${SUFFIX}`, headers: { Authorization: basic(PASSWORD) } });
  assert.equal(r.status, 200);
  assert.equal(r.headers['cache-control'], 'private, no-store');
});

test('limiter: failed logins per ip+slug -> 429 with German text; success resets; other slug unaffected', async () => {
  const ip = { 'X-Forwarded-For': '198.51.100.7' };
  const wrong = { ...ip, Authorization: basic('falsch') };
  for (let i = 0; i < 3; i++) {
    const r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
    assert.equal(r.status, 401, `attempt ${i + 1}`);
  }
  let r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
  assert.equal(r.status, 429);
  assert.match(r.body, /Zu viele fehlgeschlagene Anmeldeversuche/);
  assert.equal(r.headers['retry-after'], '600');
  // Auch das richtige Passwort ist waehrend der Sperre blockiert
  r = await request('/', { host: `geheim${SUFFIX}`, headers: { ...ip, Authorization: basic(PASSWORD) } });
  assert.equal(r.status, 429);
  // Fehlender Header zaehlt nicht als Fehlversuch, ist aber ebenfalls gesperrt
  r = await request('/', { host: `geheim${SUFFIX}`, headers: ip });
  assert.equal(r.status, 429);
  // Andere IP nicht betroffen
  r = await request('/', { host: `geheim${SUFFIX}`, headers: { 'X-Forwarded-For': '198.51.100.8', Authorization: basic(PASSWORD) } });
  assert.equal(r.status, 200);
  // Offene Site derselben IP nicht betroffen
  r = await request('/', { host: `offen${SUFFIX}`, headers: ip });
  assert.equal(r.status, 200);

  // Fenster abgelaufen -> wieder frei; Erfolg setzt den Zaehler zurueck
  clock += 10 * 60 * 1000 + 1;
  r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
  assert.equal(r.status, 401);
  r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
  assert.equal(r.status, 401);
  r = await request('/', { host: `geheim${SUFFIX}`, headers: { ...ip, Authorization: basic(PASSWORD) } });
  assert.equal(r.status, 200);
  assert.equal(limiter.isBlocked(`198.51.100.7|geheim`), false);
  for (let i = 0; i < 2; i++) {
    r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
    assert.equal(r.status, 401, 'counter was reset by the successful login');
  }
  r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
  assert.equal(r.status, 401, '3rd failure after reset is still allowed to answer 401');
  r = await request('/', { host: `geheim${SUFFIX}`, headers: wrong });
  assert.equal(r.status, 429);
});

test('missing Authorization header does not count as a failed attempt', async () => {
  const ip = { 'X-Forwarded-For': '198.51.100.9' };
  for (let i = 0; i < 10; i++) {
    const r = await request('/', { host: `geheim${SUFFIX}`, headers: ip });
    assert.equal(r.status, 401);
  }
  const r = await request('/', { host: `geheim${SUFFIX}`, headers: { ...ip, Authorization: basic(PASSWORD) } });
  assert.equal(r.status, 200);
});

test('SITE_SUFFIX is derived from DOMAIN, without DOMAIN it falls back to .sites.localhost (no hostname in code)', () => {
  const saved = { DOMAIN: process.env.DOMAIN, SITE_DOMAIN_SUFFIX: process.env.SITE_DOMAIN_SUFFIX };
  try {
    delete process.env.SITE_DOMAIN_SUFFIX;
    process.env.DOMAIN = 'kunde.example';
    assert.equal(createApp({ dataDir, limiter, verifyCache: createVerifyCache({ now: () => clock }) }).siteSuffix, '.sites.kunde.example');
    delete process.env.DOMAIN;
    assert.equal(createApp({ dataDir, limiter, verifyCache: createVerifyCache({ now: () => clock }) }).siteSuffix, '.sites.localhost');
    process.env.SITE_DOMAIN_SUFFIX = '.sites.override';
    assert.equal(createApp({ dataDir, limiter, verifyCache: createVerifyCache({ now: () => clock }) }).siteSuffix, '.sites.override');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
