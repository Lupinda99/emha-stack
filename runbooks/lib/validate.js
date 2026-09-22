// Reine Validierung (kein I/O): Vorlagen samt Schrittliste, Durchläufe, Kunden. Jede Funktion
// liefert entweder { error: "…" } (deutsche Meldung für ein 400) oder { value: … } mit den
// bereinigten Daten, die so in die Datenbank dürfen.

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
};

function str(v) {
  return v == null ? "" : String(v);
}

function tooLong(label, max) {
  return `${label} darf höchstens ${max} Zeichen lang sein`;
}

function normalizeStep(raw, index) {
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
  return {
    value: {
      title,
      description,
      role,
      required: raw.required === true || raw.required === 1 || raw.required === "1" ? 1 : 0,
      estimate_minutes: estimate,
    },
  };
}

function validateSteps(steps) {
  if (!Array.isArray(steps)) return { error: "Schritte müssen eine Liste sein" };
  if (steps.length === 0) return { error: "Mindestens ein Schritt erforderlich" };
  if (steps.length > LIMITS.steps) return { error: `Höchstens ${LIMITS.steps} Schritte je Vorlage` };
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const r = normalizeStep(steps[i], i);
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
  return { value: { templateId, customerId, subject, title, assignee, dueAt: due.value, notes } };
}

const RUN_PATCH_STATUSES = ["offen", "in_arbeit", "abgebrochen"];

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
  if (Object.keys(out).length === 0) return { error: "Nichts zu ändern" };
  return { value: out };
}

function validateCustomer(body) {
  const name = str(body && body.name).trim();
  if (!name) return { error: "Name erforderlich" };
  if (name.length > LIMITS.customerName) return { error: tooLong("Name", LIMITS.customerName) };
  return { value: { name } };
}

module.exports = { LIMITS, validateSteps, validateTemplate, validateRunCreate, validateRunPatch, validateCustomer, validateDueAt };
