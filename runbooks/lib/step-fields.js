// Formularfelder, Bedingungen und Rolle je Schritt (Tiefe-Runde runbooks-tiefe, Audit A5 R4 + R8).
// Reine Logik ohne I/O, damit sie direkt testbar ist.
//
// Vorlagenschritt (steps_json):
//   fields:    [{ key, label, type, required, options? }]  — type: text|number|bool|select|date|file
//   condition: { step, field, equals } | null               — Schritt erscheint nur, wenn Feld `field`
//              des FRÜHEREN Schritts Nr. `step` den Wert `equals` hat (Ja/Nein: "ja"/"nein")
//   roleGroup: ""                                           — nur Mitglieder dieser Gruppe (und
//              Administratoren) dürfen den Schritt abhaken, überspringen oder ausfüllen
// Durchlaufschritt (run_steps): fields_json/condition_json/role_group als Kopie der Vorlage,
// values_json = { key: Wert } (Dateien liegen in run_files, nicht in values_json).
"use strict";

const FIELD_TYPES = ["text", "number", "bool", "select", "date", "file"];
const FIELD_TYPE_LABELS = { text: "Text", number: "Zahl", bool: "Ja/Nein", select: "Auswahl", date: "Datum", file: "Datei" };
const FIELD_LIMITS = { fields: 12, label: 80, options: 30, option: 80, text: 1000, roleGroup: 60, equals: 80 };
// Gruppennamen wie in Authentik (tool-runbooks, admins, Techniker …): Buchstaben, Ziffern, Leer-
// und die üblichen Trennzeichen. Kein „|“ — das trennt X-Authentik-Groups.
const GROUP_RE = /^[\p{L}\p{N} ._-]+$/u;

function str(v) {
  return v == null ? "" : String(v);
}

// Schlüssel aus der Beschriftung: klein, ASCII, Unterstrich — stabil, damit Werte und Bedingungen
// eine Umbenennung der Beschriftung überleben, solange der Schlüssel mitgeschickt wird.
function slugKey(label) {
  const base = str(label)
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return base || "feld";
}
const KEY_RE = /^[a-z0-9_]{1,40}$/;

// Felder eines Vorlagenschritts prüfen. prefix = "Schritt 3" für die Fehlermeldung.
function normalizeFields(raw, prefix) {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: `${prefix}: Felder müssen eine Liste sein` };
  if (raw.length > FIELD_LIMITS.fields) return { error: `${prefix}: höchstens ${FIELD_LIMITS.fields} Felder je Schritt` };
  const out = [];
  const keys = new Set();
  for (let i = 0; i < raw.length; i++) {
    const f = raw[i];
    const where = `${prefix}, Feld ${i + 1}`;
    if (!f || typeof f !== "object") return { error: `${where}: ungültiges Format` };
    const label = str(f.label).trim();
    if (!label) return { error: `${where}: Beschriftung erforderlich` };
    if (label.length > FIELD_LIMITS.label) return { error: `${where}: Beschriftung höchstens ${FIELD_LIMITS.label} Zeichen` };
    const type = str(f.type).trim() || "text";
    if (!FIELD_TYPES.includes(type)) return { error: `${where}: unbekannter Feldtyp „${type}“` };
    let key = str(f.key).trim();
    if (key && !KEY_RE.test(key)) return { error: `${where}: Schlüssel nur aus a–z, 0–9 und _` };
    if (!key) key = slugKey(label);
    let unique = key;
    for (let n = 2; keys.has(unique); n++) unique = `${key.slice(0, 36)}_${n}`;
    keys.add(unique);
    const field = { key: unique, label, type, required: f.required === true || f.required === 1 || f.required === "1" };
    if (type === "select") {
      const opts = Array.isArray(f.options) ? f.options.map((o) => str(o).trim()).filter(Boolean) : [];
      const uniq = [...new Set(opts)];
      if (uniq.length === 0) return { error: `${where}: Auswahl braucht mindestens eine Option` };
      if (uniq.length > FIELD_LIMITS.options) return { error: `${where}: höchstens ${FIELD_LIMITS.options} Optionen` };
      if (uniq.some((o) => o.length > FIELD_LIMITS.option)) return { error: `${where}: Option höchstens ${FIELD_LIMITS.option} Zeichen` };
      field.options = uniq;
    }
    out.push(field);
  }
  return { value: out };
}

function normalizeRoleGroup(raw, prefix) {
  const g = str(raw).trim();
  if (!g) return { value: "" };
  if (g.length > FIELD_LIMITS.roleGroup) return { error: `${prefix}: Gruppe höchstens ${FIELD_LIMITS.roleGroup} Zeichen` };
  if (!GROUP_RE.test(g)) return { error: `${prefix}: Gruppenname enthält unzulässige Zeichen` };
  return { value: g };
}

// Bedingung gegen die bereits geprüften früheren Schritte (steps[0..index-1]).
function normalizeCondition(raw, index, earlierSteps, prefix) {
  if (raw == null || raw === "" || (typeof raw === "object" && !raw.step && !raw.field)) return { value: null };
  if (typeof raw !== "object") return { error: `${prefix}: Bedingung ungültig` };
  const step = Number(raw.step);
  if (!Number.isInteger(step) || step < 1 || step > index) return { error: `${prefix}: Bedingung muss sich auf einen früheren Schritt beziehen` };
  const ref = earlierSteps[step - 1];
  const fieldKey = str(raw.field).trim();
  const refField = ref && (ref.fields || []).find((f) => f.key === fieldKey);
  if (!refField) return { error: `${prefix}: Bedingung verweist auf ein unbekanntes Feld in Schritt ${step}` };
  if (refField.type === "file") return { error: `${prefix}: Bedingung auf ein Datei-Feld ist nicht möglich` };
  let equals = str(raw.equals).trim();
  if (refField.type === "bool") {
    const b = boolOf(equals);
    if (b == null) return { error: `${prefix}: Bedingung auf Ja/Nein braucht „ja“ oder „nein“` };
    equals = b ? "ja" : "nein";
  } else if (refField.type === "select" && !refField.options.includes(equals)) {
    return { error: `${prefix}: Bedingung nennt eine Option, die es in Schritt ${step} nicht gibt` };
  }
  if (!equals) return { error: `${prefix}: Bedingung braucht einen Vergleichswert` };
  if (equals.length > FIELD_LIMITS.equals) return { error: `${prefix}: Vergleichswert höchstens ${FIELD_LIMITS.equals} Zeichen` };
  return { value: { step, field: fieldKey, equals } };
}

function boolOf(v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  const s = str(v).trim().toLowerCase();
  if (["ja", "true", "1", "yes"].includes(s)) return true;
  if (["nein", "false", "0", "no"].includes(s)) return false;
  return null;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function validDate(s) {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

// Einen eingegebenen Wert prüfen. Leer ("" / null) = Wert entfernen. Ergebnis { value } | { error }.
function validateValue(field, raw) {
  const label = `„${field.label}“`;
  if (raw == null || raw === "") return { value: null };
  switch (field.type) {
    case "text": {
      const s = str(raw).trim();
      if (s.length > FIELD_LIMITS.text) return { error: `${label}: höchstens ${FIELD_LIMITS.text} Zeichen` };
      return { value: s || null };
    }
    case "number": {
      const n = typeof raw === "number" ? raw : Number(str(raw).trim().replace(",", "."));
      if (!Number.isFinite(n) || Math.abs(n) > 1e12) return { error: `${label}: keine gültige Zahl` };
      return { value: n };
    }
    case "bool": {
      const b = boolOf(raw);
      if (b == null) return { error: `${label}: nur Ja oder Nein` };
      return { value: b };
    }
    case "select": {
      const s = str(raw).trim();
      if (!field.options.includes(s)) return { error: `${label}: unbekannte Option` };
      return { value: s };
    }
    case "date": {
      const s = str(raw).trim();
      if (!validDate(s)) return { error: `${label}: Datum im Format JJJJ-MM-TT` };
      return { value: s };
    }
    default:
      return { error: `${label}: Dateien werden hochgeladen, nicht eingetippt` };
  }
}

// Mehrere Werte (PATCH { values: { key: wert } }) gegen die Felder des Schritts prüfen und mit dem
// bisherigen Stand zusammenführen. Ergebnis { value: neuerStand } | { error }.
function mergeValues(fields, current, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { error: "Werte müssen ein Objekt sein" };
  const next = { ...(current || {}) };
  for (const [key, raw] of Object.entries(patch)) {
    const field = fields.find((f) => f.key === key);
    if (!field) return { error: `Unbekanntes Feld „${key}“` };
    const r = validateValue(field, raw);
    if (r.error) return r;
    if (r.value == null) delete next[key];
    else next[key] = r.value;
  }
  return { value: next };
}

// Welche Pflichtfelder fehlen noch? fileCounts: Map key → Anzahl hochgeladener Dateien.
function missingRequired(fields, values, fileCounts) {
  const v = values || {};
  return (fields || [])
    .filter((f) => f.required)
    .filter((f) => (f.type === "file" ? !((fileCounts && fileCounts.get(f.key)) > 0) : v[f.key] == null || v[f.key] === ""))
    .map((f) => f.label);
}

function valueMatches(field, value, equals) {
  if (value == null) return false;
  if (field && field.type === "bool") return (value === true ? "ja" : "nein") === equals;
  return String(value) === String(equals);
}

function parseJson(text, fallback) {
  if (text == null || text === "") return fallback;
  try {
    const v = JSON.parse(text);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

// DB-Zeilen der Schritte eines Durchlaufs (nach position sortiert) um fields/values/condition und
// `hidden` ergänzen. Ein Schritt ist ausgeblendet, wenn seine Bedingung nicht erfüllt ist ODER der
// Schritt, auf den sie verweist, selbst ausgeblendet ist. Ausgeblendete Schritte zählen weder im
// Fortschritt noch für den Abschluss (lib/progress.js).
function annotateSteps(rows) {
  const byPos = new Map();
  const out = [];
  for (const row of rows) {
    const s = {
      ...row,
      fields: parseJson(row.fields_json, []),
      values: parseJson(row.values_json, {}),
      condition: parseJson(row.condition_json, null),
    };
    s.hidden = false;
    if (s.condition && s.condition.step) {
      const ref = byPos.get(Number(s.condition.step));
      if (!ref || ref.hidden) s.hidden = true;
      else {
        const f = (ref.fields || []).find((x) => x.key === s.condition.field);
        s.hidden = !valueMatches(f, ref.values[s.condition.field], s.condition.equals);
      }
    }
    byPos.set(Number(s.position), s);
    out.push(s);
  }
  return out;
}

// Anzeigewert für Nachweis, CSV und Protokoll.
function displayValue(field, value) {
  if (value == null || value === "") return "";
  if (field.type === "bool") return value === true ? "Ja" : "Nein";
  if (field.type === "date") {
    const m = DATE_RE.exec(String(value));
    return m ? `${m[3]}.${m[2]}.${m[1]}` : String(value);
  }
  if (field.type === "number") return String(value).replace(".", ",");
  return String(value);
}

function describeCondition(condition, steps) {
  if (!condition) return "";
  const ref = steps.find((s) => Number(s.position) === Number(condition.step));
  const f = ref && (ref.fields || []).find((x) => x.key === condition.field);
  const label = f ? f.label : condition.field;
  return `nur wenn Schritt ${condition.step} „${label}“ = ${condition.equals}`;
}

module.exports = {
  FIELD_TYPES, FIELD_TYPE_LABELS, FIELD_LIMITS, GROUP_RE,
  slugKey, normalizeFields, normalizeRoleGroup, normalizeCondition, validateValue, mergeValues,
  missingRequired, annotateSteps, displayValue, describeCondition, boolOf, parseJson,
};
