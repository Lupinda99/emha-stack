// Small fixed-window in-memory rate limiter for the public /d/* and /u/* paths — a single
// process, no Redis needed at this scale. Keyed by whatever the caller passes in (IP, or
// IP+token for tighter per-share limits).
function createRateLimiter({ windowMs, max, now = () => Date.now() }) {
  const hits = new Map(); // key -> { count, windowStart }

  function hit(key) {
    const t = now();
    const entry = hits.get(key);
    if (!entry || t - entry.windowStart >= windowMs) {
      hits.set(key, { count: 1, windowStart: t });
      return { limited: false, remaining: max - 1 };
    }
    entry.count += 1;
    return { limited: entry.count > max, remaining: Math.max(0, max - entry.count) };
  }

  // Periodic sweep so `hits` doesn't grow forever; harmless to call manually in tests too.
  function sweep() {
    const t = now();
    for (const [key, entry] of hits) {
      if (t - entry.windowStart >= windowMs) hits.delete(key);
    }
  }

  return { hit, sweep, size: () => hits.size };
}

module.exports = { createRateLimiter };
