'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, parseBasicAuth } = require('../../lib/auth');

test('hashPassword produces a verifiable hash', () => {
  const stored = hashPassword('correct horse battery staple');
  assert.equal(verifyPassword('correct horse battery staple', stored), true);
  assert.equal(verifyPassword('wrong password', stored), false);
});

test('verifyPassword rejects malformed stored values', () => {
  assert.equal(verifyPassword('x', 'not-a-hash'), false);
  assert.equal(verifyPassword('x', ''), false);
  assert.equal(verifyPassword('x', null), false);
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
