// Simple in-memory fixed-window rate limiter for the public, unauthenticated paths (/f/*,
// /api/public/*). No shared store needed — a single container, and the consequence of a reset on
// redeploy is "a few more requests allowed", not a security hole.
// `key(req)` wählt den Topf (Vorgabe: die Adresse); ein anderer Schlüssel z. B. je Formular-Token.
function rateLimiter({ windowMs, max, key: keyOf = null }) {
  const hits = new Map(); // key -> { count, resetAt }
  setInterval(() => {
    const now = Date.now();
    for (const [key, v] of hits) if (v.resetAt <= now) hits.delete(key);
  }, windowMs).unref();

  // Zählt einen Aufruf für die Adresse von req; liefert den Eintrag nach dem Zählen.
  function count(req) {
    const key = (keyOf ? keyOf(req) : req.ip) || "unknown";
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    return { entry, now };
  }

  const middleware = (req, res, next) => {
    const { entry, now } = count(req);
    if (entry.count > max) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).type("text/plain").send("Zu viele Anfragen");
    }
    next();
  };
  // Ein weiterer Aufruf INNERHALB einer schon zugelassenen Anfrage (z. B. der zweite Modellaufruf des
  // Assistenten): zählt mit; true = noch im Kontingent.
  middleware.consume = (req) => count(req).entry.count <= max;
  return middleware;
}

module.exports = { rateLimiter };
