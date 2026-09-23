// Skriptbibliothek (Masterplan Kap. 87, 88): Prüfung von Skriptversionen und Aufrufparametern.
// Rein und datenbankfrei.
//
// Eine Version ist nach dem Veröffentlichen unveränderlich (Migration 023 sperrt UPDATE per
// Trigger); ein Lauf referenziert genau eine Version samt SHA-256 — damit bleibt nachvollziehbar,
// welcher Code tatsächlich ausgeführt wurde. Der Agent prüft den Hash vor dem Start noch einmal.
const nodeCrypto = require("crypto");

const LANGUAGES = { powershell: "PowerShell", cmd: "CMD (Batch)" };
const PARAM_TYPES = { string: "Text", number: "Zahl", boolean: "Ja/Nein", choice: "Auswahl", secret: "Geheim" };
const MAX_BODY_BYTES = 256 * 1024;
const MAX_PARAMS = 20;
// Name eines Parameters: wird auf dem Agenten zur Umgebungsvariable EMHA_<NAME> und in PowerShell
// zur Variable $<Name>. Nur Buchstaben, Ziffern, Unterstrich — nichts, was dort etwas anderes
// bedeuten könnte.
const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
// Umgebungsvariablen, die ein Parametername nicht überschreiben darf (EMHA_ + Name ist das Präfix,
// Kollisionen mit Systemvariablen sind damit ausgeschlossen; diese Liste schützt eigene Namen).
// Dazu die automatischen Variablen von PowerShell: ein Parameter "Host" oder "PID" würde dort eine
// schreibgeschützte Variable treffen (Fehler) oder eine eingebaute still überschreiben (Review
// 2026-09-23, Befund 10).
const RESERVED = new Set([
  "COMMANDID", "SCRIPTVERSION", "AGENTVERSION",
  "HOST", "PID", "ERROR", "ARGS", "INPUT", "PSITEM", "THIS", "TRUE", "FALSE", "NULL", "HOME", "PWD",
  "SHELLID", "PSHOME", "EXECUTIONCONTEXT", "MYINVOCATION", "PSBOUNDPARAMETERS", "PSCOMMANDPATH",
  "PSSCRIPTROOT", "MATCHES", "LASTEXITCODE", "STACKTRACE", "EVENT", "EVENTARGS", "SENDER", "SOURCEARGS",
  "OFS", "PROFILE", "PSCULTURE", "PSUICULTURE", "PSVERSIONTABLE", "PSDEBUGCONTEXT", "PSSENDERINFO",
  "CONSOLEFILENAME", "NESTEDPROMPTLEVEL", "FOREACH", "SWITCH", "ISWINDOWS", "ISLINUX", "ISMACOS", "ISCORECLR",
  "ERRORACTIONPREFERENCE", "PROGRESSPREFERENCE", "VERBOSEPREFERENCE", "WARNINGPREFERENCE", "CONFIRMPREFERENCE",
]);

function sha256(text) {
  return nodeCrypto.createHash("sha256").update(String(text), "utf8").digest("hex");
}

// Zeilenenden vereinheitlichen, bevor gehasht wird: ein Skript, das im Browser mit \n und auf dem
// Agenten mit \r\n ankäme, hätte sonst zwei Hashes. Gespeichert und gehasht wird CRLF — das ist
// das, was Windows ausführt (cmd.exe verlangt es bei Sprungmarken sogar).
function normalizeBody(body) {
  return String(body ?? "").replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
}

function validateParamSpec(list) {
  if (list === undefined || list === null) return { parameters: [] };
  if (!Array.isArray(list)) return { error: "Parameter müssen eine Liste sein." };
  if (list.length > MAX_PARAMS) return { error: `Höchstens ${MAX_PARAMS} Parameter.` };
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") return { error: "Ungültiger Parameter." };
    const name = String(raw.name || "");
    if (!PARAM_NAME.test(name)) return { error: `Parametername „${name.slice(0, 40)}": nur Buchstaben, Ziffern und _ (mit Buchstabe am Anfang).` };
    if (RESERVED.has(name.toUpperCase())) return { error: `Parametername „${name}" ist reserviert.` };
    if (seen.has(name.toUpperCase())) return { error: `Parameter „${name}" doppelt.` };
    seen.add(name.toUpperCase());
    const type = String(raw.type || "string");
    if (!PARAM_TYPES[type]) return { error: `Parameter „${name}": unbekannter Typ.` };
    const p = { name, label: String(raw.label || name).slice(0, 80), type, required: raw.required === true };
    if (type === "choice") {
      const choices = Array.isArray(raw.choices) ? raw.choices.map((c) => String(c).slice(0, 100)).filter(Boolean) : [];
      if (choices.length === 0 || choices.length > 50) return { error: `Parameter „${name}": 1 bis 50 Auswahlwerte.` };
      p.choices = choices;
    }
    // Ein Vorgabewert für ein Geheimnis wäre ein Geheimnis im Skriptobjekt — genau das soll es
    // nicht geben (Kap. 88: "Keine Secrets hart in Scripts speichern").
    if (raw.default !== undefined && raw.default !== null && raw.default !== "" && type !== "secret") {
      const check = coerce(p, raw.default);
      if (check.error) return { error: `Vorgabe für „${name}": ${check.error}` };
      p.default = check.value;
    }
    out.push(p);
  }
  return { parameters: out };
}

// Einen Wert in den Parametertyp überführen. Liefert {value} oder {error}.
function coerce(spec, value) {
  switch (spec.type) {
    case "number": {
      const n = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
      if (!Number.isFinite(n)) return { error: "Zahl erwartet." };
      return { value: n };
    }
    case "boolean":
      if (typeof value === "boolean") return { value };
      if (value === "true" || value === "false") return { value: value === "true" };
      return { error: "Ja oder Nein erwartet." };
    case "choice":
      if (!spec.choices.includes(String(value))) return { error: "Wert nicht in der Auswahl." };
      return { value: String(value) };
    case "string":
    case "secret": {
      const s = String(value);
      if (s.length > 4000) return { error: "Zu lang (höchstens 4000 Zeichen)." };
      if (/[\u0000]/.test(s)) return { error: "Enthält ein Nullzeichen." };
      return { value: s };
    }
    default:
      return { error: "Unbekannter Typ." };
  }
}

// Aufrufwerte gegen die Parameter einer Version. Geheime Werte werden getrennt zurückgegeben: sie
// wandern verschlüsselt in rmm_commands.secret_params und nie in params, Audit oder Oberfläche.
// presentSecrets: Namen geheimer Parameter, für die schon ein gespeicherter Wert existiert (Job
// bearbeiten — der Browser bekommt den Wert nie zurück und kann ihn deshalb nicht mitschicken).
// Ein solches Pflichtfeld darf leer bleiben; der gespeicherte Wert gilt weiter (Review, Befund 2).
function validateArgs(parameters, args, { presentSecrets = new Set() } = {}) {
  const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  for (const key of Object.keys(input)) {
    if (!parameters.some((p) => p.name === key)) return { error: `Unbekannter Parameter: ${String(key).slice(0, 40)}` };
  }
  const values = {};
  const secrets = {};
  for (const p of parameters) {
    let v = input[p.name];
    if (v === undefined || v === null || v === "") {
      if (p.default !== undefined) v = p.default;
      else if (p.required && !(p.type === "secret" && presentSecrets.has(p.name))) return { error: `Parameter „${p.label}" fehlt.` };
      else continue;
    }
    const c = coerce(p, v);
    if (c.error) return { error: `${p.label}: ${c.error}` };
    if (p.type === "secret") secrets[p.name] = c.value;
    else values[p.name] = c.value;
  }
  return { values, secrets };
}

function validateVersionInput({ language, body, parameters, timeoutSeconds }) {
  if (!LANGUAGES[language]) return { error: "Unbekannte Sprache." };
  const text = normalizeBody(body);
  if (!text.trim()) return { error: "Das Skript ist leer." };
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return { error: "Skript zu groß (höchstens 256 KB)." };
  const spec = validateParamSpec(parameters);
  if (spec.error) return spec;
  const t = timeoutSeconds === undefined || timeoutSeconds === null || timeoutSeconds === "" ? 300 : Number(timeoutSeconds);
  if (!Number.isInteger(t) || t < 10 || t > 4 * 3600) return { error: "Zeitlimit: 10 Sekunden bis 4 Stunden." };
  return { body: text, sha256: sha256(text), parameters: spec.parameters, timeoutSeconds: t };
}

module.exports = {
  LANGUAGES, PARAM_TYPES, MAX_BODY_BYTES, PARAM_NAME,
  sha256, normalizeBody, validateParamSpec, validateArgs, validateVersionInput, coerce,
};
