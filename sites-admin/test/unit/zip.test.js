'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readZip, safeRelativePath, ALLOWED_EXT } = require('../../lib/zip');
const { buildZip } = require('./zip-builder');

const LIMITS = { maxEntries: 100, maxTotalBytes: 10 * 1024 * 1024, maxEntryBytes: 5 * 1024 * 1024, allowedExt: ALLOWED_EXT };

test('readZip extracts a plain archive (store + deflate)', () => {
  const buf = buildZip([
    { name: 'index.html', content: Buffer.from('<h1>hi</h1>'), method: 'deflate' },
    { name: 'assets/style.css', content: Buffer.from('body{color:red}'), method: 'store' },
  ]);
  const files = readZip(buf, LIMITS);
  assert.equal(files.length, 2);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f.content.toString('utf8')]));
  assert.equal(byPath['index.html'], '<h1>hi</h1>');
  assert.equal(byPath['assets/style.css'], 'body{color:red}');
});

test('directory entries (trailing slash) are skipped, not extracted', () => {
  const buf = buildZip([
    { name: 'assets/', content: Buffer.alloc(0) },
    { name: 'assets/a.png', content: Buffer.from('x') },
  ]);
  const files = readZip(buf, LIMITS);
  assert.deepEqual(files.map((f) => f.path), ['assets/a.png']);
});

test('zip slip: ../ escaping the root is rejected', () => {
  const buf = buildZip([{ name: '../../etc/passwd', content: Buffer.from('x') }]);
  assert.throws(() => readZip(buf, LIMITS), /Unzulässiger Pfad/);
});

test('zip slip: absolute path and Windows drive letter are rejected', () => {
  assert.throws(() => readZip(buildZip([{ name: '/etc/passwd', content: Buffer.from('x') }]), LIMITS), /Unzulässiger Pfad/);
  assert.throws(() => readZip(buildZip([{ name: 'C:\\evil.html', content: Buffer.from('x') }]), LIMITS), /Unzulässiger Pfad/);
});

test('safeRelativePath: internal ../ that stays within the root is normalized, not rejected', () => {
  assert.equal(safeRelativePath('a/../b/index.html'), 'b/index.html');
  assert.equal(safeRelativePath('a/b/../../c.html'), 'c.html');
});

test('symlink entries are rejected', () => {
  const buf = buildZip([{ name: 'evil-link', content: Buffer.from('/etc/passwd'), symlink: true }]);
  assert.throws(() => readZip(buf, LIMITS), /Symlinks sind nicht erlaubt/);
});

test('disallowed file type is rejected', () => {
  const buf = buildZip([{ name: 'shell.php', content: Buffer.from('<?php system($_GET[0]); ?>') }]);
  assert.throws(() => readZip(buf, LIMITS), /Dateityp nicht erlaubt/);
});

test('a file without any extension is rejected', () => {
  const buf = buildZip([{ name: 'LICENSE', content: Buffer.from('MIT') }]);
  assert.throws(() => readZip(buf, LIMITS), /Dateityp nicht erlaubt/);
});

test('a single entry over maxEntryBytes is rejected', () => {
  const buf = buildZip([{ name: 'big.html', content: Buffer.alloc(1000) }]);
  assert.throws(() => readZip(buf, { ...LIMITS, maxEntryBytes: 10 }), /zu groß/);
});

test('the archive total over maxTotalBytes is rejected', () => {
  const buf = buildZip([
    { name: 'a.html', content: Buffer.alloc(600) },
    { name: 'b.html', content: Buffer.alloc(600) },
  ]);
  assert.throws(() => readZip(buf, { ...LIMITS, maxEntryBytes: 1000, maxTotalBytes: 1000 }), /insgesamt zu groß/);
});

test('more entries than maxEntries is rejected', () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.html`, content: Buffer.from('x') }));
  assert.throws(() => readZip(buildZip(entries), { ...LIMITS, maxEntries: 3 }), /Höchstens 3 Dateien/);
});

test('a claimed uncompressed size that does not match the real content is rejected', () => {
  // Deflate-Daten manuell auf eine falsche uncompSize zeigen lassen (Header-Faelschung).
  const buf = buildZip([{ name: 'a.html', content: Buffer.from('hello world'), method: 'store' }]);
  // uncompSize steht sowohl im lokalen als auch im zentralen Header an Offset 22 bzw. 24 -- hier
  // grob nach der Signatur suchen und den Wert veraendern, um eine Faelschung zu simulieren.
  const patched = Buffer.from(buf);
  const localSig = patched.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  patched.writeUInt32LE(999, localSig + 22);
  const centralSig = patched.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  patched.writeUInt32LE(999, centralSig + 24);
  assert.throws(() => readZip(patched, LIMITS), /Größe stimmt nicht/);
});

test('not a ZIP file at all is rejected', () => {
  assert.throws(() => readZip(Buffer.from('not a zip'), LIMITS), /Keine gültige ZIP-Datei/);
});

test('an empty archive (no files) is rejected', () => {
  const buf = buildZip([]);
  assert.throws(() => readZip(buf, LIMITS), /keine Dateien/);
});
