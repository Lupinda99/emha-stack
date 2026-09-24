'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHost, isValidDomainHost, isOwnDomain, counterpartHost, domainOwner } = require('../../lib/domain');

test('normalizeHost lowercases, trims and strips a trailing dot', () => {
  assert.equal(normalizeHost(' WWW.Kunde.DE. '), 'www.kunde.de');
  assert.equal(normalizeHost(undefined), '');
});

test('isValidDomainHost requires at least one dot and valid labels', () => {
  assert.equal(isValidDomainHost('www.kunde.de'), true);
  assert.equal(isValidDomainHost('kunde.de'), true);
  assert.equal(isValidDomainHost('a.b.c.kunde.de'), true);
  assert.equal(isValidDomainHost('localhost'), false, 'no dot');
  assert.equal(isValidDomainHost('-kunde.de'), false, 'leading hyphen');
  assert.equal(isValidDomainHost('kunde-.de'), false, 'trailing hyphen');
  assert.equal(isValidDomainHost(''), false);
  assert.equal(isValidDomainHost(null), false);
  assert.equal(isValidDomainHost('kunde .de'), false, 'space');
  assert.equal(isValidDomainHost('a'.repeat(64) + '.de'), false, 'label too long');
});

test('isOwnDomain rejects the base domain and any of its subdomains', () => {
  assert.equal(isOwnDomain('emha.app', 'emha.app'), true);
  assert.equal(isOwnDomain('sites.emha.app', 'emha.app'), true);
  assert.equal(isOwnDomain('musterbau.sites.emha.app', 'emha.app'), true);
  assert.equal(isOwnDomain('www.kunde.de', 'emha.app'), false);
  assert.equal(isOwnDomain('notemha.app', 'emha.app'), false, 'suffix match without dot must not count');
});

test('counterpartHost toggles apex <-> www', () => {
  assert.equal(counterpartHost('www.kunde.de'), 'kunde.de');
  assert.equal(counterpartHost('kunde.de'), 'www.kunde.de');
  assert.equal(counterpartHost('www.shop.kunde.de'), 'shop.kunde.de');
});

test('domainOwner finds a host already used as primary or redirect domain by another client, excludes the given slug', () => {
  // Slugs muessen >=2 Zeichen haben (isValidSlug) -- getEntry lehnt einen einzelnen Buchstaben
  // sonst schon vor dem Nachschlagen ab.
  const registry = {
    kunde1: { customDomain: { host: 'www.eins.de', redirectHost: 'eins.de' } },
    kunde2: { customDomain: { host: 'www.zwei.de', redirectHost: null } },
    kunde3: {},
  };
  assert.equal(domainOwner(registry, 'www.eins.de'), 'kunde1');
  assert.equal(domainOwner(registry, 'eins.de'), 'kunde1', 'redirect domain also counts as owned');
  assert.equal(domainOwner(registry, 'www.eins.de', 'kunde1'), null, 'editing your own entry is not a conflict');
  assert.equal(domainOwner(registry, 'www.nirgends.de'), null);
  assert.equal(domainOwner(registry, 'WWW.EINS.DE'), 'kunde1', 'case-insensitive');
});
