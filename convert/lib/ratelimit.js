// Einfacher Zähler je Schlüssel und Minute, Kopie von know/lib/rateLimit.js (jede App ist ein
// eigenes Image, darum keine Importe über App-Grenzen).
//
// Warum überhaupt: Uploads bis 200 MB (×20 im Batch) und CPU-teure Konvertierungen (LibreOffice,
// OCR, sharp) — ein angemeldeter Nutzer oder ein fehlerhaftes Skript konnte den Container mit
// wenigen parallelen Anfragen lahmlegen. Die Grenze gilt je Route und Nutzer, nicht global.
//
// Kein Redis: ein einzelner convert-Prozess, da wäre eine weitere Abhängigkeit für dieselbe Wirkung.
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

function _reset() {
  buckets.clear();
}

module.exports = { limited, perUser, _reset };
