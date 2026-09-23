// Reisezeit (Vorbild Altsystem Docbee, Dialog „Reisezeit hinzufügen"): keine eigene Tabelle —
// Reisezeit ist eine Tätigkeit mit der Zeitart RZ (lib/activity-types.js). km und Reiseart hängen
// nur an dieser einen Zeitart; deshalb leben die festen Reisearten hier statt bei den frei
// pflegbaren Zeitarten. Leistungsnachweis, Berichte, Rechnungs-CSV und Zusammenführen laufen ohne
// Sonderweg über time_entries mit.
const TRAVEL_TYPE_CODE = "RZ";

// Fest im Code, nicht in der Datenbank pflegbar — anders als die Zeitarten selbst braucht eine
// Reiseart keine Verwaltungsseite.
const TRAVEL_MODES = ["pkw", "firmenwagen", "oepnv", "fahrrad_fuss", "sonstige"];
const TRAVEL_MODE_LABELS = {
  pkw: "PKW",
  firmenwagen: "Firmenwagen",
  oepnv: "ÖPNV/Bahn",
  fahrrad_fuss: "Fahrrad/zu Fuß",
  sonstige: "Sonstige",
};

function travelModeLabel(mode) {
  return TRAVEL_MODE_LABELS[mode] || mode;
}

// km: optional, 0–2000 mit einer Nachkommastelle — mehr wäre bei einer einzelnen Fahrt kein
// plausibler Wert mehr und deutet eher auf einen Zahlendreher hin. Deutsches Komma wird akzeptiert.
function validateKm(raw) {
  if (raw == null || raw === "") return { value: null };
  const n = Number(String(raw).trim().replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 2000) return { error: "Kilometer müssen eine Zahl zwischen 0 und 2000 sein" };
  return { value: Math.round(n * 10) / 10 };
}

module.exports = { TRAVEL_TYPE_CODE, TRAVEL_MODES, TRAVEL_MODE_LABELS, travelModeLabel, validateKm };
