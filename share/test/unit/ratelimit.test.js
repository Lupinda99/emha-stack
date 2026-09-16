const test = require("node:test");
const assert = require("node:assert/strict");
const { createRateLimiter } = require("../../lib/ratelimit");

test("allows up to max hits per window, then limits", () => {
  let now = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 3, now: () => now });
  assert.equal(limiter.hit("1.2.3.4").limited, false);
  assert.equal(limiter.hit("1.2.3.4").limited, false);
  assert.equal(limiter.hit("1.2.3.4").limited, false);
  assert.equal(limiter.hit("1.2.3.4").limited, true);
});

test("resets after the window elapses", () => {
  let now = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => now });
  assert.equal(limiter.hit("a").limited, false);
  assert.equal(limiter.hit("a").limited, true);
  now = 1001;
  assert.equal(limiter.hit("a").limited, false);
});

test("tracks keys independently", () => {
  let now = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => now });
  assert.equal(limiter.hit("a").limited, false);
  assert.equal(limiter.hit("b").limited, false);
});

test("sweep drops stale entries", () => {
  let now = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => now });
  limiter.hit("a");
  assert.equal(limiter.size(), 1);
  now = 5000;
  limiter.sweep();
  assert.equal(limiter.size(), 0);
});
