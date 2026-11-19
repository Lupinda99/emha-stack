"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const es = require("@emha/stack-core/email-security");

test("parseSpfRecord: simple record with -all", () => {
  const r = es.parseSpfRecord("v=spf1 include:_spf.example.com -all");
  assert.equal(r.valid, true);
  assert.equal(r.allQualifier, "-");
  assert.equal(r.mechanisms.some((m) => m.type === "include" && m.value === "_spf.example.com"), true);
});

test("parseSpfRecord: +all is parsed as dangerous pass qualifier", () => {
  const r = es.parseSpfRecord("v=spf1 a mx +all");
  assert.equal(r.allQualifier, "+");
});

test("parseSpfRecord: missing all mechanism", () => {
  const r = es.parseSpfRecord("v=spf1 include:_spf.example.com");
  assert.equal(r.allQualifier, null);
});

test("resolveSpfChain + evaluateSpf: counts nested includes and flags >10 lookups", async () => {
  // Build a chain of 11 includes: example.com -> c0 -> c1 -> ... -> c10 (each with -all)
  const records = new Map();
  records.set("example.com", ["v=spf1 include:c0.example.com -all"]);
  for (let i = 0; i < 11; i++) {
    const next = i < 10 ? `include:c${i + 1}.example.com` : "";
    records.set(`c${i}.example.com`, [`v=spf1 ${next} -all`.trim()]);
  }
  const resolver = {
    resolveTxt: async (domain) => {
      if (!records.has(domain)) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
      return records.get(domain).map((s) => [s]);
    },
  };
  const state = await es.resolveSpfChain("example.com", resolver);
  const result = es.evaluateSpf(state);
  assert.equal(result.found, true);
  assert.ok(result.lookupCount > 10);
  assert.equal(result.status, "fail");
  assert.ok(result.issues.some((i) => i.includes("10-Lookup-Grenze")));
});

test("resolveSpfChain: detects redirect loop without infinite recursion", async () => {
  const records = new Map();
  records.set("a.example.com", ["v=spf1 redirect=b.example.com"]);
  records.set("b.example.com", ["v=spf1 redirect=a.example.com"]);
  const resolver = {
    resolveTxt: async (domain) => records.get(domain).map((s) => [s]),
  };
  const state = await es.resolveSpfChain("a.example.com", resolver);
  assert.ok(state.issues.some((i) => i.includes("Schleife")));
});

test("evaluateSpf: no record found at all", () => {
  const result = es.evaluateSpf({ lookups: 0, issues: ["Kein SPF-Eintrag bei example.com gefunden"], top: null });
  assert.equal(result.found, false);
  assert.equal(result.status, "fail");
});

test("parseDkimRecord: detects empty public key (revoked)", () => {
  const r = es.parseDkimRecord("v=DKIM1; k=rsa; p=");
  assert.equal(r.hasPublicKey, false);
});

test("parseDkimRecord: detects present public key", () => {
  const r = es.parseDkimRecord("v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC...");
  assert.equal(r.hasPublicKey, true);
});

test("evaluateDkim: none found is informational, not a hard fail", () => {
  const r = es.evaluateDkim([], es.COMMON_DKIM_SELECTORS);
  assert.equal(r.found, false);
  assert.equal(r.status, "info");
});

test("parseDmarcRecord: parses all fields", () => {
  const r = es.parseDmarcRecord("v=DMARC1; p=quarantine; pct=50; rua=mailto:dmarc@example.com; adkim=s");
  assert.equal(r.p, "quarantine");
  assert.equal(r.pct, 50);
  assert.equal(r.rua, "mailto:dmarc@example.com");
  assert.equal(r.adkim, "s");
});

test("evaluateDmarc: p=none warns and missing rua adds issue", () => {
  const r = es.evaluateDmarc("v=DMARC1; p=none");
  assert.equal(r.status, "warn");
  assert.ok(r.issues.some((i) => i.includes("rua")));
});

test("evaluateDmarc: p=reject with full rollout is ok", () => {
  const r = es.evaluateDmarc("v=DMARC1; p=reject; pct=100; rua=mailto:dmarc@example.com");
  assert.equal(r.status, "ok");
});

test("evaluateDmarc: not found is a fail", () => {
  const r = es.evaluateDmarc(null);
  assert.equal(r.found, false);
  assert.equal(r.status, "fail");
});

test("parseMtaStsPolicyFile: parses mode and mx list", () => {
  const p = es.parseMtaStsPolicyFile("version: STSv1\nmode: enforce\nmx: mail.example.com\nmx: mail2.example.com\nmax_age: 604800\n");
  assert.equal(p.mode, "enforce");
  assert.deepEqual(p.mx, ["mail.example.com", "mail2.example.com"]);
  assert.equal(p.maxAge, 604800);
});

test("evaluateMtaSts: enforce mode is ok, testing is warn", () => {
  const okResult = es.evaluateMtaSts("v=STSv1; id=123", { mode: "enforce" }, null);
  assert.equal(okResult.status, "ok");
  const testingResult = es.evaluateMtaSts("v=STSv1; id=123", { mode: "testing" }, null);
  assert.equal(testingResult.status, "warn");
});

test("evaluateBimi: warns when DMARC policy is not enforced", () => {
  const r = es.evaluateBimi("v=BIMI1; l=https://example.com/logo.svg", "none");
  assert.equal(r.status, "warn");
});

test("evaluateBimi: ok when DMARC is quarantine/reject", () => {
  const r = es.evaluateBimi("v=BIMI1; l=https://example.com/logo.svg", "reject");
  assert.equal(r.status, "ok");
});
