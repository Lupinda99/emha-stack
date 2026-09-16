// Befehlskatalog, Zustandsautomat und Versionsvergleich (Masterplan Kap. 19, 103, 128, 153).
//
// Rein und datenbankfrei. Der Katalog ist bewusst kurz: was nicht hier steht, kann kein Techniker
// anlegen und kein Agent ausführen — auch dann nicht, wenn jemand die Datenbank direkt beschreibt,
// denn der Agent kennt dieselbe Liste (CommandRunner.cs) und lehnt Unbekanntes ab.
const COMMAND_TYPES = {
  RUN_INVENTORY:   { label: "Inventar jetzt",      expiresMinutes: 60 * 24, params: {},                    permission: "rmm.command.inventory" },
  RUN_METRICS:     { label: "Messwerte jetzt",     expiresMinutes: 30,      params: {},                    permission: "rmm.command.inventory" },
  RESTART_SERVICE: { label: "Dienst neu starten",  expiresMinutes: 30,      params: { service: "string" }, permission: "rmm.command.service" },
  REBOOT:          { label: "Neustart",            expiresMinutes: 10,      params: {},                    permission: "rmm.command.reboot" },
};

// Kap. 103. Abgeschlossene Zustände sind final — ein "success" wird nie wieder "running".
const TRANSITIONS = {
  queued:    ["delivered", "expired", "cancelled"],
  delivered: ["running", "success", "failed", "expired"],
  running:   ["success", "failed", "expired"],
  success: [], failed: [], expired: [], cancelled: [],
};
function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

// Windows-Dienstnamen: Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich. Kein Leerzeichen,
// kein Shell-Zeichen — der Name landet auf der Gegenseite in einem Prozessaufruf.
const SERVICE_NAME = /^[A-Za-z0-9_.\-]{1,80}$/;
const MAX_PARAMS_BYTES = 4096;

// Liefert einen deutschen Fehlertext oder null, wenn die Parameter zum Typ passen.
function validateParams(type, params) {
  const def = COMMAND_TYPES[type];
  if (!def) return `Unbekannter Befehlstyp: ${String(type).slice(0, 40)}`;
  const p = params && typeof params === "object" && !Array.isArray(params) ? params : {};
  for (const [name, kind] of Object.entries(def.params)) {
    if (kind === "string" && typeof p[name] !== "string") return `Parameter ${name} fehlt.`;
    if (name === "service" && !SERVICE_NAME.test(p[name])) return "Ungültiger Dienstname.";
  }
  for (const k of Object.keys(p)) if (!(k in def.params)) return `Unbekannter Parameter: ${k}`;
  if (JSON.stringify(p).length > MAX_PARAMS_BYTES) return "Parameter zu groß.";
  return null;
}

// "1.10.0" > "1.9.2" — numerisch je Stelle, nicht als Zeichenkette.
function compareVersions(a, b) {
  const pa = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// Kap. 153: current | update_available | outdated | unsupported
function versionStatus(agentVersion, matrix) {
  const m = matrix || {};
  if (!agentVersion || compareVersions(agentVersion, m.minimum_version || "0.0.0") < 0) return "unsupported";
  if (m.current_version && compareVersions(agentVersion, m.current_version) >= 0) return "current";
  if (!m.current_version) return "current";
  if (m.recommended_version && compareVersions(agentVersion, m.recommended_version) >= 0) return "update_available";
  return "outdated";
}

module.exports = { COMMAND_TYPES, canTransition, validateParams, compareVersions, versionStatus, MAX_PARAMS_BYTES };
