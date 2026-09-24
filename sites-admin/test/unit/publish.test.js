'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publishVersion, rollbackVersion, MAX_VERSIONS } = require('../../lib/publish');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sites-admin-publish-test-'));
}
function files(map) {
  return Object.entries(map).map(([p, c]) => ({ path: p, content: Buffer.from(c) }));
}
function readCurrent(dataDir, slug, file) {
  return fs.readFileSync(path.join(dataDir, slug, 'current', file), 'utf8');
}

test('MAX_VERSIONS is 3 (retention contract used by the report/UI)', () => {
  assert.equal(MAX_VERSIONS, 3);
});

test('publishVersion writes files, links "current" atomically, and returns publish metadata', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  const entry = {};
  const publish = publishVersion(dataDir, 'kunde', files({ 'index.html': '<h1>v1</h1>' }), entry);
  assert.equal(publish.current, 1);
  assert.equal(publish.lastVersion, 1);
  assert.equal(publish.versions.length, 1);
  assert.equal(readCurrent(dataDir, 'kunde', 'index.html'), '<h1>v1</h1>');
  const link = fs.readlinkSync(path.join(dataDir, 'kunde', 'current'));
  assert.equal(link, path.join('versions', '1'), 'symlink target must be relative (works under any mount path)');
});

test('nested paths inside a version are created', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  publishVersion(dataDir, 'kunde', files({ 'assets/css/style.css': 'body{}' }), {});
  assert.equal(readCurrent(dataDir, 'kunde', 'assets/css/style.css'), 'body{}');
});

test('a second publish increments the version and "current" points at the new one', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  let entry = { publish: publishVersion(dataDir, 'kunde', files({ 'index.html': 'v1' }), {}) };
  entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': 'v2' }), entry);
  assert.equal(entry.publish.current, 2);
  assert.equal(readCurrent(dataDir, 'kunde', 'index.html'), 'v2');
  assert.equal(fs.existsSync(path.join(dataDir, 'kunde', 'versions', '1', 'index.html')), true, 'old version stays on disk (rollback target)');
});

test('retention keeps only the newest MAX_VERSIONS, older version directories are removed', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  let entry = {};
  for (let i = 1; i <= 5; i++) {
    entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': `v${i}` }), entry);
  }
  assert.equal(entry.publish.current, 5);
  assert.deepEqual(entry.publish.versions.map((v) => v.n), [5, 4, 3]);
  for (const n of [1, 2]) {
    assert.equal(fs.existsSync(path.join(dataDir, 'kunde', 'versions', String(n))), false, `version ${n} must be pruned`);
  }
  for (const n of [3, 4, 5]) {
    assert.equal(fs.existsSync(path.join(dataDir, 'kunde', 'versions', String(n))), true, `version ${n} must be kept`);
  }
});

test('rollbackVersion switches "current" to an older, still-present version without touching the version list', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  let entry = {};
  entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': 'v1' }), entry);
  entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': 'v2' }), entry);
  const before = entry.publish.versions;
  entry.publish = rollbackVersion(dataDir, 'kunde', entry, 1);
  assert.equal(entry.publish.current, 1);
  assert.equal(readCurrent(dataDir, 'kunde', 'index.html'), 'v1');
  assert.deepEqual(entry.publish.versions, before, 'rollback never deletes or reorders version history');
});

test('rollbackVersion rejects an unknown version number', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  const entry = { publish: publishVersion(dataDir, 'kunde', files({ 'index.html': 'v1' }), {}) };
  assert.throws(() => rollbackVersion(dataDir, 'kunde', entry, 99), (err) => err.status === 404);
});

test('rollbackVersion rejects a version that was pruned from disk even if it were still listed', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  const entry = { publish: { current: 1, lastVersion: 1, versions: [{ n: 1 }] } };
  // Version 1 nie tatsaechlich geschrieben -- simuliert eine Registry, die von der Platte abweicht.
  assert.throws(() => rollbackVersion(dataDir, 'kunde', entry, 1), (err) => err.status === 410);
});

test('a fresh publish after a rollback becomes current again and supersedes the rolled-back version', () => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  let entry = {};
  entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': 'v1' }), entry);
  entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': 'v2' }), entry);
  entry.publish = rollbackVersion(dataDir, 'kunde', entry, 1);
  entry.publish = publishVersion(dataDir, 'kunde', files({ 'index.html': 'v3' }), entry);
  assert.equal(entry.publish.current, 3);
  assert.deepEqual(entry.publish.versions.map((v) => v.n), [3, 2, 1]);
  assert.equal(readCurrent(dataDir, 'kunde', 'index.html'), 'v3');
});
