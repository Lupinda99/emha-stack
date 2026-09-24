// Pausen im Ansagetext: `[pause 1s]` bzw. `[pause 500ms]` (Groß-/Kleinschreibung und Komma statt
// Punkt als Dezimaltrennzeichen egal — deutsche Tastatur). Rein textuelle Vorverarbeitung, bevor
// der Text an eine Engine geht: zerlegt den Text in eine Folge aus Sprach- und Pausensegmenten,
// die synth.js dann getrennt synthetisiert bzw. als Stille einfügt (siehe lib/mixing.js für den
// ffmpeg-Teil). Eigenes, ffmpeg-freies Modul, damit der Parser ohne Container getestet werden kann.
const PAUSE_RE = /\[\s*pause\s+(\d+(?:[.,]\d+)?)\s*(ms|s)?\s*\]/gi;

// Schutz gegen Missbrauch/Tippfehler: eine einzelne Pause länger als 10s ist für eine
// Telefonansage nie gewollt, eine kürzere als 0,1s ist von einem normalen Satzzeichen nicht mehr
// unterscheidbar und würde nur unnötig einen zusätzlichen ffmpeg-Concat-Schritt erzwingen.
const MIN_PAUSE_SECONDS = 0.1;
const MAX_PAUSE_SECONDS = 10;
// Deckel gegen extrem viele Segmente (jedes Segment ist ein eigener Engine-Aufruf bei
// Cloud-Stimmen) — mehr als das braucht keine reale Telefonansage.
const MAX_PAUSE_MARKERS = 20;

function toSeconds(amount, unit) {
  const n = parseFloat(String(amount).replace(",", "."));
  if (!Number.isFinite(n)) return null;
  const seconds = unit === "ms" ? n / 1000 : n;
  return Math.min(MAX_PAUSE_SECONDS, Math.max(MIN_PAUSE_SECONDS, seconds));
}

// [{type:"text", text}] | [{type:"pause", seconds}] — leere Textsegmente (Pause direkt am Anfang/
// Ende oder zwei Pausen hintereinander) werden weggelassen, angrenzende Textstücke aber NICHT
// zusammengezogen (jedes bleibt sein eigenes Segment, in der Reihenfolge des Originaltexts).
function parseSegments(text) {
  const input = String(text || "");
  const segments = [];
  let lastIndex = 0;
  let markerCount = 0;
  PAUSE_RE.lastIndex = 0;
  let m;
  while ((m = PAUSE_RE.exec(input))) {
    const before = input.slice(lastIndex, m.index);
    if (before.trim()) segments.push({ type: "text", text: before });
    if (markerCount < MAX_PAUSE_MARKERS) {
      const seconds = toSeconds(m[1], (m[2] || "s").toLowerCase());
      if (seconds !== null) segments.push({ type: "pause", seconds });
      markerCount += 1;
    }
    lastIndex = PAUSE_RE.lastIndex;
  }
  const rest = input.slice(lastIndex);
  if (rest.trim()) segments.push({ type: "text", text: rest });
  // Reiner Pausentext ("[pause 1s]" allein) — mindestens ein (leeres) Textsegment, damit
  // aufrufender Code nie mit einer leeren Segmentliste dasteht.
  if (segments.length === 0) segments.push({ type: "text", text: input.trim() ? input : "" });
  return segments;
}

function hasPauses(text) {
  PAUSE_RE.lastIndex = 0;
  return PAUSE_RE.test(String(text || ""));
}

// Für Kontexte, die keine Pausen unterstützen (z. B. die reine Zeichen-Zählung für die
// Kostenschätzung) — Marker raus, Rest unverändert.
function stripPauseMarkers(text) {
  PAUSE_RE.lastIndex = 0;
  return String(text || "").replace(PAUSE_RE, " ").replace(/\s+/g, " ").trim();
}

module.exports = { parseSegments, hasPauses, stripPauseMarkers, MIN_PAUSE_SECONDS, MAX_PAUSE_SECONDS, MAX_PAUSE_MARKERS };
