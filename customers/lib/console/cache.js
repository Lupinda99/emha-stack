// Kurzzeit-Cache, Negativ-Cache und Circuit-Breaker für den Fan-out der Console.
//
// Der Cache-Schlüssel enthält den AUFRUFER-KONTEXT, aber nicht den einzelnen Nutzer: er endet auf
// einen Hash der (sortierten) Gruppenliste, `fanout.js#groupScope()`. Grund: der Fan-out schickt
// `X-Console-Actor`/`X-Console-Groups` mit und lädt das Modul damit ausdrücklich ein, seine
// Antwort nach den Rechten des Aufrufers zu filtern (Vertrag 1.1). Ein Schlüssel ohne diesen
// Anteil würde die gefilterte Antwort des ersten Anfragers 10–30 s lang an alle anderen
// ausliefern (Review 1, Befund 6 / Sicherheit A4) — heute noch folgenlos, weil kein Modul die
// Header auswertet, und genau deshalb später schwer zu finden.
//
// Nutzer mit denselben Gruppen teilen sich weiterhin einen Eintrag; bei einer Handvoll
// Gruppenzuschnitten bleibt es also bei wenigen Fan-outs je TTL statt einem je Nutzer.
//
// Negativ-Cache: ein Modul ohne den Endpunkt antwortet 404. Fünf Minuten lang wird es dann nicht
// erneut gefragt — kommt der Endpunkt später hinzu, merkt die Console es spätestens danach.
// Breaker: nach drei aufeinanderfolgenden Zeitüberschreitungen wird ein Modul 60 s übersprungen
// und als „nicht erreichbar" ausgewiesen (nicht als „kein Zugriff" — das ist etwas anderes).
"use strict";

const NEGATIVE_TTL_MS = 5 * 60 * 1000;
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 60 * 1000;
const MAX_ENTRIES = 500;

function createCache({ now = () => Date.now(), negativeTtlMs = NEGATIVE_TTL_MS, breakerThreshold = BREAKER_THRESHOLD, breakerCooldownMs = BREAKER_COOLDOWN_MS } = {}) {
  const entries = new Map(); // key -> { value, until }
  const negative = new Map(); // slug+capability -> until
  const breaker = new Map(); // slug -> { failures, openUntil }

  // Einfache Mengenbegrenzung: beim Überlauf fliegt der älteste Eintrag. Ein LRU wäre schöner,
  // aber bei TTLs von 10–30 s ist die Karte ohnehin klein.
  function trim() {
    while (entries.size > MAX_ENTRIES) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  }

  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (hit.until <= now()) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value, ttlMs) {
      entries.set(key, { value, until: now() + ttlMs });
      trim();
      return value;
    },

    // --- Negativ-Cache ---
    markMissing(slug, capability) {
      negative.set(`${slug}:${capability}`, now() + negativeTtlMs);
    },
    isMissing(slug, capability) {
      const until = negative.get(`${slug}:${capability}`);
      if (until == null) return false;
      if (until <= now()) {
        negative.delete(`${slug}:${capability}`);
        return false;
      }
      return true;
    },

    // --- Breaker ---
    noteTimeout(slug) {
      const s = breaker.get(slug) || { failures: 0, openUntil: 0 };
      s.failures += 1;
      if (s.failures >= breakerThreshold) {
        s.openUntil = now() + breakerCooldownMs;
        s.failures = 0;
      }
      breaker.set(slug, s);
    },
    noteSuccess(slug) {
      breaker.delete(slug);
    },
    isOpen(slug) {
      const s = breaker.get(slug);
      if (!s || !s.openUntil) return false;
      if (s.openUntil <= now()) {
        breaker.delete(slug);
        return false;
      }
      return true;
    },

    clear() {
      entries.clear();
      negative.clear();
      breaker.clear();
    },
    stats() {
      return { entries: entries.size, negative: negative.size, breaker: breaker.size };
    },
  };
}

module.exports = { createCache, NEGATIVE_TTL_MS, BREAKER_THRESHOLD, BREAKER_COOLDOWN_MS };
