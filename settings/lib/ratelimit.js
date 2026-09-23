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

  // `app` ist eine Selbstauskunft des Aufrufers: jeder neue Name legte bisher einen Schlüssel an,
  // der nie wieder verschwand. Ab 1000 Schlüsseln werden abgelaufene Fenster entfernt.
  function prune(t) {
    if (hits.size < 1000) return;
    for (const [k, list] of hits) if (!list.length || list[list.length - 1] <= t - windowMs) hits.delete(k);
  }

  function take(key, limit) {
    const t = now();
    prune(t);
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

  return { check, size: () => hits.size };
}

module.exports = { createLimiter };
