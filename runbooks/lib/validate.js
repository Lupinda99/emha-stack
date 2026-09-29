// Reine Validierung (kein I/O): Vorlagen samt Schrittliste, Durchläufe, Kunden, Zeitpläne und
// Kategorie-Regeln. Jede Funktion liefert entweder { error: "…" } (deutsche Meldung für ein 400)
// oder { value: … } mit den bereinigten Daten, die so in die Datenbank dürfen.
const { INTERVALS } = require("./schedule");
const stepFields = require("./step-fields");

const LIMITS = {
  templateName: 120,
  templateDescription: 2000,
  category: 60,
  steps: 100,
  stepTitle: 200,
  stepDescription: 2000,
  role: 60,
  estimateMinutes: 100000,
  runTitle: 200,
  subject: 200,
  assignee: 120,
  notes: 4000,
  stepNote: 2000,
  skipReason: 500,
  customerName: 120,
  ticketRef: 120,
  proofUrl: 500,
  scheduleCustomers: 50,
  ruleCategory: 60,
  deviceName: 200,
  dueDaysMax: 365,
  eventReason: 500,
};

// Frist eines per Zeitplan gestarteten Durchlaufs in Tagen ab dem geplanten Termin (R1).
const DEFAULT_DUE_DAYS = 7;

// Geräteakte-Schlüssel aus doku (`g<id>`/`r<id>`, siehe doku/central-customers.js buildDevices()
// und tickets/lib/doku-devices.js normalizeKey()) -- dieselbe Form, die runbooks/lib/doku-devices.js
// von dort bekommt.
const DEVICE_KEY_RE = /^[gr][1-9][0-9]*$/;

function str(v) {
  return v == null ? "" : String(v);
}

function tooLong(label, max) {
  return `${label} darf höchstens ${max} Zeichen lang sein`;
}

// earlier: die bereits geprüften Schritte davor (für Bedingungen, R8).
function normalizeStep(raw, index, earlier = []) {
  if (!raw || typeof raw !== "object") return { error: `Schritt ${index + 1}: ungültiges Format` };
  const title = str(raw.title).trim();
  if (!title) return { error: `Schritt ${index + 1}: Titel erforderlich` };
  if (title.length > LIMITS.stepTitle) return { error: `Schritt ${index + 1}: ${tooLong("Titel", LIMITS.stepTitle)}` };
  const description = str(raw.description).trim();
  if (description.length > LIMITS.stepDescription) return { error: `Schritt ${index + 1}: ${tooLong("Beschreibung", LIMITS.stepDescription)}` };
  const role = str(raw.role).trim();
  if (role.length > LIMITS.role) return { error: `Schritt ${index + 1}: ${tooLong("Rolle", LIMITS.role)}` };
  let estimate = null;
  if (raw.estimate_minutes != null && raw.estimate_minutes !== "") {
    const n = Number(raw.estimate_minutes);
    if (!Number.isFinite(n) || n < 0 || n > LIMITS.estimateMinutes || !Number.isInteger(n)) {
      return { error: `Schritt ${index + 1}: Minuten müssen eine ganze Zahl zwischen 0 und ${LIMITS.estimateMinutes} sein` };
    }
    estimate = n;
  }
  const prefix = `Schritt ${index + 1}`;
  // Formularfelder (R4), Bedingung und Gruppe (R8) — nur gesetzt, wenn vorhanden, damit Vorlagen
  // ohne diese Angaben unverändert normalisieren (keine Schein-Versionen beim Speichern).
  const fields = stepFields.normalizeFields(raw.fields, prefix);
  if (fields.error) return fields;
  const condition = stepFields.normalizeCondition(raw.condition, index, earlier, prefix);
  if (condition.error) return condition;
  const roleGroup = stepFields.normalizeRoleGroup(raw.role_group ?? raw.roleGroup, prefix);
  if (roleGroup.error) return roleGroup;
  const value = {
    title,
    description,
    role,
    required: raw.required === true || raw.required === 1 || raw.required === "1" ? 1 : 0,
    estimate_minutes: estimate,
  };
  if (fields.value.length) value.fields = fields.value;
  if (condition.value) value.condition = condition.value;
  if (roleGroup.value) value.role_group = roleGroup.value;
  return { value };
}

function validateSteps(steps) {
  if (!Array.isArray(steps)) return { error: "Schritte müssen eine Liste sein" };
  if (steps.length === 0) return { error: "Mindestens ein Schritt erforderlich" };
  if (steps.length > LIMITS.steps) return { error: `Höchstens ${LIMITS.steps} Schritte je Vorlage` };
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const r = normalizeStep(steps[i], i, out);
    if (r.error) return r;
    out.push(r.value);
  }
  return { value: out };
}

function validateTemplate(body) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  const name = str(body.name).trim();
  if (!name) return { error: "Name erforderlich" };
  if (name.length > LIMITS.templateName) return { error: tooLong("Name", LIMITS.templateName) };
  const description = str(body.description).trim();
  if (description.length > LIMITS.templateDescription) return { error: tooLong("Beschreibung", LIMITS.templateDescription) };
  const category = str(body.category).trim();
  if (category.length > LIMITS.category) return { error: tooLong("Kategorie", LIMITS.category) };
  const steps = validateSteps(body.steps);
  if (steps.error) return steps;
  return { value: { name, description, category, steps: steps.value } };
}

// Unix-Millisekunden oder ISO-Text. Nur ein plausibles Fenster (Jahr 2000 bis 2100) kommt durch:
// 1e300 wäre zwar „eine Zahl“, landete in SQLite aber als REAL und rechnete sich als „nie fällig“.
const DUE_AT_MIN = Date.UTC(2000, 0, 1);
const DUE_AT_MAX = Date.UTC(2100, 0, 1);

function validateDueAt(v) {
  if (v == null || v === "") return { value: null };
  const n = typeof v === "number" ? Math.round(v) : Date.parse(String(v));
  if (!Number.isSafeInteger(n) || n < DUE_AT_MIN || n > DUE_AT_MAX) return { error: "Fälligkeitsdatum ungültig" };
  return { value: n };
}

function validateRunCreate(body) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  const templateId = Number(body.templateId);
  if (!Number.isInteger(templateId) || templateId <= 0) return { error: "Vorlage erforderlich" };
  const customerId = body.customerId == null || body.customerId === "" ? null : Number(body.customerId);
  if (customerId != null && (!Number.isInteger(customerId) || customerId <= 0)) return { error: "Kunde ungültig" };
  const subject = str(body.subject).trim();
  if (subject.length > LIMITS.subject) return { error: tooLong("Betreff", LIMITS.subject) };
  const title = str(body.title).trim();
  if (title.length > LIMITS.runTitle) return { error: tooLong("Titel", LIMITS.runTitle) };
  const assignee = str(body.assignee).trim();
  if (assignee.length > LIMITS.assignee) return { error: tooLong("Zuständig", LIMITS.assignee) };
  const due = validateDueAt(body.dueAt);
  if (due.error) return due;
  const notes = str(body.notes).trim();
  if (notes.length > LIMITS.notes) return { error: tooLong("Notizen", LIMITS.notes) };
  // Optionales Gerät (Ausbau-Runde 2026-09-24 "Rückverweise"): nur zusammen mit einem Kunden
  // sinnvoll (die Geräteliste kommt aus doku über dessen zentrale Kundenkennung), aber hier nicht
  // erzwungen -- ein Durchlauf ohne Kunde mit gesetztem deviceKey ist unüblich, nicht ungültig.
  const deviceKeyRaw = str(body.deviceKey).trim().toLowerCase();
  if (deviceKeyRaw && !DEVICE_KEY_RE.test(deviceKeyRaw)) return { error: "Gerät ungültig" };
  const deviceName = deviceKeyRaw ? str(body.deviceName).trim().slice(0, LIMITS.deviceName) : "";
  return { value: { templateId, customerId, subject, title, assignee, dueAt: due.value, notes, deviceKey: deviceKeyRaw, deviceName } };
}

const RUN_PATCH_STATUSES = ["offen", "in_arbeit", "abgebrochen"];
const TICKET_CLOSE_STATUSES = ["", "geloest", "geschlossen"];

function validateRunPatch(body) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  const out = {};
  if (body.status !== undefined) {
    if (body.status === "erledigt") return { error: "„Erledigt“ wird automatisch gesetzt, sobald alle Schritte erledigt oder übersprungen sind" };
    if (!RUN_PATCH_STATUSES.includes(body.status)) return { error: "Unbekannter Status" };
    out.status = body.status;
  }
  if (body.assignee !== undefined) {
    const assignee = str(body.assignee).trim();
    if (assignee.length > LIMITS.assignee) return { error: tooLong("Zuständig", LIMITS.assignee) };
    out.assignee = assignee;
  }
  if (body.dueAt !== undefined) {
    const due = validateDueAt(body.dueAt);
    if (due.error) return due;
    out.dueAt = due.value;
  }
  if (body.notes !== undefined) {
    const notes = str(body.notes).trim();
    if (notes.length > LIMITS.notes) return { error: tooLong("Notizen", LIMITS.notes) };
    out.notes = notes;
  }
  if (body.subject !== undefined) {
    const subject = str(body.subject).trim();
    if (subject.length > LIMITS.subject) return { error: tooLong("Betreff", LIMITS.subject) };
    out.subject = subject;
  }
  if (body.ticketRef !== undefined) {
    const ticketRef = str(body.ticketRef).trim();
    if (ticketRef.length > LIMITS.ticketRef) return { error: tooLong("Ticket", LIMITS.ticketRef) };
    out.ticketRef = ticketRef;
  }
  // Rückkanal ins Ticket (R3): beim Abschluss den Ticket-Status setzen — Vorgabe "" (nicht ändern).
  if (body.ticketStatusOnComplete !== undefined) {
    const s = str(body.ticketStatusOnComplete).trim();
    if (!TICKET_CLOSE_STATUSES.includes(s)) return { error: "Ticket-Status bei Abschluss: nur „gelöst“, „geschlossen“ oder leer" };
    out.ticketStatusOnComplete = s;
  }
  if (Object.keys(out).length === 0) return { error: "Nichts zu ändern" };
  return { value: out };
}

// Massenaktionen in der Durchlaufliste (R6): zuweisen, Frist setzen, abbrechen (mit Grund).
const BULK_ACTIONS = ["assign", "due", "cancel"];
const BULK_MAX = 200;
function validateBulk(body) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  if (!Array.isArray(body.ids) || body.ids.length === 0) return { error: "Keine Durchläufe ausgewählt" };
  if (body.ids.length > BULK_MAX) return { error: `Höchstens ${BULK_MAX} Durchläufe auf einmal` };
  const ids = [];
  for (const raw of body.ids) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { error: "Durchlauf-ID ungültig" };
    if (!ids.includes(n)) ids.push(n);
  }
  const action = str(body.action).trim();
  if (!BULK_ACTIONS.includes(action)) return { error: "Unbekannte Massenaktion" };
  const out = { ids, action };
  if (action === "assign") {
    const assignee = str(body.assignee).trim();
    if (assignee.length > LIMITS.assignee) return { error: tooLong("Zuständig", LIMITS.assignee) };
    out.assignee = assignee;
  } else if (action === "due") {
    const due = validateDueAt(body.dueAt);
    if (due.error) return due;
    out.dueAt = due.value;
  } else {
    const reason = str(body.reason).trim();
    if (reason.length < 5) return { error: "Abbrechen nur mit Begründung (mindestens 5 Zeichen)" };
    if (reason.length > LIMITS.eventReason) return { error: tooLong("Begründung", LIMITS.eventReason) };
    out.reason = reason;
  }
  return { value: out };
}

function validateCustomer(body) {
  const name = str(body && body.name).trim();
  if (!name) return { error: "Name erforderlich" };
  if (name.length > LIMITS.customerName) return { error: tooLong("Name", LIMITS.customerName) };
  return { value: { name } };
}

const ASSIGNEE_KINDS = ["user", "group"];

// Gemeinsame Prüfung für Zeitplan-Anlage und -Änderung. Bei der Anlage sind Takt und Kundenauswahl
// Pflicht; bei einer Änderung (PATCH) ist jedes Feld für sich optional — eine reine "Pausieren"-
// Anfrage ({ active: false }) bringt weder Takt noch Kunden mit und muss trotzdem durchkommen.
// `has*`-Flags im Ergebnis sagen dem Aufrufer, welche Felder überhaupt mitgeschickt wurden.
function validateScheduleFields(body, { requireInterval, requireCustomers }) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  const out = { hasInterval: false, hasAssignee: false, hasCustomerIds: false, hasDueDays: false, hasSkipIfOpen: false, customerIds: [] };

  if (requireInterval || body.interval !== undefined) {
    const interval = str(body.interval).trim();
    if (!INTERVALS.includes(interval)) return { error: "Takt erforderlich (wöchentlich, monatlich, quartalsweise oder jährlich)" };
    let weekday = null;
    let dayOfMonth = null;
    let month = null;
    if (interval === "woechentlich") {
      weekday = Number(body.weekday);
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return { error: "Wochentag erforderlich (1 = Montag … 7 = Sonntag)" };
    } else {
      dayOfMonth = Number(body.dayOfMonth);
      if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return { error: "Tag im Monat erforderlich (1 bis 31)" };
      // "jährlich" ist als einziger Takt ein volles Datum (Auftrag: "jährlich (Datum)" statt nur
      // "Tag") — ohne Monat wäre der erste Termin der nächstgelegene Kalendertag mit dieser Zahl,
      // egal in welchem Monat, und würde sich damit wie "monatlich" verhalten.
      if (interval === "jaehrlich") {
        month = Number(body.month);
        if (!Number.isInteger(month) || month < 1 || month > 12) return { error: "Monat erforderlich (1 bis 12)" };
      }
    }
    out.hasInterval = true;
    out.interval = interval;
    out.weekday = weekday;
    out.dayOfMonth = dayOfMonth;
    out.month = month;
  }

  if (requireInterval || body.assignee !== undefined || body.assigneeKind !== undefined) {
    const assigneeKind = body.assigneeKind === "group" ? "group" : "user";
    const assignee = str(body.assignee).trim();
    if (assignee.length > LIMITS.assignee) return { error: tooLong("Zuständig", LIMITS.assignee) };
    out.hasAssignee = true;
    out.assignee = assignee;
    out.assigneeKind = assigneeKind;
  }

  if (body.dueDays !== undefined && body.dueDays !== null && body.dueDays !== "") {
    const n = Number(body.dueDays);
    if (!Number.isInteger(n) || n < 1 || n > LIMITS.dueDaysMax) return { error: `Frist: ganze Zahl von 1 bis ${LIMITS.dueDaysMax} Tagen` };
    out.hasDueDays = true;
    out.dueDays = n;
  }
  if (body.skipIfOpen !== undefined) {
    out.hasSkipIfOpen = true;
    out.skipIfOpen = body.skipIfOpen === false || body.skipIfOpen === 0 || body.skipIfOpen === "0" ? 0 : 1;
  }

  if (requireCustomers || body.customerIds !== undefined) {
    if (!Array.isArray(body.customerIds) || body.customerIds.length === 0) return { error: "Mindestens ein Kunde erforderlich" };
    if (body.customerIds.length > LIMITS.scheduleCustomers) return { error: `Höchstens ${LIMITS.scheduleCustomers} Kunden je Zeitplan` };
    const seen = new Set();
    for (const raw of body.customerIds) {
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) return { error: "Kunde ungültig" };
      seen.add(n);
    }
    out.hasCustomerIds = true;
    out.customerIds = [...seen];
  }
  return { value: out };
}

function validateScheduleCreate(body) {
  const templateId = Number(body && body.templateId);
  if (!Number.isInteger(templateId) || templateId <= 0) return { error: "Vorlage erforderlich" };
  const rest = validateScheduleFields(body, { requireInterval: true, requireCustomers: true });
  if (rest.error) return rest;
  const v = rest.value;
  return {
    value: {
      templateId, interval: v.interval, weekday: v.weekday, dayOfMonth: v.dayOfMonth, month: v.month,
      assignee: v.assignee || "", assigneeKind: v.assigneeKind || "user", customerIds: v.customerIds,
      dueDays: v.hasDueDays ? v.dueDays : DEFAULT_DUE_DAYS,
      // Stapelschutz ist Vorgabe: ohne ausdrückliches false startet kein neuer Durchlauf, solange
      // der vorige desselben Zeitplans/Kunden noch offen ist.
      skipIfOpen: v.hasSkipIfOpen ? v.skipIfOpen : 1,
    },
  };
}

function validateSchedulePatch(body) {
  const rest = validateScheduleFields(body, { requireInterval: false, requireCustomers: false });
  if (rest.error) return rest;
  const out = { ...rest.value };
  if (body && body.active !== undefined) out.active = body.active === false || body.active === 0 || body.active === "0" ? 0 : 1;
  return { value: out };
}

function validateRuleCreate(body) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  const category = str(body.category).trim();
  if (!category) return { error: "Kategorie erforderlich" };
  if (category.length > LIMITS.ruleCategory) return { error: tooLong("Kategorie", LIMITS.ruleCategory) };
  const templateId = Number(body.templateId);
  if (!Number.isInteger(templateId) || templateId <= 0) return { error: "Vorlage erforderlich" };
  return { value: { category, templateId } };
}

// Regel „Neuer Kunde → Vorlage“ (2026-09-29). Beim Anlegen ist die Vorlage Pflicht, beim Ändern
// (partial) zählt nur, was mitkommt. Zuständig/Frist wie beim Zeitplan.
const DEFAULT_CUSTOMER_RULE_DUE_DAYS = 14;
function validateCustomerRule(body, { partial = false } = {}) {
  if (!body || typeof body !== "object") return { error: "Ungültige Anfrage" };
  const out = {};
  if (!partial || body.templateId !== undefined) {
    const templateId = Number(body.templateId);
    if (!Number.isInteger(templateId) || templateId <= 0) return { error: "Vorlage erforderlich" };
    out.templateId = templateId;
  }
  if (!partial || body.assignee !== undefined || body.assigneeKind !== undefined) {
    const assignee = str(body.assignee).trim();
    if (assignee.length > LIMITS.assignee) return { error: tooLong("Zuständig", LIMITS.assignee) };
    out.assignee = assignee;
    out.assigneeKind = body.assigneeKind === "group" ? "group" : "user";
  }
  if (!partial || body.dueDays !== undefined) {
    if (body.dueDays === undefined || body.dueDays === null || body.dueDays === "") {
      if (partial) return { error: `Frist: ganze Zahl von 1 bis ${LIMITS.dueDaysMax} Tagen` };
      out.dueDays = DEFAULT_CUSTOMER_RULE_DUE_DAYS;
    } else {
      const n = Number(body.dueDays);
      if (!Number.isInteger(n) || n < 1 || n > LIMITS.dueDaysMax) return { error: `Frist: ganze Zahl von 1 bis ${LIMITS.dueDaysMax} Tagen` };
      out.dueDays = n;
    }
  }
  if (body.active !== undefined) out.active = body.active === false || body.active === 0 || body.active === "0" ? 0 : 1;
  return { value: out };
}

module.exports = {
  LIMITS, ASSIGNEE_KINDS, DEFAULT_DUE_DAYS, TICKET_CLOSE_STATUSES, DEVICE_KEY_RE,
  validateSteps, validateTemplate, validateRunCreate, validateRunPatch, validateCustomer, validateDueAt, validateBulk, BULK_MAX,
  validateScheduleCreate, validateSchedulePatch, validateRuleCreate, validateCustomerRule, DEFAULT_CUSTOMER_RULE_DUE_DAYS,
};
