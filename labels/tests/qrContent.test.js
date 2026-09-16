const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  clean,
  buildWifiQrContent,
  buildVcardQrContent,
  isHttpUrl,
} = require("../lib/qrContent");

test("clean trims and caps length", () => {
  assert.equal(clean("  hi  "), "hi");
  assert.equal(clean("x".repeat(200)).length, 120);
  assert.equal(clean(null), "");
});

test("buildWifiQrContent escapes special characters in SSID and password", () => {
  const content = buildWifiQrContent({ ssid: "Office;Net", password: "p:a,ss\\w", encryption: "WPA", hidden: false });
  assert.equal(content, "WIFI:T:WPA;S:Office\\;Net;P:p\\:a\\,ss\\\\w;;");
});

test("buildWifiQrContent omits password for open networks", () => {
  const content = buildWifiQrContent({ ssid: "Guest", password: "ignored", encryption: "nopass", hidden: false });
  assert.equal(content, "WIFI:T:nopass;S:Guest;;");
});

test("buildWifiQrContent adds hidden flag", () => {
  const content = buildWifiQrContent({ ssid: "Hidden", password: "x", encryption: "WPA", hidden: true });
  assert.match(content, /;H:true;;$/);
});

test("buildWifiQrContent defaults unknown encryption to WPA", () => {
  const content = buildWifiQrContent({ ssid: "S", password: "p", encryption: "bogus", hidden: false });
  assert.match(content, /^WIFI:T:WPA;/);
});

test("buildVcardQrContent produces minimal valid vCard 3.0", () => {
  const content = buildVcardQrContent({ name: "Max Muster", company: "ACME", phone: "+49 1", email: "m@x.de" });
  assert.match(content, /^BEGIN:VCARD\nVERSION:3\.0\n/);
  assert.match(content, /FN:Max Muster/);
  assert.match(content, /ORG:ACME/);
  assert.match(content, /END:VCARD$/);
});

test("buildVcardQrContent omits empty optional fields", () => {
  const content = buildVcardQrContent({ name: "Max", company: "", phone: "", email: "" });
  assert.ok(!content.includes("ORG:"));
  assert.ok(!content.includes("TEL:"));
  assert.ok(!content.includes("EMAIL:"));
});

test("isHttpUrl accepts http/https only", () => {
  assert.equal(isHttpUrl("https://example.com"), true);
  assert.equal(isHttpUrl("http://example.com"), true);
  assert.equal(isHttpUrl("ftp://example.com"), false);
  assert.equal(isHttpUrl("javascript:alert(1)"), false);
  assert.equal(isHttpUrl("not a url"), false);
});
