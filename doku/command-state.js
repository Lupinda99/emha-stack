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
  const def = Object.prototype.hasOwnProperty.call(COMMAND_TYPES, type) ? COMMAND_TYPES[type] : null;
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

// Karenz für den running-Zombie (Sicherheitsbericht 1.11/1.13, AP-4).
//
// Ein Befehl in 'running', dessen Agent stirbt, blieb für immer 'running': die Ablauf-Anweisung
// erfasste nur 'queued' und 'delivered'. Nebenwirkung war schlimmer als der Eintrag selbst — die
// Massenbremse in server.js zählt ('queued','delivered','running') gegen die 20 offenen Reboots je
// Kunde, also konnte man nach 20 abgestürzten Neustarts für diesen Kunden nie wieder einen
// anlegen.
//
// Warum Karenz und nicht einfach expires_at: ein REBOOT läuft genau dann in sein expires_at (10
// min), wenn er funktioniert hat — der Rechner startet neu und meldet sein Ergebnis danach. Ohne
// Puffer würde ein erfolgreicher Neustart regelmäßig als 'expired' eingetragen, kurz bevor das
// echte Ergebnis eintrifft. 15 Minuten sind länger als jeder Windows-Neustart, den wir gesehen
// haben, und kurz genug, dass die Reboot-Bremse sich am selben Vormittag wieder löst.
const RUNNING_GRACE_MINUTES = 15;

// Redaktion der Befehlsausgabe (Sicherheitsbericht 1.17, AP-10).
//
// Die vier Typen des heutigen Katalogs erzeugen keine Geheimnisse in der Ausgabe. Genau deshalb
// entsteht die Funktion JETZT: der Katalog ist ausdrücklich erweiterbar, und eine Redaktion, die
// erst zusammen mit dem ersten Befehl kommt, der Geheimnisse ausspuckt, ist ein Umbau unter Druck.
// Solange sie nichts zu tun hat, kostet sie nichts.
//
// Sie ist eine Netzsicherung, kein Filter, auf den man sich verlässt: ein Befehlstyp, dessen
// Ausgabe planmäßig Geheimnisse enthält, gehört nicht in den Katalog.
const REDACTED = "[entfernt]";
const REDACTION_RULES = [
  // 1. Unsere eigenen Token und Credentials. Am eindeutigsten, deshalb zuerst.
  { re: /emha_[A-Za-z0-9_-]{16,}/g, to: REDACTED },
  // 2. schlüssel = wert in allen üblichen Schreibweisen, auch in Verbindungszeichenfolgen
  //    ("Server=…;User Id=…;Password=…"). Der Schlüssel bleibt stehen — man soll sehen, DASS hier
  //    etwas entfernt wurde, sonst sucht jemand den Fehler an der falschen Stelle.
  { re: /((?:pass(?:word|wort|wd)?|pwd|kennwort|token|secret|geheim|api[-_ ]?key|credential|connectionstring)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;,"']+)/gi, to: `$1${REDACTED}` },
  // 3. Kommandozeilenschalter: -p Wert, --password Wert, /P:Wert. Der Schalter -p allein ist
  //    mehrdeutig (auch "Port", "Pfad"), aber im Ergebnis eines Fernwartungsbefehls ist ein
  //    zu viel entferntes Wort harmloser als ein durchgereichtes Kennwort.
  { re: /((?:^|\s)[-/]{1,2}(?:p|pw|pass|passwd|password|passwort)\b[\s:=]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi, to: `$1${REDACTED}` },
  // 4. Lange base64-artige Zeichenketten (Schlüssel, Zertifikate, Blobs). Bewusst eng gefasst:
  //    Groß- UND Kleinbuchstaben UND Ziffern müssen vorkommen, sonst fiele jeder Hex-Hash und
  //    jeder lange Pfadbestandteil mit darunter.
  { re: /\b(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[0-9])[A-Za-z0-9+/]{40,}={0,2}/g, to: REDACTED },
];

function redactOutput(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  let out = text;
  for (const rule of REDACTION_RULES) out = out.replace(rule.re, rule.to);
  return out;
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

module.exports = {
  COMMAND_TYPES, canTransition, validateParams, compareVersions, versionStatus,
  MAX_PARAMS_BYTES, RUNNING_GRACE_MINUTES, redactOutput,
};
