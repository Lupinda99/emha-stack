'use strict';
// Keine echten DNS-Abfragen: ein eingebauter Fake-Resolver ersetzt `dns.promises` komplett.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDnsVerifier } = require('../../lib/dns-verify');

function fakeResolver({ cname, a, delayMs = 0, throwOnA = false, throwOnCname = true } = {}) {
  function wait(v) {
    return delayMs ? new Promise((r) => setTimeout(() => r(v), delayMs)) : Promise.resolve(v);
  }
  return {
    resolveCname: async () => {
      if (throwOnCname && !cname) {
        const err = new Error('ENODATA'); err.code = 'ENODATA'; throw err;
      }
      return wait(cname || []);
    },
    resolve4: async (host) => {
      if (throwOnA) { const err = new Error('ENOTFOUND'); err.code = 'ENOTFOUND'; throw err; }
      return wait(a || []);
    },
  };
}

test('CNAME match verifies via "cname", A record is not consulted', async () => {
  const v = createDnsVerifier({ resolver: fakeResolver({ cname: ['musterbau.sites.emha.app.'] }) });
  const r = await v.verifyHost('www.musterbau.de', 'musterbau.sites.emha.app', 'emha.app');
  assert.deepEqual(r, { ok: true, via: 'cname' });
});

test('no CNAME, A record matches the reference IP of the base domain -> ok via "a"', async () => {
  const v = createDnsVerifier({ resolver: fakeResolver({ a: ['203.0.113.9'] }) });
  const r = await v.verifyHost('musterbau.de', 'musterbau.sites.emha.app', 'emha.app');
  assert.equal(r.ok, true);
  assert.equal(r.via, 'a');
  assert.equal(r.ip, '203.0.113.9');
});

test('A record present but does not match the reference IP -> mismatch, not verified', async () => {
  // resolve4 wird zweimal aufgerufen (Referenz-IP der Basisdomain, dann der Kundendomain) -- hier
  // simulieren wir das ueber verschiedene Rueckgabewerte je nach angefragtem Host.
  const resolver = {
    resolveCname: async () => { const e = new Error('ENODATA'); e.code = 'ENODATA'; throw e; },
    resolve4: async (host) => (host === 'emha.app' ? ['203.0.113.9'] : ['198.51.100.1']),
  };
  const v = createDnsVerifier({ resolver });
  const r = await v.verifyHost('musterbau.de', 'musterbau.sites.emha.app', 'emha.app');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'mismatch');
  assert.equal(r.expectedIp, '203.0.113.9');
  assert.deepEqual(r.foundIps, ['198.51.100.1']);
});

test('nothing resolves at all -> not-found', async () => {
  const resolver = {
    resolveCname: async () => { const e = new Error('ENODATA'); e.code = 'ENODATA'; throw e; },
    resolve4: async (host) => {
      if (host === 'emha.app') return ['203.0.113.9'];
      const e = new Error('ENOTFOUND'); e.code = 'ENOTFOUND'; throw e;
    },
  };
  const v = createDnsVerifier({ resolver });
  const r = await v.verifyHost('nirgendwo.de', 'musterbau.sites.emha.app', 'emha.app');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not-found');
});

test('a slow resolver is bounded by the timeout instead of hanging the request', async () => {
  const resolver = fakeResolver({ a: ['203.0.113.9'], delayMs: 50 });
  const v = createDnsVerifier({ resolver, timeoutMs: 10 });
  const r = await v.verifyHost('musterbau.de', 'musterbau.sites.emha.app', 'emha.app');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timeout');
});

test('referenceIp returns the first A record of the base domain', async () => {
  const v = createDnsVerifier({ resolver: fakeResolver({ a: ['203.0.113.9', '203.0.113.10'] }) });
  assert.equal(await v.referenceIp('emha.app'), '203.0.113.9');
});
