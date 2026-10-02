"use strict";
// Hardwarealter (Paket rl-suche-bericht): reiner Teil public/device-age.js — Alter in Jahren nach
// Berliner Kalendertag, Altersgruppen, Verteilung und die ältesten Geräte für den Monatsbericht.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const A = require("./public/device-age.js");

const TODAY = "2026-10-02";

test("berlinToday: Kalendertag in Berlin, nicht UTC", () => {
  // 31.12. 23:30 UTC ist in Berlin schon der 1.1.
  assert.equal(A.berlinToday(Date.UTC(2026, 11, 31, 23, 30)), "2027-01-01");
  assert.equal(A.berlinToday(Date.UTC(2026, 5, 15, 12, 0)), "2026-06-15");
});

test("cleanDate: nur echte ISO-Tage, alles andere ist leer", () => {
  assert.equal(A.cleanDate("2024-02-29"), "2024-02-29");
  assert.equal(A.cleanDate(" 2024-02-29T00:00:00Z "), "2024-02-29");
  assert.equal(A.cleanDate("2023-02-29"), "", "kein Schaltjahr");
  assert.equal(A.cleanDate("31.12.2024"), "");
  assert.equal(A.cleanDate(""), "");
  assert.equal(A.cleanDate(null), "");
  assert.equal(A.cleanDate("unbekannt"), "");
});

test("ageYears: eine Nachkommastelle, leer/ungültig/Zukunft → null", () => {
  assert.equal(A.ageYears("2026-10-02", TODAY), 0);
  assert.equal(A.ageYears("2024-10-02", TODAY), 2);
  assert.equal(A.ageYears("2021-04-02", TODAY), 5.5);
  assert.equal(A.ageYears("", TODAY), null);
  assert.equal(A.ageYears(null, TODAY), null);
  assert.equal(A.ageYears("kaputt", TODAY), null);
  assert.equal(A.ageYears("2026-10-03", TODAY), null, "Anschaffung in der Zukunft");
});

test("formatAge: deutsches Komma, Strich wenn unbekannt", () => {
  assert.equal(A.formatAge(4.25), "4,3");
  assert.equal(A.formatAge(0), "0,0");
  assert.equal(A.formatAge(null), "–");
  assert.equal(A.formatAge(A.ageYears("2030-01-01", TODAY)), "–");
});

test("yearsBack: Kalenderjahre zurück, 29.2. wird zum 28.2. (wie Postgres)", () => {
  assert.equal(A.yearsBack("2026-10-02", 5), "2021-10-02");
  assert.equal(A.yearsBack("2028-02-29", 5), "2023-02-28");
  assert.equal(A.yearsBack("2028-02-29", 4), "2024-02-29");
});

test("isOlderThan: strikt älter als n Jahre; genau fünf Jahre zählt noch nicht", () => {
  assert.equal(A.isOlderThan("2021-10-01", 5, TODAY), true);
  assert.equal(A.isOlderThan("2021-10-02", 5, TODAY), false);
  assert.equal(A.isOlderThan("2024-01-01", 5, TODAY), false);
  assert.equal(A.isOlderThan("", 5, TODAY), false);
  assert.equal(A.isOlderThan("2031-01-01", 5, TODAY), false, "Zukunft ist nie alt");
});

test("bucketOf: unter 3, 3 bis 5, über 5 Jahre; ohne Datum keine Gruppe", () => {
  assert.equal(A.bucketOf("2025-01-01", TODAY), "lt3");
  assert.equal(A.bucketOf("2023-10-03", TODAY), "lt3");
  assert.equal(A.bucketOf("2023-10-02", TODAY), "mid", "genau drei Jahre gehört zu 3–5");
  assert.equal(A.bucketOf("2021-10-02", TODAY), "mid", "genau fünf Jahre gehört noch zu 3–5");
  assert.equal(A.bucketOf("2021-10-01", TODAY), "gt5");
  assert.equal(A.bucketOf("", TODAY), null);
  assert.equal(A.bucketOf("2027-01-01", TODAY), null);
});

test("warrantyLabel: Garantie-Stand mit Wort", () => {
  assert.equal(A.warrantyLabel("2027-01-31", TODAY), "Garantie bis 31.01.2027");
  assert.equal(A.warrantyLabel("2026-10-02", TODAY), "Garantie bis 02.10.2026");
  assert.equal(A.warrantyLabel("2025-12-31", TODAY), "Garantie abgelaufen am 31.12.2025");
  assert.equal(A.warrantyLabel("", TODAY), "Garantie unbekannt");
  assert.equal(A.warrantyLabel("Freitext", TODAY), "Garantie unbekannt");
});

test("distribution: ohne Datum keine Verteilung", () => {
  const d = A.distribution([{ name: "A", anschaffungsdatum: "" }, { name: "B" }], TODAY);
  assert.equal(d.dated, 0);
  assert.equal(d.total, 2);
  assert.deepEqual(d.oldest, []);
});

test("distribution: Gruppen, älteste zehn mit Garantie, Zukunftsdaten zählen nicht", () => {
  const rows = [];
  for (let i = 0; i < 12; i += 1) rows.push({ name: `Alt ${i}`, anschaffungsdatum: `${2010 + i}-06-15`, warranty_until: i === 0 ? "2012-01-01" : "" });
  rows.push({ name: "Neu", anschaffungsdatum: "2026-01-10", warranty_until: "2029-01-10" });
  rows.push({ name: "Mittel", anschaffungsdatum: "2022-12-01", warranty_until: "" });
  rows.push({ name: "Zukunft", anschaffungsdatum: "2031-01-01", warranty_until: "" });
  rows.push({ name: "Ohne", anschaffungsdatum: "", warranty_until: "" });
  const d = A.distribution(rows, TODAY);
  assert.equal(d.total, 16);
  assert.equal(d.dated, 14, "das Zukunftsdatum ist kein gepflegtes Alter");
  // 2010..2021: Juni 2021 ist älter als 5 Jahre → 12 Geräte; Mittel (3,8 Jahre) in der Mitte; Neu unter 3.
  assert.deepEqual(d.buckets, { lt3: 1, mid: 1, gt5: 12 });
  assert.equal(d.oldest.length, 10);
  assert.equal(d.oldest[0].name, "Alt 0");
  assert.equal(d.oldest[0].warranty, "Garantie abgelaufen am 01.01.2012");
  assert.equal(d.oldest[0].ageYears, 16.3);
  assert.equal(d.oldest[1].warranty, "Garantie unbekannt");
  assert.equal(d.oldest[9].name, "Alt 9");
});
