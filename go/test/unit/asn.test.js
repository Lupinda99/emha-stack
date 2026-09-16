const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { loadAsnDb, lookupAsn, classifyOrg, ipToBigInt } = require("../../lib/asn");

const tmp = path.join(os.tmpdir(), "ip2asn-test.tsv");
fs.writeFileSync(
  tmp,
  [
    "1.0.0.0\t1.0.0.255\t13335\tUS\tCLOUDFLARENET",
    "8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
    "9.9.9.0\t9.9.9.255\t0\tNone\tNot routed",
    "217.154.0.0\t217.154.255.255\t8560\tDE\tIONOS-AS This is the joint network of IONOS",
    "2a00:1450::\t2a00:1450:ffff:ffff:ffff:ffff:ffff:ffff\t15169\tIE\tGOOGLE",
    "91.90.40.0\t91.90.47.255\t9009\tGB\tM247 Europe SRL",
  ].join("\n")
);

test("ipToBigInt handles v4 and v6", () => {
  assert.equal(ipToBigInt("1.0.0.1"), 16777217n);
  assert.equal(ipToBigInt("::1"), 1n);
  assert.equal(ipToBigInt("2a00:1450::5"), (0x2a00n << 112n) + (0x1450n << 96n) + 5n);
  assert.equal(ipToBigInt("not-an-ip"), null);
});

test("lookup finds v4 range and classifies hosting", () => {
  loadAsnDb(tmp);
  assert.deepEqual(lookupAsn("1.0.0.7"), { asn: 13335, org: "CLOUDFLARENET", type: "hosting" });
  assert.deepEqual(lookupAsn("8.8.8.8"), { asn: 15169, org: "GOOGLE", type: "hosting" });
});

test("lookup finds v6 range", () => {
  loadAsnDb(tmp);
  assert.equal(lookupAsn("2a00:1450:4001:80b::200e").asn, 15169);
});

test("isp, vpn, unrouted, unknown, mapped v4", () => {
  loadAsnDb(tmp);
  assert.equal(lookupAsn("217.154.168.105").type, "isp");
  assert.equal(lookupAsn("91.90.41.1").type, "vpn");
  assert.equal(lookupAsn("9.9.9.9"), null);
  assert.equal(lookupAsn("5.5.5.5"), null);
  assert.equal(lookupAsn("::ffff:8.8.8.8").asn, 15169);
});

test("classifyOrg", () => {
  assert.equal(classifyOrg(1, "Deutsche Telekom AG"), "isp");
  assert.equal(classifyOrg(1, "Hetzner Online GmbH"), "hosting");
  assert.equal(classifyOrg(1, "Proton AG"), "vpn");
  assert.equal(classifyOrg(212238, "Datacamp Limited"), "vpn");
  assert.equal(classifyOrg(1, ""), "unknown");
});
