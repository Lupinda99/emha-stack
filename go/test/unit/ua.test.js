const test = require("node:test");
const assert = require("node:assert/strict");
const { parseUa, detectEmailClient, detectBot } = require("../../lib/ua");

const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const APPLE_MAIL_MPP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const GMAIL_PROXY = "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)";
const OUTLOOK = "Mozilla/4.0 (compatible; MSIE 7.0; Windows NT 10.0; WOW64; Trident/7.0; Microsoft Outlook 16.0.17726)";
const TEAMS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Teams/1.6";
const SKYPE = "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com";
const WHATSAPP = "WhatsApp/2.23.20.0 A";
const SAMSUNG = "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";

test("parseUa desktop chrome", () => {
  const r = parseUa(CHROME_WIN);
  assert.equal(r.browser, "Chrome");
  assert.equal(r.os, "Windows");
  assert.equal(r.device_type, "Desktop");
  assert.equal(r.device_vendor, null);
  assert.ok(r.browser_version && r.browser_version.startsWith("128"));
});
test("parseUa iphone + samsung", () => {
  const r = parseUa(SAFARI_IPHONE);
  assert.equal(r.os, "iOS");
  assert.equal(r.device_type, "Mobile");
  assert.equal(r.device_vendor, "Apple");
  const s = parseUa(SAMSUNG);
  assert.equal(s.device_vendor, "Samsung");
  assert.equal(s.device_model, "SM-S918B");
  assert.equal(s.os, "Android");
});
test("parseUa empty", () => {
  assert.deepEqual(parseUa(""), { browser: null, browser_version: null, os: null, os_version: null, device_type: "Sonstige", device_vendor: null, device_model: null });
});
test("email clients", () => {
  assert.deepEqual(detectEmailClient(GMAIL_PROXY), { email_client: "Gmail", proxied: true });
  assert.deepEqual(detectEmailClient(OUTLOOK), { email_client: "Outlook", proxied: false });
  assert.deepEqual(detectEmailClient(APPLE_MAIL_MPP), { email_client: "Apple Mail", proxied: false });
  assert.deepEqual(detectEmailClient(CHROME_WIN), { email_client: null, proxied: false });
  assert.deepEqual(detectEmailClient(SAFARI_IPHONE), { email_client: null, proxied: false });
  assert.deepEqual(detectEmailClient("Mozilla/5.0 (X11; Linux x86_64; rv:115.0) Gecko/20100101 Thunderbird/115.3.1"), { email_client: "Thunderbird", proxied: false });
});
test("bots", () => {
  const p = parseUa(CHROME_WIN);
  assert.deepEqual(detectBot({ ua: CHROME_WIN, method: "GET", asn: 3320, acceptLanguage: "de-DE", parsed: p }), { is_bot: false, bot_reason: null });
  assert.equal(detectBot({ ua: TEAMS, method: "GET", parsed: parseUa(TEAMS) }).bot_reason, "Teams");
  assert.equal(detectBot({ ua: SKYPE, method: "GET", parsed: parseUa(SKYPE) }).bot_reason, "SkypeUriPreview");
  assert.equal(detectBot({ ua: WHATSAPP, method: "GET", parsed: parseUa(WHATSAPP) }).bot_reason, "WhatsApp");
  assert.equal(detectBot({ ua: "", method: "GET", parsed: parseUa("") }).bot_reason, "empty-ua");
  assert.equal(detectBot({ ua: CHROME_WIN, method: "HEAD", parsed: p }).bot_reason, "head-request");
  assert.equal(detectBot({ ua: CHROME_WIN, method: "GET", asn: 8075, acceptLanguage: "", parsed: p }).bot_reason, "safelinks-suspect");
  assert.equal(detectBot({ ua: CHROME_WIN, method: "GET", asn: 8075, acceptLanguage: "de", parsed: p }).is_bot, false);
  assert.equal(detectBot({ ua: GMAIL_PROXY, method: "GET", parsed: parseUa(GMAIL_PROXY) }).is_bot, false);
  assert.equal(detectBot({ ua: "curl/8.4.0", method: "GET", parsed: parseUa("curl/8.4.0") }).bot_reason, "curl/");
});
