// Modellantworten, die JSON sein sollen (Bauregel 17): Code-Fence entfernen, das erste
// {…}-Objekt greifen, parsen — und bei jedem Fehler null statt einer Ausnahme zurückgeben, damit
// der Aufrufer mit einer degradierten Antwort weitermachen kann, statt als 500 zu enden. Eine
// abgeschnittene, umrahmte oder mit Prosa verzierte Antwort ist kein Serverfehler, nur nicht
// verwertbar.
function parseModelJson(raw) {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) text = fence[1].trim();
  const match = text.match(/\{[\s\S]*\}/);
  try {
    const value = JSON.parse(match ? match[0] : text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

module.exports = { parseModelJson };
