// Have-I-Been-Pwned-Abgleich per k-Anonymity (Range-API): der Browser rechnet SHA-1 selbst und
// schickt nur die ersten 5 Hex-Zeichen des Hashes hierher; dieser Server reicht genau dieses
// Praefix an api.pwnedpasswords.com weiter und gibt die Suffix-Liste zurueck. Der Vergleich mit
// dem vollen Hash passiert wieder nur im Browser. Weder das Passwort noch sein voller Hash
// erreichen je diesen Prozess oder HIBP.
//
// Serverseitig statt direkt aus dem Browser, weil die CSP jeder App `connect-src 'self'` ist
// (Bauregel 14) — der Browser darf nur die eigene Origin rufen. Add-Padding laesst HIBP die
// Antwort auf eine feste Groesse auffuellen (Suffixe mit Zaehler 0), damit die Antwortlaenge
// zwischen Container und HIBP nichts ueber das Praefix verraet; die Fuellzeilen werden hier
// herausgefiltert.
const HIBP_RANGE_URL = "https://api.pwnedpasswords.com/range/";
const PREFIX_RE = /^[0-9a-f]{5}$/i;
const UNAVAILABLE = "Prüfdienst nicht erreichbar";

function isValidPrefix(prefix) {
  return typeof prefix === "string" && PREFIX_RE.test(prefix);
}

// "SUFFIX:COUNT\r\n"-Zeilen -> { SUFFIX: count }, nur echte Treffer (count > 0).
function parseRangeBody(text) {
  const suffixes = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx !== 35) continue; // 35 Hex-Zeichen Suffix, sonst keine gueltige Zeile
    const suffix = line.slice(0, idx).toUpperCase();
    const count = Number.parseInt(line.slice(idx + 1), 10);
    if (!/^[0-9A-F]{35}$/.test(suffix) || !Number.isFinite(count) || count <= 0) continue;
    suffixes[suffix] = count;
  }
  return suffixes;
}

function createHibpLookup({ fetchImpl = globalThis.fetch, timeoutMs = 5000, baseUrl = HIBP_RANGE_URL, userAgent = "emha-pass-checker" } = {}) {
  return async function lookup(prefix) {
    if (!isValidPrefix(prefix)) throw Object.assign(new Error("Ungültiges Präfix"), { status: 400 });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(baseUrl + prefix.toUpperCase(), {
        headers: { "Add-Padding": "true", "User-Agent": userAgent },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HIBP antwortete ${res.status}`);
      return parseRangeBody(await res.text());
    } finally {
      clearTimeout(timer);
    }
  };
}

// Express-Handler fuer GET /api/hibp/:prefix. Jeder Upstream-Fehler (Timeout, Netz, Nicht-2xx)
// wird zu 503 mit derselben Meldung — der Client zeigt sie an und laesst den Schalter aus.
function createHibpHandler({ lookup, log = console } = {}) {
  return async (req, res) => {
    const prefix = String(req.params.prefix || "");
    if (!isValidPrefix(prefix)) return res.status(400).json({ error: "Präfix muss aus genau 5 Hex-Zeichen bestehen." });
    try {
      const suffixes = await lookup(prefix);
      res.set("Cache-Control", "private, no-store");
      res.json({ prefix: prefix.toUpperCase(), suffixes });
    } catch (err) {
      log.warn(`hibp: Abfrage fehlgeschlagen (${err && err.name === "AbortError" ? "Timeout" : (err && err.message) || "unbekannt"})`);
      res.status(503).json({ error: UNAVAILABLE });
    }
  };
}

module.exports = { HIBP_RANGE_URL, UNAVAILABLE, isValidPrefix, parseRangeBody, createHibpLookup, createHibpHandler };
