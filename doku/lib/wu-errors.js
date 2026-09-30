"use strict";
// Häufige Windows-Update-Fehlercodes im Klartext (Tiefe-Runde R10, Drill-down je Update). Eine
// Quelle für die Drill-down-Route (patch-routes.js) und die Reiter Patching/Aktivitäten
// (lib/rmm-overview-data.js).
const WU_ERRORS = {
  "0x80070005": "Zugriff verweigert",
  "0x80070070": "Zu wenig Speicherplatz",
  "0x80070643": "Installationsfehler des Pakets (MSI)",
  "0x800f081f": "Quelldateien fehlen (Komponentenspeicher)",
  "0x800f0922": "Systemreservierte Partition zu klein oder keine Verbindung zum Update-Dienst",
  "0x80073712": "Komponentenspeicher beschädigt (DISM /RestoreHealth)",
  "0x8024001e": "Update-Dienst wurde beendet oder abgebrochen",
  "0x80240017": "Update gilt für dieses System nicht",
  "0x80240022": "Alle Updates der Sitzung fehlgeschlagen",
  "0x8024200d": "Download unvollständig",
  "0x80242016": "Zustand nach dem Neustart unklar",
  "0x80244022": "Update-Server nicht erreichbar (HTTP 503)",
  "0x8024402c": "Proxy- oder Netzwerkfehler",
  "0x80246007": "Download fehlgeschlagen",
  "0x80d02002": "Zeitüberschreitung beim Download",
};

// Klartext zum ersten Fehlercode im Text, "" wenn keiner oder unbekannt.
function explainWuError(text) {
  const m = String(text || "").match(/0x[0-9a-f]{8}/i);
  if (!m) return "";
  return WU_ERRORS[m[0].toLowerCase()] || "";
}

module.exports = { WU_ERRORS, explainWuError };
