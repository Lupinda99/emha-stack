// Agent 2.9, Abgleich Nr. 16: eigene SNMP-OIDs und Profile (Spec emha-plans/2026-12-08-spec-agent-snmp.md).
// Profilregeln, Auslieferung im Heartbeat, Eingang mit Zähler-Raten, Check snmp_oid_threshold, Routen,
// Kundenkreis-Einordnung, Migration und Oberfläche. Ohne Datenbank.
"use strict";
// Wegwerf-Schlüssel nur für diesen Testlauf (Community wird verschlüsselt gespeichert).
process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "ab".repeat(32);
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const so = require("./rmm/snmp-oids");
const checks = require("./rmm/checks");

const oid = (o, extra = {}) => ({ oid: o, label: extra.label || `W ${o.split(".").pop()}`, kind: "gauge", unit: "", walk: false, ...extra });
const profile = (oids, extra = {}) => ({ name: "Mein Profil", kind: "custom", description: "", oids, ...extra });

test("OID-Syntax: nur numerisch ab 1.3.6.1, Bögen begrenzt", () => {
  for (const o of ["1.3.6.1.4.1.12356.101.4.1.3.0", "1.3.6.1.2.1.1.5.0", "1.3.6.1.4.1.41112.1.6.1.2.1.8"]) assert.equal(so.oidValid(o), true, o);
  for (const o of ["", "1.3.6.1", "1.3.6", "2.3.6.1.4.1.1", ".1.3.6.1.2.1.1.5.0", "1.3.6.1.2.1.1.5.0.", "1.3.6.1.2.1..5.0", "1.3.6.1.2.1.1.5.a",
    "1.3.6.1.2.1.01.5", "1.3.6.1.2.1.1.4294967296", "1.3.6.1.2.1.1.5.0 ", `1.3.6.1${".1".repeat(61)}`, "1.3.6.1.2.1.1.5.0;rm"]) {
    assert.equal(so.oidValid(o), false, JSON.stringify(o));
  }
  assert.equal(so.oidValid("1.3.6.1.2.1.1.4294967295"), true, "größter Bogen");
});

test("Profil prüfen: ablehnender Schritt vor dem Speichern", () => {
  const good = so.validateProfile(profile([oid("1.3.6.1.4.1.1.1.0", { label: "CPU", unit: "%", warnAbove: 90 })]));
  assert.equal(good.error, undefined);
  assert.deepEqual(good.value.oids[0], { oid: "1.3.6.1.4.1.1.1.0", label: "CPU", kind: "gauge", unit: "%", walk: false, warnAbove: 90 });
  const bad = (p, re) => assert.match(so.validateProfile(p).error || "", re, JSON.stringify(p).slice(0, 120));
  bad(profile([]), /mindestens eine OID/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0")], { name: "" }), /Name/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0")], { name: "x".repeat(81) }), /Name/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0")], { kind: "router" }), /Art/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0")], { description: "x".repeat(501) }), /Beschreibung/);
  bad(profile([oid("1.2.3")]), /OID/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { kind: "float" })]), /Wertart/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { label: "" })]), /Bezeichnung/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { label: "a\u0007b" })]), /Bezeichnung/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { label: "A" }), oid("1.3.6.1.4.1.1.2.0", { label: "a" })]), /doppelt/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { label: "A" }), oid("1.3.6.1.4.1.1.1.0", { label: "B" })]), /doppelt/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { unit: "x".repeat(13) })]), /Einheit/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { warnAbove: "viel" })]), /Grenze/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { warnAbove: Infinity })]), /Grenze/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { warnAbove: 5, warnBelow: 10 })]), /unter der oberen/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { agg: "sum" })]), /Zusammenfassung/);
  bad(profile([oid("1.3.6.1.4.1.1.1", { walk: true, agg: "avg" })]), /Zusammenfassung/);
  bad(profile([oid("1.3.6.1.4.1.1.1.0", { kind: "string", warnAbove: 3 })]), /Text/);
  bad(profile([oid("1.3.6.1.4.1.1.1", { kind: "string", walk: true, agg: "sum" })]), /Text/);
  bad(profile(Array.from({ length: so.LIMITS.maxOids + 1 }, (_, i) => oid(`1.3.6.1.4.1.1.${i + 1}.0`))), /höchstens 24/);
  bad({ ...profile([oid("1.3.6.1.4.1.1.1.0")]), oids: "1.3.6.1" }, /Liste/);
  // Text mit Zählung (Anzahl Tabellenzeilen) ist erlaubt.
  assert.equal(so.validateProfile(profile([oid("1.3.6.1.4.1.1.1", { kind: "string", walk: true, agg: "count", warnAbove: 3 })])).error, undefined);
  // Leere Grenzen fallen weg, Zahlen als Text werden Zahlen.
  const v = so.validateProfile(profile([oid("1.3.6.1.4.1.1.1.0", { warnAbove: "", warnBelow: "2" })])).value;
  assert.deepEqual([v.oids[0].warnAbove, v.oids[0].warnBelow], [undefined, 2]);
});

test("Mitgelieferte Profile: gültig, FortiGate/Synology/UniFi, gleich mit der Migration", () => {
  const keys = so.BUILTIN_PROFILES.map((p) => p.key);
  assert.deepEqual(keys, ["fortigate", "synology", "unifi-ap"]);
  for (const p of so.BUILTIN_PROFILES) assert.equal(so.validateProfile(p).error, undefined, p.key);
  assert.deepEqual(so.BUILTIN_PROFILES.map((p) => p.kind), ["firewall", "nas", "ap"]);
  const sql = fs.readFileSync(path.join(__dirname, "migrations", "202612081230_rmm_snmp_profiles.sql"), "utf8");
  for (const p of so.BUILTIN_PROFILES) {
    const m = new RegExp(`\\('${p.key}', '([^']+)', '(\\w+)', '([^']*)', '(\\[[^']+\\])'::jsonb\\)`).exec(sql);
    assert.ok(m, `Migration enthält ${p.key}`);
    assert.deepEqual([m[1], m[2], m[3]], [p.name, p.kind, p.description], p.key);
    assert.deepEqual(JSON.parse(m[4]), p.oids, `${p.key}: OIDs gleich`);
  }
});

test("Ziel-Adresse: IP-Literale nur privat, Namen löst erst der Agent auf", () => {
  for (const h of ["10.0.0.1", "172.16.5.4", "172.31.255.254", "192.168.178.1", "10.1.255.1", "drucker-og", "nas.firma.local"]) {
    assert.equal(so.hostAllowed(h), true, h);
  }
  // Review 12-08 Nr. 4: Link-Local (169.254/16, auch 169.254.169.254) und Netz-/Broadcast-Endungen .0/.255 nicht.
  for (const h of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "127.0.0.1", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255",
    "169.254.1.1", "169.254.169.254", "192.168.1.255", "192.168.1.0", "10.0.0.255", "172.31.255.255"]) {
    assert.equal(so.hostAllowed(h), false, h);
  }
  // Review Nr. 7: IPv6 noch nicht unterstützt — klare Meldung statt „Adresse ungültig“.
  for (const h of ["fd00::1", "fe80::1", "2001:db8::1", "::1"]) {
    assert.equal(so.hostAllowed(h), false, h);
    assert.match(so.hostProblem(h), /IPv6/, h);
  }
  assert.match(so.hostProblem("8.8.8.8"), /private/);
  assert.match(so.hostProblem("192.168.1.255"), /Broadcast|Netzadresse/);
  assert.equal(so.hostProblem("nas.firma.local"), null);
});

test("Heartbeat: OID-Liste je Ziel, nur für Agenten ab 2.9", () => {
  const p = so.validateProfile(profile([oid("1.3.6.1.4.1.1.1.0"), oid("1.3.6.1.4.1.1.2", { walk: true, agg: "sum" })])).value;
  assert.deepEqual(so.watchOids(p.oids), [{ oid: "1.3.6.1.4.1.1.1.0", walk: false }, { oid: "1.3.6.1.4.1.1.2", walk: true }]);
  assert.equal(so.agentSupportsOids("2.9.0"), true);
  assert.equal(so.agentSupportsOids("2.10.1"), true);
  assert.equal(so.agentSupportsOids("2.8.9"), false);
  assert.equal(so.agentSupportsOids(""), false);
  // Fähigkeit in der Agentenliste: dieselbe Versionsgrenze.
  const cs = require("./rmm/command-state");
  assert.equal(cs.agentFeatures("2.9.0").snmpOids, true);
  assert.equal(cs.agentFeatures("2.8.9").snmpOids, false);
  assert.equal(cs.FEATURES ? cs.FEATURES.find((f) => f.key === "snmpOids").minAgent : so.MIN_AGENT, so.MIN_AGENT);
  // Kaputte gespeicherte Einträge gehen nicht an den Agenten.
  assert.deepEqual(so.watchOids([{ oid: "1.3.6.1.4.1.1.1.0" }, { oid: "evil" }, null]), [{ oid: "1.3.6.1.4.1.1.1.0", walk: false }]);
});

const T0 = Date.parse("2026-12-08T10:00:00Z");
const PROFILE = so.validateProfile(profile([
  oid("1.3.6.1.4.1.9.1.0", { label: "CPU", unit: "%", warnAbove: 90 }),
  oid("1.3.6.1.4.1.9.2", { label: "Clients", walk: true, agg: "sum" }),
  oid("1.3.6.1.4.1.9.3", { label: "Empfang", kind: "counter", unit: "B/s", walk: true, agg: "sum", warnAbove: 1000 }),
  oid("1.3.6.1.4.1.9.4.0", { label: "Lüfter ok", kind: "bool", warnBelow: 1 }),
  oid("1.3.6.1.4.1.9.5.0", { label: "Firmware", kind: "string" }),
  oid("1.3.6.1.4.1.9.6", { label: "RAID", walk: true, agg: "max", warnAbove: 1 }),
])).value;

test("Eingang: Werte je Profil-OID, Walk zusammengefasst, Grenzen mitgeschrieben", () => {
  const values = [
    { q: "1.3.6.1.4.1.9.1.0", oid: "1.3.6.1.4.1.9.1.0", type: "gauge", v: 95 },
    { q: "1.3.6.1.4.1.9.2", oid: "1.3.6.1.4.1.9.2.1", type: "integer", v: 4 },
    { q: "1.3.6.1.4.1.9.2", oid: "1.3.6.1.4.1.9.2.2", type: "integer", v: 6 },
    { q: "1.3.6.1.4.1.9.4.0", oid: "1.3.6.1.4.1.9.4.0", type: "integer", v: 2 },
    { q: "1.3.6.1.4.1.9.5.0", oid: "1.3.6.1.4.1.9.5.0", type: "string", v: "v7.2.\u0007<b>" },
    { q: "1.3.6.1.4.1.9.6", oid: "1.3.6.1.4.1.9.6.1", type: "integer", v: 1 },
    { q: "1.3.6.1.4.1.9.6", oid: "1.3.6.1.4.1.9.6.2", type: "integer", v: 11 },
    // Nicht im Profil: verworfen, auch wenn der Agent es schickt.
    { q: "1.3.6.1.4.1.666.0", oid: "1.3.6.1.4.1.666.0", type: "string", v: "fremd" },
  ];
  const r = so.ingestOids(PROFILE.oids, values, null, new Date(T0));
  const by = Object.fromEntries(r.oids.map((o) => [o.label, o]));
  assert.equal(r.oids.length, 6);
  assert.deepEqual([by.CPU.value, by.CPU.state, by.CPU.warnAbove, by.CPU.unit], [95, "warn", 90, "%"]);
  assert.deepEqual([by.Clients.value, by.Clients.state], [10, "ok"]);
  assert.deepEqual([by["Lüfter ok"].value, by["Lüfter ok"].state], [0, "warn"], "TruthValue 2 = falsch");
  assert.equal(by.Firmware.value, "v7.2.<b>", "Steuerzeichen entfernt (Escaping macht die Oberfläche)");
  assert.equal(by.Firmware.state, "ok");
  assert.deepEqual([by.RAID.value, by.RAID.state], [11, "warn"]);
  assert.deepEqual([by.Empfang.value, by.Empfang.state], [null, "unknown"], "Zähler ohne Vormessung: keine Rate");
  assert.ok(!JSON.stringify(r).includes("fremd"));
});

test("Eingang: Zähler als Rate je Sekunde, Überlauf und Neustart", () => {
  const prevAt = new Date(T0 - 300000);
  const counters = { "1.3.6.1.4.1.9.3.1": 1000, "1.3.6.1.4.1.9.3.2": 4294967000 };
  const values = [
    { q: "1.3.6.1.4.1.9.3", oid: "1.3.6.1.4.1.9.3.1", type: "counter32", v: 301000 },          // +300000 in 300 s = 1000/s
    { q: "1.3.6.1.4.1.9.3", oid: "1.3.6.1.4.1.9.3.2", type: "counter32", v: 299704 },          // Überlauf: +300000
  ];
  const r = so.ingestOids(PROFILE.oids, values, { counters, at: prevAt }, new Date(T0));
  const e = r.oids.find((o) => o.label === "Empfang");
  assert.equal(e.value, 2000);
  assert.equal(e.state, "warn");
  assert.deepEqual(r.counters, { "1.3.6.1.4.1.9.3.1": 301000, "1.3.6.1.4.1.9.3.2": 299704 });
  // Rücksprung bei Counter64 = Neustart des Geräts → unbekannt, nicht negativ.
  const reset = so.ingestOids(PROFILE.oids, [{ q: "1.3.6.1.4.1.9.3", oid: "1.3.6.1.4.1.9.3.1", type: "counter64", v: 5 }], { counters, at: prevAt }, new Date(T0));
  assert.deepEqual([reset.oids.find((o) => o.label === "Empfang").value, reset.oids.find((o) => o.label === "Empfang").state], [null, "unknown"]);
  // Zu kurzer oder zu langer Abstand → unbekannt.
  for (const at of [new Date(T0 - 10000), new Date(T0 - 2 * 3600000)]) {
    const x = so.ingestOids(PROFILE.oids, values, { counters, at }, new Date(T0));
    assert.equal(x.oids.find((o) => o.label === "Empfang").value, null, String(at));
  }
});

test("Review Nr. 1: Counter32-Rücksprung nach Neustart ist kein Überlauf (kein Fehlalarm)", () => {
  const prevAt = new Date(T0 - 300000);
  const empfang = (r) => r.oids.find((o) => o.label === "Empfang");
  const one = (v, prev, opts) => so.ingestOids(PROFILE.oids, [{ q: "1.3.6.1.4.1.9.3", oid: "1.3.6.1.4.1.9.3.1", type: "counter32", v }],
    { counters: { "1.3.6.1.4.1.9.3.1": prev }, at: prevAt }, new Date(T0), opts);
  // Mitten im Zählbereich zurück auf fast 0: Neustart → Messpunkt verworfen, nicht 14 Mio/s.
  for (const r of [one(5, 1e9), one(100, 2e9), one(1e9, 3e9)]) assert.deepEqual([empfang(r).value, empfang(r).state], [null, "unknown"]);
  // Echter Überlauf (knapp unter 2^32 → knapp über 0), Gerät läuft länger als der Abstand: Rate.
  assert.equal(empfang(one(299704, 4294967000, { uptimeSec: 86400 })).value, 1000);
  // Gleiches Bild, aber Gerät läuft erst seit 100 s → Neustart, verwerfen.
  assert.equal(empfang(one(299704, 4294967000, { uptimeSec: 100 })).value, null);
});

test("Review Nr. 3/6: Walk-Dubletten zählen einmal; älteres Paket (Postausgang) ändert die Zählerbasis nicht", () => {
  const dup = [1, 2, 1, 2].map((i) => ({ q: "1.3.6.1.4.1.9.2", oid: `1.3.6.1.4.1.9.2.${i}`, type: "integer", v: 5 }));
  assert.equal(so.ingestOids(PROFILE.oids, dup, null, new Date(T0)).oids.find((o) => o.label === "Clients").value, 10);
  const prev = { counters: { "1.3.6.1.4.1.9.3.1": 1000 }, at: new Date(T0) };
  const older = so.ingestOids(PROFILE.oids, [{ q: "1.3.6.1.4.1.9.3", oid: "1.3.6.1.4.1.9.3.1", type: "counter32", v: 900 }], prev, new Date(T0 - 600000));
  assert.equal(older.oids.find((o) => o.label === "Empfang").value, null);
  assert.deepEqual(older.counters, prev.counters, "Basis bleibt");
  assert.equal(older.countersAt, prev.at.toISOString());
  const fresh = so.ingestOids(PROFILE.oids, [{ q: "1.3.6.1.4.1.9.3", oid: "1.3.6.1.4.1.9.3.1", type: "counter32", v: 301000 }], prev, new Date(T0 + 300000));
  assert.equal(fresh.oids.find((o) => o.label === "Empfang").value, 1000);
  assert.equal(fresh.countersAt, new Date(T0 + 300000).toISOString());
  // agent-extras: Sammelzeit des Pakets (korrigiert, höchstens jetzt) statt Empfangszeit.
  const src = fs.readFileSync(path.join(__dirname, "rmm", "agent-extras.js"), "utf8");
  assert.match(src, /async function ingestSnmp\(pool, agent, list, collectedAt\)/);
  assert.match(src, /countersAt/);
  assert.match(fs.readFileSync(path.join(__dirname, "rmm", "agent-api.js"), "utf8"), /agentExtras\.ingestSnmp\(pool, agent, m\.snmp, correctedAt\)/);
});

test("Review Nr. 8: nichts gemessen → Check unbekannt statt grün", () => {
  const now = new Date(T0);
  const base = { type: "snmp_oid_threshold", params: {} };
  const data = so.ingestOids(PROFILE.oids, [{ q: "1.3.6.1.4.1.9.1.0", oid: "1.3.6.1.4.1.9.1.0", type: "error", v: "Keine SNMP-Antwort" }], null, now);
  const r = checks.evaluateSnmp(base, { ok: true, collected_at: now.toISOString(), data: { oids: data.oids } }, now);
  assert.deepEqual([r.failed, r.unknown, r.value], [false, true, "unbekannt: keine Werte"]);
  const v = checks.snmpVerdict(base, { ok: true, collected_at: new Date(T0 - 60000).toISOString(), data: { oids: data.oids } }, now);
  assert.equal(v.unknown, true);
  assert.equal(v.sampleAt, null, "unbekannt zählt nicht als Messung");
});

test("Eingang: unvertrauenswürdige Antworten (Typen, Längen, Mengen)", () => {
  const junk = [
    { q: "1.3.6.1.4.1.9.1.0", oid: "1.3.6.1.4.1.9.1.0", type: "gauge", v: "95" },               // Zahl als Text → keine Zahl
    { q: "1.3.6.1.4.1.9.5.0", oid: "1.3.6.1.4.1.9.5.0", type: "string", v: "x".repeat(5000) },
    { q: "1.3.6.1.4.1.9.2", oid: "1.3.6.1.4.1.8.2.1", type: "integer", v: 1 },                    // Instanz nicht unter q
    { q: "1.3.6.1.4.1.9.2", oid: "kaputt", type: "integer", v: 1 },
    { q: "1.3.6.1.4.1.9.6", oid: "1.3.6.1.4.1.9.6.1", type: "error", v: "timeout" },
    null, 5, "x",
  ];
  const r = so.ingestOids(PROFILE.oids, junk, null, new Date(T0));
  const by = Object.fromEntries(r.oids.map((o) => [o.label, o]));
  assert.deepEqual([by.CPU.value, by.CPU.state], [null, "unknown"]);
  assert.equal(by.Firmware.value.length, 200);
  assert.deepEqual([by.Clients.value, by.Clients.state], [null, "unknown"]);
  assert.equal(by.RAID.error, "timeout");
  assert.equal(so.ingestOids(PROFILE.oids, "kein Array", null, new Date(T0)), null);
  // Mehr als 256 Werte: der Rest wird nicht gelesen.
  const many = Array.from({ length: 1000 }, (_, i) => ({ q: "1.3.6.1.4.1.9.2", oid: `1.3.6.1.4.1.9.2.${i + 1}`, type: "integer", v: 1 }));
  assert.equal(so.ingestOids(PROFILE.oids, many, null, new Date(T0)).oids.find((o) => o.label === "Clients").value, so.LIMITS.maxValues);
});

test("Check snmp_oid_threshold: Katalog, Prüfung, Urteil", () => {
  const def = checks.CHECK_TYPES.snmp_oid_threshold;
  assert.ok(def && def.snmp, "SNMP-Check");
  assert.ok(checks.SNMP_TYPES.includes("snmp_oid_threshold"));
  const base = { name: "OID", type: "snmp_oid_threshold", severity: "warning", failure_threshold: 2, params: {} };
  assert.equal(checks.validateCheck(base), null);
  assert.equal(checks.validateCheck({ ...base, params: { label: "CPU" } }), null);
  assert.match(checks.validateCheck({ ...base, params: { label: "x".repeat(61) } }) || "", /Bezeichnung/);
  const now = new Date(T0);
  const st = (data) => ({ ok: true, collected_at: new Date(T0 - 60000).toISOString(), data });
  const data = so.ingestOids(PROFILE.oids, [
    { q: "1.3.6.1.4.1.9.1.0", oid: "1.3.6.1.4.1.9.1.0", type: "gauge", v: 95 },
    { q: "1.3.6.1.4.1.9.6", oid: "1.3.6.1.4.1.9.6.1", type: "integer", v: 1 },
  ], null, now);
  const all = checks.evaluateSnmp(base, st({ oids: data.oids }), now);
  assert.equal(all.failed, true);
  assert.match(all.value, /CPU: 95 % \(über 90\)/);
  assert.equal(checks.evaluateSnmp({ ...base, params: { label: "raid" } }, st({ oids: data.oids }), now).failed, false, "nur RAID, Groß/klein egal");
  assert.equal(checks.evaluateSnmp({ ...base, params: { label: "Gibt es nicht" } }, st({ oids: data.oids }), now).value, "Wert nicht im Profil");
  assert.equal(checks.evaluateSnmp(base, st({}), now).value, "kein OID-Profil");
  assert.deepEqual(checks.evaluateSnmp(base, st({ oidsMissing: true }), now), { failed: false, value: "nicht gemeldet (ab Agent 2.9)" });
  // Über snmpVerdict: Gerät antwortet nicht → unbekannt, wie bei den anderen SNMP-Checks.
  assert.equal(checks.snmpVerdict(base, { ok: false, collected_at: new Date(T0 - 60000).toISOString(), data: {} }, now).unknown, true);
  // SNMP-Check: kein Geltungsbereich über Rolle/Gruppe/Standort.
  assert.match(checks.validateScope({ ...base, scope_group_id: 2 }, {}) || "", /SNMP/);
});

// --- Routen (Fake-Pool) ---------------------------------------------------------------------------

function fakeApp() {
  const routes = {};
  const add = (m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; };
  return { routes, get: add("GET"), post: add("POST"), put: add("PUT"), delete: add("DELETE") };
}
function fakeRes() {
  return { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
}
function deps(handler, { perms = ["rmm.view", "rmm.checks.edit"] } = {}) {
  const queries = [];
  const audits = [];
  const pool = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: (await handler(sql, params)) || [], rowCount: 1 }; } };
  return {
    queries, audits,
    d: {
      pool, logAudit: async (_p, a) => { audits.push(a); }, currentUser: () => "tester",
      requirePermission: (req, res, p) => { if (perms.includes(p)) return true; res.status(403).json({ error: "Keine Berechtigung." }); return false; },
    },
  };
}
const snmpRoutes = require("./rmm/snmp-routes");

test("Routen: Profile anlegen prüft vor dem Speichern, Rechte, mitgelieferte schreibgeschützt", async () => {
  const app = fakeApp();
  const { d, queries, audits } = deps(async (sql) => {
    if (/SELECT id, builtin_key FROM rmm_snmp_profiles WHERE id/.test(sql)) return [{ id: 1, builtin_key: "fortigate" }];
    if (/INSERT INTO rmm_snmp_profiles/.test(sql)) return [{ id: 7 }];
    return [];
  });
  snmpRoutes.register(app, d);
  for (const k of ["GET /api/rmm/snmp-profiles", "POST /api/rmm/snmp-profiles", "PUT /api/rmm/snmp-profiles/:id", "DELETE /api/rmm/snmp-profiles/:id"]) assert.ok(app.routes[k], k);
  let res = fakeRes();
  await app.routes["POST /api/rmm/snmp-profiles"]({ body: profile([oid("1.2.3")]) }, res);
  assert.equal(res.code, 400);
  assert.ok(!queries.some((q) => /INSERT/.test(q.sql)), "ungültig → nichts geschrieben");
  res = fakeRes();
  await app.routes["POST /api/rmm/snmp-profiles"]({ body: profile([oid("1.3.6.1.4.1.1.1.0")]) }, res);
  assert.equal(res.code, 200);
  const ins = queries.find((q) => /INSERT INTO rmm_snmp_profiles/.test(q.sql));
  assert.equal(typeof ins.params[3], "string", "jsonb als Text");
  assert.equal(audits[0].customerId, null);
  res = fakeRes();
  await app.routes["PUT /api/rmm/snmp-profiles/:id"]({ params: { id: "1" }, body: profile([oid("1.3.6.1.4.1.1.1.0")]) }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /Mitgelieferte/);
  res = fakeRes();
  await app.routes["DELETE /api/rmm/snmp-profiles/:id"]({ params: { id: "1" } }, res);
  assert.equal(res.code, 400);
  // Ohne Recht: 403, nichts gelesen.
  const app2 = fakeApp();
  const x = deps(async () => []);
  snmpRoutes.register(app2, { ...x.d, requirePermission: deps(async () => [], { perms: ["rmm.view"] }).d.requirePermission });
  res = fakeRes();
  await app2.routes["POST /api/rmm/snmp-profiles"]({ body: profile([oid("1.3.6.1.4.1.1.1.0")]) }, res);
  assert.equal(res.code, 403);
  assert.equal(x.queries.length, 0);
});

test("Routen: benutztes Profil lässt sich nicht löschen; unbekannte ID 404", async () => {
  const app = fakeApp();
  const { d } = deps(async (sql, params) => {
    if (/SELECT id, builtin_key FROM rmm_snmp_profiles WHERE id/.test(sql)) return params[0] === 3 ? [{ id: 3, builtin_key: null }] : [];
    if (/count\(\*\)/.test(sql)) return [{ n: 2 }];
    return [];
  });
  snmpRoutes.register(app, d);
  let res = fakeRes();
  await app.routes["DELETE /api/rmm/snmp-profiles/:id"]({ params: { id: "3" } }, res);
  assert.equal(res.code, 409);
  assert.match(res.body.error, /2 SNMP-Zielen/);
  res = fakeRes();
  await app.routes["DELETE /api/rmm/snmp-profiles/:id"]({ params: { id: "99" } }, res);
  assert.equal(res.code, 404);
});

test("Routen: Zuordnung am Gerät prüft Profil, Poller-Version und private Adresse; Community nie im Audit", async () => {
  const app = fakeApp();
  let pollerVersion = "2.8.0";
  let busy = 10;
  const { d, queries, audits } = deps(async (sql) => {
    if (/FROM general_devices WHERE id/.test(sql)) return [{ id: 5, customer_id: 2, name: "FW" }];
    if (/FROM rmm_agents WHERE id/.test(sql)) return [{ id: 9, agent_version: pollerVersion }];
    if (/FROM rmm_snmp_profiles WHERE id/.test(sql)) return [{ id: 4 }];
    if (/oid_profile_id IS NOT NULL AND general_device_id <> \$2/.test(sql)) return [{ n: busy }];
    if (/FROM rmm_snmp_targets WHERE general_device_id/.test(sql)) return [];
    return [];
  });
  snmpRoutes.register(app, d);
  const body = { host: "192.168.1.1", profile: "generic", pollerAgentId: 9, community: "geheim123", oidProfileId: 4 };
  let res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /2\.9/);
  pollerVersion = "2.9.0";
  res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body: { ...body, host: "8.8.8.8" } }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /private/);
  res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body: { ...body, oidProfileId: "x" } }, res);
  assert.equal(res.code, 400);
  assert.ok(!queries.some((q) => /INSERT INTO rmm_snmp_targets/.test(q.sql)));
  res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body }, res);
  assert.equal(res.code, 400, "Poller hat schon 10 Ziele mit OID-Profil");
  assert.match(res.body.error, /höchstens 10/);
  busy = 9;
  res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body }, res);
  assert.equal(res.code, 200);
  const ins = queries.find((q) => /INSERT INTO rmm_snmp_targets/.test(q.sql));
  assert.ok(ins && ins.params.includes(4), "Profil gespeichert");
  assert.ok(!ins.params.includes("geheim123"), "Community verschlüsselt");
  assert.ok(!JSON.stringify(audits).includes("geheim123"));
  assert.match(audits[0].detail, /OID-Profil/);
});

test("Kundenkreis: Profile global lesen, ändern nur Unbeschränkte; Zuordnung über das Gerät", () => {
  const { createScopeMap } = require("./lib/scope-map");
  const { compileScopeMap, classifyRoute } = require("@emha/stack-core/stack-scope");
  const compiled = compileScopeMap(createScopeMap({ pool: { query: async () => ({ rows: [] }) } }));
  const cls = (m, p) => (classifyRoute(compiled, m, p) || {}).cls;
  assert.equal(cls("GET", "/api/rmm/snmp-profiles"), "global");
  for (const [m, p] of [["POST", "/api/rmm/snmp-profiles"], ["PUT", "/api/rmm/snmp-profiles/3"], ["DELETE", "/api/rmm/snmp-profiles/3"]]) {
    assert.equal(cls(m, p), "nur-unbeschraenkt", `${m} ${p}`);
  }
  assert.equal(cls("PUT", "/api/devices/5/snmp"), "kunde", "Zuordnung gehört zum Kunden des Geräts");
  assert.equal(cls("GET", "/api/devices/5/snmp"), "kunde", "Messwerte gehören zum Kunden des Geräts");
});

test("Agent-Eingang und Auslieferung: Werte nur zum zugeordneten Profil, OIDs nur an 2.9", () => {
  const src = fs.readFileSync(path.join(__dirname, "rmm", "agent-extras.js"), "utf8");
  assert.match(src, /snmpOids\.agentSupportsOids\(agent\.agent_version\)/);
  assert.match(src, /snmpOids\.ingestOids\(/);
  assert.match(src, /oid_profile_id/);
  const mon = fs.readFileSync(path.join(__dirname, "rmm", "rmm-monitor.js"), "utf8");
  assert.match(mon, /check\.type === "snmp_oid_threshold" && !t\.oid_profile_id\) continue/, "Ziele ohne Profil: kein Urteil");
  const rr = fs.readFileSync(path.join(__dirname, "rmm", "rmm-routes.js"), "utf8");
  assert.match(rr, /FILTER \(WHERE t\.oid_profile_id IS NOT NULL\)/, "„Trifft“ zählt nur Ziele mit Profil");
});

test("Routen: ohne Feld oidProfileId bleibt die Zuordnung; alter Poller darf ein Profil nicht übernehmen", async () => {
  const app = fakeApp();
  let hasProfile = true;
  const { d, queries } = deps(async (sql) => {
    if (/FROM general_devices WHERE id/.test(sql)) return [{ id: 5, customer_id: 2, name: "FW" }];
    if (/FROM rmm_agents WHERE id/.test(sql)) return [{ id: 9, agent_version: "2.8.0" }];
    if (/FROM rmm_snmp_targets WHERE general_device_id/.test(sql)) return [{ id: 11, host: "192.168.1.1", poller_agent_id: 9, oid_profile_id: hasProfile ? 4 : null }];
    return [];
  });
  snmpRoutes.register(app, d);
  const body = { host: "192.168.1.1", profile: "generic", pollerAgentId: 9 };
  let res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body }, res);
  assert.equal(res.code, 400, "Profil bleibt, Poller zu alt");
  hasProfile = false;
  res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body }, res);
  assert.equal(res.code, 200);
  const upd = queries.find((q) => /^UPDATE rmm_snmp_targets/.test(q.sql));
  assert.ok(!/oid_profile_id/.test(upd.sql), "Zuordnung unangetastet");
  res = fakeRes();
  await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body: { ...body, oidProfileId: null } }, res);
  assert.equal(res.code, 200);
  assert.match(queries.filter((q) => /^UPDATE rmm_snmp_targets/.test(q.sql)).pop().sql, /oid_profile_id = \$6/, "null entfernt das Profil");
});

test("Review Nr. 2: neue Adresse oder anderer Poller nur mit neu eingegebener Community", async () => {
  const app = fakeApp();
  const { d, queries } = deps(async (sql, params) => {
    if (/FROM general_devices WHERE id/.test(sql)) return [{ id: 5, customer_id: 2, name: "FW" }];
    if (/FROM rmm_agents WHERE id/.test(sql)) return [{ id: params[0], agent_version: "2.9.0" }];
    if (/FROM rmm_snmp_targets WHERE general_device_id/.test(sql)) return [{ id: 11, host: "192.168.1.1", poller_agent_id: 9, oid_profile_id: null }];
    return [];
  });
  snmpRoutes.register(app, d);
  const put = async (body) => { const res = fakeRes(); await app.routes["PUT /api/devices/:id/snmp"]({ params: { id: "5" }, body }, res); return res; };
  const base = { host: "192.168.1.1", profile: "generic", pollerAgentId: 9 };
  let res = await put({ ...base, host: "192.168.1.66" });
  assert.equal(res.code, 400);
  assert.match(res.body.error, /Community neu eingeben/);
  assert.ok(!queries.some((q) => /^UPDATE rmm_snmp_targets/.test(q.sql)), "nichts gespeichert");
  // Groß/klein bei Namen ist dieselbe Adresse.
  res = await put({ ...base });
  assert.equal(res.code, 200);
  res = await put({ ...base, pollerAgentId: 12 });
  assert.equal(res.code, 400, "anderer Poller");
  assert.match(res.body.error, /Community neu eingeben/);
  res = await put({ ...base, host: "192.168.1.66", community: "neu-123" });
  assert.equal(res.code, 200, "mit neuer Community erlaubt");
  const ui = fs.readFileSync(path.join(__dirname, "public", "rmm-device-ui.js"), "utf8");
  assert.match(ui, /neue Adresse oder anderer Agent: Community neu eingeben/);
});

test("Oberfläche: Profile bei den Checks, Zuordnung und Werte am Gerät, Zustand mit Wort", () => {
  const ui = fs.readFileSync(path.join(__dirname, "public", "rmm-snmp-profiles-ui.js"), "utf8");
  const dev = fs.readFileSync(path.join(__dirname, "public", "rmm-device-ui.js"), "utf8");
  const checksUi = fs.readFileSync(path.join(__dirname, "public", "rmm-checks-ui.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
  assert.match(html, /<script src="\/rmm-snmp-profiles-ui\.js\?v=__BUILD__"><\/script>/);
  assert.match(checksUi, /mountSnmpProfiles\(/);
  assert.match(ui, /\/api\/rmm\/snmp-profiles/);
  assert.match(ui, /Mitgeliefert/);
  assert.match(dev, /snmp-oid-profile/);
  assert.match(dev, /oidStateBadge/);
  assert.ok(!/alert\(|confirm\(|prompt\(/.test(ui.replace(/stackDialog\.(confirm|prompt)\(/g, "")), "nur stackDialog");
});
