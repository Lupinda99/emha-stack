// Patchfeld-Streifen: EIN durchgehendes Band mit fortlaufender Portnummerierung, kein Satz
// einzelner Einträge wie bei den anderen Typen — deshalb ein eigenes kleines Modul statt eines
// weiteren Zweigs in labelEntries.js.

const MAX_PORTS = 96; // deckt auch die größten gängigen Patchpanels (48er, doppelt) ab
const MIN_SPACING_MM = 6; // kleiner als ein 6mm-Brother-Band ergibt keine lesbare Beschriftung
const MAX_SPACING_MM = 50;

function clampInt(v, min, max, fallback) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampFloat(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

// Eigene Aufdrucke je Port (aus der Dokumentation: Dosennummer, sonst Beschriftung, sonst Nummer):
// höchstens MAX_PORTS Texte, je höchstens MAX_LABEL_LEN Zeichen, einzeilig. Ein leerer Text lässt den
// Platz frei. Die Anzahl der Ports ergibt sich aus der Liste, nicht aus "Anzahl".
const MAX_LABEL_LEN = 20;

function cleanLabel(v) {
  // eslint-disable-next-line no-control-regex
  return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, MAX_LABEL_LEN);
}

function buildPatchPorts({ prefix, portStart, portCount, spacingMm, labels }) {
  if (Array.isArray(labels) && labels.length > 0) {
    const spacingCustom = clampFloat(spacingMm, MIN_SPACING_MM, MAX_SPACING_MM, 12.5);
    const custom = labels.slice(0, MAX_PORTS).map(cleanLabel);
    return { ports: custom, spacingMm: spacingCustom, custom: true, truncated: labels.length > MAX_PORTS };
  }
  const start = clampInt(portStart, 1, 9999, 1);
  const count = clampInt(portCount, 1, MAX_PORTS, 24);
  const spacing = clampFloat(spacingMm, MIN_SPACING_MM, MAX_SPACING_MM, 12.5);
  // No .trim() here on purpose: a trailing space (e.g. "Port ") is how the prefix separates
  // itself from the number — trimming it would silently glue them together as "Port1".
  const label = String(prefix || "").slice(0, 20);
  const ports = Array.from({ length: count }, (_, i) => `${label}${start + i}`);
  return { ports, spacingMm: spacing, custom: false, truncated: false };
}

module.exports = { MAX_LABEL_LEN, MAX_PORTS, MIN_SPACING_MM, MAX_SPACING_MM, buildPatchPorts };
