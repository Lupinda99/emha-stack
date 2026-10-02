// Gültigkeit der Enrollment-Token (Paket H1 „Härtung klein“, Punkt 1): ablehnende Prüfung 1–90 Tage,
// Vorgabe 30, Obergrenze ab Erstellung und die Restzeit als Wort nach Berliner Kalendertag.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const E = require("./enrollment-expiry");

const DAY = 86400000;

test("Vorgabe 30 Tage, Obergrenze 90, Untergrenze 1", () => {
  assert.equal(E.DEFAULT_DAYS, 30);
  assert.equal(E.MAX_DAYS, 90);
  assert.equal(E.MIN_DAYS, 1);
});

test("validateExpiryDays: fehlender Wert wird abgelehnt — ein Token läuft immer ab", () => {
  for (const raw of [null, undefined, "", "   "]) {
    const v = E.validateExpiryDays(raw);
    assert.ok(v.error, `abgelehnt: ${JSON.stringify(raw)}`);
    assert.equal(v.value, undefined);
    assert.match(v.error, /Gültigkeit/);
  }
});

test("validateExpiryDays: außerhalb 1–90, Brüche und Text werden abgelehnt, nicht still korrigiert", () => {
  for (const raw of [0, -1, 91, 365, 1.5, "abc", "30 Tage", "1e2", NaN, Infinity, true, [30], { d: 30 }]) {
    const v = E.validateExpiryDays(raw);
    assert.ok(v.error, `abgelehnt: ${String(raw)}`);
    assert.match(v.error, /zwischen 1 und 90 Tagen/);
  }
});

test("validateExpiryDays: ganze Zahlen 1–90 (auch als Ziffern-Text aus einem Formular)", () => {
  assert.deepEqual(E.validateExpiryDays(1), { value: 1 });
  assert.deepEqual(E.validateExpiryDays(30), { value: 30 });
  assert.deepEqual(E.validateExpiryDays(90), { value: 90 });
  assert.deepEqual(E.validateExpiryDays("45"), { value: 45 });
  assert.deepEqual(E.validateExpiryDays(" 7 "), { value: 7 });
});

test("expiresAtFor: genau n Tage ab jetzt", () => {
  const now = Date.UTC(2026, 9, 2, 10, 0, 0);
  assert.equal(E.expiresAtFor(30, now).getTime(), now + 30 * DAY);
  assert.equal(E.expiresAtFor(90, now).getTime(), now + 90 * DAY);
});

test("withinCap: höchstens 90 Tage ab Erstellung, Ablauf nach Erstellung", () => {
  const c = Date.UTC(2026, 0, 1);
  assert.equal(E.withinCap(new Date(c), new Date(c + 90 * DAY)), true);
  assert.equal(E.withinCap(new Date(c), new Date(c + 4 * 3600000)), true, "Wiederanlauf-Token (4 h)");
  assert.equal(E.withinCap(new Date(c), new Date(c + 90 * DAY + 1000)), false);
  assert.equal(E.withinCap(new Date(c), null), false, "ohne Ablauf nie innerhalb");
  assert.equal(E.withinCap(new Date(c), new Date(c)), false);
});

test("expiryInfo: Restzeit als Wort nach Berliner Kalendertag (CI läuft in UTC)", () => {
  // 2026-10-02 22:30 UTC = 03.10. 00:30 in Berlin: „heute“ ist dort schon der 3.
  const now = Date.UTC(2026, 9, 2, 22, 30);
  assert.deepEqual(E.expiryInfo(new Date(Date.UTC(2026, 9, 4, 10, 0)), now), { daysLeft: 1, word: "läuft morgen ab", expired: false });
  assert.deepEqual(E.expiryInfo(new Date(Date.UTC(2026, 9, 3, 20, 0)), now), { daysLeft: 0, word: "läuft heute ab", expired: false });
  assert.deepEqual(E.expiryInfo(new Date(Date.UTC(2026, 9, 15, 10, 0)), now), { daysLeft: 12, word: "läuft ab in 12 Tagen", expired: false });
});

test("expiryInfo: abgelaufen ist abgelaufen, auch am selben Kalendertag", () => {
  const now = Date.UTC(2026, 9, 2, 12, 0);
  assert.deepEqual(E.expiryInfo(new Date(now - 60000), now), { daysLeft: 0, word: "abgelaufen", expired: true });
  assert.deepEqual(E.expiryInfo(new Date(now - 3 * DAY), now), { daysLeft: -3, word: "abgelaufen", expired: true });
});

test("expiryInfo: ohne Ablaufdatum ein Warnwort statt einer Zahl", () => {
  assert.deepEqual(E.expiryInfo(null, Date.now()), { daysLeft: null, word: "ohne Ablauf", expired: false });
});
