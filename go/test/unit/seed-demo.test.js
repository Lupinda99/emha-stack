const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const SEED_PATH = path.join(__dirname, "..", "..", "seed-demo.js");
const DB_PATH = path.join(__dirname, "..", "..", "lib", "db.js");

let seedDemo;

test("loading seed-demo.js does not force a DB connection (lib/db stays unloaded)", () => {
  delete require.cache[require.resolve(SEED_PATH)];
  delete require.cache[require.resolve(DB_PATH)];
  seedDemo = require(SEED_PATH);
  assert.equal(require.cache[require.resolve(DB_PATH)], undefined, "seed-demo.js must not require lib/db at module load time");
});

test("buildDemoData returns exactly the three fictional customers", () => {
  const plans = seedDemo.buildDemoData();
  assert.equal(plans.length, 3);
  assert.deepEqual(
    plans.map((p) => p.customerName).sort(),
    ["Kanzlei Muster & Partner", "Musterbau GmbH", "Zahnarztpraxis Dr. Beispiel"].sort()
  );
  for (const plan of plans) {
    assert.ok(plan.campaignName && plan.campaignName.length > 0);
    assert.ok(plan.pixelName && plan.pixelName.length > 0);
  }
});

test("each campaign has 2-3 short links with .example target URLs and UTM fields set", () => {
  for (const plan of seedDemo.buildDemoData()) {
    assert.ok(plan.links.length >= 2 && plan.links.length <= 3, `${plan.customerName}: ${plan.links.length} links`);
    const codes = new Set();
    for (const link of plan.links) {
      assert.match(link.targetUrl, /^https:\/\/[a-z0-9.-]+\.example\//, link.targetUrl);
      assert.ok(link.utm_source && link.utm_medium && link.utm_campaign, "utm fields must be set");
      assert.match(link.shortCode, /^[A-Za-z0-9_-]{3,32}$/);
      codes.add(link.shortCode);
    }
    assert.equal(codes.size, plan.links.length, "short codes must be unique within a campaign");
  }
});

test("each campaign has 40-80 historical hits spread over the last 30 days, desktop and mobile mixed", () => {
  const now = Date.now();
  for (const plan of seedDemo.buildDemoData()) {
    assert.ok(plan.hits.length >= 40 && plan.hits.length <= 80, `${plan.customerName}: ${plan.hits.length} hits`);
    const deviceTypes = new Set();
    for (const hit of plan.hits) {
      assert.ok(["link", "pixel"].includes(hit.carrier));
      assert.ok(hit.occurredAt instanceof Date);
      const ageDays = (now - hit.occurredAt.getTime()) / 86400000;
      assert.ok(ageDays >= -1 && ageDays <= 31, `hit age out of range: ${ageDays} days`);
      deviceTypes.add(hit.device_type);
    }
    assert.ok(deviceTypes.size >= 2, `expected varied devices, got only ${[...deviceTypes]}`);
  }
});

test("only a handful of hits convert, and converting hits are never bot traffic", () => {
  for (const plan of seedDemo.buildDemoData()) {
    const conversions = plan.hits.filter((h) => h.conversion);
    assert.ok(conversions.length < plan.hits.length * 0.3, "conversions should stay a minority of hits");
    for (const hit of conversions) assert.equal(hit.is_bot, false);
  }
});

test("CUSTOMERS export uses RFC 2606 .example domains, no reference to real customers", () => {
  for (const c of seedDemo.CUSTOMERS) {
    assert.match(c.domain, /\.example$/);
    assert.doesNotMatch(c.domain, /emha/i);
  }
});

test("CREATED_BY is scoped to the demo user on the configured domain", () => {
  assert.match(seedDemo.CREATED_BY, /^demo@/);
});
