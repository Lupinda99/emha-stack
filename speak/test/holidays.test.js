const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeHolidays, formatGermanDate } = require("../holidays");

test("national holidays present in every state", () => {
  const list = computeHolidays("BW", 2026).map((h) => h.name);
  for (const name of ["Neujahr", "Karfreitag", "Ostermontag", "Tag der Arbeit", "Christi Himmelfahrt", "Pfingstmontag", "Tag der Deutschen Einheit", "1. Weihnachtstag", "2. Weihnachtstag"]) {
    assert.ok(list.includes(name), `${name} fehlt`);
  }
});

test("Reformationstag only in the states that observe it", () => {
  const sn = computeHolidays("SN", 2026).map((h) => h.name);
  const bw = computeHolidays("BW", 2026).map((h) => h.name);
  assert.ok(sn.includes("Reformationstag"));
  assert.ok(!bw.includes("Reformationstag"));
});

test("Fronleichnam only in the states that observe it", () => {
  const by = computeHolidays("BY", 2026).map((h) => h.name);
  const be = computeHolidays("BE", 2026).map((h) => h.name);
  assert.ok(by.includes("Fronleichnam"));
  assert.ok(!be.includes("Fronleichnam"));
});

test("Buß- und Bettag only in Sachsen, falls on a Wednesday before Nov 23", () => {
  const sn = computeHolidays("SN", 2026).find((h) => h.name === "Buß- und Bettag");
  const bw = computeHolidays("BW", 2026).find((h) => h.name === "Buß- und Bettag");
  assert.ok(sn);
  assert.equal(new Date(sn.date + "T00:00:00").getDay(), 3);
  assert.ok(new Date(sn.date) < new Date("2026-11-23"));
  assert.equal(bw, undefined);
});

test("Ostersonntag-based dates land on the correct 2026 date (Easter 2026-04-05)", () => {
  const list = computeHolidays("BW", 2026);
  const karfreitag = list.find((h) => h.name === "Karfreitag").date;
  const ostermontag = list.find((h) => h.name === "Ostermontag").date;
  assert.equal(karfreitag, "2026-04-03");
  assert.equal(ostermontag, "2026-04-06");
});

test("rejects unknown state and invalid year", () => {
  assert.throws(() => computeHolidays("XX", 2026), /BAD_STATE|Unbekanntes/);
  assert.throws(() => computeHolidays("BW", "abc"), /BAD_YEAR|Ungültiges/);
});

test("formatGermanDate renders the spoken German form", () => {
  assert.equal(formatGermanDate("2026-04-03"), "3. April 2026");
  assert.equal(formatGermanDate("2026-01-06"), "6. Januar 2026");
});

test("result is sorted by date", () => {
  const list = computeHolidays("BY", 2026);
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].date <= list[i].date);
});

test("Rechnung kommt aus stack-core (eine Quelle): gleiche Liste wie der Geschäftszeiten-Kalender", () => {
  const BC = require("@emha/stack-core/business-calendar");
  for (const state of Object.keys(BC.STATES)) {
    for (const year of [2026, 2027]) assert.deepEqual(computeHolidays(state, year), BC.holidayList(year, state));
  }
});

test("Bundesland-Sonderfälle der gemeinsamen Quelle: Frauentag in MV, Oster-/Pfingstsonntag in BB", () => {
  const mv = computeHolidays("MV", 2026).map((h) => h.name);
  const bb = computeHolidays("BB", 2026).map((h) => h.name);
  assert.ok(mv.includes("Internationaler Frauentag"));
  assert.ok(bb.includes("Ostersonntag") && bb.includes("Pfingstsonntag"));
});
