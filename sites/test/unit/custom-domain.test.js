'use strict';
// Ziel 1 (eigene Kundendomain): /ask (unbekannt/ungeprüft/aktiv) + Host-Routing (Ausliefern,
// Weiterleitung apex<->www) + Ziel 3's Legacy-Fallback (kein "current"-Symlink).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../../lib/app');

const SUFFIX = '.sites.test';
let server, port, dataDir;

function request(urlPath, { host } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: { Host: host } },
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-customdomain-test-'));
  fs.mkdirSync(path.join(dataDir, 'musterbau'));
  fs.writeFileSync(path.join(dataDir, 'musterbau', 'index.html'), '<h1>musterbau</h1>');
  // Legacy-Kunde: nur der scp-Weg, kein "current"-Symlink (Ziel 3, Rueckwaertskompatibilitaet).
  fs.mkdirSync(path.join(dataDir, 'alt'));
  fs.writeFileSync(path.join(dataDir, 'alt', 'index.html'), '<h1>alt-legacy</h1>');
  // ZIP-veroeffentlichter Kunde: current -> versions/1 (relativer Symlink, wie sites-admin es baut).
  fs.mkdirSync(path.join(dataDir, 'neu', 'versions', '1'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'neu', 'versions', '1', 'index.html'), '<h1>neu-v1</h1>');
  fs.symlinkSync(path.join('versions', '1'), path.join(dataDir, 'neu', 'current'));

  fs.writeFileSync(
    path.join(dataDir, 'registry.json'),
    JSON.stringify({
      musterbau: {
        label: 'Musterbau',
        passwordHash: null,
        customDomain: {
          host: 'www.musterbau.de',
          hostVerified: true,
          redirectHost: 'musterbau.de',
          redirectVerified: true,
        },
      },
      wartend: {
        label: 'Wartend',
        passwordHash: null,
        customDomain: { host: 'www.wartend.de', hostVerified: false, redirectHost: null, redirectVerified: false },
      },
      alt: { label: 'Alt', passwordHash: null },
      neu: { label: 'Neu', passwordHash: null },
    })
  );

  const app = createApp({ dataDir, siteSuffix: SUFFIX, delegateSuffix: '', delegateDataDir: '' });
  server = http.createServer(app);
  server.testApp = app;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  server.testApp.limiter.stop();
  server.testApp.formLimiter.stop();
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('/ask: a made-up foreign domain, never registered anywhere, is 404', async () => {
  const r = await request(`/ask?domain=nirgendwo.de`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 404);
});

test('/ask: a registered but not-yet-verified custom domain is 404 (fail-closed, no certificate)', async () => {
  const r = await request(`/ask?domain=www.wartend.de`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 404);
});

test('/ask: a verified custom domain is 200, and so is its verified redirect counterpart', async () => {
  let r = await request(`/ask?domain=www.musterbau.de`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 200);
  r = await request(`/ask?domain=musterbau.de`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 200);
});

test('/ask: an invalid slug under our own suffix stays 400/404 and never falls through to the custom-domain check', async () => {
  let r = await request(`/ask?domain=__proto__${SUFFIX}`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 400);
  r = await request(`/ask?domain=fehlt${SUFFIX}`, { host: 'sites-gateway:3000' });
  assert.equal(r.status, 404);
});

test('routing: a verified custom domain serves the client site directly', async () => {
  const r = await request('/', { host: 'www.musterbau.de' });
  assert.equal(r.status, 200);
  assert.match(r.body, /musterbau/);
});

test('routing: an unverified custom domain is 404, not served', async () => {
  const r = await request('/', { host: 'www.wartend.de' });
  assert.equal(r.status, 404);
});

test('routing: the verified redirect counterpart 301s to the primary host, preserving the path', async () => {
  const r = await request('/impressum.html?x=1', { host: 'musterbau.de' });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, 'https://www.musterbau.de/impressum.html?x=1');
  assert.equal(r.headers['cache-control'], 'private, no-store');
});

test('routing: a completely unknown foreign host is 404', async () => {
  const r = await request('/', { host: 'evil.example' });
  assert.equal(r.status, 404);
});

test('routing: legacy site without a "current" symlink is still served from its flat directory', async () => {
  const r = await request('/', { host: `alt${SUFFIX}` });
  assert.equal(r.status, 200);
  assert.match(r.body, /alt-legacy/);
});

test('routing: a ZIP-published site is served through its "current" symlink', async () => {
  const r = await request('/', { host: `neu${SUFFIX}` });
  assert.equal(r.status, 200);
  assert.match(r.body, /neu-v1/);
});
