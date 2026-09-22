const { test } = require("node:test");
const assert = require("node:assert/strict");

const { validateSteps, validateTemplate, validateRunCreate, validateRunPatch, validateCustomer, LIMITS } = require("../lib/validate");

test("validateSteps: Titel ist Pflicht und wird getrimmt", () => {
  assert.match(validateSteps([{ title: "   " }]).error, /Schritt 1: Titel erforderlich/);
  const ok = validateSteps([{ title: "  AD-Konto anlegen  ", required: true, estimate_minutes: "10" }]);
  assert.equal(ok.value[0].title, "AD-Konto anlegen");
  assert.equal(ok.value[0].required, 1);
  assert.equal(ok.value[0].estimate_minutes, 10);
});

test("validateSteps: Titel höchstens 200 Zeichen", () => {
  assert.equal(validateSteps([{ title: "x".repeat(200) }]).error, undefined);
  assert.match(validateSteps([{ title: "x".repeat(201) }]).error, /200/);
});

test("validateSteps: höchstens 100 Schritte, mindestens einer", () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ title: `Schritt ${i + 1}` }));
  assert.equal(validateSteps(many).error, undefined);
  many.push({ title: "einer zu viel" });
  assert.match(validateSteps(many).error, /100/);
  assert.match(validateSteps([]).error, /Mindestens ein Schritt/);
  assert.ok(validateSteps("nope").error);
});

test("validateSteps: Minuten müssen ganze Zahl im Bereich sein, leer ist erlaubt", () => {
  assert.equal(validateSteps([{ title: "a", estimate_minutes: "" }]).value[0].estimate_minutes, null);
  assert.equal(validateSteps([{ title: "a" }]).value[0].estimate_minutes, null);
  assert.ok(validateSteps([{ title: "a", estimate_minutes: -1 }]).error);
  assert.ok(validateSteps([{ title: "a", estimate_minutes: 1.5 }]).error);
  assert.ok(validateSteps([{ title: "a", estimate_minutes: LIMITS.estimateMinutes + 1 }]).error);
});

test("validateTemplate: Name Pflicht, Längen, Schritte werden bereinigt", () => {
  assert.match(validateTemplate({ steps: [{ title: "a" }] }).error, /Name erforderlich/);
  assert.ok(validateTemplate({ name: "x".repeat(121), steps: [{ title: "a" }] }).error);
  const ok = validateTemplate({ name: " Onboarding ", category: "Personal", description: "d", steps: [{ title: "a", role: " Technik ", required: "1" }] });
  assert.equal(ok.value.name, "Onboarding");
  assert.equal(ok.value.steps[0].role, "Technik");
  assert.equal(ok.value.steps[0].required, 1);
  assert.equal(ok.value.steps[0].description, "");
});

test("validateRunCreate: Vorlage Pflicht, Frist als ISO oder Zahl", () => {
  assert.match(validateRunCreate({}).error, /Vorlage/);
  assert.match(validateRunCreate({ templateId: 1, customerId: "abc" }).error, /Kunde/);
  assert.match(validateRunCreate({ templateId: 1, dueAt: "kein datum" }).error, /Fälligkeit/);
  const ok = validateRunCreate({ templateId: "3", customerId: "", subject: " Lena ", dueAt: "2026-10-01T10:00:00.000Z" });
  assert.equal(ok.value.templateId, 3);
  assert.equal(ok.value.customerId, null);
  assert.equal(ok.value.subject, "Lena");
  assert.equal(ok.value.dueAt, Date.parse("2026-10-01T10:00:00.000Z"));
  const ms = Date.UTC(2026, 9, 1, 21, 59, 59);
  assert.equal(validateRunCreate({ templateId: 1, dueAt: ms }).value.dueAt, ms);
  assert.equal(validateRunCreate({ templateId: 1, dueAt: ms + 0.4 }).value.dueAt, ms, "Bruchteile werden gerundet");
  // Außerhalb des plausiblen Fensters oder keine sichere Ganzzahl → 400 statt REAL in SQLite.
  for (const bad of [1234, 1e300, -5, Number.MAX_SAFE_INTEGER + 2, "1899-12-31", "2101-01-01"]) {
    assert.match(validateRunCreate({ templateId: 1, dueAt: bad }).error, /Fälligkeit/, String(bad));
  }
});

test("validateRunPatch: erledigt nicht von Hand, unbekannter Status, leer", () => {
  assert.match(validateRunPatch({ status: "erledigt" }).error, /automatisch/);
  assert.match(validateRunPatch({ status: "fertig" }).error, /Unbekannter Status/);
  assert.match(validateRunPatch({}).error, /Nichts zu ändern/);
  assert.deepEqual(validateRunPatch({ status: "abgebrochen", assignee: " m.weber " }).value, { status: "abgebrochen", assignee: "m.weber" });
  assert.deepEqual(validateRunPatch({ dueAt: null }).value, { dueAt: null });
});

test("validateRunPatch: ticketRef wird getrimmt und limitiert", () => {
  assert.deepEqual(validateRunPatch({ ticketRef: "  T-1234  " }).value, { ticketRef: "T-1234" });
  assert.match(validateRunPatch({ ticketRef: "x".repeat(LIMITS.ticketRef + 1) }).error, /Ticket/);
  assert.equal(validateRunPatch({ ticketRef: "x".repeat(LIMITS.ticketRef) }).error, undefined);
});

test("validateCustomer: Name Pflicht und Längenlimit", () => {
  assert.match(validateCustomer({}).error, /Name/);
  assert.ok(validateCustomer({ name: "x".repeat(121) }).error);
  assert.equal(validateCustomer({ name: " Musterbau GmbH " }).value.name, "Musterbau GmbH");
});
