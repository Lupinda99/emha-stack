'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isValidSlug, slugFromHost, loadRegistry, getEntry, endsWithSuffix, findCustomDomain } = require('../../lib/registry');

test('isValidSlug accepts lowercase alnum and hyphen', () => {
  assert.equal(isValidSlug('kunde-xy'), true);
  assert.equal(isValidSlug('kunde123'), true);
  assert.equal(isValidSlug('a1'), true);
  assert.equal(isValidSlug('a' + '-'.repeat(62)), true);
});

test('isValidSlug rejects uppercase, dots, empty, traversal, leading hyphen, too short/long', () => {
  assert.equal(isValidSlug('Kunde'), false);
  assert.equal(isValidSlug('kunde.xy'), false);
  assert.equal(isValidSlug(''), false);
  assert.equal(isValidSlug('a'), false);
  assert.equal(isValidSlug('-kunde'), false);
  assert.equal(isValidSlug('../etc'), false);
  assert.equal(isValidSlug('a'.repeat(64)), false);
  assert.equal(isValidSlug(null), false);
  assert.equal(isValidSlug(42), false);
});

test('isValidSlug rejects __proto__ (underscore); constructor is filtered by getEntry', () => {
  assert.equal(isValidSlug('__proto__'), false);
  assert.equal(isValidSlug('__defineGetter__'), false);
  // syntaktisch ein gueltiger Slug -- der Schutz dagegen ist Object.hasOwn in getEntry
  assert.equal(isValidSlug('constructor'), true);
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
  assert.equal(slugFromHost('__proto__.sites.emha.app', '.sites.emha.app'), null);
});

test('getEntry only returns own, object-valued entries for valid slugs', () => {
  const registry = { kunde: { label: 'Kunde' }, kaputt: 'string', leer: null };
  assert.deepEqual(getEntry(registry, 'kunde'), { label: 'Kunde' });
  assert.equal(getEntry(registry, 'kaputt'), null);
  assert.equal(getEntry(registry, 'leer'), null);
  assert.equal(getEntry(registry, 'fehlt'), null);
  assert.equal(getEntry(registry, 'constructor'), null, 'inherited Object.prototype.constructor');
  assert.equal(getEntry(registry, '__proto__'), null);
  assert.equal(getEntry(registry, 'hasownproperty'), null);
  assert.equal(getEntry(registry, 'Kunde'), null, 'invalid slug is rejected before lookup');
  assert.equal(getEntry(null, 'kunde'), null);
});

test('loadRegistry returns {} for a genuinely missing file (never seen a good state yet)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-test-'));
  assert.deepEqual(loadRegistry(dir), {});
});

// Review-Nachbesserung (MITTEL): ein Parse-/Lesefehler darf NICHT mehr wie "keine Kunden" wirken,
// wenn dieser Prozess vorher schon einen guten Stand gesehen hat — sonst waeren alle
// Kundenwebsites fuer die Dauer des Fehlers unsichtbar (404, kein Zertifikat mehr).
test('loadRegistry falls back to the last good state on a parse error / wrong shape, once one was seen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-test-'));
  fs.writeFileSync(path.join(dir, 'registry.json'), '{"kunde-a":{"label":"A"}}');
  const good = loadRegistry(dir);
  assert.deepEqual(getEntry(good, 'kunde-a'), { label: 'A' });

  fs.writeFileSync(path.join(dir, 'registry.json'), 'kein json{{{');
  const afterCorrupt = loadRegistry(dir);
  assert.deepEqual(getEntry(afterCorrupt, 'kunde-a'), { label: 'A' }, 'muss auf den letzten guten Stand zurückfallen, nicht auf {}');

  fs.writeFileSync(path.join(dir, 'registry.json'), '[1,2]');
  const afterWrongShape = loadRegistry(dir);
  assert.deepEqual(getEntry(afterWrongShape, 'kunde-a'), { label: 'A' }, 'gilt auch für eine falsche Form (Array statt Objekt)');
});

test('loadRegistry keeps a separate last-good state per dataDir (DATA_DIR vs. DELEGATE_DATA_DIR dürfen sich nicht vermischen)', () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-test-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-test-b-'));
  fs.writeFileSync(path.join(dirA, 'registry.json'), '{"nur-a":{"label":"A"}}');
  fs.writeFileSync(path.join(dirB, 'registry.json'), '{"nur-b":{"label":"B"}}');
  loadRegistry(dirA);
  loadRegistry(dirB);

  fs.writeFileSync(path.join(dirA, 'registry.json'), 'kaputt');
  const fallbackA = loadRegistry(dirA);
  assert.deepEqual(getEntry(fallbackA, 'nur-a'), { label: 'A' });
  assert.equal(getEntry(fallbackA, 'nur-b'), null, 'darf nie auf den Stand des ANDEREN Verzeichnisses zurückfallen');
});

test('loadRegistry: __proto__/constructor bleiben ueber getEntry() unsichtbar, JSON.parse pollutet den Prototyp nicht', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-test-'));
  fs.writeFileSync(path.join(dir, 'registry.json'), '{"__proto__":{"passwordHash":"x"},"ok":{"label":"OK"}}');
  const registry = loadRegistry(dir);
  assert.equal(Object.getPrototypeOf(registry), Object.prototype, 'JSON.parse must not pollute the prototype');
  assert.equal(getEntry(registry, '__proto__'), null);
  assert.deepEqual(getEntry(registry, 'ok'), { label: 'OK' });
  assert.equal(({}).passwordHash, undefined);
});

test('endsWithSuffix: only true when the host literally ends with the suffix', () => {
  assert.equal(endsWithSuffix('a.sites.emha.app', '.sites.emha.app'), true);
  assert.equal(endsWithSuffix('a.sites.emha.app.evil.com', '.sites.emha.app'), false);
  assert.equal(endsWithSuffix('evil.com', '.sites.emha.app'), false);
  assert.equal(endsWithSuffix('a.sites.emha.app', ''), false, 'empty suffix never matches');
  assert.equal(endsWithSuffix(undefined, '.sites.emha.app'), false);
});

test('findCustomDomain: only a verified host or redirectHost resolves, unverified/missing never do', () => {
  const registry = {
    kunde: { customDomain: { host: 'www.kunde.de', hostVerified: true, redirectHost: 'kunde.de', redirectVerified: false } },
    andere: { customDomain: { host: 'www.andere.de', hostVerified: false } },
    ohne: {},
  };
  assert.deepEqual(findCustomDomain(registry, 'www.kunde.de'), { slug: 'kunde', kind: 'primary' });
  assert.equal(findCustomDomain(registry, 'kunde.de'), null, 'redirectHost not yet verified');
  assert.equal(findCustomDomain(registry, 'www.andere.de'), null, 'host not verified');
  assert.equal(findCustomDomain(registry, 'nirgendwo.de'), null);
  assert.equal(findCustomDomain(registry, 'WWW.KUNDE.DE').slug, 'kunde', 'case-insensitive');
});

test('findCustomDomain: a verified redirectHost resolves with kind "redirect" and the primary host as target', () => {
  const registry = {
    kunde: { customDomain: { host: 'www.kunde.de', hostVerified: true, redirectHost: 'kunde.de', redirectVerified: true } },
  };
  assert.deepEqual(findCustomDomain(registry, 'kunde.de'), { slug: 'kunde', kind: 'redirect', target: 'www.kunde.de' });
});

test('findCustomDomain never mistakes a __proto__ entry for a real registration', () => {
  const registry = JSON.parse('{"__proto__":{"customDomain":{"host":"evil.de","hostVerified":true}},"ok":{}}');
  assert.equal(findCustomDomain(registry, 'evil.de'), null);
});
