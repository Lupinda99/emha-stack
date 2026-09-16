const test = require("node:test");
const assert = require("node:assert/strict");
const { enrich } = require("../../lib/enrich");
const { loadAsnDb } = require("../../lib/asn");

function fakeReq({ ip = "8.8.8.8", headers = {}, method = "GET", query = {} } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { ip, method, query, header: (n) => h[n.toLowerCase()] };
}

test("enrich composes geo/asn/ua/lang/referrer", () => {
  loadAsnDb();
  const e = enrich(fakeReq({
    ip: "::ffff:8.8.8.8",
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", "accept-language": "de-DE,de;q=0.9", referer: "https://www.example.com/a/b?c=1" },
  }));
  assert.equal(e.ip, "8.8.8.8");
  assert.equal(e.ip_asn, 15169);
  assert.equal(e.ip_type, "hosting");
  assert.equal(e.country, "US");
  assert.equal(e.browser, "Chrome");
  assert.equal(e.language, "de-DE");
  assert.equal(e.referrer_host, "www.example.com");
  assert.equal(e.is_bot, false);
  assert.equal(typeof e.lat, "number");
});
test("enrich tolerates missing everything", () => {
  const e = enrich(fakeReq({ ip: "", headers: {} }));
  assert.equal(e.ip, null);
  assert.equal(e.is_bot, true);
  assert.equal(e.bot_reason, "empty-ua");
  assert.equal(e.referrer_host, null);
});
