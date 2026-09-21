"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRateLimiter, limitMiddleware } = require("../lib/rate-limit");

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

test("limitMiddleware: 429 mit Meldung nach Überschreiten, Schlüssel aus keyOf(req)", () => {
  const limiter = createRateLimiter(2, 60000, () => 0);
  const mw = limitMiddleware(limiter, (req) => req.user, "Zu viele Anfragen — bitte kurz warten.");
  const res = { code: null, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  let passed = 0;
  for (let i = 0; i < 3; i++) mw({ user: "moritz" }, res, () => passed++);
  assert.equal(passed, 2);
  assert.equal(res.code, 429);
  assert.equal(res.body.error, "Zu viele Anfragen — bitte kurz warten.");
  mw({ user: "anna" }, res, () => passed++);
  assert.equal(passed, 3, "anderer Nutzer hat eigenes Kontingent");
});
