// Tests für device-groups.js — Regeln aus Kap. 64 gegen einen Geräteschnappschuss.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { matchesGroup, validateRules } = require("./rmm/device-groups");

const now = new Date("2026-09-16T12:00:00Z").getTime();
const dev = {
  name: "SRV-01", os: "Windows Server 2019", geraetetyp: "Server", ip_adresse: "10.0.0.5",
  metrics: { pending_reboot: true, defender_ok: false, cpu_percent: 12, disks: [{ drive: "C:", freeGb: 12, totalGb: 100 }] },
  agent: { agent_version: "1.3.0", status: "active", last_heartbeat_at: "2026-09-16T10:00:00Z", service_mode: true },
};

test("all-Regeln sind UND", () => {
  assert.equal(matchesGroup({ all: [{ field: "os", operator: "contains", value: "server 2019" }, { field: "metrics.pending_reboot", operator: "equals", value: true }] }, dev, now), true);
  assert.equal(matchesGroup({ all: [{ field: "os", operator: "contains", value: "Windows 10" }] }, dev, now), false);
});

test("any-Regeln sind ODER, kombinierbar mit all", () => {
  assert.equal(matchesGroup({ any: [{ field: "os", operator: "contains", value: "Windows 10" }, { field: "geraetetyp", operator: "equals", value: "server" }] }, dev, now), true);
  assert.equal(matchesGroup({ all: [{ field: "geraetetyp", operator: "equals", value: "Server" }], any: [{ field: "os", operator: "contains", value: "2012" }] }, dev, now), false);
});

test("leere Regeln matchen nie — keine versehentliche Alle-Geräte-Gruppe", () => {
  assert.equal(matchesGroup({ all: [] }, dev, now), false);
  assert.equal(matchesGroup({}, dev, now), false);
});

test("unbekanntes Feld oder Operator matcht nie (Whitelist)", () => {
  assert.equal(matchesGroup({ all: [{ field: "passwort", operator: "is_empty" }] }, dev, now), false);
  assert.equal(matchesGroup({ all: [{ field: "name", operator: "regex", value: ".*" }] }, dev, now), false);
});

test("abgeleitete und typisierte Felder", () => {
  assert.equal(matchesGroup({ all: [{ field: "disk.c.free_percent", operator: "less_than", value: 15 }] }, dev, now), true);
  assert.equal(matchesGroup({ all: [{ field: "metrics.defender_ok", operator: "equals", value: false }] }, dev, now), true);
  assert.equal(matchesGroup({ all: [{ field: "agent.agent_version", operator: "less_than", value: "1.10.0" }] }, dev, now), true);
  assert.equal(matchesGroup({ all: [{ field: "agent.last_heartbeat_at", operator: "older_than_minutes", value: 60 }] }, dev, now), true);
  assert.equal(matchesGroup({ all: [{ field: "agent.last_heartbeat_at", operator: "older_than_minutes", value: 180 }] }, dev, now), false);
});

test("Gerät ohne Agent oder Messwerte stürzt nicht ab", () => {
  const bare = { name: "PC", os: "", metrics: null, agent: null };
  assert.equal(matchesGroup({ all: [{ field: "agent.agent_version", operator: "less_than", value: "2.0.0" }] }, bare, now), false);
  assert.equal(matchesGroup({ all: [{ field: "os", operator: "is_empty" }] }, bare, now), true);
});

test("validateRules", () => {
  assert.equal(validateRules({ all: [{ field: "os", operator: "contains", value: "Server" }] }), null);
  assert.match(validateRules({ all: [] }), /Mindestens/);
  assert.match(validateRules({ all: [{ field: "passwort", operator: "is_empty" }] }), /Unbekanntes Feld/);
  assert.match(validateRules({ all: [{ field: "os", operator: "matches", value: "x" }] }), /Operator/);
  assert.match(validateRules("os = server"), /Regeln müssen/);
});

test("Inventar-Tiefe (Agent 2.9): hw.* und sw.* aus dem Schnappschuss; ohne Block leer", () => {
  const d = { ...dev, hw: { tpm: "fehlt", secureBoot: false, entra: "hybrid", batteryHealth: 54, cpuName: "Intel(R) Core(TM) i5-6500" }, sw: { officeVersion: "16.0.19127.20264" } };
  assert.equal(matchesGroup({ all: [{ field: "hw.tpm", operator: "equals", value: "fehlt" }] }, d, now), true);
  assert.equal(matchesGroup({ all: [{ field: "hw.secureBoot", operator: "equals", value: false }] }, d, now), true);
  assert.equal(matchesGroup({ all: [{ field: "hw.entra", operator: "equals", value: "Hybrid" }] }, d, now), true);
  assert.equal(matchesGroup({ all: [{ field: "hw.batteryHealth", operator: "less_than", value: 60 }] }, d, now), true);
  assert.equal(matchesGroup({ all: [{ field: "hw.cpuName", operator: "contains", value: "i5-6" }] }, d, now), true);
  assert.equal(matchesGroup({ all: [{ field: "sw.officeVersion", operator: "less_than", value: "16.0.19200" }] }, d, now), true);
  const old = { ...dev, hw: {}, sw: {} };
  assert.equal(matchesGroup({ all: [{ field: "hw.secureBoot", operator: "equals", value: false }] }, old, now), false, "nicht gemeldet ist nicht „aus“");
  assert.equal(matchesGroup({ all: [{ field: "hw.tpm", operator: "is_empty" }] }, old, now), true);
  assert.equal(matchesGroup({ all: [{ field: "hw.batteryHealth", operator: "less_than", value: 60 }] }, dev, now), false);
  assert.equal(validateRules({ all: [{ field: "hw.tpm", operator: "equals", value: "fehlt" }, { field: "sw.officeVersion", operator: "is_empty" }] }), null);
});

// Nachzug rp, Befund F2: „Secure Boot an ist gleich ja“ fand die Geräte mit Secure Boot AUS — jedes Wort außer „true“
// galt still als falsch. Jetzt ja/nein/an/aus/true/false/1/0 (auch echte Wahrheitswerte und Zahlen), Unbekanntes trifft
// nie und wird beim Speichern abgelehnt; Ja/Nein-Felder nur mit „ist gleich“, „ist nicht“, „ist leer“.
const { parseBool, BOOLEAN_OPERATORS } = require("./rmm/device-groups");

test("parseBool: ja/nein, an/aus, true/false, 1/0 — sonst null", () => {
  for (const v of [true, "true", "TRUE", " ja ", "Ja", "an", "AN", "1", 1]) assert.equal(parseBool(v), true, String(v));
  for (const v of [false, "false", "nein", "Nein", "aus", "0", 0]) assert.equal(parseBool(v), false, String(v));
  for (const v of ["", "yes", "vielleicht", "2", 2, -1, null, undefined, {}, [], "ja!"]) assert.equal(parseBool(v), null, String(v));
});

test("Ja/Nein-Regel: „ja“ und „an“ wie true, „nein“ und „aus“ wie false; Unbekanntes trifft weder bei „ist gleich“ noch bei „ist nicht“", () => {
  const on = { ...dev, hw: { secureBoot: true } };
  const off = { ...dev, hw: { secureBoot: false } };
  const none = { ...dev, hw: {} };
  const rule = (operator, value) => ({ all: [{ field: "hw.secureBoot", operator, value }] });
  for (const v of [true, "true", "ja", "an", "1", 1]) {
    assert.equal(matchesGroup(rule("equals", v), on, now), true, `an = ${v}`);
    assert.equal(matchesGroup(rule("equals", v), off, now), false, `aus ≠ ${v}`);
    assert.equal(matchesGroup(rule("not_equals", v), off, now), true, `aus ist nicht ${v}`);
  }
  for (const v of [false, "false", "nein", "aus", "0", 0]) {
    assert.equal(matchesGroup(rule("equals", v), off, now), true, `aus = ${v}`);
    assert.equal(matchesGroup(rule("equals", v), on, now), false, `an ≠ ${v}`);
  }
  for (const v of ["vielleicht", "yes", ""]) {
    for (const d of [on, off, none]) {
      assert.equal(matchesGroup(rule("equals", v), d, now), false, `unbekannt ${v} (gleich)`);
      assert.equal(matchesGroup(rule("not_equals", v), d, now), false, `unbekannt ${v} (nicht)`);
    }
  }
  // Nicht gemeldet ist weder an noch aus: „ist nicht ja“ trifft es (wie bisher), „ist gleich nein“ nicht.
  assert.equal(matchesGroup(rule("equals", "nein"), none, now), false);
  assert.equal(matchesGroup(rule("not_equals", "ja"), none, now), true);
  assert.equal(matchesGroup(rule("is_empty"), none, now), true);
  // Unpassender Vergleich an einem Ja/Nein-Feld trifft nie (gespeicherte Altregel).
  assert.equal(matchesGroup(rule("contains", "true"), on, now), false);
  // Die Demo-Gruppe „Neustart ausstehend“ (Wert "true" als Text) trifft weiter.
  assert.equal(matchesGroup({ all: [{ field: "metrics.pending_reboot", operator: "equals", value: "true" }] }, dev, now), true);
});

test("validateRules: Ja/Nein-Felder lehnen unbekannte Werte und unpassende Vergleiche mit Grund ab", () => {
  assert.deepEqual(BOOLEAN_OPERATORS, ["equals", "not_equals", "is_empty"]);
  for (const value of [true, false, "ja", "nein", "an", "aus", "true", "false", 1, 0, "1", "0"]) {
    assert.equal(validateRules({ all: [{ field: "hw.secureBoot", operator: "equals", value }] }), null, String(value));
  }
  assert.match(validateRules({ all: [{ field: "hw.secureBoot", operator: "equals", value: "vielleicht" }] }), /„Secure Boot an“: Wert „vielleicht“ ist weder ja noch nein/);
  assert.match(validateRules({ all: [{ field: "hw.secureBoot", operator: "not_equals", value: "" }] }), /weder ja noch nein/);
  assert.match(validateRules({ all: [{ field: "metrics.defender_ok", operator: "contains", value: "ja" }] }), /Ja\/Nein-Feld: nur „ist gleich“, „ist nicht“ oder „ist leer“/);
  assert.match(validateRules({ all: [{ field: "agent.service_mode", operator: "greater_than", value: 0 }] }), /Ja\/Nein-Feld/);
  assert.equal(validateRules({ all: [{ field: "hw.secureBoot", operator: "is_empty" }] }), null);
  // Andere Arten unverändert: Freitext bleibt Freitext.
  assert.equal(validateRules({ all: [{ field: "hw.tpm", operator: "equals", value: "ja" }] }), null);
});
