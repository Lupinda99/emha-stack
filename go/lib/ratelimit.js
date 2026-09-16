// Fixed-window per-IP limiter for the public POST endpoints (beacon, client data, gps, conversions).
// In-memory like the assistant limiter elsewhere in the stack — one process, no shared state needed.
function rateLimit(perMinute) {
  const buckets = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k);
  }, 60000).unref();
  return (req, res, next) => {
    const key = req.ip || "unknown";
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt < now) {
      b = { count: 0, resetAt: now + 60000 };
      buckets.set(key, b);
    }
    b.count++;
    if (b.count > perMinute) return res.status(429).json({ error: "Zu viele Anfragen" });
    next();
  };
}
module.exports = { rateLimit };
