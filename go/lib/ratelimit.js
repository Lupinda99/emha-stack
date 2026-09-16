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
// Soft variant for the public GET carriers (/px, /i, /f and the short-code redirect). It never
// rejects — a real click on a short link must work even under load, and a 429 there would be a
// dead link for a customer. What is expensive is not the redirect but recordHit (a full INSERT
// with GeoIP/ASN/UA enrichment), so above the limit only the *logging* is skipped: req.overLimit
// is set and the handler still delivers the pixel/image/file/redirect.
function softRateLimit(perMinute) {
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
    req.overLimit = b.count > perMinute;
    next();
  };
}

// Debounce per (token, IP, minute) for the open pixel. A mail client that re-renders the message
// (scroll back, reading pane, "load images" pressed twice) fetches the same pixel again within
// seconds — that is the same open, not a new one. Returns true when the event was already counted
// inside the window and should not be recorded again.
function createDebounce(windowMs = 60000) {
  const seen = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, t] of seen) if (now - t > windowMs) seen.delete(k);
  }, windowMs).unref();
  return (key, now = Date.now()) => {
    const prev = seen.get(key);
    if (prev !== undefined && now - prev < windowMs) return true;
    seen.set(key, now);
    return false;
  };
}

module.exports = { rateLimit, softRateLimit, createDebounce };
