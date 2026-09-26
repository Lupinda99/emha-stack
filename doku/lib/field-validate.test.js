// Tests für lib/field-validate.js (Tiefen-Audit A1, Befund 1 und 18).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeDate, safeDateSql, validateField, normalizeIpList, normalizeCidrList, normalizeMacList, normalizeVlanId, normalizeHostList } = require("./field-validate");

test("leer bleibt erlaubt", () => {
  assert.deepEqual(normalizeDate(""), { ok: true, value: "" });
  assert.deepEqual(normalizeDate("   "), { ok: true, value: "" });
  assert.deepEqual(normalizeDate(undefined), { ok: true, value: "" });
  assert.deepEqual(normalizeDate(null), { ok: true, value: "" });
});

test("ISO bleibt ISO, TT.MM.JJJJ wird zu ISO", () => {
  assert.deepEqual(normalizeDate("2026-12-31"), { ok: true, value: "2026-12-31" });
  assert.deepEqual(normalizeDate(" 31.12.2026 "), { ok: true, value: "2026-12-31" });
  assert.deepEqual(normalizeDate("1.2.2027"), { ok: true, value: "2027-02-01" });
  assert.deepEqual(normalizeDate("2028-02-29"), { ok: true, value: "2028-02-29" });
  assert.deepEqual(normalizeDate("2026-12-31T00:00:00.000Z"), { ok: true, value: "2026-12-31" });
});

test("unmögliche Daten werden abgelehnt, nicht still verschoben", () => {
  for (const bad of ["2026-02-30", "2027-02-29", "30.02.2026", "2026-13-01", "2026-00-10", "31.04.2026"]) {
    const r = normalizeDate(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /kein gültiges Datum/, bad);
  }
});

test("Freitext und fremde Formate werden abgelehnt", () => {
  for (const bad of ["demnächst", "12/31/2026", "2026/12/31", "31.12.26", "2026-1-5", "0001-01-01"]) {
    const r = normalizeDate(bad);
    assert.equal(r.ok, false, bad);
  }
});

test("safeDateSql castet nur hinter einer CASE-Wache und nimmt nur Spaltennamen", () => {
  const sql = safeDateSql("l.ablaufdatum");
  assert.match(sql, /^\(CASE WHEN l\.ablaufdatum ~ .* AND pg_input_is_valid\(l\.ablaufdatum, 'date'\) THEN l\.ablaufdatum::date END\)$/);
  assert.throws(() => safeDateSql("x; DROP TABLE y"));
});

// --- Netzwerkfelder (Paket doku-passwort) ------------------------------------------------------

test("IP: v4/v6, Liste, DHCP; Ungültiges wird abgelehnt", () => {
  assert.deepEqual(normalizeIpList(""), { ok: true, value: "" });
  assert.deepEqual(normalizeIpList(" 10.0.0.5 "), { ok: true, value: "10.0.0.5" });
  assert.deepEqual(normalizeIpList("10.0.0.5;10.0.0.6  2001:DB8::1"), { ok: true, value: "10.0.0.5, 10.0.0.6, 2001:db8::1" });
  assert.deepEqual(normalizeIpList("dhcp"), { ok: true, value: "DHCP" });
  for (const bad of ["10.0.0.256", "10.0.0", "server01", "10.0.0.5/24", "1.2.3.4.5", "010.0.0.1"]) {
    const r = normalizeIpList(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /keine gültige IP-Adresse/, bad);
  }
  assert.equal(validateField("ip", "10.0.0.1, 10.0.0.2").ok, false, "Gateway: genau eine Adresse");
  assert.deepEqual(validateField("ip", "10.0.0.1"), { ok: true, value: "10.0.0.1" });
});

test("CIDR: Netzadresse mit Präfix, v4/v6, Liste; Hostbits und Unsinn abgelehnt", () => {
  assert.deepEqual(normalizeCidrList("192.168.10.0/24"), { ok: true, value: "192.168.10.0/24" });
  assert.deepEqual(normalizeCidrList("10.0.0.0/8, 2001:DB8::/48"), { ok: true, value: "10.0.0.0/8, 2001:db8::/48" });
  assert.deepEqual(normalizeCidrList("10.1.2.3/32"), { ok: true, value: "10.1.2.3/32" });
  const host = normalizeCidrList("192.168.10.5/24");
  assert.equal(host.ok, false);
  assert.match(host.error, /Gemeint ist wohl 192\.168\.10\.0\/24/);
  for (const bad of ["192.168.10.0", "192.168.10.0/33", "2001:db8::/129", "Netz: 10.0.0.0/24", "10.0.0.0/x"]) {
    assert.equal(normalizeCidrList(bad).ok, false, bad);
  }
  assert.equal(normalizeCidrList("2001:db8::1/64").ok, false, "IPv6 mit Hostbits");
});

test("MAC: alle üblichen Schreibweisen werden zu AA:BB:CC:DD:EE:FF", () => {
  for (const raw of ["aa:bb:cc:dd:ee:ff", "AA-BB-CC-DD-EE-FF", "aabb.ccdd.eeff", "AABBCCDDEEFF"]) {
    assert.deepEqual(normalizeMacList(raw), { ok: true, value: "AA:BB:CC:DD:EE:FF" }, raw);
  }
  assert.deepEqual(normalizeMacList("00-11-22-33-44-55, aa:bb:cc:dd:ee:ff 001122334455"), { ok: true, value: "00:11:22:33:44:55, AA:BB:CC:DD:EE:FF" });
  for (const bad of ["aa:bb:cc:dd:ee", "aa:bb-cc:dd:ee:ff", "gg:bb:cc:dd:ee:ff", "aabbccddeeff00"]) {
    assert.equal(normalizeMacList(bad).ok, false, bad);
  }
});

test("VLAN-ID: 1–4094, ganze Zahl, Pflicht", () => {
  assert.deepEqual(normalizeVlanId("1"), { ok: true, value: "1" });
  assert.deepEqual(normalizeVlanId(" 0100 "), { ok: true, value: "100" });
  assert.deepEqual(normalizeVlanId(4094), { ok: true, value: "4094" });
  for (const bad of ["0", "4095", "", "10a", "-5", "1.5", "99999"]) assert.equal(normalizeVlanId(bad).ok, false, bad);
});

test("DNS: IP-Adressen oder Hostnamen", () => {
  assert.deepEqual(normalizeHostList("10.0.0.10, dc01.firma.local"), { ok: true, value: "10.0.0.10, dc01.firma.local" });
  for (const bad of ["1.2.3", "dc_01", "-dc.local"]) assert.equal(normalizeHostList(bad).ok, false, bad);
});

test("validateField: Datum läuft über dieselbe Prüfung, unbekannte Feldart wirft", () => {
  assert.deepEqual(validateField("date", "31.12.2026"), { ok: true, value: "2026-12-31" });
  assert.throws(() => validateField("gibtsnicht", "x"), /unbekannte Feldart/);
});
