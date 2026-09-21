"use strict";

// Simple fixed-window per-key rate limiter. In-memory, single instance — fine at this scale (same
// tradeoff as the watchlist's flat-file store). `now` is injectable so the window-reset behavior
// is unit-testable without real timers.
function createRateLimiter(maxPerWindow, windowMs, now = () => Date.now()) {
  const state = new Map();
  return {
    check(key) {
      const t = now();
      const entry = state.get(key);
      if (!entry || t - entry.windowStart > windowMs) {
        state.set(key, { count: 1, windowStart: t });
        return true;
      }
      if (entry.count >= maxPerWindow) return false;
      entry.count += 1;
      return true;
    },
  };
}

// Express-Middleware um einen Limiter: Schlüssel aus dem angemeldeten Nutzer (`keyOf(req)`),
// Antwort 429 mit fester Meldung. Für die teuren Einzelchecks (tls-deep, blacklist = viele
// DNSBL-Abfragen, whois = execFile, fullcheck = alles zusammen), die vorher nur implizit durch
// einen Menschen am Prüfen-Knopf gebremst waren.
function limitMiddleware(limiter, keyOf, message = "Zu viele Anfragen — bitte kurz warten.") {
  return (req, res, next) => {
    if (!limiter.check(keyOf(req))) return res.status(429).json({ error: message });
    next();
  };
}

module.exports = { createRateLimiter, limitMiddleware };
