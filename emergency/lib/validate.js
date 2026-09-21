// Validierung als eigener, ablehnender Schritt vor dem Persistieren. Jede Funktion liefert entweder
// { error: "deutsche Meldung" } oder { value: <normalisiertes Objekt> } — der Server schreibt
// ausschließlich `value`, nie den rohen Body.
"use strict";

const { SCENARIO_KINDS } = require("./templates");

const SYSTEM_KINDS = ["Server", "Dienst", "Netz", "Cloud", "Telefonie", "Sonstiges"];
const CRITICALITIES = ["hoch", "mittel", "niedrig"];

const LIMITS = {
  name: 120,
  role: 80,
  address: 500,
  notes: 2000,
  phone: 40,
  email: 200,
  availability: 200,
  location: 200,
  depends_on: 500,
  steps: 5000,
  escalation: 1000,
  backup_location: 300,
  version: 40,
  storage_note: 500,
  custom_intro: 5000,
  title: 120,
};

// Tolerant: Ziffern, Leerzeichen, Klammern, Schrägstrich, Bindestrich, Punkt, ein führendes Plus.
// Zusätzlich mindestens drei Ziffern (unten geprüft), damit „112“ durchgeht, aber „+“ oder „()“ nicht.
const PHONE_RE = /^\+?[0-9(][0-9 \-\/().]*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function text(value, max, label, { required = false } = {}) {
  const s = value == null ? "" : String(value).replace(/\r\n/g, "\n").trim();
  if (required && !s) return { error: `${label} erforderlich` };
  if (s.length > max) return { error: `${label} darf höchstens ${max} Zeichen lang sein` };
  return { value: s };
}

function phone(value, label, { required = false } = {}) {
  const r = text(value, LIMITS.phone, label, { required });
  if (r.error) return r;
  if (!r.value) return r;
  const digits = r.value.replace(/\D/g, "");
  if (!PHONE_RE.test(r.value) || digits.length < 3) return { error: `${label}: keine gültige Telefonnummer (Ziffern, Leerzeichen, /, -, Klammern; z. B. 0731 123456)` };
  return r;
}

function email(value) {
  const r = text(value, LIMITS.email, "E-Mail");
  if (r.error) return r;
  if (r.value && !EMAIL_RE.test(r.value)) return { error: "E-Mail: keine gültige Adresse" };
  return r;
}

function isoDate(value, label) {
  const r = text(value, 10, label);
  if (r.error) return r;
  if (!r.value) return { value: null };
  if (!DATE_RE.test(r.value)) return { error: `${label}: Datum im Format JJJJ-MM-TT erwartet` };
  const d = new Date(r.value + "T00:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== r.value) return { error: `${label}: kein gültiges Datum` };
  return { value: r.value };
}

function optionalNumber(value, label, { min = 0, max = 100000 } = {}) {
  if (value == null || value === "") return { value: null };
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return { error: `${label}: Zahl zwischen ${min} und ${max} erwartet` };
  return { value: n };
}

function integer(value, label, { min = 0, max = 100000, fallback = 0 } = {}) {
  if (value == null || value === "") return { value: fallback };
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return { error: `${label}: ganze Zahl zwischen ${min} und ${max} erwartet` };
  return { value: n };
}

// Reihenfolge der Prüfungen = Reihenfolge der Felder im Formular, damit die erste Meldung zum
// ersten fehlerhaften Feld gehört.
function collect(fields) {
  const out = {};
  for (const [key, result] of Object.entries(fields)) {
    if (result.error) return { error: result.error };
    out[key] = result.value;
  }
  return { value: out };
}

function validateCustomer(body) {
  const b = body || {};
  return collect({
    name: text(b.name, LIMITS.name, "Name", { required: true }),
    address: text(b.address, LIMITS.address, "Adresse"),
    notes: text(b.notes, LIMITS.notes, "Notizen"),
  });
}

function validateContact(body) {
  const b = body || {};
  const r = collect({
    role: text(b.role, LIMITS.role, "Rolle", { required: true }),
    name: text(b.name, LIMITS.name, "Name", { required: true }),
    phone: phone(b.phone, "Telefon", { required: true }),
    phone_alt: phone(b.phone_alt, "Telefon (alternativ)"),
    email: email(b.email),
    availability: text(b.availability, LIMITS.availability, "Erreichbarkeit"),
  });
  if (r.error) return r;
  r.value.is_primary = b.is_primary === true || b.is_primary === 1 || b.is_primary === "1" ? 1 : 0;
  return r;
}

function validateSystem(body) {
  const b = body || {};
  const kind = String(b.kind || "Sonstiges").trim();
  if (!SYSTEM_KINDS.includes(kind)) return { error: `Art: erlaubt sind ${SYSTEM_KINDS.join(", ")}` };
  const criticality = String(b.criticality || "mittel").trim();
  if (!CRITICALITIES.includes(criticality)) return { error: "Kritikalität: erlaubt sind hoch, mittel, niedrig" };
  const r = collect({
    name: text(b.name, LIMITS.name, "Name", { required: true }),
    location: text(b.location, LIMITS.location, "Standort"),
    depends_on: text(b.depends_on, LIMITS.depends_on, "Abhängig von"),
    restart_order: integer(b.restart_order, "Wiederanlauf-Reihenfolge", { min: 0, max: 999, fallback: 0 }),
    recovery_steps: text(b.recovery_steps, LIMITS.steps, "Wiederanlaufschritte"),
    rto_hours: optionalNumber(b.rto_hours, "RTO (Stunden)", { min: 0, max: 8760 }),
    rpo_hours: optionalNumber(b.rpo_hours, "RPO (Stunden)", { min: 0, max: 8760 }),
    backup_location: text(b.backup_location, LIMITS.backup_location, "Sicherungsort"),
    notes: text(b.notes, LIMITS.notes, "Notizen"),
  });
  if (r.error) return r;
  r.value.kind = kind;
  r.value.criticality = criticality;
  return r;
}

function validateScenario(body) {
  const b = body || {};
  const kind = String(b.kind || "").trim();
  if (!SCENARIO_KINDS.includes(kind)) return { error: `Szenario-Art: erlaubt sind ${SCENARIO_KINDS.join(", ")}` };
  const r = collect({
    title: text(b.title, LIMITS.title, "Titel", { required: true }),
    immediate_steps: text(b.immediate_steps, LIMITS.steps, "Sofortmaßnahmen", { required: true }),
    dont_do: text(b.dont_do, LIMITS.steps, "Was nicht tun"),
    escalation: text(b.escalation, LIMITS.escalation, "Eskalation"),
  });
  if (r.error) return r;
  r.value.kind = kind;
  return r;
}

function validateMeta(body) {
  const b = body || {};
  const r = collect({
    version: text(b.version, LIMITS.version, "Version"),
    valid_until: isoDate(b.valid_until, "Gültig bis"),
    approved_by: text(b.approved_by, LIMITS.name, "Freigegeben durch"),
    storage_note: text(b.storage_note, LIMITS.storage_note, "Aufbewahrungsort"),
    custom_intro: text(b.custom_intro, LIMITS.custom_intro, "Einleitung"),
  });
  if (r.error) return r;
  if (b.last_reviewed_at == null || b.last_reviewed_at === "") {
    r.value.last_reviewed_at = null;
  } else {
    const n = Number(b.last_reviewed_at);
    if (!Number.isFinite(n) || n < 0) return { error: "Letzte Prüfung: Zeitstempel erwartet" };
    r.value.last_reviewed_at = Math.round(n);
  }
  if (!r.value.version) r.value.version = "1.0";
  return r;
}

// PATCH …/order: { ids: [3, 1, 2] } — vollständige, doppeltfreie Liste ganzer Zahlen.
function validateOrder(body) {
  const ids = body && body.ids;
  if (!Array.isArray(ids) || ids.length === 0) return { error: "ids: Liste der Einträge in neuer Reihenfolge erforderlich" };
  const out = [];
  for (const raw of ids) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { error: "ids: nur ganze Zahlen erlaubt" };
    if (out.includes(n)) return { error: "ids: Eintrag mehrfach enthalten" };
    out.push(n);
  }
  return { value: out };
}

module.exports = {
  validateCustomer,
  validateContact,
  validateSystem,
  validateScenario,
  validateMeta,
  validateOrder,
  SYSTEM_KINDS,
  CRITICALITIES,
  LIMITS,
};
