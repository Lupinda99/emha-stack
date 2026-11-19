// Laufwerke und Grundschutz (Tiefen-Audit A8, P1-6, Szenario 3 „Platte voll auf dem Server") und
// die Vorlagen Sicherheit/Backup (P1-1/P1-6).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const checks = require("./rmm/checks");
const library = require("./rmm/script-library");

const server = {
  disks: [
    { drive: "C:", freeGb: 40, totalGb: 120 },      // 33 %
    { drive: "D:", freeGb: 9, totalGb: 500 },       // 2 % — der Datenträger mit SQL
    { drive: "E:", freeGb: 400, totalGb: 8000 },    // 5 %, aber 400 GB
  ],
};
const disk = (params) => checks.evaluateCheck({ type: "disk_free_percent", params }, { metrics: server });

test("Szenario 3: \"*\" prüft alle Laufwerke, das knappste zählt und steht im Wert", () => {
  const r = disk({ drive: "*", lessThan: 10 });
  assert.equal(r.failed, true);
  assert.equal(r.value, "D: 2 %; E: 5 %");
  assert.equal(disk({ drive: "*", lessThan: 1 }).failed, false);
  assert.match(disk({ drive: "*", lessThan: 1 }).value, /3 Laufwerke, knappstes D: 2 %/);
});

test("Grenze in GB: große Datenlaufwerke alarmieren erst, wenn auch die GB-Grenze fällt", () => {
  // 10 % UND 50 GB: E: (5 %, 400 GB) ist kein Notfall, D: (2 %, 9 GB) schon.
  const r = disk({ drive: "*", lessThan: 10, lessThanGb: 50 });
  assert.equal(r.failed, true);
  assert.equal(r.value, "D: 2 % (9 GB frei)");
  // Nur GB
  assert.equal(disk({ drive: "C:", lessThanGb: 50 }).failed, true);
  assert.equal(disk({ drive: "C:", lessThanGb: 10 }).failed, false);
  assert.equal(disk({ drive: "C:", lessThanGb: 50 }).value, "33 % (40 GB frei)");
});

test("Einzelnes Laufwerk wie bisher; unbekanntes Laufwerk oder keine Messung ist kein Fehlschlag", () => {
  assert.deepEqual(disk({ drive: "C:", lessThan: 10 }), { failed: false, value: "33 %" });
  assert.equal(disk({ drive: "d:", lessThan: 10 }).failed, true, "Groß-/Kleinschreibung egal");
  assert.deepEqual(disk({ drive: "Z:", lessThan: 10 }), { failed: false, value: "" });
  assert.deepEqual(checks.evaluateCheck({ type: "disk_free_percent", params: { drive: "*", lessThan: 10 } }, { metrics: {} }), { failed: false, value: "" });
});

test("Validierung: Laufwerk als Buchstabe oder *, mindestens eine Grenze", () => {
  const v = (params) => checks.validateCheck({ name: "x", type: "disk_free_percent", severity: "error", failure_threshold: 1, params: checks.normalizeParams("disk_free_percent", params) });
  assert.equal(v({ drive: "*", lessThan: 10 }), null);
  assert.equal(v({ drive: "D:", lessThanGb: "50" }), null);
  assert.match(v({ drive: "D:" }), /Grenze fehlt/);
  assert.match(v({ drive: "D", lessThan: 10 }), /Laufwerk/);
  assert.match(v({ drive: "*", lessThan: 150 }), /Prozent/);
  assert.match(v({ drive: "*", lessThanGb: -1 }), /GB/);
  assert.equal(checks.normalizeParams("disk_free_percent", { drive: "*", lessThan: "10", lessThanGb: "" }).lessThanGb, undefined);
});

test("Ausnahme je Gerät darf die GB-Grenze setzen, nicht das Laufwerk", () => {
  const ck = { type: "disk_free_percent", severity: "error", failure_threshold: 2, name: "x", params: { drive: "*", lessThan: 10 } };
  assert.deepEqual(checks.validateOverride(ck, { mode: "threshold", params: { lessThanGb: 100 } }).value.params, { lessThanGb: 100 });
  assert.match(checks.validateOverride(ck, { mode: "threshold", params: { drive: "C:" } }).error, /nicht überschreiben/);
});

test("Server-Vorlage prüft alle Laufwerke mit Prozent UND GB", () => {
  const srv = checks.CHECK_TEMPLATES.server.checks.filter((c) => c.type === "disk_free_percent");
  assert.equal(srv.length, 2);
  for (const c of srv) {
    assert.equal(c.params.drive, "*");
    assert.ok(c.params.lessThan && c.params.lessThanGb);
  }
});

test("Vorlagen Sicherheit und Backup: gültig, Prüfskripte stehen in der Bibliothek, Keys eindeutig", () => {
  const keys = new Set();
  for (const [name, tpl] of Object.entries(checks.CHECK_TEMPLATES)) {
    for (const c of tpl.checks) {
      assert.ok(!keys.has(c.key), `doppelter key ${c.key}`);
      keys.add(c.key);
      const params = c.library ? { ...c.params, versionId: 1 } : c.params;
      assert.equal(checks.validateCheck({ ...c, params }), null, `${name}/${c.key}`);
      if (c.library) assert.ok(library.get(c.library), `${c.key}: Bibliothekseintrag ${c.library} fehlt`);
    }
  }
  const sec = checks.CHECK_TEMPLATES.security;
  const threat = sec.checks.find((c) => c.key === "sec-defender-threat");
  assert.equal(threat.params.log, "Microsoft-Windows-Windows Defender/Operational");
  assert.equal(threat.params.eventId, 1116);
  assert.equal(threat.severity, "critical");
  assert.equal(threat.ticket_mode, "always", "Szenario 1: Defender-Bedrohung legt sofort ein Ticket an (unabhängig vom Kundenschalter)");
  assert.deepEqual(sec.checks.filter((c) => c.type === "eventlog_match").map((c) => c.params.eventId).sort((a, b) => a - b), [1015, 1116, 1117, 1118, 5001]);
  assert.deepEqual(checks.templateLibraryIds("security").sort(), ["bitlocker-check", "defender-status-check", "local-admins-check"]);
  const bak = checks.CHECK_TEMPLATES.backup;
  assert.equal(bak.scope_role, "any-server");
  assert.ok(bak.checks.some((c) => c.params.log === "Veeam Backup" && c.params.eventId === 190 && c.params.level === "error"));
  assert.ok(bak.checks.some((c) => c.params.log === "Microsoft-Windows-Backup" && c.params.eventId === 5));
  assert.ok(bak.checks.some((c) => c.params.source === "Microsoft-Windows-Backup" && c.params.eventId === 517));
  assert.deepEqual(checks.templateLibraryIds("backup"), ["backup-status-check"]);
  assert.deepEqual(checks.templateLibraryIds("gibt-es-nicht"), []);
});

// --- Re-Audit R1, N1: Kategorie „immer melden" ----------------------------------------------------
test("immer melden: Vorlagen Sicherheit/Backup und Defender/Firewall der Grundschutz-Vorlagen, sonst nicht", () => {
  for (const t of checks.CHECK_TEMPLATES.security.checks) assert.equal(checks.templateAlwaysReports("security", t), true, t.key);
  for (const t of checks.CHECK_TEMPLATES.backup.checks) assert.equal(checks.templateAlwaysReports("backup", t), true, t.key);
  const ws = new Map(checks.CHECK_TEMPLATES.workstation.checks.map((t) => [t.key, checks.templateAlwaysReports("workstation", t)]));
  assert.deepEqual([ws.get("ws-defender"), ws.get("ws-firewall"), ws.get("ws-disk-10"), ws.get("ws-clock")], [true, true, false, false]);
  const srv = checks.CHECK_TEMPLATES.server.checks.filter((t) => checks.templateAlwaysReports("server", t)).map((t) => t.key);
  assert.deepEqual(srv, ["srv-defender", "srv-firewall"]);
  assert.equal(checks.alwaysReports({ type: "defender_off", ignore_maintenance: false }), false, "das Flag entscheidet, nicht die Art");
  assert.equal(checks.alwaysReports({ type: "cpu_percent", ignore_maintenance: true }), true);
  assert.equal(checks.alwaysReports(null), false);
});
