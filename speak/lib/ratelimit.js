// Einfacher Zähler je Schlüssel und Minute, Kopie von know/lib/rateLimit.js (jede App ist ein
// eigenes Image, darum keine Importe über App-Grenzen).
//
// Warum überhaupt: /api/speak stößt je Aufruf eine kostenpflichtige Synthese (ElevenLabs/Azure)
// an. Die Längenbegrenzung deckelt eine EINZELNE Ansage, nicht die Anzahl — ein Skript oder ein
// hängender Doppelklick konnte das Kontingent also in beliebigem Tempo verbrauchen.
//
// Kein Redis: ein einzelner speak-Prozess, da wäre eine weitere Abhängigkeit für dieselbe Wirkung.
const buckets = new Map();

function limited(key, perMinute, now = Date.now()) {
  const minute = Math.floor(now / 60000);
  const entry = buckets.get(key);
  if (!entry || entry.minute !== minute) {
    buckets.set(key, { minute, count: 1 });
    // Aufräumen, damit die Map nicht mit Einträgen alter Minuten wächst.
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (v.minute !== minute) buckets.delete(k);
    }
    return perMinute < 1;
  }
  entry.count += 1;
  return entry.count > perMinute;
}

// Express-Middleware: Schlüssel aus dem angemeldeten Nutzer, Grenze je Route.
function perUser(perMinute, name, currentUser) {
  return (req, res, next) => {
    if (limited(`${name}:${currentUser(req)}`, perMinute)) {
      return res.status(429).json({ error: "Zu viele Anfragen — bitte einen Moment warten." });
    }
    next();
  };
}

// Gleichzeitigkeits-Deckel je Nutzer: zählt laufende Anfragen und gibt den Platz frei, sobald die
// Antwort fertig ist oder die Verbindung abbricht (`finish` UND `close`, weil ein abgebrochener
// Download nur `close` auslöst). Ergänzt perUser: das Minutenkontingent bremst die Menge, dieser
// Zähler verhindert, dass ein Doppelklick zwei Synthesen parallel bezahlt.
const inFlightCounts = new Map();

function inFlight(max, name, currentUser, message) {
  return (req, res, next) => {
    const key = `${name}:${currentUser(req)}`;
    const running = inFlightCounts.get(key) || 0;
    if (running >= max) return res.status(429).json({ error: message });
    inFlightCounts.set(key, running + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const left = (inFlightCounts.get(key) || 1) - 1;
      if (left <= 0) inFlightCounts.delete(key);
      else inFlightCounts.set(key, left);
    };
    res.on("finish", release);
    res.on("close", release);
    next();
  };
}

function inFlightCount(name, user) {
  return inFlightCounts.get(`${name}:${user}`) || 0;
}

function _reset() {
  buckets.clear();
  inFlightCounts.clear();
}

module.exports = { limited, perUser, inFlight, inFlightCount, _reset };
