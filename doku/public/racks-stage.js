// racks-stage.js — Maße der Schrankzeichnung, ohne DOM (2026-12-23). Eine Zeichnung für einen Schrank und für mehrere
// nebeneinander (racks-stage-ui.js); geprüft in racks-stage.test.js.
//
// Gezeichnet wird maßstäblich und direkt in Zielgröße: `u` ist die Höhe einer Höheneinheit in Bildschirm-Pixeln, die Breite
// folgt daraus (19"-Blende: 482,6 mm breit, 44,45 mm je HE). Bis 2026-12-23 wurde in 76 px je HE gezeichnet und per CSS
// `zoom` verkleinert — Linien und Schrift schrumpften mit, Gerätenamen waren rund 4 px hoch. Namen und HE-Zahlen stehen
// deshalb jetzt neben dem Schrank und behalten ihre Schriftgröße.
"use strict";

(function (root) {
  const ASPECT = 482.6 / 44.45;
  // 100 % im Größenregler — die Grundgröße der früheren Zeichnung, damit gemerkte Einstellungen weiter gelten.
  const BASE_U = 76;
  const ZOOM = { min: 0.15, max: 3, steps: [0.15, 0.2, 0.25, 0.33, 0.4, 0.5, 0.6, 0.75, 0.9, 1, 1.25, 1.5, 2, 2.5, 3] };
  // „Normal“: so hoch je HE, wie der Schrank im Fenster Platz hätte, in diesen Grenzen. Im Patch-Modus größer — dort fallen
  // die freien Höheneinheiten weg, und getroffen werden müssen die Anschlüsse.
  const SIZE = { normal: { min: 36, max: 40 }, patch: { min: 42, max: 52 } };
  // Schmaler wird „Normal“ nicht (zwei Schränke passen so noch auf ein Notebook mit 1366 px); reicht der Platz dann nicht,
  // rollt die Fläche waagerecht.
  const MIN_U = 22;
  // Freie Abschnitte ab MIN_RUN HE werden im Patch-Modus zu einem Streifen von STRIP_ROWS HE Höhe.
  const MIN_RUN = 3;
  const STRIP_ROWS = 0.7;
  // Kleinste Schrift einer Portnummer; darunter bleibt die Buchse ohne Nummer (der Name steht im Hinweis und im aria-label).
  // Auf feinen Bildschirmen (Notebook mit 125 % und mehr) ist noch etwas kleinere Schrift scharf.
  const MIN_NR_PX = 5.2;
  const MIN_NR_FINE_PX = 4.2;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const r1 = (n) => Math.round(n * 10) / 10;

  // Belegte Höheneinheiten, gleich ob vorn oder hinten eingebaut. `devices` ohne Tischgeräte: die liegen auf ihrem Boden und
  // zählen nicht.
  function usedSet(devices) {
    const used = new Set();
    for (const d of devices) for (let i = 0; i < (d.height_u || 1); i++) used.add(d.position_u + i);
    return used;
  }

  // Höheneinheiten → Zeilen der Zeichnung. at(n) = Oberkante der HE n in Zeilen, rows = Gesamthöhe in Zeilen.
  function rowMap(heightU, used, { compress = false } = {}) {
    const at = [0];
    const strips = [];
    const fold = compress && used.size > 0;
    let row = 0;
    let u = 1;
    while (u <= heightU) {
      if (fold && !used.has(u)) {
        let end = u;
        while (end < heightU && !used.has(end + 1)) end++;
        if (end - u + 1 >= MIN_RUN) {
          strips.push({ from: u, to: end, at: row, rows: STRIP_ROWS });
          for (; u <= end; u++) at[u] = row;
          row = Math.round((row + STRIP_ROWS) * 100) / 100;
          continue;
        }
      }
      at[u] = row;
      row = Math.round((row + 1) * 100) / 100;
      u++;
    }
    const folded = (n) => strips.some((s) => n >= s.from && n <= s.to);
    return { rows: row, strips, folded, at: (n) => at[clamp(n, 1, heightU)] ?? 0 };
  }

  // Gemerkte Wahl des Größenreglers: „fit“ (Einpassen), eine Zahl (1 = 100 %), sonst — auch ohne Eintrag — „auto“ (Normal).
  function parseChoice(v) {
    if (v === "fit") return "fit";
    const n = Number(v);
    return n >= ZOOM.min && n <= ZOOM.max ? n : "auto";
  }
  // Nächste Stufe zu einer gezeigten Höhe `u` je HE. Verglichen wird in ganzen Pixeln: gezeichnet wird gerundet, eine Stufe
  // mit derselben Höhe wäre ein Klick ohne Wirkung.
  function zoomStep(u, dir) {
    const px = (z) => Math.round(z * BASE_U);
    const s = ZOOM.steps;
    if (dir > 0) return s.find((z) => px(z) > u) ?? s[s.length - 1];
    return [...s].reverse().find((z) => px(z) < u) ?? s[0];
  }

  // Höhe einer HE in ganzen Pixeln. rows = höchster Schrank der Fläche in Zeilen, availW/availH = Platz je Schrank (ohne
  // Namensspalte und Kabelwege) bzw. unter der klebenden Leiste.
  function unitPx(choice, { rows, availW, availH, patching = false }) {
    if (Number.isFinite(choice)) return Math.round(clamp(choice, ZOOM.min, ZOOM.max) * BASE_U);
    const s = patching ? SIZE.patch : SIZE.normal;
    const byWidth = Math.max(1, availW) / ASPECT;
    const byHeight = Math.max(80, availH) / Math.max(1, rows);
    if (choice === "fit") return Math.max(Math.ceil(ZOOM.min * BASE_U), Math.floor(Math.min(byHeight, byWidth, s.max)));
    return Math.max(MIN_U, Math.floor(Math.min(clamp(byHeight, s.min, s.max), byWidth)));
  }
  const faceWidth = (u) => Math.round(u * ASPECT);

  // Namensspalte neben dem Schrank: gut ein Fünftel der Karte, in lesbaren Grenzen. Bleibt neben einem Schrank in größter Normalgröße
  // mehr übrig (`taken` = HE-Zahlen, Kabelwege, Ränder), bekommen es bis 240 px die Namen.
  const tagWidth = (cellW, taken = 0) => Math.round(clamp(Math.max(cellW * 0.22, Math.min(240, cellW - Math.ceil(SIZE.normal.max * ASPECT) - taken)), 88, 280));
  // Ränder einer Schrankkarte in px. Ist der Platz knapp (zwei Schränke am Notebook), wird alles außer dem Schrank enger.
  const spacing = (cellW) => (cellW < 540 ? { pad: 8, ruler: 17, lane: 7, gap: 10 } : { pad: 12, ruler: 22, lane: 10, gap: 16 });

  // Verkleinerung für „Ansicht drucken“: Platz auf A4 hochkant unter dem Seitenkopf, in CSS-Pixeln.
  const PRINT = { w: 710, h: 820, max: 0.7, min: 0.3 };
  function printZoom({ units, unitW, gap = 0, height }) {
    const w = units * unitW + (units - 1) * gap;
    return Math.round(clamp(Math.min(PRINT.w / Math.max(1, w), PRINT.h / Math.max(1, height)), PRINT.min, PRINT.max) * 100) / 100;
  }

  // Größe eines Anschlusses in px. Mit Herstellerzeichnung genau die gezeichnete Buchse; ohne (Patchfeld, allgemeines Gerät)
  // höher als die echte Buchse, weil dort nur Kästchen mit Nummer stehen und Platz ist.
  function portBox(pl, faceW, faceH, { drawn = false } = {}) {
    const w = pl.w * faceW;
    const h = pl.h * faceH;
    if (drawn) return { w: r1(w), h: r1(h) };
    const room = faceH * (pl.multi ? 0.38 : 0.66);
    if (pl.kind === "power") {
      const d = r1(Math.min(w, room)); // Strom ist rund
      return { w: d, h: d };
    }
    return { w: r1(w), h: r1(clamp(w * 1.3, Math.min(h, room), room)) };
  }

  // Schrift der Portnummer (Mono-Zeichen rund 0,6 em breit). Mindestens zweistellig gerechnet: 9 und 10 sind gleich groß.
  function nrFont(w, h, chars, dpr = 1) {
    const size = Math.min((w - 1) / (Math.max(2, chars) * 0.6), h * 0.82, 13);
    return size >= Math.max(MIN_NR_FINE_PX, MIN_NR_PX / Math.max(1, dpr)) ? r1(size) : 0;
  }

  // Gerätename für die schmale Namensspalte: Artikelnummer am Ende, die Baureihen-Beiwörter der Bibliothek und ihre Maße fallen
  // weg („Aruba Instant On 1930 24G … (JL684A)“ → „Aruba 1930 24G …“, „Fachboden 1 HE, 600 mm tief“ → „Fachboden“ – die Höhe
  // zeigt die Zeichnung). Der volle Name steht im Hinweis.
  function shortName(name) {
    const full = String(name || "").trim();
    const s = full
      .replace(/\s*\([A-Z]{1,3}\d{3,5}[A-Z]?\)$/, "")
      .replace(/(?:, \d+ HE| \d+ HE, \d+ mm tief(?: \(.+\))?)$/, "")
      .replace(/^(Aruba) Instant On /, "$1 ")
      .replace(/^(HPE?) OfficeConnect /, "$1 ");
    return s || full;
  }

  const api = { ASPECT, ZOOM, SIZE, MIN_U, STRIP_ROWS, usedSet, rowMap, parseChoice, zoomStep, unitPx, faceWidth, tagWidth, spacing, printZoom, portBox, nrFont, shortName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackStage = api;
})(typeof window !== "undefined" ? window : globalThis);
