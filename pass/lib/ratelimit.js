// Simple in-memory fixed-window rate limiter for the public, unauthenticated /s/* paths.
// No shared store needed — a single container, and the consequence of a reset on redeploy is
// "a few more requests allowed", not a security hole. Same module as status/lib/ratelimit.js.
//
// keyFn (optional) waehlt den Zaehlschluessel: Standard ist die Absender-IP; hinter forward_auth
// zaehlt /api/hibp je angemeldetem Nutzer (X-Authentik-Username), damit ein Kollege hinter derselben
// Firmen-IP nicht die anderen aussperrt.
function rateLimiter({ windowMs, max, keyFn }) {
  const hits = new Map(); // key -> { count, resetAt }
  setInterval(() => {
    const now = Date.now();
    for (const [key, v] of hits) if (v.resetAt <= now) hits.delete(key);
  }, windowMs).unref();

  return (req, res, next) => {
    const key = (keyFn ? keyFn(req) : "") || req.ip || "unknown";
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).type("text/plain").send("Zu viele Anfragen");
    }
    next();
  };
}

module.exports = { rateLimiter };
