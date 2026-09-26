"use strict";
// Review-Nachbesserung Härtung Welle 2: Reservierungs-Sperre, IPv6-Kürzung, Download-Recht.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const t = require("../../lib/transfer");
const { canViewShare } = require("../../lib/permissions");

const GB = 1024 ** 3;

test("expireSessions: Sitzung ohne Fortschritt verfällt nach idleMs und gibt ihre Reservierung frei", () => {
  const now = 10 * 3600e3;
  const pending = new Map([
    ["idle", { shareId: "s", declaredSize: 10 * GB, createdAt: now - 31 * 60e3, lastProgressAt: now - 31 * 60e3, tmpPath: "/tmp/idle" }],
    ["active", { shareId: "s", declaredSize: GB, createdAt: now - 5 * 3600e3, lastProgressAt: now - 60e3, tmpPath: "/tmp/active" }],
    ["busy", { shareId: "s", declaredSize: GB, createdAt: now - 3600e3, lastProgressAt: now - 3600e3, busy: true }],
    ["old", { shareId: "s", declaredSize: GB, createdAt: now - 25 * 3600e3, lastProgressAt: now - 60e3, tmpPath: "/tmp/old" }],
  ]);
  const removed = t.expireSessions(pending, { now, idleMs: 30 * 60e3, maxAgeMs: 24 * 3600e3 });
  assert.deepEqual(removed.map((u) => u.tmpPath).sort(), ["/tmp/idle", "/tmp/old"]);
  assert.deepEqual([...pending.keys()].sort(), ["active", "busy"]);
  assert.equal(t.reservedBytes(pending), 2 * GB);
});

test("requestRoomLeft: Link ohne maxTotalSize reserviert höchstens pendingCap gleichzeitig", () => {
  const entry = { id: "s", maxFiles: 200, maxTotalSize: null, files: [{ size: 50 * GB }] };
  const pending = new Map([
    ["a", { shareId: "s", declaredSize: 10 * GB }],
    ["b", { shareId: "s", declaredSize: 10 * GB }],
    ["x", { shareId: "other", declaredSize: 10 * GB }],
  ]);
  // Fertige Dateien zählen nicht gegen den Deckel, nur offene Sitzungen dieses Links.
  assert.equal(t.requestRoomLeft(entry, pending, { maxTotal: 100 * GB, pendingCap: 25 * GB }).bytesLeft, 5 * GB);
  pending.set("c", { shareId: "s", declaredSize: 10 * GB });
  assert.equal(t.requestRoomLeft(entry, pending, { maxTotal: 100 * GB, pendingCap: 25 * GB }).bytesLeft, 0);
  // Mit eigenem maxTotalSize gilt dessen Rechnung, nicht der Deckel.
  const own = { ...entry, maxTotalSize: 200 * GB };
  assert.equal(t.requestRoomLeft(own, pending, { maxTotal: 100 * GB, pendingCap: 25 * GB }).bytesLeft, 120 * GB);
});

test("truncateIp: verkürzte IPv6 wird erst expandiert, dann auf /48 gekürzt", () => {
  assert.equal(t.truncateIp("2001:db8::1"), "2001:db8:0::/48");
  assert.equal(t.truncateIp("2001:0db8:0000:0042::7"), "2001:db8:0::/48");
  assert.equal(t.truncateIp("::1"), "0:0:0::/48");
  assert.equal(t.truncateIp("2001:db8:abcd:12:0:0:0:1"), "2001:db8:abcd::/48");
  assert.equal(t.truncateIp("2001::db8::1"), "");
  assert.equal(t.truncateIp("2001:zz8::1"), "");
});

test("canViewShare: Download-Recht gleich der Liste — fremde-verwalten allein reicht nicht", () => {
  const entry = { createdBy: "anna@example.test" };
  assert.equal(canViewShare(entry, "anna@example.test", { seeAll: false }), true);
  assert.equal(canViewShare(entry, "bernd@example.test", { seeAll: false }), false);
  assert.equal(canViewShare(entry, "bernd@example.test", { seeAll: true }), true);
  assert.equal(canViewShare(null, "anna@example.test", { seeAll: true }), false);
});
