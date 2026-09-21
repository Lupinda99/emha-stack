'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFailureLimiter } = require('../../lib/ratelimit');

test('failure limiter blocks after max failures within the window and frees after it', () => {
  let t = 0;
  const limiter = createFailureLimiter({ windowMs: 1000, max: 3, now: () => t });
  assert.equal(limiter.isBlocked('ip|slug'), false);
  limiter.recordFailure('ip|slug');
  limiter.recordFailure('ip|slug');
  assert.equal(limiter.isBlocked('ip|slug'), false, '2 of 3');
  limiter.recordFailure('ip|slug');
  assert.equal(limiter.isBlocked('ip|slug'), true, '3 of 3');
  assert.equal(limiter.isBlocked('ip|other'), false, 'other slug unaffected');
  assert.equal(limiter.isBlocked('other|slug'), false, 'other ip unaffected');
  t = 1001;
  assert.equal(limiter.isBlocked('ip|slug'), false, 'window elapsed');
  limiter.stop();
});

test('failure limiter: reset clears the key, sweep drops expired entries', () => {
  let t = 0;
  const limiter = createFailureLimiter({ windowMs: 1000, max: 1, now: () => t });
  limiter.recordFailure('a');
  assert.equal(limiter.isBlocked('a'), true);
  limiter.reset('a');
  assert.equal(limiter.isBlocked('a'), false);
  limiter.recordFailure('b');
  assert.equal(limiter.size, 1);
  t = 5000;
  limiter.sweep();
  assert.equal(limiter.size, 0);
  limiter.stop();
});
