'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isValidSlug, slugFromHost } = require('../../lib/registry');

test('isValidSlug accepts lowercase alnum and hyphen', () => {
  assert.equal(isValidSlug('kunde-xy'), true);
  assert.equal(isValidSlug('kunde123'), true);
});

test('isValidSlug rejects uppercase, dots, empty, traversal', () => {
  assert.equal(isValidSlug('Kunde'), false);
  assert.equal(isValidSlug('kunde.xy'), false);
  assert.equal(isValidSlug(''), false);
  assert.equal(isValidSlug('../etc'), false);
});

test('slugFromHost strips suffix, lowercases, validates', () => {
  assert.equal(slugFromHost('kunde-xy.sites.emha.app', '.sites.emha.app'), 'kunde-xy');
  assert.equal(slugFromHost('KUNDE-XY.sites.emha.app', '.sites.emha.app'), 'kunde-xy');
});

test('slugFromHost rejects wrong suffix, traversal, non-string input', () => {
  assert.equal(slugFromHost('evil.com', '.sites.emha.app'), null);
  assert.equal(slugFromHost('../../etc.sites.emha.app', '.sites.emha.app'), null);
  assert.equal(slugFromHost(undefined, '.sites.emha.app'), null);
  assert.equal(slugFromHost('a.sites.emha.app', ''), null);
});
