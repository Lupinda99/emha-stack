// Deep-Link-Auflösung für die Ops-Console-Konvention `?customer=<centralId>` (uuid) vs. Freitext-
// Kundenname (2026-09-22, docs/superpowers/specs/2026-09-22-ops-console-design.md, Vertrag 1.4).
// Reine, DOM-freie Funktionen -- dual-Modul wie diff.js/review.js: der Browser lädt es per
// <script> (siehe index.html), node --test lädt es per require.
//
// know hat keine numerische lokale Kunden-ID (anders als die im Vertrag erwähnte "Zahl → lokale
// ID"-Variante anderer Apps): ein Wert ist hier entweder eine uuid (zentrale ID aus dem
// Kundenstamm) oder ein Freitextname (bestehendes `customer`-Feld). Alles, was NICHT wie eine uuid
// aussieht, bleibt also ein Name -- das deckt auch Alt-Links mit reinen Namen ab.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidLike(value) {
  return UUID_RE.test(String(value || "").trim());
}

// Wertet einen `?customer=`-Parameter aus: { type: "central", value } für eine uuid (central_id),
// { type: "name", value } für alles andere (Freitextname), null wenn kein/leerer Wert übergeben
// wurde -- der Aufrufer entscheidet dann selbst, ob ein Alt-Parameter (`?customerCentralId=`)
// stattdessen greift.
function resolveCustomerParam(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return null;
  return isUuidLike(trimmed) ? { type: "central", value: trimmed } : { type: "name", value: trimmed };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { isUuidLike, resolveCustomerParam };
}
