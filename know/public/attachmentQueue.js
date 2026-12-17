// Warteschlange für Anhänge im Anlegen-Dialog und in der Detailansicht (seit 2026-09-29: mehrere
// Dateien auf einmal, per Auswahl oder Drag&Drop). Reine Funktionen ohne DOM -- dual-Modul wie
// diff.js/review.js, damit die Vorprüfung ohne Browser testbar ist.
//
// Die Grenze spiegelt nur die des Servers (multer limits.fileSize in server.js), damit eine zu
// große Datei gar nicht erst hochgeladen wird. Maßgeblich bleibt der Server: er prüft jede Datei
// selbst, dazu Gesamtgröße aller Anhänge und freien Plattenplatz.
const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  // Im Browser über shared/format.js (Playbook 1c); der Rückfall gilt nur für die Tests unter Node.
  const sf = typeof window !== "undefined" && window.stackFormat;
  const fmt = (v) => (sf ? sf.number(v, { maximumFractionDigits: 1 }) : v.toLocaleString("de-DE", { maximumFractionDigits: 1 }));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${fmt(n / 1024)} KB`;
  return `${fmt(n / (1024 * 1024))} MB`;
}

// Hängt Dateien an die Warteschlange an. Gleiche Datei (Name + Größe) zweimal gewählt → nur
// einmal. Zu große Dateien bleiben sichtbar in der Liste (mit Grund), werden aber nie gesendet.
function addToQueue(queue, files) {
  const next = queue.slice();
  for (const file of Array.from(files || [])) {
    if (!file) continue;
    if (next.some((q) => q.file.name === file.name && q.file.size === file.size)) continue;
    const tooBig = file.size > ATTACHMENT_MAX_BYTES;
    next.push({ file, status: tooBig ? "zu-gross" : "wartet", error: "" });
  }
  return next;
}

// Status immer als Zeichen + Wort, nie nur über Farbe (Playbook 5).
function queueStatusLabel(item) {
  switch (item.status) {
    case "zu-gross": return `✕ zu groß (max. ${formatFileSize(ATTACHMENT_MAX_BYTES)})`;
    case "laeuft": return "… lädt hoch";
    case "fertig": return "✓ hochgeladen";
    case "fehler": return `✕ ${item.error || "Hochladen fehlgeschlagen"}`;
    default: return "– wartet";
  }
}

function queueStatusTone(item) {
  if (item.status === "fertig") return "st-ok";
  if (item.status === "zu-gross" || item.status === "fehler") return "st-crit";
  return "";
}

function uploadableItems(queue) {
  return queue.filter((q) => q.status === "wartet" || q.status === "fehler");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { ATTACHMENT_MAX_BYTES, formatFileSize, addToQueue, queueStatusLabel, queueStatusTone, uploadableItems };
}
