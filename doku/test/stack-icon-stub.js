"use strict";
// Attrappe für das globale stackIcon (shared/icons.js) in App-Tests: die laufen in der CI im Container der App und dürfen
// ../shared nicht lesen (scripts/test/no-cross-app-reads.test.js). Liefert dieselbe Form (<svg class="stack-icon …">),
// aber ohne Zeichensatz; geprüft wird die Zeichensatz-Datei selbst in shared/icons.test.js.
function attrs(size, opts) {
  const o = opts || {};
  const cls = ["stack-icon", o.cls].filter(Boolean).join(" ");
  const label = o.label ? ` role="img" aria-label="${o.label}"` : ' aria-hidden="true"';
  return `class="${cls}" width="${size || 16}" height="${size || 16}" viewBox="0 0 24 24"${label}`;
}
function stackIcon(name, size, opts) { return `<svg ${attrs(size, opts)} data-icon="${name}"></svg>`; }
stackIcon.svg = (inner, size, opts) => `<svg ${attrs(size, opts)}>${inner}</svg>`;
module.exports = stackIcon;
