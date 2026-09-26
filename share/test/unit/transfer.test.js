"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const t = require("../../lib/transfer");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);

test("reservedBytes: laufende Sitzungen zählen mit angekündigter Größe, nicht mit Empfangenem", () => {
  const pending = new Map([
    ["a", { shareId: "s1", declaredSize: 10e9, receivedBytes: 0 }],
    ["b", { shareId: "s2", declaredSize: 5, receivedBytes: 5 }],
  ]);
  assert.equal(t.reservedBytes(pending), 10e9 + 5);
  assert.equal(t.reservedBytes(pending, { shareId: "s2" }), 5);
  assert.equal(t.reservedBytes(pending, { exceptUploadId: "a" }), 5);
});

test("requestRoomLeft: offene Sitzungen derselben Anfrage verbrauchen Dateien und Bytes", () => {
  const entry = { id: "s1", maxFiles: 2, maxTotalSize: 100, files: [{ size: 30 }] };
  const pending = new Map([
    ["u1", { shareId: "s1", declaredSize: 50 }],
    ["u2", { shareId: "other", declaredSize: 1000 }],
  ]);
  assert.deepEqual(t.requestRoomLeft(entry, pending, { maxTotal: 999 }), { filesLeft: 0, bytesLeft: 20 });
  assert.deepEqual(t.requestRoomLeft(entry, pending, { maxTotal: 999, exceptUploadId: "u1" }), { filesLeft: 1, bytesLeft: 70 });
  const open = { id: "s1", maxFiles: null, maxTotalSize: null, files: [] };
  assert.deepEqual(t.requestRoomLeft(open, pending, { maxTotal: 999 }), { filesLeft: Infinity, bytesLeft: 999 });
});

test("previewType: nur was die Kopfbytes bestätigen, Text immer als text/plain", () => {
  assert.equal(t.previewType("image/png", PNG), "image/png");
  assert.equal(t.previewType("image/png", Buffer.from("<svg onload=alert(1)>")), null);
  assert.equal(t.previewType("image/jpeg", Buffer.from("<html><script>")), null);
  assert.equal(t.previewType("application/pdf", Buffer.from("%PDF-1.7\n")), "application/pdf");
  assert.equal(t.previewType("application/pdf", Buffer.from("<html>")), null);
  assert.equal(t.previewType("text/html", Buffer.from("<script>")), "text/plain; charset=utf-8");
  assert.equal(t.previewType("image/svg+xml", Buffer.from("<svg>")), null);
  assert.equal(t.previewType("", PNG), null);
});

test("truncateIp: IPv4 auf /24, IPv6 auf /48, sonst leer", () => {
  assert.equal(t.truncateIp("203.0.113.77"), "203.0.113.0/24");
  assert.equal(t.truncateIp("::ffff:198.51.100.9"), "198.51.100.0/24");
  assert.equal(t.truncateIp("2001:db8:abcd:12::1"), "2001:db8:abcd::/48");
  assert.equal(t.truncateIp(""), "");
  assert.equal(t.truncateIp("unknown"), "");
});

test("uaFamily: nur die Familie, nie der volle User-Agent", () => {
  assert.equal(t.uaFamily("Mozilla/5.0 ... Chrome/126.0 Safari/537.36 Edg/126.0"), "Edge");
  assert.equal(t.uaFamily("Mozilla/5.0 ... Firefox/128.0"), "Firefox");
  assert.equal(t.uaFamily("curl/8.5.0"), "Skript");
  assert.equal(t.uaFamily(""), "");
});

test("appendEvent: kappt auf die letzten max Einträge", () => {
  const entry = {};
  for (let i = 0; i < 5; i++) t.appendEvent(entry, { type: "download", n: i }, { now: i, max: 3 });
  assert.deepEqual(entry.events.map((e) => e.n), [2, 3, 4]);
  assert.equal(entry.events[0].at, 2);
});

test("sweepTmpDir: entfernt verwaiste Teildateien, lässt aktive und junge liegen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-tmp-"));
  const old = path.join(dir, "old");
  const active = path.join(dir, "active");
  const young = path.join(dir, "young");
  for (const p of [old, active, young]) fs.writeFileSync(p, "x");
  const past = (Date.now() - 2 * 86400e3) / 1000;
  fs.utimesSync(old, past, past);
  fs.utimesSync(active, past, past);
  assert.equal(t.sweepTmpDir(dir, new Set([active]), { minAgeMs: 86400e3 }), 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["active", "young"]);
  // Beim Start (minAgeMs 0, keine aktiven Sitzungen): alles weg.
  assert.equal(t.sweepTmpDir(dir, new Set()), 2);
  assert.equal(t.sweepTmpDir(path.join(dir, "fehlt"), new Set()), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
