// Einfache Mengenbremse für die interne API (Sicherheitsreview 2026-09-23): ein Nachbarcontainer mit
// SETTINGS_INTERNAL_SECRET soll über den zentralen Konnektor keinen Massenversand auslösen können.
//
// Fenster von 60 s je Schlüssel. Zwei Stufen je Route:
//   je App   (Schlüssel "<route>:<app>")  — Vorgabe 60 Aufrufe/min
//   gesamt   (Schlüssel "<route>:*")      — Vorgabe 300 Aufrufe/min; fängt ab, dass `app` nur eine
//                                            Selbstauskunft ist und ein Aufrufer sie wechseln könnte.
"use strict";

function createLimiter({ perApp = 60, total = 300, windowMs = 60 * 1000, now = () => Date.now() } = {}) {
  const hits = new Map(); // key -> [timestamps]

  function take(key, limit) {
    const t = now();
    const list = (hits.get(key) || []).filter((x) => x > t - windowMs);
    if (list.length >= limit) {
      hits.set(key, list);
      return Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000));
    }
    list.push(t);
    hits.set(key, list);
    return 0;
  }

  // Liefert 0 (erlaubt) oder die Wartezeit in Sekunden.
  function check(route, app) {
    const waitTotal = take(`${route}:*`, total);
    if (waitTotal) return waitTotal;
    return take(`${route}:${app || "?"}`, perApp);
  }

  return { check };
}

module.exports = { createLimiter };
