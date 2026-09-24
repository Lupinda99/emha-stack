'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFormTokens } = require('../../lib/formtoken');

test('a fresh token is rejected before the minimum fill time has passed (bot speed)', () => {
  let clock = 1_000_000;
  const t = createFormTokens({ now: () => clock, minFillMs: 3000 });
  const token = t.issue('kunde');
  clock += 100; // 100ms later -- far too fast for a human
  const r = t.verify('kunde', token);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'zu-schnell');
});

test('a token becomes valid once the minimum fill time has elapsed', () => {
  let clock = 1_000_000;
  const t = createFormTokens({ now: () => clock, minFillMs: 3000 });
  const token = t.issue('kunde');
  clock += 3001;
  assert.deepEqual(t.verify('kunde', token), { ok: true });
});

test('an expired token (too old) is rejected', () => {
  let clock = 1_000_000;
  const t = createFormTokens({ now: () => clock, minFillMs: 0, maxAgeMs: 1000 });
  const token = t.issue('kunde');
  clock += 1001;
  assert.equal(t.verify('kunde', token).reason, 'abgelaufen');
});

test('a token is single-use: replaying it a second time is rejected', () => {
  let clock = 1_000_000;
  const t = createFormTokens({ now: () => clock, minFillMs: 0 });
  const token = t.issue('kunde');
  clock += 10;
  assert.equal(t.verify('kunde', token).ok, true);
  const r = t.verify('kunde', token);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bereits-verwendet');
});

test('a token issued for one site is not valid for another (bound to the slug)', () => {
  let clock = 1_000_000;
  const t = createFormTokens({ now: () => clock, minFillMs: 0 });
  const token = t.issue('kunde-a');
  clock += 10;
  assert.equal(t.verify('kunde-b', token).ok, false);
});

test('a tampered signature is rejected, malformed tokens never throw', () => {
  let clock = 1_000_000;
  const t = createFormTokens({ now: () => clock, minFillMs: 0 });
  const token = t.issue('kunde');
  const [ts, nonce] = token.split('.');
  clock += 10;
  assert.equal(t.verify('kunde', `${ts}.${nonce}.${'0'.repeat(64)}`).reason, 'signatur');
  assert.equal(t.verify('kunde', '').reason, 'ungueltig');
  assert.equal(t.verify('kunde', 'nur-ein-teil').reason, 'ungueltig');
  assert.equal(t.verify('kunde', 'a'.repeat(400)).reason, 'ungueltig');
  assert.equal(t.verify('kunde', undefined).reason, 'ungueltig');
});
