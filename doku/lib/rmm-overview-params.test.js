"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const p = require("./rmm-overview-params");

test("Geräteschlüssel: Zahl, a<id>, agent-<id>, r<id>", () => {
  assert.deepEqual(p.parseDeviceKey("513").value, { kind: "g", id: 513 });
  assert.deepEqual(p.parseDeviceKey("a12").value, { kind: "a", id: 12 });
  assert.deepEqual(p.parseDeviceKey("A12").value, { kind: "a", id: 12 });
  assert.deepEqual(p.parseDeviceKey("agent-7").value, { kind: "a", id: 7 });
  assert.deepEqual(p.parseDeviceKey("r3").value, { kind: "r", id: 3 });
  for (const bad of ["", "0", "-1", "a", "r", "x9", "12abc", "1e3", "99999999999", "a0", "agent-", "g5"]) {
    assert.ok(p.parseDeviceKey(bad).error, `abgelehnt: ${JSON.stringify(bad)}`);
  }
});

test("Bereich: device nur mit customerId, Kunde ganzzahlig", () => {
  assert.deepEqual(p.parseScope({}).value, { customerId: null, device: null });
  assert.deepEqual(p.parseScope({ customerId: "33" }).value, { customerId: 33, device: null });
  assert.deepEqual(p.parseScope({ customerId: "33", device: "a4" }).value, { customerId: 33, device: { kind: "a", id: 4 } });
  assert.match(p.parseScope({ device: "5" }).error, /Kunde nötig/);
  assert.match(p.parseScope({ customerId: "abc" }).error, /Ungültiger Kunde/);
  assert.match(p.parseScope({ customerId: "0" }).error, /Ungültiger Kunde/);
  assert.match(p.parseScope({ customerId: "3", device: "zz" }).error, /Ungültiges Gerät/);
  // Doppelte Parameter (?customerId=1&customerId=2) und Objekte sind kein Text.
  assert.match(p.parseScope({ customerId: ["1", "2"] }).error, /ungültig/);
  assert.match(p.parseScope({ customerId: { a: "1" } }).error, /ungültig/);
});

test("Seiten: limit 1..200, offset ≥ 0, Vorgaben 50 und 0", () => {
  assert.deepEqual(p.parsePaging({}).value, { limit: 50, offset: 0 });
  assert.deepEqual(p.parsePaging({ limit: "200", offset: "40" }).value, { limit: 200, offset: 40 });
  assert.match(p.parsePaging({ limit: "201" }).error, /zwischen 1 und 200/);
  assert.match(p.parsePaging({ limit: "0" }).error, /zwischen 1 und 200/);
  assert.match(p.parsePaging({ limit: "-5" }).error, /ganze Zahl/);
  assert.match(p.parsePaging({ limit: "1.5" }).error, /ganze Zahl/);
  assert.match(p.parsePaging({ offset: "x" }).error, /ganze Zahl/);
  assert.match(p.parsePaging({ limit: ["1", "2"] }).error, /ungültig/);
});

test("Patching: Status, Suche, Kategorie", () => {
  const v = p.parsePatchQuery({ customerId: "3", status: "failed", q: "  KB5043050 ", category: "Sicherheitsupdates", limit: "25" }).value;
  assert.equal(v.status, "failed");
  assert.equal(v.q, "KB5043050");
  assert.equal(v.category, "Sicherheitsupdates");
  assert.equal(v.limit, 25);
  assert.equal(p.parsePatchQuery({}).value.status, "pending");
  for (const s of p.PATCH_STATUS) assert.equal(p.parsePatchQuery({ status: s }).value.status, s);
  assert.match(p.parsePatchQuery({ status: "kaputt" }).error, /erlaubt sind/);
  // Zeitraum der installierten Updates (Karte „Ausgeführte Aktionen“): ohne Angabe null (= Vorgabe 90 Tage), sonst 1..90.
  assert.equal(p.parsePatchQuery({}).value.days, null);
  assert.equal(p.parsePatchQuery({ status: "installed", days: "7" }).value.days, 7);
  assert.match(p.parsePatchQuery({ days: "0" }).error, /zwischen 1 und 90/);
  assert.match(p.parsePatchQuery({ days: "91" }).error, /zwischen 1 und 90/);
  assert.match(p.parsePatchQuery({ days: "x" }).error, /ganze Zahl/);
  assert.match(p.parsePatchQuery({ q: "x".repeat(101) }).error, /zu lang/);
  // Steuerzeichen werden zu Leerzeichen, nicht durchgereicht.
  assert.equal(p.parsePatchQuery({ q: "a\u0000b\nc" }).value.q, "a b c");
});

test("Software: Filter, Programm", () => {
  const v = p.parseSoftwareQuery({ filter: "vulns", q: "chrome", program: "Google Chrome" }).value;
  assert.deepEqual([v.filter, v.q, v.program], ["vulns", "chrome", "Google Chrome"]);
  assert.equal(p.parseSoftwareQuery({}).value.filter, "all");
  assert.match(p.parseSoftwareQuery({ filter: "alle" }).error, /erlaubt sind/);
  assert.match(p.parseSoftwareQuery({ program: "x".repeat(161) }).error, /zu lang/);
});

test("Aktivitäten: Art, Tage 1..90, Blätter-Marke", () => {
  const d = p.parseActivityQuery({}).value;
  assert.deepEqual([d.kind, d.days, d.limit, d.before], ["all", 7, 50, null]);
  for (const k of p.ACTIVITY_KINDS) assert.equal(p.parseActivityQuery({ kind: k }).value.kind, k);
  assert.match(p.parseActivityQuery({ kind: "alles" }).error, /erlaubt sind/);
  assert.equal(p.parseActivityQuery({ days: "1" }).value.days, 1);
  assert.equal(p.parseActivityQuery({ days: "90" }).value.days, 90);
  assert.match(p.parseActivityQuery({ days: "0" }).error, /zwischen 1 und 90/);
  assert.match(p.parseActivityQuery({ days: "91" }).error, /zwischen 1 und 90/);
  assert.match(p.parseActivityQuery({ days: "sieben" }).error, /ganze Zahl/);
  // Auf dem Gerät ohne Zeitgrenze (früherer Verlauf): days=all; Arten der Karte „Ausgeführte Aktionen“.
  assert.equal(p.parseActivityQuery({ days: "all" }).value.days, null);
  for (const k of ["scripts", "reboots", "swupdates"]) assert.ok(p.ACTIVITY_KINDS.includes(k), k);
  // offset gibt es bei den Aktivitäten nicht (Blättern über before/next), wird aber nicht als Fehler gewertet.
  assert.equal("offset" in p.parseActivityQuery({ offset: "5" }).value, false);
});

test("Blätter-Marke: ISO-Zeit in UTC mit optionaler Kennung, Mikrosekunden erhalten", () => {
  const b = (s) => p.parseActivityQuery({ before: s });
  assert.deepEqual(b("2026-09-30T12:00:00.123456Z|cmd:8b1c").value.before, { at: "2026-09-30T12:00:00.123456Z", tie: "cmd:8b1c" });
  assert.deepEqual(b("2026-09-30T12:00:00.5Z").value.before, { at: "2026-09-30T12:00:00.500000Z", tie: null });
  assert.deepEqual(b("2026-09-30T12:00:00Z").value.before, { at: "2026-09-30T12:00:00.000000Z", tie: null });
  assert.deepEqual(b("2026-09-30").value.before, { at: "2026-09-30T00:00:00.000000Z", tie: null });
  for (const bad of ["heute", "2026-13-01", "2026-09-31", "2026-02-30", "2026-09-30T25:00:00Z", "2026-09-30T12:00:00+02:00",
    "2026-09-30|cmd:1", "2026-09-30T12:00:00Z|", "2026-09-30T12:00:00Z|a b", "2026-09-30T12:00:00Z|'; drop"]) {
    assert.match(b(bad).error, /Ungültiger Zeitpunkt/, `abgelehnt: ${bad}`);
  }
  assert.equal(b("").value.before, null);
});

test("Zusammenfassung: Zeitraum 1..90, Vorgabe 7", () => {
  assert.equal(p.parseSummaryQuery({}).value.days, 7);
  assert.equal(p.parseSummaryQuery({ days: "30", customerId: "2" }).value.customerId, 2);
  assert.match(p.parseSummaryQuery({ days: "100" }).error, /zwischen 1 und 90/);
  assert.match(p.parseSummaryQuery({ device: "3" }).error, /Kunde nötig/);
});
