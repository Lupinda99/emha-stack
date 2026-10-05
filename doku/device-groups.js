// Dynamische Gerätegruppen (Masterplan Kap. 63–65): gespeicherte Regeln, ausgewertet im Code —
// nie als SQL-Fragment. Felder kommen aus einer festen Liste; alles andere matcht nie.
const { diskFree } = require("./checks");

const FIELDS = {
  name:                     { label: "Name", kind: "string" },
  os:                       { label: "Betriebssystem", kind: "string" },
  geraetetyp:               { label: "Gerätetyp", kind: "string" },
  standort:                 { label: "Standort (Freitext)", kind: "string" },
  ip_adresse:               { label: "IP-Adresse", kind: "string" },
  "metrics.pending_reboot": { label: "Neustart ausstehend", kind: "boolean" },
  "metrics.defender_ok":    { label: "Defender aktiv", kind: "boolean" },
  "metrics.firewall_ok":    { label: "Firewall aktiv", kind: "boolean" },
  "metrics.cpu_percent":    { label: "CPU %", kind: "number" },
  "metrics.mem_percent":    { label: "RAM %", kind: "number" },
  "disk.c.free_percent":    { label: "C: frei %", kind: "number" },
  "agent.agent_version":    { label: "Agent-Version", kind: "version" },
  "agent.status":           { label: "Agent-Status", kind: "string" },
  "agent.last_heartbeat_at":{ label: "Letzter Heartbeat", kind: "date" },
  "agent.service_mode":     { label: "Agent läuft als Dienst", kind: "boolean" },
  // Inventar-Tiefe ab Agent 2.9 (lib/hardware-inventory.js snapshotFields). Werte als Wörter, damit eine Regel
  // lesbar bleibt; ohne Block (Agent vor 2.9) ist das Feld leer („ist leer“ trifft).
  "hw.tpm":                 { label: "TPM (bereit, nicht bereit, vorhanden, fehlt)", kind: "string" },
  "hw.secureBoot":          { label: "Secure Boot an", kind: "boolean" },
  "hw.entra":               { label: "Entra ID (entra, hybrid, registriert, keine)", kind: "string" },
  "hw.batteryHealth":       { label: "Akku-Gesundheit %", kind: "number" },
  "hw.cpuName":             { label: "Prozessor", kind: "string" },
  "sw.officeVersion":       { label: "Office-Version", kind: "version" },
};
const OPERATORS = ["equals", "not_equals", "contains", "less_than", "greater_than", "is_empty", "older_than_minutes"];
// Ja/Nein-Felder (kind boolean): nur diese Vergleiche ergeben einen Sinn (Nachzug rp, Befund F2).
const BOOLEAN_OPERATORS = ["equals", "not_equals", "is_empty"];

// Wert einer Ja/Nein-Regel: ja/nein, an/aus, true/false, 1/0 (auch als echte Wahrheitswerte und Zahlen, Groß-/
// Kleinschreibung egal). Alles andere ist null — eine solche Regel wird beim Speichern abgelehnt und trifft nie.
// Früher galt jedes Wort außer „true“ still als falsch: „Secure Boot an ist gleich ja“ fand die Geräte mit Secure Boot AUS.
const BOOL_WORDS = new Map([["ja", true], ["an", true], ["true", true], ["1", true], ["nein", false], ["aus", false], ["false", false], ["0", false]]);
function parseBool(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1 ? true : value === 0 ? false : null;
  if (typeof value !== "string") return null;
  const b = BOOL_WORDS.get(value.trim().toLowerCase());
  return b === undefined ? null : b;
}

function resolveField(field, dev) {
  if (!(field in FIELDS)) return undefined;
  if (field === "disk.c.free_percent") return diskFree(dev.metrics, "C:");
  const [head, tail] = field.includes(".") ? field.split(".", 2) : [null, field];
  return head ? dev?.[head]?.[tail] : dev?.[tail];
}

function cmpVersion(a, b) {
  const pa = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  return 0;
}

function testRule(rule, dev, now) {
  const def = FIELDS[rule?.field];
  if (!def || !OPERATORS.includes(rule.operator)) return false;
  const actual = resolveField(rule.field, dev);
  const expected = rule.value;
  if (def.kind === "boolean" && rule.operator !== "is_empty") {
    // Unbekannter Wert oder unpassender Vergleich trifft nie — weder bei „ist gleich“ noch bei „ist nicht“.
    const want = parseBool(expected);
    if (want === null || !BOOLEAN_OPERATORS.includes(rule.operator)) return false;
    return rule.operator === "equals" ? actual === want : actual !== want;
  }
  switch (rule.operator) {
    case "is_empty":
      return actual === undefined || actual === null || String(actual).trim() === "";
    case "equals":
      if (def.kind === "version") return cmpVersion(actual, expected) === 0;
      return String(actual ?? "").toLowerCase() === String(expected ?? "").toLowerCase();
    case "not_equals":
      return !testRule({ ...rule, operator: "equals" }, dev, now);
    case "contains":
      return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "less_than":
      if (def.kind === "version") return actual != null && cmpVersion(actual, expected) < 0;
      return actual != null && Number(actual) < Number(expected);
    case "greater_than":
      if (def.kind === "version") return actual != null && cmpVersion(actual, expected) > 0;
      return actual != null && Number(actual) > Number(expected);
    case "older_than_minutes":
      if (!actual) return false;
      return (now - new Date(actual)) / 60000 > Number(expected);
    default:
      return false;
  }
}

// rules: {all:[…]} und/oder {any:[…]}; leer = keine Treffer (eine Gruppe ohne Regel ist ein Fehler,
// keine "alle Geräte"-Gruppe — das wäre bei 3000 Geräten ein gefährlicher Standard).
function matchesGroup(rules, dev, now = Date.now()) {
  const all = Array.isArray(rules?.all) ? rules.all : [];
  const any = Array.isArray(rules?.any) ? rules.any : [];
  if (all.length === 0 && any.length === 0) return false;
  if (!all.every((r) => testRule(r, dev, now))) return false;
  if (any.length > 0 && !any.some((r) => testRule(r, dev, now))) return false;
  return true;
}

function validateRules(rules) {
  const lists = [rules?.all, rules?.any].filter((x) => x !== undefined);
  if (lists.length === 0 || lists.some((l) => !Array.isArray(l))) return "Regeln müssen als {all:[…]} oder {any:[…]} vorliegen.";
  const count = lists.reduce((n, l) => n + l.length, 0);
  if (count === 0) return "Mindestens eine Regel ist nötig.";
  if (count > 20) return "Höchstens 20 Regeln je Gruppe.";
  for (const r of lists.flat()) {
    if (!FIELDS[r?.field]) return `Unbekanntes Feld: ${String(r?.field).slice(0, 40)}`;
    if (!OPERATORS.includes(r.operator)) return `Unbekannter Operator: ${String(r.operator).slice(0, 40)}`;
    if (r.operator !== "is_empty" && (r.value === undefined || String(r.value).length > 200)) return "Wert fehlt oder ist zu lang.";
    if (FIELDS[r.field].kind === "boolean") {
      const label = FIELDS[r.field].label;
      if (!BOOLEAN_OPERATORS.includes(r.operator)) return `„${label}“ ist ein Ja/Nein-Feld: nur „ist gleich“, „ist nicht“ oder „ist leer“.`;
      if (r.operator !== "is_empty" && parseBool(r.value) === null) return `„${label}“: Wert „${String(r.value).slice(0, 40)}“ ist weder ja noch nein.`;
    }
  }
  return null;
}

module.exports = { FIELDS, OPERATORS, BOOLEAN_OPERATORS, matchesGroup, validateRules, resolveField, parseBool };
