// Uhrzeit-Abweichung der Agenten (Tiefen-Audit A8, Paket P1-5, Szenario 12).
//
// collectedAt kommt von der Uhr des Agenten, received_at von unserer. Die Differenz ist die
// Abweichung — aber nur, solange der Agent nachgeht: agent-api.js verwirft Zeitstempel, die mehr
// als 5 Minuten in der Zukunft liegen (die Datenbank nimmt dann now()), und damit wäre eine
// VORgehende Uhr in der Datenbank unsichtbar. Deshalb misst agent-api.js die Abweichung am rohen
// Wert, bevor er normalisiert wird, und legt sie hier ab. Im Prozess, nicht in der Datenbank: der
// nächste Messwert (alle 5 Minuten) füllt sie nach einem Neustart wieder, und für nachgehende
// Uhren gibt es den Rückfall aus der Datenbank (rmm-monitor.loadSnapshots).
//
// Vorzeichen: positiv = die Uhr des Agenten geht NACH, negativ = sie geht VOR.

const MAX_ENTRIES = 20000;
const FRESH_MS = 30 * 60000;
const store = new Map();

function record(agentId, collectedAtRaw, now = Date.now()) {
  if (typeof collectedAtRaw !== "string" || collectedAtRaw.length > 40) return null;
  const t = Date.parse(collectedAtRaw);
  if (!Number.isFinite(t)) return null;
  const skewSeconds = Math.round((now - t) / 1000);
  if (store.size >= MAX_ENTRIES && !store.has(agentId)) store.delete(store.keys().next().value);
  store.set(agentId, { skewSeconds, at: now });
  return skewSeconds;
}

// Die zuletzt gemessene Abweichung, solange sie frisch ist; sonst null.
function get(agentId, now = Date.now()) {
  const hit = store.get(agentId);
  return hit && now - hit.at < FRESH_MS ? hit.skewSeconds : null;
}

function clear() { store.clear(); }

// Lesbar für Checks und Oberfläche: "geht 7 min vor", "geht ca. 3 h nach". Unter einer Minute
// "synchron" — Messung und Versand eines Messwertpakets dauern selbst ein paar Sekunden.
function describe(skewSeconds) {
  if (skewSeconds === null || skewSeconds === undefined || !Number.isFinite(Number(skewSeconds))) return "";
  const s = Number(skewSeconds);
  const abs = Math.abs(s);
  if (abs < 60) return "synchron";
  const dir = s > 0 ? "nach" : "vor";
  if (abs < 120 * 60) return `geht ${Math.round(abs / 60)} min ${dir}`;
  const h = Math.round(abs / 360) / 10;
  return `geht ca. ${String(h).replace(".", ",")} h ${dir}`;
}

module.exports = { record, get, clear, describe, FRESH_MS };
