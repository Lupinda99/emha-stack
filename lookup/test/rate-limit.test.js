"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRateLimiter } = require("../lib/rate-limit");

test("createRateLimiter: allows up to the max, then rejects", () => {
  let t = 0;
  const limiter = createRateLimiter(3, 60000, () => t);
  assert.equal(limiter.check("user-a"), true);
  assert.equal(limiter.check("user-a"), true);
  assert.equal(limiter.check("user-a"), true);
  assert.equal(limiter.check("user-a"), false);
});

test("createRateLimiter: window reset allows again after windowMs", () => {
  let t = 0;
  const limiter = createRateLimiter(2, 1000, () => t);
  assert.equal(limiter.check("user-a"), true);
  assert.equal(limiter.check("user-a"), true);
  assert.equal(limiter.check("user-a"), false);
  t = 1001;
  assert.equal(limiter.check("user-a"), true);
});

test("createRateLimiter: separate keys are tracked independently", () => {
  let t = 0;
  const limiter = createRateLimiter(1, 60000, () => t);
  assert.equal(limiter.check("user-a"), true);
  assert.equal(limiter.check("user-b"), true);
  assert.equal(limiter.check("user-a"), false);
  assert.equal(limiter.check("user-b"), false);
});
