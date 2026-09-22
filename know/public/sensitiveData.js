// Heuristische Erkennung von Passwörtern/IPs/Tokens im freien Text, bevor er an die Anthropic-API
// geht (KI-Strukturierung, KI-Suche, Assistent) -- siehe app.js, Aufruf vor jedem fetch("/api/
// structure"|"/api/assistant"). Reine, DOM-freie Funktionen, dual-Modul wie diff.js/review.js.
//
// Bewusst eine WARNUNG, kein Blocker: false positives (z.B. eine lange Seriennummer, die wie ein
// Token aussieht) sollen niemals das Erfassen verhindern, nur einmal kurz nachfragen. Lieber ein
// unnötiger Klick als ein durchgerutschtes Passwort.
const SENSITIVE_PATTERNS = [
  // "Passwort: xyz", "pwd=xyz", "password xyz" -- deckt die üblichen deutschen/englischen Schreibweisen ab.
  { type: "Passwort", re: /\b(passwort|passwd|pwd|password|kennwort)\s*[:=]\s*\S+/gi },
  // IPv4 -- auch wenn fachlich nötig manchmal legitim im Text, soll die Maskierungs-Option trotzdem angeboten werden.
  { type: "IP-Adresse", re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g },
  // API-Key/Token-artige lange zusammenhängende Zeichenketten (Buchstaben/Ziffern/-_), z.B. Anthropic-/AWS-Keys.
  { type: "Token/Schlüssel", re: /\b[A-Za-z0-9_-]{24,}\b/g },
];

// Liefert eine Liste von { type, match } -- leer, wenn nichts gefunden wurde.
function scanText(text) {
  const hits = [];
  if (!text) return hits;
  for (const { type, re } of SENSITIVE_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      hits.push({ type, match: m[0] });
      if (!re.global) break;
    }
  }
  return hits;
}

// Ersetzt jeden Treffer durch einen neutralen Platzhalter -- Länge/Inhalt gehen bewusst verloren,
// die maskierte Fassung soll nichts mehr über den Originalwert verraten.
function maskText(text) {
  let out = text || "";
  for (const { re } of SENSITIVE_PATTERNS) {
    out = out.replace(re, "[MASKIERT]");
  }
  return out;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { SENSITIVE_PATTERNS, scanText, maskText };
}
