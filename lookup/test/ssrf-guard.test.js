"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isBlockedIp } = require("../lib/ssrf-guard");

test("private, loopback and reserved IPv4 are blocked", () => {
  for (const ip of ["10.0.0.1", "127.0.0.1", "172.18.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "192.0.0.8", "198.18.0.1", "0.0.0.0", "255.255.255.255"]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("public IPv4 is allowed", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "217.154.168.105", "198.20.0.1", "192.0.2.1"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("IPv6 forms that embed a private IPv4 are blocked", () => {
  for (const ip of ["::1", "::", "::ffff:10.0.0.1", "::ffff:a00:1", "::ffff:7f00:1", "::127.0.0.1", "64:ff9b::a00:1", "2002:ac12:5::1", "fe80::1", "fd00::1", "ff02::1"]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("public IPv6 (also with an embedded public IPv4) is allowed", () => {
  for (const ip of ["2a00:1450:4001:80b::200e", "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("anything that is not an IP is refused", () => {
  assert.equal(isBlockedIp("example.org"), true);
  assert.equal(isBlockedIp(""), true);
});
