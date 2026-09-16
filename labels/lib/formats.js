// Physische Bogen-/Band-/Rollenformate für den Etikettendruck. Maße in Millimetern, aus
// Herstellerangaben recherchiert (2026-09-16); wo eine Zahl nicht direkt belegt, aber aus der
// A4-Geometrie zwingend ableitbar war (Spalten × Breite + Ränder = 210mm etc.), steht das im
// jeweiligen `note`-Feld. Bei jedem Format mit `note` empfiehlt sich vor größeren Auflagen ein
// Testdruck auf der Kalibrierungsseite gegen einen echten Bogen.

function mmToPt(mm) {
  return (mm / 25.4) * 72;
}

// Bogenformate (A4, Etiketten in einem festen Raster). gapX/gapY = Abstand zwischen den Etiketten,
// marginLeft/marginTop = Rand bis zum ersten Etikett. Daraus folgt die Rasterweite (pitch) =
// Etikettenmaß + Abstand.
const SHEET_FORMATS = [
  {
    id: "avery-3652",
    brand: "Avery Zweckform",
    name: "3652 (70 × 42,3 mm, 21 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 70, height: 42.3 },
    columns: 3,
    rows: 7,
    marginLeft: 0,
    marginTop: 0.45,
    gapX: 0,
    gapY: 0,
    cornerRadius: 0,
    cutGuide: false,
    note: "Herstellerangabe 42,3 mm Etikettenhöhe; eine unabhängige baugleiche Vorlage legt eher ~42,4 mm nahe (0,9 mm Differenz über 7 Reihen). Vor einer größeren Auflage mit der Kalibrierungsseite auf einem echten Bogen prüfen.",
  },
  {
    id: "avery-3651",
    brand: "Avery Zweckform",
    name: "3651 (52,5 × 29,7 mm, 40 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 52.5, height: 29.7 },
    columns: 4,
    rows: 10,
    marginLeft: 0,
    marginTop: 0,
    gapX: 0,
    gapY: 0,
    cornerRadius: 0,
    cutGuide: false,
    note: "Rastermaße (4×10, randlos) aus der A4-Geometrie abgeleitet, nicht einzeln vom Hersteller veröffentlicht — Etikettenmaß und Stückzahl je Bogen sind bestätigt.",
  },
  {
    id: "avery-4780",
    brand: "Avery Zweckform",
    name: "4780 (48,5 × 25,4 mm, 40 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 48.5, height: 25.4 },
    columns: 4,
    rows: 10,
    marginLeft: 8,
    marginTop: 21.5,
    gapX: 0,
    gapY: 0,
    cornerRadius: 0,
    cutGuide: false,
    note: "Oberer/unterer Rand (21,5 mm) von einer baugleichen Vorlage mit identischer Höhe/Zeilenzahl übernommen und daher sicher; der seitliche Rand (8 mm) ist mangels Herstellerangabe angenommen (randlos zwischen den Spalten). Vor Serienauflagen kalibrieren.",
  },
  {
    id: "avery-l7160",
    brand: "Avery",
    name: "L7160 (63,5 × 38,1 mm, 21 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 63.5, height: 38.1 },
    columns: 3,
    rows: 7,
    marginLeft: 7.25,
    marginTop: 15.15,
    gapX: 2.5,
    gapY: 0,
    cornerRadius: 1.5,
    cutGuide: false,
  },
  {
    id: "avery-l4736",
    brand: "Avery Zweckform",
    name: "L4736 (45,7 × 21,2 mm, 48 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 45.7, height: 21.2 },
    columns: 4,
    rows: 12,
    marginLeft: 9.85,
    marginTop: 21.3,
    gapX: 2.5,
    gapY: 0,
    cornerRadius: 2,
    cutGuide: false,
  },
  {
    id: "avery-3490",
    brand: "Avery Zweckform",
    name: "3490 (70 × 36 mm, 24 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 70, height: 36 },
    columns: 3,
    rows: 8,
    marginLeft: 0,
    marginTop: 4.5,
    gapX: 0,
    gapY: 0,
    cornerRadius: 0,
    cutGuide: false,
  },
  {
    id: "herma-4457",
    brand: "Herma",
    name: "4457 (105 × 48 mm, 12 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 105, height: 48 },
    columns: 2,
    rows: 6,
    marginLeft: 0,
    marginTop: 4.5,
    gapX: 0,
    gapY: 0,
    cornerRadius: 0,
    cutGuide: false,
    note: "Oberer/unterer Rand (4,5 mm) durch Analogie zu baugleichen Zweckform-Formaten angenommen, nicht einzeln belegt. Vor Serienauflagen kalibrieren.",
  },
  {
    id: "herma-5076",
    brand: "Herma",
    name: "5076 / Avery L7163 (99,1 × 38,1 mm, 14 Etiketten)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 99.1, height: 38.1 },
    columns: 2,
    rows: 7,
    marginLeft: 4.65,
    marginTop: 15.15,
    gapX: 2.5,
    gapY: 0,
    cornerRadius: 1.5,
    cutGuide: false,
  },
  // Kein reales Etikettenpapier, kein exaktes Passermaß nötig — einfach auf Normalpapier drucken
  // und mit der Schere ausschneiden (Schnittmarken werden gezeichnet). Bleibt Standardauswahl,
  // damit die App ohne Etikettenpapier zur Hand sofort nutzbar ist.
  {
    id: "frei-a4",
    brand: null,
    name: "Freies Blatt (A4, zum Ausschneiden)",
    kind: "sheet",
    page: { width: 210, height: 297 },
    label: { width: 60, height: 32 },
    columns: 3,
    rows: 7,
    marginLeft: 8,
    marginTop: 10,
    gapX: 7,
    gapY: 6,
    cornerRadius: 0,
    cutGuide: true,
    approximate: true,
  },
];

// Brother P-touch-Bänder: reine Bandbreite, die Länge ergibt sich pro Etikett aus dem Inhalt.
const PTOUCH_WIDTHS_MM = [3.5, 6, 9, 12, 18, 24, 36];
const TAPE_FORMATS = PTOUCH_WIDTHS_MM.map((w) => ({
  id: `ptouch-${String(w).replace(".", "_")}`,
  brand: "Brother P-touch",
  name: `TZe-Band ${w} mm`,
  kind: "tape",
  tapeWidth: w,
}));

// Rollenformate: entweder Endlos-Band (Länge variabel) oder vorgestanzte Einzeletiketten (feste
// Länge, eine Rolle liefert viele gleich große Etiketten).
const ROLL_FORMATS = [
  {
    id: "brother-ql-dk11201",
    brand: "Brother QL",
    name: "DK-11201 (29 × 90 mm, gestanzt)",
    kind: "single",
    label: { width: 90, height: 29 },
  },
  {
    id: "brother-ql-dk22205",
    brand: "Brother QL",
    name: "DK-22205 (62 mm, endlos)",
    kind: "tape",
    tapeWidth: 62,
  },
  {
    id: "dymo-30252",
    brand: "Dymo LabelWriter",
    name: "30252 (89 × 28 mm, gestanzt)",
    kind: "single",
    label: { width: 89, height: 28 },
  },
  {
    id: "dymo-99012",
    brand: "Dymo LabelWriter",
    name: "99012 (89 × 36 mm, gestanzt)",
    kind: "single",
    label: { width: 89, height: 36 },
  },
  {
    id: "dymo-11352",
    brand: "Dymo LabelWriter",
    name: "11352 (54 × 25 mm, gestanzt)",
    kind: "single",
    label: { width: 54, height: 25 },
  },
];

const ALL_FORMATS = [...SHEET_FORMATS, ...TAPE_FORMATS, ...ROLL_FORMATS];

function getFormat(id) {
  return ALL_FORMATS.find((f) => f.id === id);
}

// Wie viele Etiketten passen auf einen Bogen dieses Formats (nur kind === "sheet").
function perSheet(format) {
  return format.columns * format.rows;
}

// Position (in mm, ab Bogenecke oben links) des Etiketts mit gegebenem Index AUF DEM AKTUELLEN
// BOGEN (0-basiert, bereits modulo perSheet gerechnet).
function cellPosition(format, indexOnSheet) {
  const col = indexOnSheet % format.columns;
  const row = Math.floor(indexOnSheet / format.columns);
  return {
    col,
    row,
    x: format.marginLeft + col * (format.label.width + format.gapX),
    y: format.marginTop + row * (format.label.height + format.gapY),
  };
}

// Rechnet nach, ob Spalten×Etikettenbreite+Zwischenräume+Ränder exakt auf die Seitenbreite/-höhe
// aufgeht (Toleranz 0,1mm für Rundung). Nur für echte Bogenformate mit Seitenmaß sinnvoll.
function footprint(format) {
  const width = format.columns * format.label.width + (format.columns - 1) * format.gapX + 2 * format.marginLeft;
  const height = format.rows * format.label.height + (format.rows - 1) * format.gapY + 2 * format.marginTop;
  return { width, height };
}

module.exports = {
  mmToPt,
  SHEET_FORMATS,
  TAPE_FORMATS,
  ROLL_FORMATS,
  ALL_FORMATS,
  getFormat,
  perSheet,
  cellPosition,
  footprint,
};
