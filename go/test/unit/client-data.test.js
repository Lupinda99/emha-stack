const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeClient, sanitizeEngagement, isUuid, parseJsonBody } = require("../../lib/client-data");

test("keeps known keys, drops unknown, clamps", () => {
  const out = sanitizeClient({
    screen_w: 1920, screen_h: "1080", viewport_w: 1200.7, dpr: 1.5, tz: "Europe/Berlin", lang: "de-DE",
    langs: ["de-DE", "en", 5, "x".repeat(300)], platform: "Win32", touch: 0, connection: "4g", dark: true,
    cores: 8, memory_gb: 8, cookies_enabled: true, dnt: "1", sv: "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
    evil: "<script>", nested: { a: 1 },
  });
  assert.deepEqual(out, {
    screen_w: 1920, screen_h: 1080, viewport_w: 1200, dpr: 1.5, tz: "Europe/Berlin", lang: "de-DE",
    langs: ["de-DE", "en", "x".repeat(200)], platform: "Win32", touch: false, connection: "4g", dark: true,
    cores: 8, memory_gb: 8, cookies_enabled: true, dnt: true, sv: "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
  });
});
test("rejects garbage", () => {
  assert.equal(sanitizeClient(null), null);
  assert.equal(sanitizeClient("str"), null);
  assert.equal(sanitizeClient({ evil: 1 }), null);
  assert.deepEqual(sanitizeClient({ screen_w: -5, dpr: 99999, sv: "nope", tz: 7 }), null);
  assert.deepEqual(sanitizeClient({ screen_w: 200000, cores: 3 }), { cores: 3 });
});
test("engagement", () => {
  assert.deepEqual(sanitizeEngagement({ duration_ms: 1234.9, scroll_pct: 150, clicks: -1 }), { duration_ms: 1234, scroll_pct: 100, clicks: 0 });
  assert.deepEqual(sanitizeEngagement({ duration_ms: "abc" }), { duration_ms: 0, scroll_pct: 0, clicks: 0 });
  assert.equal(sanitizeEngagement(null), null);
  assert.equal(sanitizeEngagement({ duration_ms: 1e12 }).duration_ms, 86400000);
});
test("uuid + json body", () => {
  assert.ok(isUuid("6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f"));
  assert.ok(!isUuid("6f1c2d3e4a5b4c6d8e9f0a1b2c3d4e5f"));
  assert.deepEqual(parseJsonBody('{"a":1}'), { a: 1 });
  assert.equal(parseJsonBody("{bad"), null);
  assert.equal(parseJsonBody("[1]"), null);
  assert.deepEqual(parseJsonBody({ a: 1 }), { a: 1 });
});
