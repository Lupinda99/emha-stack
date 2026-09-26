'use strict';
// Re-Audit R4/S4: die eigene 404.html einer Kundensite wird mit Status 404 ausgeliefert.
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
let server, port, dataDir, limiter;

function request(urlPath, { host, method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: { Host: host, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-404-test-'));
  // mit 404.html als ZIP-Veroeffentlichung (current -> versions/1)
  fs.mkdirSync(path.join(dataDir, 'mit404', 'versions', '1'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'mit404', 'versions', '1', 'index.html'), '<h1>start</h1>');
  fs.writeFileSync(path.join(dataDir, 'mit404', 'versions', '1', '404.html'), '<h1>Seite nicht gefunden</h1>');
  fs.symlinkSync(path.join('versions', '1'), path.join(dataDir, 'mit404', 'current'));
  // ohne 404.html (per scp befuellt)
  fs.mkdirSync(path.join(dataDir, 'ohne404'));
  fs.writeFileSync(path.join(dataDir, 'ohne404', 'index.html'), '<h1>ohne</h1>');
  // geschuetzt mit 404.html
  fs.mkdirSync(path.join(dataDir, 'geheim'));
  fs.writeFileSync(path.join(dataDir, 'geheim', '404.html'), '<h1>geheim 404</h1>');
  fs.writeFileSync(
    path.join(dataDir, 'registry.json'),
    JSON.stringify({
      mit404: { label: 'Mit', passwordHash: null },
      ohne404: { label: 'Ohne', passwordHash: null },
      geheim: { label: 'Geheim', passwordHash: hashPassword(PASSWORD) },
    })
  );
  limiter = createFailureLimiter({ windowMs: 60000, max: 10 });
  const app = createApp({ dataDir, siteSuffix: SUFFIX, delegateSuffix: '', delegateDataDir: '', limiter, verifyCache: createVerifyCache() });
  server = http.createServer(app);
  server.testApp = app;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  limiter.stop();
  server.testApp.formLimiter.stop();
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('eigene 404.html wird mit Status 404 und oeffentlichem Cache ausgeliefert', async () => {
  const r = await request('/gibt-es-nicht', { host: `mit404${SUFFIX}` });
  assert.equal(r.status, 404);
  assert.match(r.body, /Seite nicht gefunden/);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.equal(r.headers['cache-control'], 'public, max-age=300');
});

test('ohne 404.html bleibt es beim Text "Not found"', async () => {
  const r = await request('/gibt-es-nicht', { host: `ohne404${SUFFIX}` });
  assert.equal(r.status, 404);
  assert.equal(r.body, 'Not found');
});

test('unbekannter Host bekommt nie eine 404.html einer Site', async () => {
  const r = await request('/x', { host: `fehlt${SUFFIX}` });
  assert.equal(r.status, 404);
  assert.equal(r.body, 'Not found');
});

test('geschuetzte Site: 404.html erst nach Anmeldung, dann private no-store', async () => {
  let r = await request('/x', { host: `geheim${SUFFIX}` });
  assert.equal(r.status, 401);
  r = await request('/x', { host: `geheim${SUFFIX}`, headers: { Authorization: 'Basic ' + Buffer.from(`x:${PASSWORD}`).toString('base64') } });
  assert.equal(r.status, 404);
  assert.match(r.body, /geheim 404/);
  assert.equal(r.headers['cache-control'], 'private, no-store');
});
