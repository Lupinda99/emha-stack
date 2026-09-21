// Modellantworten sind Text, kein garantiertes JSON: abgeschnittene Ausgaben (max_tokens),
// Markdown-Zäune oder ein Satz Vorrede kommen live vor. Ein rohes JSON.parse darauf endet als 500
// "fehlgeschlagen", obwohl die Anfrage selbst in Ordnung war (Bauregel 17). Diese Funktion kapselt
// das an einer Stelle: sie schneidet das erste {...}-Objekt heraus und liefert null statt zu
// werfen, damit jede Route eine verständliche, degradierte Antwort geben kann.
function parseModelJson(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return null;
  const match = text.match(/\{[\s\S]*\}/);
  try {
    const value = JSON.parse(match ? match[0] : text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

module.exports = { parseModelJson };
