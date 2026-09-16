const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isBlockedIp, isBlockedHostname } = require("../lib/ssrf");

test("blocks private IPv4 ranges", () => {
  for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0"]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("allows public IPv4 addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "217.154.168.105"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("blocks IPv6 loopback, link-local and unique-local, allows public", () => {
  assert.equal(isBlockedIp("::1"), true);
  assert.equal(isBlockedIp("fe80::1"), true);
  assert.equal(isBlockedIp("fc00::1"), true);
  assert.equal(isBlockedIp("2606:4700:4700::1111"), false);
});

test("blocks IPv4-mapped IPv6 private addresses", () => {
  assert.equal(isBlockedIp("::ffff:10.0.0.5"), true);
  assert.equal(isBlockedIp("::ffff:8.8.8.8"), false);
});

test("blocks .internal/.local suffixes and this stack's own container names", () => {
  assert.equal(isBlockedHostname("doku.internal"), true);
  assert.equal(isBlockedHostname("printer.local"), true);
  assert.equal(isBlockedHostname("doku"), true);
  assert.equal(isBlockedHostname("postgresql"), true);
  assert.equal(isBlockedHostname("kunde-beispiel.de"), false);
});
