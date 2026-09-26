const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  validateSteps, validateTemplate, validateRunCreate, validateRunPatch, validateCustomer, LIMITS,
  validateScheduleCreate, validateSchedulePatch, validateRuleCreate,
} = require("../lib/validate");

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

test("validateRunCreate: optionales Gerät (Ausbau-Runde 2026-09-24 'Rückverweise') -- nur g<n>/r<n>, Name gekappt", () => {
  const none = validateRunCreate({ templateId: 1 });
  assert.equal(none.value.deviceKey, "");
  assert.equal(none.value.deviceName, "");
  const ok = validateRunCreate({ templateId: 1, deviceKey: " G5 ", deviceName: "Fileserver" });
  assert.equal(ok.value.deviceKey, "g5");
  assert.equal(ok.value.deviceName, "Fileserver");
  assert.match(validateRunCreate({ templateId: 1, deviceKey: "unfug" }).error, /Gerät/);
  assert.match(validateRunCreate({ templateId: 1, deviceKey: "x5" }).error, /Gerät/);
  // Ohne deviceKey wird ein mitgeschickter deviceName ignoriert (kein Gerät gewählt).
  const ignored = validateRunCreate({ templateId: 1, deviceName: "Sollte wegfallen" });
  assert.equal(ignored.value.deviceName, "");
  const long = validateRunCreate({ templateId: 1, deviceKey: "g9", deviceName: "x".repeat(300) });
  assert.equal(long.value.deviceName.length, 200);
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

test("validateScheduleCreate: Vorlage, Takt, Wochentag/Tag im Monat je nach Takt, mindestens ein Kunde", () => {
  assert.match(validateScheduleCreate({}).error, /Vorlage/);
  assert.match(validateScheduleCreate({ templateId: 1 }).error, /Takt/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "woechentlich", customerIds: [1] }).error, /Wochentag/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "monatlich", customerIds: [1] }).error, /Tag im Monat/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "monatlich", dayOfMonth: 15 }).error, /Kunde/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "monatlich", dayOfMonth: 15, customerIds: [] }).error, /Kunde/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "monatlich", dayOfMonth: 32, customerIds: [1] }).error, /Tag im Monat/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "woechentlich", weekday: 8, customerIds: [1] }).error, /Wochentag/);

  const ok = validateScheduleCreate({ templateId: "3", interval: "quartal", dayOfMonth: "1", assignee: " mmustermann ", assigneeKind: "user", customerIds: ["1", "2", "1"] });
  assert.equal(ok.value.templateId, 3);
  assert.equal(ok.value.dayOfMonth, 1);
  assert.equal(ok.value.assignee, "mmustermann");
  assert.deepEqual(ok.value.customerIds.sort(), [1, 2], "Dubletten werden entfernt");

  // "jährlich" ist das einzige Datum (Tag + Monat), Auftrag: "jährlich (Datum)" statt nur "Tag".
  assert.match(validateScheduleCreate({ templateId: 1, interval: "jaehrlich", dayOfMonth: 24, customerIds: [1] }).error, /Monat/);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "jaehrlich", dayOfMonth: 24, month: 13, customerIds: [1] }).error, /Monat/);
  const group = validateScheduleCreate({ templateId: 1, interval: "jaehrlich", dayOfMonth: 24, month: 12, assigneeKind: "group", assignee: "tool-runbooks", customerIds: [1] });
  assert.equal(group.value.assigneeKind, "group");
  assert.equal(group.value.month, 12);

  const tooMany = Array.from({ length: LIMITS.scheduleCustomers + 1 }, (_, i) => i + 1);
  assert.match(validateScheduleCreate({ templateId: 1, interval: "monatlich", dayOfMonth: 1, customerIds: tooMany }).error, /Höchstens/);
});

test("validateSchedulePatch: jedes Feld ist einzeln optional (Pausieren schickt nur { active })", () => {
  const pauseOnly = validateSchedulePatch({ active: false });
  assert.equal(pauseOnly.error, undefined);
  assert.equal(pauseOnly.value.active, 0);
  assert.equal(pauseOnly.value.hasInterval, false);
  assert.equal(pauseOnly.value.hasCustomerIds, false);

  // Takt mitgeschickt -> Wochentag/Tag weiterhin nötig.
  assert.match(validateSchedulePatch({ interval: "woechentlich" }).error, /Wochentag/);
  const rhythmOnly = validateSchedulePatch({ interval: "monatlich", dayOfMonth: 10 });
  assert.equal(rhythmOnly.value.hasInterval, true);
  assert.equal(rhythmOnly.value.dayOfMonth, 10);

  const customersOnly = validateSchedulePatch({ customerIds: [1, 2] });
  assert.equal(customersOnly.value.hasCustomerIds, true);
  assert.match(validateSchedulePatch({ customerIds: [] }).error, /Kunde/);

  assert.deepEqual(validateSchedulePatch({}).value, { hasInterval: false, hasAssignee: false, hasCustomerIds: false, hasDueDays: false, hasSkipIfOpen: false, customerIds: [] });

  // R1: Frist und Stapelschutz einzeln änderbar.
  assert.deepEqual(
    { dueDays: validateSchedulePatch({ dueDays: 14 }).value.dueDays, skip: validateSchedulePatch({ skipIfOpen: false }).value.skipIfOpen },
    { dueDays: 14, skip: 0 }
  );
  assert.match(validateSchedulePatch({ dueDays: 400 }).error, /Frist/);
  assert.match(validateSchedulePatch({ dueDays: 1.5 }).error, /Frist/);
});

test("validateRuleCreate: Kategorie und Vorlage Pflicht", () => {
  assert.match(validateRuleCreate({}).error, /Kategorie/);
  assert.match(validateRuleCreate({ category: "Neuer Mitarbeiter" }).error, /Vorlage/);
  const ok = validateRuleCreate({ category: " Neuer Mitarbeiter ", templateId: "5" });
  assert.equal(ok.value.category, "Neuer Mitarbeiter");
  assert.equal(ok.value.templateId, 5);
  assert.match(validateRuleCreate({ category: "x".repeat(LIMITS.ruleCategory + 1), templateId: 1 }).error, /Kategorie/);
});
