// Vertrag 2.3 (Heute-Runde 2026-09-26): Fälligkeit und Art je Attention-Regel.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { dueFor } = require("../lib/console");

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-09-26T08:00:00Z");

test("dueFor: SLA überschritten zeigt die gerissene Frist", () => {
  const row = { sla_response_due_at: now - 2 * HOUR, sla_resolve_due_at: now - HOUR, created_at: now - 10 * HOUR };
  assert.deepEqual(dueFor("sla_verletzt", row, now), { dueAt: new Date(now - HOUR).toISOString(), kind: "sla" });
});

test("dueFor: SLA läuft bald ab → jetzt plus Restzeit der offenen Frist", () => {
  const row = { created_at: now - HOUR, sla_response_due_at: now + 40 * 60 * 1000, sla_resolve_due_at: now + 8 * HOUR, first_response_at: null };
  assert.deepEqual(dueFor("sla_bald", row, now), { dueAt: new Date(now + 40 * 60 * 1000).toISOString(), kind: "sla" });
});

test("dueFor: nicht zugewiesen ab einer Stunde, Fälligkeitsdatum als Frist, wartet_kunde ohne Frist", () => {
  assert.deepEqual(dueFor("unassigned", { created_at: now - 3 * HOUR }, now), { dueAt: new Date(now - 2 * HOUR).toISOString(), kind: "eingang" });
  assert.deepEqual(dueFor("faellig_heute", { due_at: now + 5 * HOUR }, now), { dueAt: new Date(now + 5 * HOUR).toISOString(), kind: "frist" });
  assert.deepEqual(dueFor("faellig_ueberfaellig", { due_at: now - 48 * HOUR }, now), { dueAt: new Date(now - 48 * HOUR).toISOString(), kind: "frist" });
  assert.deepEqual(dueFor("wartet_kunde", {}, now), { dueAt: null, kind: null });
});
