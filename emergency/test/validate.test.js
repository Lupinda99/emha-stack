const { test } = require("node:test");
const assert = require("node:assert/strict");

const { validateCustomer, validateContact, validateSystem, validateScenario, validateMeta, validateOrder, LIMITS } = require("../lib/validate");

test("Kunde: Name ist Pflicht, Längen werden begrenzt", () => {
  assert.match(validateCustomer({}).error, /Name erforderlich/);
  assert.match(validateCustomer({ name: "   " }).error, /Name erforderlich/);
  assert.match(validateCustomer({ name: "x".repeat(LIMITS.name + 1) }).error, /höchstens/);
  assert.match(validateCustomer({ name: "A", address: "x".repeat(LIMITS.address + 1) }).error, /Adresse/);
  const ok = validateCustomer({ name: "  Musterbau GmbH ", address: "Ulm", notes: null });
  assert.deepEqual(ok.value, { name: "Musterbau GmbH", address: "Ulm", notes: "" });
});

test("Kontakt: Rolle, Name und Telefon sind Pflicht", () => {
  assert.match(validateContact({ name: "A", phone: "0731 1" }).error, /Rolle erforderlich/);
  assert.match(validateContact({ role: "R", phone: "0731 1" }).error, /Name erforderlich/);
  assert.match(validateContact({ role: "R", name: "A" }).error, /Telefon erforderlich/);
});

test("Kontakt: Telefonnummern tolerant, aber nicht beliebig", () => {
  for (const phone of ["0731 123456", "+49 731 123456", "0800-1234567", "(0731) 12 34 56", "0731/123456", "112", "+49 (0)731 123-456"]) {
    const r = validateContact({ role: "R", name: "A", phone });
    assert.equal(r.error, undefined, `${phone} sollte gültig sein`);
    assert.equal(r.value.phone, phone);
  }
  for (const phone of ["abc", "0731 abc", "+", "07x31", "0731@1"]) {
    assert.match(validateContact({ role: "R", name: "A", phone }).error, /Telefonnummer/, `${phone} sollte ungültig sein`);
  }
  assert.match(validateContact({ role: "R", name: "A", phone: "0731 1", phone_alt: "keine" }).error, /alternativ/);
  assert.match(validateContact({ role: "R", name: "A", phone: "1".repeat(LIMITS.phone + 1) }).error, /höchstens/);
});

test("Kontakt: E-Mail optional, aber wenn gesetzt gültig; is_primary wird normalisiert", () => {
  assert.match(validateContact({ role: "R", name: "A", phone: "0731 1", email: "nicht-gültig" }).error, /E-Mail/);
  const r = validateContact({ role: "R", name: "A", phone: "0731 1", email: "a@b.example", is_primary: true });
  assert.equal(r.value.email, "a@b.example");
  assert.equal(r.value.is_primary, 1);
  assert.equal(validateContact({ role: "R", name: "A", phone: "0731 1" }).value.is_primary, 0);
  assert.equal(validateContact({ role: "R", name: "A", phone: "0731 1", is_primary: "1" }).value.is_primary, 1);
});

test("System: Art und Kritikalität nur aus der Liste, Zahlenfelder geprüft", () => {
  assert.match(validateSystem({ name: "S", kind: "Toaster" }).error, /Art/);
  assert.match(validateSystem({ name: "S", criticality: "extrem" }).error, /Kritikalität/);
  assert.match(validateSystem({}).error, /Name erforderlich/);
  assert.match(validateSystem({ name: "S", rto_hours: -1 }).error, /RTO/);
  assert.match(validateSystem({ name: "S", rpo_hours: "viel" }).error, /RPO/);
  assert.match(validateSystem({ name: "S", restart_order: 1.5 }).error, /Reihenfolge/);
  assert.match(validateSystem({ name: "S", recovery_steps: "x".repeat(LIMITS.steps + 1) }).error, /Wiederanlaufschritte/);
  const r = validateSystem({ name: "NAS", kind: "Server", criticality: "hoch", rto_hours: "4", rpo_hours: "", recovery_steps: "1. an\r\n2. warten" });
  assert.equal(r.error, undefined);
  assert.equal(r.value.rto_hours, 4);
  assert.equal(r.value.rpo_hours, null);
  assert.equal(r.value.recovery_steps, "1. an\n2. warten");
  assert.equal(validateSystem({ name: "S" }).value.kind, "Sonstiges");
  assert.equal(validateSystem({ name: "S" }).value.criticality, "mittel");
});

test("Szenario: Art aus der Liste, Titel und Sofortmaßnahmen Pflicht", () => {
  assert.match(validateScenario({ kind: "meteorit", title: "T", immediate_steps: "x" }).error, /Szenario-Art/);
  assert.match(validateScenario({ kind: "ransomware", immediate_steps: "x" }).error, /Titel erforderlich/);
  assert.match(validateScenario({ kind: "ransomware", title: "T" }).error, /Sofortmaßnahmen erforderlich/);
  assert.match(validateScenario({ kind: "ransomware", title: "T", immediate_steps: "x", escalation: "x".repeat(LIMITS.escalation + 1) }).error, /Eskalation/);
  const r = validateScenario({ kind: "sonstiges", title: "T", immediate_steps: "1. x" });
  assert.deepEqual(r.value, { kind: "sonstiges", title: "T", immediate_steps: "1. x", dont_do: "", escalation: "" });
});

test("Handbuch-Angaben: Datum im ISO-Format, Zeitstempel numerisch, Version mit Vorgabe", () => {
  assert.match(validateMeta({ valid_until: "21.09.2027" }).error, /JJJJ-MM-TT/);
  assert.match(validateMeta({ valid_until: "2027-02-30" }).error, /kein gültiges Datum/);
  assert.match(validateMeta({ last_reviewed_at: "gestern" }).error, /Zeitstempel/);
  assert.match(validateMeta({ version: "x".repeat(LIMITS.version + 1) }).error, /Version/);
  const r = validateMeta({ valid_until: "2027-01-31", last_reviewed_at: "1700000000000", approved_by: "GF" });
  assert.equal(r.error, undefined);
  assert.equal(r.value.valid_until, "2027-01-31");
  assert.equal(r.value.last_reviewed_at, 1700000000000);
  assert.equal(r.value.version, "1.0");
  const empty = validateMeta({ valid_until: "", last_reviewed_at: "" });
  assert.equal(empty.value.valid_until, null);
  assert.equal(empty.value.last_reviewed_at, null);
});

test("Reihenfolge: Liste ganzer, eindeutiger Zahlen", () => {
  assert.match(validateOrder({}).error, /ids/);
  assert.match(validateOrder({ ids: [] }).error, /ids/);
  assert.match(validateOrder({ ids: [1, "a"] }).error, /ganze Zahlen/);
  assert.match(validateOrder({ ids: [1, 1] }).error, /mehrfach/);
  assert.match(validateOrder({ ids: [0] }).error, /ganze Zahlen/);
  assert.deepEqual(validateOrder({ ids: ["3", 1, 2] }).value, [3, 1, 2]);
});
