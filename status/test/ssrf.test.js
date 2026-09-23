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

test("Audit 2026-09-23: eingebettete private IPv4 in jeder IPv6-Schreibweise wird geblockt", () => {
  for (const ip of [
    "::ffff:a00:1", // 10.0.0.1 hexadezimal
    "::ffff:7f00:1", // 127.0.0.1
    "0:0:0:0:0:ffff:a9fe:a9fe", // 169.254.169.254
    "::127.0.0.1", // IPv4-kompatibel
    "64:ff9b::a00:1", // NAT64
    "64:ff9b::192.168.0.1",
    "2002:a00:1::1", // 6to4 mit 10.0.0.1
    "0:0:0:0:0:0:0:1",
    "::",
    "fe80::1%eth0",
    "febf::1",
    "fd12:3456::1",
    "ff02::1",
  ]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ["::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1", "2a01:239:2c0::1"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
  for (const ip of ["198.18.0.1", "192.0.0.8", "240.0.0.1"]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("Audit 2026-09-23: IPv6-Literal mit Klammern (URL.hostname) wird geprüft", async () => {
  const { resolveGuardedTarget } = require("../lib/ssrf");
  await assert.rejects(resolveGuardedTarget("[::ffff:7f00:1]"), { code: "EBLOCKEDTARGET" });
  await assert.rejects(resolveGuardedTarget("tickets"), { code: "EBLOCKEDTARGET" });
});

test("Audit 2026-09-23: HTTP-Check folgt keiner Weiterleitung auf eine interne Adresse", async () => {
  const { checkHttp } = require("../lib/checkers");
  const { resolveGuardedTarget } = require("../lib/ssrf");
  const calls = [];
  const request = async (url) => {
    calls.push(String(url));
    return {
      statusCode: 302,
      headers: { location: "http://127.0.0.1:2375/containers/json" },
      body: { dump: async () => {}, on: () => {} },
    };
  };
  const resolveTarget = (host) => (host === "kunde.example" ? Promise.resolve("93.184.216.34") : resolveGuardedTarget(host));
  const result = await checkHttp("http://kunde.example/", { keyword: "x" }, { request, resolveTarget });
  assert.equal(result.up, false);
  assert.match(result.detail, /nicht erlaubt/);
  assert.deepEqual(calls, ["http://kunde.example/"]);
});

test("blocks .internal/.local suffixes and this stack's own container names", () => {
  assert.equal(isBlockedHostname("doku.internal"), true);
  assert.equal(isBlockedHostname("printer.local"), true);
  assert.equal(isBlockedHostname("doku"), true);
  assert.equal(isBlockedHostname("postgresql"), true);
  assert.equal(isBlockedHostname("kunde-beispiel.de"), false);
});
