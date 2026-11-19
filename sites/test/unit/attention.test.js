'use strict';
// T-S2 (Tiefe-Audit T2, Befund 4): ein gescheiterter Kontaktformular-Versand zeigte bislang nur
// ein Badge in der zugeklappten sites-admin-Zeile "Verwalten". Der Endpunkt liegt im Gateway
// (nicht in sites-admin), weil der Kundenstamm das Modul "sites" über den Docker-Dienst
// `sites-gateway` anspricht (`containerName` in customers/lib/console/modules.js) -- es gibt
// keinen Dienst, der "sites" heißt.
require("@emha/stack-core/service-auth-testkit").install("sites");
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../../lib/app');
const { buildAttentionItems, scanFailed } = require('../../lib/attention');

const SECRET = 'test-customers-secret';
let server, port, dataDir, inboxDir;

async function api(urlPath, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, { headers });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* leer, z. B. 404 */ }
  return { status: res.status, json };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-attention-test-'));
  inboxDir = path.join(dataDir, '.inbox');
  fs.writeFileSync(
    path.join(dataDir, 'registry.json'),
    JSON.stringify({
      ok: { label: 'Ok GmbH', siteId: 'ok-id' },
      kaputt: { label: 'Kaputt GmbH', siteId: 'kaputt-id' },
    })
  );
  const app = createApp({ dataDir, siteSuffix: '.sites.test', delegateSuffix: '', delegateDataDir: '', inboxDir, customersInternalSecret: SECRET, domain: 'emha.test' });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('buildAttentionItems: nur Websites mit gescheiterten Sendungen', () => {
  const items = buildAttentionItems(
    [
      { slug: 'ok', label: 'Ok GmbH', failedCount: 0, oldestFailedAt: null },
      { slug: 'kaputt', label: 'Kaputt GmbH', failedCount: 2, oldestFailedAt: '2026-09-01T00:00:00.000Z' },
    ],
    { baseUrl: 'https://sites.emha.test' }
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'sites:inbox-failed-kaputt');
  assert.equal(items[0].problem, '2 Kontaktanfragen nicht gemailt');
  assert.equal(items[0].since, '2026-09-01T00:00:00.000Z');
});

test('scanFailed: zählt nur "fehlgeschlagen", ohne Ordner liefert es 0 statt zu werfen', () => {
  assert.deepEqual(scanFailed(inboxDir, 'unbekannt'), { failedCount: 0, oldestFailedAt: null });

  const dir = path.join(inboxDir, 'kaputt-id');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '1700000000000-aaaaaaaaaaaa.json'), JSON.stringify({ id: '1700000000000-aaaaaaaaaaaa', receivedAt: '2026-09-01T00:00:00.000Z', message: 'x' }));
  fs.writeFileSync(path.join(dir, '1700000000000-aaaaaaaaaaaa.mail.json'), JSON.stringify({ mail: 'fehlgeschlagen', mailError: 'x' }));
  fs.writeFileSync(path.join(dir, '1700000001000-bbbbbbbbbbbb.json'), JSON.stringify({ id: '1700000001000-bbbbbbbbbbbb', receivedAt: '2026-09-02T00:00:00.000Z', message: 'y' }));
  fs.writeFileSync(path.join(dir, '1700000001000-bbbbbbbbbbbb.mail.json'), JSON.stringify({ mail: 'gesendet', mailError: null }));

  assert.deepEqual(scanFailed(inboxDir, 'kaputt-id'), { failedCount: 1, oldestFailedAt: '2026-09-01T00:00:00.000Z' });
});

test('GET /api/internal/attention: 404 ohne oder mit falschem Geheimnis, nie 403', async () => {
  let r = await api('/api/internal/attention');
  assert.equal(r.status, 404);
  r = await api('/api/internal/attention', { 'X-Internal-Auth': 'falsch' });
  assert.equal(r.status, 404);
});

test('GET /api/internal/attention: eine Karte je Website mit gescheiterter Sendung (Postfach nach siteId, T-S1)', async () => {
  const dir = path.join(inboxDir, 'kaputt-id');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '1700000002000-cccccccccccc.json'), JSON.stringify({ id: '1700000002000-cccccccccccc', receivedAt: '2026-09-03T00:00:00.000Z', message: 'z' }));
  fs.writeFileSync(path.join(dir, '1700000002000-cccccccccccc.mail.json'), JSON.stringify({ mail: 'fehlgeschlagen', mailError: 'x' }));

  const r = await api('/api/internal/attention', require("@emha/stack-core/service-auth-testkit").headers('customers', 'sites'));
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
  assert.equal(r.json.items[0].id, 'sites:inbox-failed-kaputt');
  assert.equal(r.json.items[0].module, 'sites');
});
