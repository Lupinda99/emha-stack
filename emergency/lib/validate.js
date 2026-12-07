// Validierung als eigener, ablehnender Schritt vor dem Persistieren. Jede Funktion liefert entweder
// { error: "deutsche Meldung" } oder { value: <normalisiertes Objekt> } — der Server schreibt
// ausschließlich `value`, nie den rohen Body.
"use strict";

const { SCENARIO_KINDS } = require("./templates");
const { NIS2_CLASSES, DPA_AUTHORITIES, TRIGGERS, DEADLINE_RULES, PERSONAL_DATA_VALUES, SIGNIFICANT_VALUES, OUTCOMES } = require("./duties");
const { PROCESS_CRITICALITIES, IMPACT_KEYS } = require("./bia");
const { EXERCISE_KINDS, EXERCISE_RESULTS } = require("./exercises");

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
    backup_interval_hours: optionalNumber(b.backup_interval_hours, "Sicherungsintervall (Stunden)", { min: 0, max: 8760 }),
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

// --- Tiefe-Runde emergency-tiefe: Meldepflichten, Alarmierung, BIA, Übungen, Vorfälle ------------
function oneOf(value, list, label, fallback) {
  const v = value == null || value === "" ? fallback : String(value).trim();
  if (!list.includes(v)) return { error: `${label}: erlaubt sind ${list.filter(Boolean).join(", ")}` };
  return { value: v };
}
function flag(value) {
  return value === true || value === 1 || value === "1" || value === "true" ? 1 : 0;
}
function optionalInt(value, label, { min = 0, max = 100000 } = {}) {
  if (value == null || value === "") return { value: null };
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return { error: `${label}: ganze Zahl zwischen ${min} und ${max} erwartet` };
  return { value: n };
}
function timestamp(value, label, { required = false } = {}) {
  if (value == null || value === "") return required ? { error: `${label} erforderlich` } : { value: null };
  const n = typeof value === "number" ? value : Date.parse(String(value));
  // Nicht vor 2000 und höchstens einen Tag in der Zukunft (Uhrzeit-Verschiebung zwischen Geräten).
  if (!Number.isFinite(n) || n < 946684800000 || n > Date.now() + 24 * 60 * 60 * 1000) return { error: `${label}: gültiger Zeitpunkt erwartet (nicht in der Zukunft)` };
  return { value: Math.round(n) };
}

function validateProfile(body) {
  const b = body || {};
  const r = collect({
    nis2_class: oneOf(b.nis2_class, NIS2_CLASSES, "NIS2-Einstufung", ""),
    dpa_state: oneOf(b.dpa_state, ["", ...Object.keys(DPA_AUTHORITIES)], "Bundesland der Datenschutz-Aufsicht", ""),
    dpa_contact: text(b.dpa_contact, 500, "Datenschutz-Aufsicht (Hinweis)"),
    insurer: text(b.insurer, LIMITS.name, "Versicherer"),
    insurance_policy: text(b.insurance_policy, 80, "Police-Nr."),
    insurance_hotline: phone(b.insurance_hotline, "Schaden-Hotline"),
    insurance_deadline_hours: optionalNumber(b.insurance_deadline_hours, "Meldefrist der Versicherung (Stunden)", { min: 0, max: 8760 }),
    notes: text(b.notes, LIMITS.notes, "Hinweise"),
  });
  if (r.error) return r;
  r.value.kritis = flag(b.kritis);
  return r;
}

function validateDuty(body) {
  const b = body || {};
  const r = collect({
    label: text(b.label, LIMITS.title, "Bezeichnung", { required: true }),
    recipient: text(b.recipient, 300, "Empfänger"),
    legal_basis: text(b.legal_basis, 200, "Rechtsgrundlage"),
    deadline_hours: optionalNumber(b.deadline_hours, "Frist (Stunden)", { min: 0, max: 8760 }),
    deadline_rule: oneOf(b.deadline_rule, DEADLINE_RULES, "Fristregel", ""),
    trigger: oneOf(b.trigger, TRIGGERS, "Auslöser", "security"),
    channel: text(b.channel, 300, "Meldeweg"),
    notes: text(b.notes, LIMITS.notes, "Hinweise"),
  });
  if (r.error) return r;
  r.value.active = b.active === undefined ? 1 : flag(b.active);
  return r;
}

function validateAlarmLevel(body, contactIds) {
  const b = body || {};
  const r = collect({
    criteria: text(b.criteria, LIMITS.escalation * 2, "Kriterien"),
    decided_by: text(b.decided_by, 200, "Wer ruft aus"),
    actions: text(b.actions, LIMITS.steps, "Maßnahmen"),
  });
  if (r.error) return r;
  const raw = Array.isArray(b.chain) ? b.chain : [];
  if (raw.length > 30) return { error: "Alarmierungskette: höchstens 30 Einträge" };
  const chain = [];
  for (const c of raw) {
    const id = Number(c && c.contactId);
    if (!Number.isInteger(id) || !contactIds.includes(id)) return { error: "Alarmierungskette: unbekannter Kontakt" };
    if (chain.some((x) => x.contactId === id)) return { error: "Alarmierungskette: Kontakt doppelt" };
    const reach = optionalInt(c.reachMinutes, "Erreichbar innerhalb (Minuten)", { min: 0, max: 10080 });
    if (reach.error) return reach;
    const note = text(c.note, 200, "Hinweis zur Alarmierung");
    if (note.error) return note;
    chain.push({ contactId: id, reachMinutes: reach.value, note: note.value });
  }
  r.value.chain = chain;
  return r;
}

function validateProcess(body, { contactIds = [], systemIds = [] } = {}) {
  const b = body || {};
  const r = collect({
    name: text(b.name, LIMITS.name, "Name", { required: true }),
    criticality: oneOf(b.criticality, PROCESS_CRITICALITIES, "Kritikalität", "mittel"),
    mtpd_hours: optionalNumber(b.mtpd_hours, "MTPD (Stunden)", { min: 0, max: 8760 }),
    rto_target_hours: optionalNumber(b.rto_target_hours, "RTO-Ziel (Stunden)", { min: 0, max: 8760 }),
    rpo_target_hours: optionalNumber(b.rpo_target_hours, "RPO-Ziel (Stunden)", { min: 0, max: 8760 }),
    emergency_operation: text(b.emergency_operation, LIMITS.steps, "Notbetrieb"),
    notes: text(b.notes, LIMITS.notes, "Notizen"),
  });
  if (r.error) return r;
  for (const k of IMPACT_KEYS) {
    const v = optionalInt(b[k], "Schadensstufe", { min: 1, max: 4 });
    if (v.error) return v;
    r.value[k] = v.value;
  }
  if (b.owner_contact_id == null || b.owner_contact_id === "") r.value.owner_contact_id = null;
  else {
    const id = Number(b.owner_contact_id);
    if (!contactIds.includes(id)) return { error: "Verantwortlich: unbekannter Kontakt" };
    r.value.owner_contact_id = id;
  }
  const ids = Array.isArray(b.systemIds) ? b.systemIds.map(Number) : [];
  if (ids.some((id) => !systemIds.includes(id))) return { error: "Systeme: unbekanntes System" };
  r.value.systemIds = [...new Set(ids)];
  return r;
}

function validateExercise(body, { scenarioIds = [] } = {}) {
  const b = body || {};
  const r = collect({
    kind: oneOf(b.kind, EXERCISE_KINDS, "Art der Übung", "tabletop"),
    title: text(b.title, LIMITS.title, "Titel", { required: true }),
    planned_on: isoDate(b.planned_on, "Geplant am"),
    performed_on: isoDate(b.performed_on, "Durchgeführt am"),
    participants: text(b.participants, 1000, "Teilnehmende"),
    result: oneOf(b.result, EXERCISE_RESULTS, "Ergebnis", ""),
    findings: text(b.findings, LIMITS.steps, "Feststellungen"),
    measures: text(b.measures, LIMITS.steps, "Maßnahmen"),
    measures_due: isoDate(b.measures_due, "Maßnahmen bis"),
  });
  // Fehlen Titel und Datum zugleich, beides nennen (sonst kommt die zweite Meldung erst im zweiten Anlauf).
  if (r.error === "Titel erforderlich" && !b.planned_on && !b.performed_on) return { error: "Titel sowie Geplant am oder Durchgeführt am erforderlich" };
  if (r.error) return r;
  if (!r.value.planned_on && !r.value.performed_on) return { error: "Geplant am oder Durchgeführt am erforderlich" };
  if (r.value.performed_on && r.value.performed_on > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) return { error: "Durchgeführt am: liegt in der Zukunft" };
  if (r.value.result && !r.value.performed_on) return { error: "Ergebnis nur mit Datum der Durchführung" };
  r.value.measures_done = flag(b.measures_done);
  if (b.scenario_id == null || b.scenario_id === "") r.value.scenario_id = null;
  else {
    const id = Number(b.scenario_id);
    if (!scenarioIds.includes(id)) return { error: "Szenario: unbekannt" };
    r.value.scenario_id = id;
  }
  return r;
}

// Vorfall aus doku anmelden (interner Aufruf).
function validateIncidentRegister(body) {
  const b = body || {};
  const r = collect({
    title: text(b.title, 200, "Titel"),
    url: text(b.url, 500, "Link"),
    opened_at: timestamp(b.openedAt, "Geöffnet am", { required: true }),
  });
  if (r.error) return r;
  if (r.value.url && !/^https?:\/\//.test(r.value.url)) return { error: "Link: nur http(s)" };
  return r;
}

// Kenntnisnahme und Einschätzung ändern — nur die mitgeschickten Felder.
function validateIncidentUpdate(body) {
  const b = body || {};
  const out = {};
  if ("awareAt" in b) {
    const t = timestamp(b.awareAt, "Kenntnisnahme", { required: true });
    if (t.error) return t;
    out.aware_at = t.value;
  }
  if ("personalData" in b) {
    const v = oneOf(b.personalData, PERSONAL_DATA_VALUES, "Personenbezogene Daten betroffen", "unklar");
    if (v.error) return v;
    out.personal_data = v.value;
  }
  if ("significant" in b) {
    const v = oneOf(b.significant, SIGNIFICANT_VALUES, "Erheblicher Sicherheitsvorfall", "unklar");
    if (v.error) return v;
    out.significant = v.value;
  }
  if (Object.keys(out).length === 0) return { error: "Nichts zu ändern" };
  return { value: out };
}

// Eintrag im Meldeprotokoll: wer hat wann an wen gemeldet (Aktenzeichen) — oder begründet, warum
// eine Meldung nicht erforderlich ist.
function validateNotification(body, dutyKeys) {
  const b = body || {};
  const key = String(b.dutyKey == null ? "" : b.dutyKey).trim();
  if (!dutyKeys.includes(key)) return { error: "Meldepflicht: unbekannt" };
  const r = collect({
    outcome: oneOf(b.outcome, OUTCOMES, "Ergebnis", "gemeldet"),
    reported_at: timestamp(b.reportedAt, "Gemeldet am", { required: true }),
    reported_by: text(b.reportedBy, LIMITS.name, "Gemeldet von"),
    recipient: text(b.recipient, 300, "Gemeldet an"),
    channel: text(b.channel, 200, "Meldeweg"),
    reference: text(b.reference, 200, "Aktenzeichen/Referenz"),
    note: text(b.note, LIMITS.notes, "Bemerkung"),
  });
  if (r.error) return r;
  if (r.value.outcome === "nicht_erforderlich" && !r.value.note) return { error: "Begründung erforderlich, warum keine Meldung nötig ist" };
  if (r.value.outcome === "gemeldet" && !r.value.recipient) return { error: "Gemeldet an erforderlich" };
  r.value.duty_key = key;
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
  validateProfile,
  validateDuty,
  validateAlarmLevel,
  validateProcess,
  validateExercise,
  validateIncidentRegister,
  validateIncidentUpdate,
  validateNotification,
  SYSTEM_KINDS,
  CRITICALITIES,
  LIMITS,
};
