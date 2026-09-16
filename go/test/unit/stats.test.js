const test = require("node:test");
const assert = require("node:assert/strict");
const { parseRange, buildHitWhere, csvEscape } = require("../../lib/stats");

test("parseRange presets", () => {
  const d7 = parseRange({ range: "7d" });
  assert.equal(d7.bucket, "day");
  assert.ok(d7.from instanceof Date);
  assert.ok(Date.now() - d7.from.getTime() > 6 * 86400000);
  assert.equal(parseRange({ range: "all" }).from, null);
  assert.equal(parseRange({ range: "1d" }).bucket, "hour");
  const custom = parseRange({ range: "custom", from: "2026-01-01", to: "2026-01-02" });
  assert.equal(custom.bucket, "hour");
  assert.equal(custom.from.getUTCFullYear(), 2026);
  const bad = parseRange({ range: "custom", from: "nonsense" });
  assert.ok(bad.from instanceof Date);
});
test("buildHitWhere composes predicates + bot filter", () => {
  const r = parseRange({ range: "30d" });
  const w = buildHitWhere({ carrierType: "link", carrierId: 5, event: "click", range: r, bots: false });
  assert.match(w.clause, /carrier_type = \$1/);
  assert.match(w.clause, /carrier_id = \$2/);
  assert.match(w.clause, /is_bot = false/);
  assert.equal(w.params[0], "link");
  assert.equal(w.params[1], 5);
  const withBots = buildHitWhere({ carrierType: "link", bots: true });
  assert.ok(!/is_bot/.test(withBots.clause));
});
test("csvEscape quotes when needed", () => {
  assert.equal(csvEscape("plain"), "plain");
  assert.equal(csvEscape("a,b"), '"a,b"');
  assert.equal(csvEscape('he said "hi"'), '"he said ""hi"""');
  assert.equal(csvEscape(null), "");
  assert.equal(csvEscape("line\nbreak"), '"line\nbreak"');
});
