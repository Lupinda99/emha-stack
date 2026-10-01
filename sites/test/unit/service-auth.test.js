'use strict';
// Paket service-auth: die Console-Route des sites-gateway nur per Dienst-Token vom Kundenstamm
// (aud "sites", der Dienst heißt sites-gateway), CUSTOMERS_INTERNAL_SECRET nur Übergang.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    priv: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    pub: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  };
}
const K = { sites: pair(), customers: pair(), tickets: pair() };
process.env.SERVICE_KEY_SITES = K.sites.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(',');
const sa = require('../../lib/service-auth');
const { createApp } = require('../../lib/app');
const T = (iss, aud = 'sites') => ({ 'X-Service-Token': sa.signServiceToken({ iss, aud, env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: K[iss].priv } }) });

let server, port, dataDir;
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-service-auth-'));
  fs.writeFileSync(path.join(dataDir, 'registry.json'), JSON.stringify({}));
  const app = createApp({ dataDir, siteSuffix: '.sites.test', delegateSuffix: '', delegateDataDir: '', inboxDir: path.join(dataDir, '.inbox'), customersInternalSecret: 'cust', domain: 'emha.test' });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const get = async (headers) => (await fetch(`http://127.0.0.1:${port}/api/internal/attention`, { headers })).status;

test('attention: customers per Token ja, tickets und falsche aud nein; Übergang; strict', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await get(T('customers')), 200);
    assert.equal(await get(T('tickets')), 404);
    assert.equal(await get(T('customers', 'sites-gateway')), 404, 'aud ist der App-Name sites');
    assert.equal(await get({ 'X-Internal-Auth': 'cust' }), 200);
    process.env.SERVICE_AUTH_STRICT = '1';
    try {
      assert.equal(await get({ 'X-Internal-Auth': 'cust' }), 404);
      assert.equal(await get(T('customers')), 200);
    } finally {
      delete process.env.SERVICE_AUTH_STRICT;
    }
  } finally {
    console.warn = warn;
  }
});
