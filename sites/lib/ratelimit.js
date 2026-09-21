'use strict';

// Fixed-Window-Zaehler fuer FEHLGESCHLAGENE Anmeldungen je Schluessel (IP + Slug). Anders als
// status/lib/ratelimit.js zaehlt er nicht jede Anfrage, sondern nur Fehlversuche, und ein Erfolg
// setzt den Schluessel zurueck -- ein Besucher mit richtigem Passwort wird also nie gebremst,
// nur wer wiederholt raet (Audit 2026-09-21, M1). In-Memory reicht: ein Container, und ein
// Reset beim Neustart erlaubt hoechstens ein paar Versuche mehr.
function createFailureLimiter({ windowMs = 10 * 60 * 1000, max = 10, now = Date.now } = {}) {
  const hits = new Map(); // key -> { count, resetAt }

  function live(key) {
    const entry = hits.get(key);
    if (!entry) return null;
    if (entry.resetAt <= now()) {
      hits.delete(key);
      return null;
    }
    return entry;
  }

  function sweep() {
    const t = now();
    for (const [key, entry] of hits) if (entry.resetAt <= t) hits.delete(key);
  }

  const timer = setInterval(sweep, windowMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    isBlocked(key) {
      const entry = live(key);
      return !!entry && entry.count >= max;
    },
    recordFailure(key) {
      let entry = live(key);
      if (!entry) {
        entry = { count: 0, resetAt: now() + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return entry.count;
    },
    reset(key) {
      hits.delete(key);
    },
    sweep,
    get size() {
      return hits.size;
    },
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = { createFailureLimiter };
