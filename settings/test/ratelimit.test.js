"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createLimiter } = require("../lib/ratelimit");

test("Mengenbremse: abgelaufene Schlüssel wechselnder App-Namen werden wieder entfernt", () => {
  let t = 0;
  const limiter = createLimiter({ perApp: 2, total: 100000, windowMs: 1000, now: () => t });
  for (let i = 0; i < 1500; i++) limiter.check("send", `app-${i}`);
  assert.ok(limiter.size() > 1000);
  t = 5000;
  assert.equal(limiter.check("send", "neu"), 0);
  assert.ok(limiter.size() <= 3, `Schlüssel nach dem Aufräumen: ${limiter.size()}`);
  // Die Grenze je App gilt weiterhin.
  assert.equal(limiter.check("send", "neu"), 0);
  assert.ok(limiter.check("send", "neu") > 0);
});
