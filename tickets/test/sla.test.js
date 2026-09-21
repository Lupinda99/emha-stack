const { test } = require("node:test");
const assert = require("node:assert/strict");
const { slaHoursFor, computeDueDates, slaState, ticketSla, DEFAULT_SLA } = require("../lib/sla");

const HOUR = 3600 * 1000;

test("Standard-SLA ohne Vertrag je Priorität", () => {
  assert.deepEqual(slaHoursFor(null, "kritisch"), { responseHours: 1, resolveHours: 8 });
  assert.deepEqual(slaHoursFor(null, "hoch"), { responseHours: 4, resolveHours: 24 });
  assert.deepEqual(slaHoursFor(null, "normal"), { responseHours: 8, resolveHours: 72 });
  assert.deepEqual(slaHoursFor(null, "niedrig"), { responseHours: 24, resolveHours: 168 });
  assert.equal(DEFAULT_SLA.resolve.niedrig, 168);
});

test("Vertrag überschreibt nur die angegebenen Prioritäten", () => {
  const contract = { sla_response_hours: JSON.stringify({ hoch: 2 }), sla_resolve_hours: JSON.stringify({ hoch: 12 }) };
  assert.deepEqual(slaHoursFor(contract, "hoch"), { responseHours: 2, resolveHours: 12 });
  assert.deepEqual(slaHoursFor(contract, "normal"), { responseHours: 8, resolveHours: 72 });
});

test("Ungültiges JSON im Vertrag fällt auf den Standard zurück", () => {
  const contract = { sla_response_hours: "{kaputt", sla_resolve_hours: null };
  assert.deepEqual(slaHoursFor(contract, "kritisch"), { responseHours: 1, resolveHours: 8 });
});

test("Fälligkeiten werden aus Anlagezeit + Stunden berechnet", () => {
  const createdAt = 1_000_000_000_000;
  const due = computeDueDates({ createdAt, priority: "hoch", contract: null });
  assert.equal(due.slaResponseDueAt, createdAt + 4 * HOUR);
  assert.equal(due.slaResolveDueAt, createdAt + 24 * HOUR);
});

test("slaState: ok, bald fällig (< 25 % Rest), verletzt, erfüllt", () => {
  const startAt = 0;
  const dueAt = 100 * HOUR;
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: 10 * HOUR }), "ok");
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: 74 * HOUR }), "ok");
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: 76 * HOUR }), "bald_faellig");
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: 101 * HOUR }), "verletzt");
  assert.equal(slaState({ startAt, dueAt, doneAt: 50 * HOUR, now: 200 * HOUR }), "erfuellt");
  assert.equal(slaState({ startAt, dueAt, doneAt: 150 * HOUR, now: 200 * HOUR }), "verletzt");
  assert.equal(slaState({ startAt, dueAt: null, doneAt: null, now: 1 }), null);
});

test("ticketSla: schlechtester Zustand und Restzeit auf die nächste offene Frist", () => {
  const created_at = 0;
  const ticket = { created_at, sla_response_due_at: 4 * HOUR, sla_resolve_due_at: 24 * HOUR, first_response_at: null, resolved_at: null, closed_at: null };
  let s = ticketSla(ticket, 1 * HOUR);
  assert.equal(s.response.state, "ok");
  assert.equal(s.worst, "ok");
  assert.equal(s.remainingMs, 3 * HOUR);
  s = ticketSla(ticket, 5 * HOUR);
  assert.equal(s.response.state, "verletzt");
  assert.equal(s.worst, "verletzt");
  // Nach der Reaktion zählt die Lösungsfrist.
  const answered = { ...ticket, first_response_at: 2 * HOUR };
  s = ticketSla(answered, 5 * HOUR);
  assert.equal(s.response.state, "erfuellt");
  assert.equal(s.resolve.state, "ok");
  assert.equal(s.remainingMs, 19 * HOUR);
  // Gelöst ohne Kommentar: Lösung gilt auch als Reaktion.
  const solved = { ...ticket, resolved_at: 3 * HOUR };
  s = ticketSla(solved, 100 * HOUR);
  assert.equal(s.response.state, "erfuellt");
  assert.equal(s.resolve.state, "erfuellt");
  assert.equal(s.remainingMs, null);
});
