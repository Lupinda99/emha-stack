// Notaus in Stufen und Neustart-Bremse (Tiefen-Audit A8, P1-2) — der reine Teil. Die Wirkung im
// Auslieferpfad und an der Massenaktion prüft rmm-enroll-guard-db.test.js gegen eine Wegwerf-DB.
const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("./command-guard");

const NONE = { all: false, scripts: false };
const ALL = { all: true, scripts: false };
const SCRIPTS = { all: false, scripts: true };

test("Notaus „alles“ hält Skripte an, aber nicht PROCESS_KILL und PROCESS_LIST (Szenario 15)", () => {
  assert.equal(g.isDeliverable({ type: "RUN_SCRIPT", source: "job" }, ALL), false);
  assert.equal(g.isDeliverable({ type: "RUN_POWERSHELL", source: "manual" }, ALL), false);
  assert.equal(g.isDeliverable({ type: "REBOOT", source: "manual" }, ALL), false);
  assert.equal(g.isDeliverable({ type: "PROCESS_KILL", source: "manual" }, ALL), true);
  assert.equal(g.isDeliverable({ type: "PROCESS_LIST", source: "manual" }, ALL), true);
});

test("Stufe „nur Skripte“: Skripte und Automatik gestoppt, Werkzeuge laufen weiter", () => {
  assert.equal(g.isDeliverable({ type: "RUN_SCRIPT", source: "manual" }, SCRIPTS), false);
  assert.equal(g.isDeliverable({ type: "RUN_CMD", source: "manual" }, SCRIPTS), false);
  assert.equal(g.isDeliverable({ type: "SERVICE_START", source: "automation" }, SCRIPTS), false);
  assert.equal(g.isDeliverable({ type: "PATCH_INSTALL", source: "patch" }, SCRIPTS), false);
  assert.equal(g.isDeliverable({ type: "SERVICE_LIST", source: "manual" }, SCRIPTS), true);
  assert.equal(g.isDeliverable({ type: "PROCESS_KILL", source: "manual" }, SCRIPTS), true);
  assert.equal(g.isDeliverable({ type: "RUN_POWERSHELL", source: "manual" }, NONE), true);
});

test("Vorlauf: vor not_before wird nichts zugestellt", () => {
  const now = new Date("2026-09-26T10:00:00Z");
  assert.equal(g.isDeliverable({ type: "REBOOT", not_before: "2026-09-26T10:05:00Z" }, NONE, now), false);
  assert.equal(g.isDeliverable({ type: "REBOOT", not_before: "2026-09-26T09:55:00Z" }, NONE, now), true);
});

test("deliverableSql nummeriert die Platzhalter ab dem ersten freien", () => {
  assert.deepEqual(g.deliverableSql(NONE, 3), { sql: "(not_before IS NULL OR not_before <= now())", params: [] });
  const all = g.deliverableSql(ALL, 3);
  assert.match(all.sql, /type = ANY\(\$3::text\[\]\)/);
  assert.deepEqual(all.params, [g.ALWAYS_DELIVER]);
  const both = g.deliverableSql({ all: true, scripts: true }, 3);
  assert.match(both.sql, /type = ANY\(\$3::text\[\]\)/);
  assert.match(both.sql, /NOT \(type = ANY\(\$4::text\[\]\) OR source = ANY\(\$5::text\[\]\)\)/);
  assert.equal(both.params.length, 3);
});

test("Beim Anlegen: Stufe „nur Skripte“ lehnt Automatik ab, Handarbeit nicht", () => {
  assert.match(g.creationRefusal(SCRIPTS, { source: "job" }), /Automatik ist angehalten/);
  assert.match(g.creationRefusal(SCRIPTS, { source: "onboarding" }), /Automatik ist angehalten/);
  assert.equal(g.creationRefusal(SCRIPTS, { source: "manual" }), null);
  assert.equal(g.creationRefusal(NONE, { source: "job" }), null);
});

test("planPower: je Kunde und global gegen die Bremse gerechnet (Szenario 18)", () => {
  const agents = [...Array(25)].map((_, i) => ({ id: i, customer_id: 1 })).concat([{ id: 99, customer_id: 2 }]);
  const plan = g.planPower(agents, { global: 0, byCustomer: new Map() });
  assert.equal(plan.ok, false);
  assert.deepEqual(plan.customers.map((c) => c.customerId), [1]);
  assert.equal(plan.customers[0].free, g.POWER_PER_CUSTOMER);
  const small = g.planPower(agents.slice(0, 5), { global: 0, byCustomer: new Map() });
  assert.equal(small.ok, true);
  // global: 50 Kunden × 3 = 150 > 100, obwohl jeder Kunde für sich passt
  const spread = [...Array(150)].map((_, i) => ({ id: i, customer_id: i % 50 }));
  const wide = g.planPower(spread, { global: 0, byCustomer: new Map() });
  assert.equal(wide.customers.length, 0);
  assert.equal(wide.ok, false);
  assert.equal(wide.global.free, g.POWER_GLOBAL);
  // bereits verbrauchte Neustarts zählen mit
  const used = g.planPower([{ id: 1, customer_id: 7 }], { global: 5, byCustomer: new Map([[7, 20]]) });
  assert.equal(used.ok, false);
});

test("Server und DCs werden erkannt (Rolle, Betriebssystem)", () => {
  assert.equal(g.isServerAgent({ os: "Windows Server 2022 Standard" }), true);
  assert.equal(g.isServerAgent({ role: "domain-controller", os: "" }), true);
  assert.equal(g.isServerAgent({ os: "Windows 11 Pro" }), false);
});

test("Geschäftszeit: Mo–Fr 7–18 Uhr deutscher Zeit", () => {
  assert.equal(g.businessHours(new Date("2026-09-28T08:00:00Z")), true);   // Mo 10:00 MESZ
  assert.equal(g.businessHours(new Date("2026-09-28T17:30:00Z")), false);  // Mo 19:30 MESZ
  assert.equal(g.businessHours(new Date("2026-09-27T10:00:00Z")), false);  // So
  assert.equal(g.businessHours(new Date("2026-09-28T04:30:00Z")), false);  // Mo 06:30 MESZ
});

test("Geschäftszeit aus settings › Unternehmen: Zeiten und Feiertage von dort, ohne Stand die Faustregel", () => {
  const BC = require("@emha/stack-core/business-calendar");
  const company = { hours: { mon: { closed: false, from: "08:00", to: "12:00" }, tue: { closed: false, from: "08:00", to: "17:00" }, wed: { closed: true }, thu: { closed: true }, fri: { closed: false, from: "08:00", to: "15:00" }, sat: { closed: true }, sun: { closed: true } }, holidayState: "BW", freeDays: [] };
  const cal = BC.compileCalendar({ ...BC.fromCompany(company), defaultMode: "business" });
  g.setBusinessCalendarSource(() => cal);
  try {
    assert.equal(g.businessHours(new Date("2026-09-28T08:00:00Z")), true);   // Mo 10:00 MESZ
    assert.equal(g.businessHours(new Date("2026-09-28T11:00:00Z")), false);  // Mo 13:00 — nach 12:00 geschlossen
    assert.equal(g.businessHours(new Date("2026-09-30T08:00:00Z")), false);  // Mi geschlossen
    assert.equal(g.businessHours(new Date("2026-10-02T13:30:00Z")), false);  // Fr 15:30 — settings schließt um 15:00
    assert.equal(g.businessHours(new Date("2026-11-02T09:00:00Z")), true);   // Mo 10:00 MEZ
    assert.equal(g.businessHours(new Date("2026-06-04T07:00:00Z")), false);  // Do Fronleichnam (BW) — ohnehin zu
    assert.equal(g.businessHours(new Date("2026-11-03T09:00:00Z")), true);   // Di 10:00 MEZ
  } finally {
    g.setBusinessCalendarSource(null);
  }
  assert.equal(g.businessHours(new Date("2026-09-28T11:00:00Z")), true);     // wieder Faustregel
});
