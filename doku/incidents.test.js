// Vorfall-Modus, reiner Teil (Tiefen-Audit A8, P1-1, Szenario 1 „Ransomware-Verdacht") und die
// Bibliotheksskripte dazu: erlaubte Adressen, Bestätigung, Stand der Isolierung, Zeitleiste.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const incidents = require("./lib/incidents");
const library = require("./script-library");

test("allowHosts: eigener Server und MeshCentral bleiben erreichbar, doppelt nur einmal", () => {
  const r = incidents.allowHosts({ DOMAIN: "emha.example", REMOTE_HOST: "remote.emha.example" });
  assert.deepEqual(r.hosts, ["doku.emha.example", "remote.emha.example"]);
  const p = incidents.allowHosts({ PUBLIC_BASE_URL: "https://rmm.firma.de/", REMOTE_HOST: "rmm.firma.de", INCIDENT_ALLOW_HOSTS: "10.0.0.5, proxy.firma.local" });
  assert.deepEqual(p.hosts, ["rmm.firma.de", "10.0.0.5", "proxy.firma.local"]);
});

test("allowHosts: Zusatzadressen aus dem Dialog werden geprüft, ohne Server kein Isolieren", () => {
  assert.deepEqual(incidents.allowHosts({ DOMAIN: "x.de" }, "proxy.x.de;192.168.1.10").hosts, ["doku.x.de", "proxy.x.de", "192.168.1.10"]);
  assert.match(incidents.allowHosts({ DOMAIN: "x.de" }, "evil host; rm -rf").error, /kein Hostname/);
  assert.match(incidents.allowHosts({}).error, /aussperren/);
  assert.match(incidents.allowHosts({ DOMAIN: "x.de" }, Array.from({ length: 12 }, (_, i) => `h${i}.x.de`).join(",")).error, /Höchstens 10/);
});

test("validateOpen: Gerätename muss eingetippt werden, Vorgaben sind die sichere Wahl", () => {
  assert.match(incidents.validateOpen({ confirmName: "SRV-FS02" }, "SRV-FS01").error, /Gerätenamen/);
  assert.match(incidents.validateOpen({}, "SRV-FS01").error, /Gerätenamen/);
  const v = incidents.validateOpen({ confirmName: " srv-fs01 ", summary: "Dateien .locked" }, "SRV-FS01").value;
  assert.equal(v.kind, "ransomware");
  assert.equal(v.isolate, true);
  assert.equal(v.stopShares, true);
  assert.equal(v.snapshot, true);
  assert.equal(v.ticket, true);
  assert.equal(incidents.validateOpen({ confirmName: "a", kind: "__proto__", isolate: false }, "A").value.kind, "ransomware");
  assert.equal(incidents.validateOpen({ confirmName: "a", isolate: false }, "A").value.isolate, false);
});

test("isolationAfter: Ergebnis des Skripts → Stand der Isolierung", () => {
  assert.equal(incidents.isolationAfter("isolate", "success"), "isolated");
  assert.equal(incidents.isolationAfter("isolate", "failed"), "failed");
  assert.equal(incidents.isolationAfter("isolate", "expired"), "failed");
  assert.equal(incidents.isolationAfter("isolate", "running"), null);
  assert.equal(incidents.isolationAfter("release", "success"), "released");
  assert.equal(incidents.isolationAfter("release", "warning"), "released");
  assert.equal(incidents.isolationAfter("release", "failed"), "isolated");
  assert.equal(incidents.isolationAfter("snapshot", "success"), null);
});

test("Automatik im Vorfall: alles ohne Menschen hält an, Werkzeuge und der Vorfall selbst nicht", () => {
  for (const s of ["job", "onboarding", "check", "automation", "patch", "inventory", "reboot"]) assert.ok(incidents.AUTOMATION_SOURCES.includes(s), s);
  assert.ok(!incidents.AUTOMATION_SOURCES.includes("manual"));
  assert.ok(!incidents.AUTOMATION_SOURCES.includes("incident"));
});

test("buildTimeline: neueste zuerst, Vorfall-Befehle nicht doppelt, Alarm-Ende als eigener Eintrag", () => {
  const t = incidents.buildTimeline({
    events: [{ id: 1, at: "2026-09-26T10:00:00Z", kind: "opened", title: "Vorfall geöffnet" },
             { id: 2, at: "2026-09-26T10:00:05Z", kind: "command", role: "isolate", title: "Gerät isolieren", command_id: "c-1", status: "success", data: true }],
    alerts: [{ id: 7, opened_at: "2026-09-26T09:50:00Z", resolved_at: "2026-09-26T11:00:00Z", title: "Defender: Bedrohung erkannt", severity: "critical", status: "resolved" }],
    commands: [{ id: "c-1", type: "RUN_SCRIPT", status: "success", created_at: "2026-09-26T10:00:05Z" },
               { id: "c-2", type: "PROCESS_KILL", status: "success", created_at: "2026-09-26T10:05:00Z", created_by: "anna", source: "manual" }],
    patches: [{ update_id: "u", kb: "5034441", title: "Kumulatives Update", status: "installed", installed_at: "2026-09-26T08:00:00Z" }],
    incidentCommandIds: new Set(["c-1"]),
  });
  assert.deepEqual(t.map((x) => x.id), ["ar7", "cc-2", "e2", "e1", "a7", "pu"]);
  assert.equal(t.find((x) => x.id === "e2").hasData, true);
  assert.match(t.find((x) => x.id === "pu").title, /KB5034441/);
});

test("Szenario 1: Beweis-Snapshot nutzt vorhandene Werkzeuge des Agenten", () => {
  const types = incidents.EVIDENCE_TOOLS.map((t) => t.type);
  assert.deepEqual([...new Set(types)].sort(), ["EVENTLOG_QUERY", "PROCESS_LIST"]);
  const cs = require("./command-state");
  for (const t of incidents.EVIDENCE_TOOLS) assert.ok(!cs.validateParams(t.type, t.params), t.role);
});

// --- Bibliotheksskripte -------------------------------------------------------------------------

const LIB = path.join(__dirname, "data", "script-library");
const body = (f) => fs.readFileSync(path.join(LIB, f), "utf8");

test("Isolieren: nur mit Apply, erlaubte Server, Vorprüfung ohne Änderung, Selbsttest mit Rücknahme", () => {
  const e = library.get("isolate-device");
  assert.ok(e && e.changesSystem, "isolate-device fehlt oder ist nicht als ändernd markiert");
  assert.deepEqual(e.parameters.map((p) => p.name).sort(), ["AllowHosts", "Apply", "StopShares", "TestPort"]);
  assert.equal(e.parameters.find((p) => p.name === "Apply").default, false);
  const s = body("isolate-device.ps1");
  assert.match(s, /if \(-not \$Apply\)/, "ohne Apply nur prüfen");
  assert.match(s, /AllowLocalFirewallRules/, "GPO-Sperre lokaler Regeln erkennen");
  assert.match(s, /Test-TcpReachable/, "Erreichbarkeit vorher und nachher prüfen");
  assert.match(s, /Undo-Isolation \$state/, "bei gescheitertem Selbsttest zurücknehmen");
  assert.match(s, /-Action Block/, "Sperrregeln (Vorrang vor Freigaberegeln)");
  assert.doesNotMatch(s, /Disable-NetAdapter/, "Netzwerkkarte abschalten sperrt den Agenten aus");
  assert.match(s, /state\.json/, "Vorzustand für die Rücknahme sichern");
  // Die Prüfung steht VOR der ersten Änderung.
  assert.ok(s.indexOf("if ($problems.Count -gt 0)") < s.indexOf("New-NetFirewallRule"), "Vorprüfung vor den Regeln");
  assert.ok(s.indexOf("if (-not $Apply)") < s.indexOf("Set-Content -Path $StateFile"), "ohne Apply wird nichts geschrieben");
});

test("Rücknahme: unisolate-device entfernt genau die Gruppe der Isolierung und stellt den Vorzustand her", () => {
  const e = library.get("unisolate-device");
  assert.ok(e && e.changesSystem);
  const s = body("unisolate-device.ps1");
  const group = (x) => (x.match(/\$GroupName = '([^']+)'/) || [])[1];
  assert.equal(group(s), group(body("isolate-device.ps1")), "beide Skripte meinen dieselbe Regelgruppe");
  assert.match(s, /Remove-NetFirewallRule/);
  assert.match(s, /emha-isolation BEGIN/);
  assert.match(s, /LanmanServer/);
  assert.match(s, /state\.lanman\.startType/);
});

test("Snapshot und Prüfskripte ändern nichts; Deinstallieren nur mit Apply", () => {
  for (const id of ["incident-snapshot", "defender-status-check", "bitlocker-check", "local-admins-check", "backup-status-check"]) {
    const e = library.get(id);
    assert.ok(e, `${id} fehlt in der Bibliothek`);
    assert.equal(e.changesSystem, false, id);
    assert.doesNotMatch(body(e.file), /Remove-|Stop-Service|Set-NetFirewall|New-NetFirewallRule/, `${id} darf nichts ändern`);
  }
  const u = library.get("uninstall-kb");
  assert.ok(u.changesSystem);
  assert.match(body("uninstall-kb.ps1"), /wusa\.exe/);
  assert.match(body("uninstall-kb.ps1"), /\/norestart/);
});

test("Prüfskripte der Vorlagen folgen der Check-Konvention: Fehler = Exit 2, nicht prüfbar = Warnung", () => {
  assert.match(body("bitlocker-check.ps1"), /if \(\$sysBad\) \{ 2 \}/);
  assert.match(body("defender-status-check.ps1"), /if \(\$errors\.Count\) \{ 2 \}/);
  assert.match(body("backup-status-check.ps1"), /kein Sicherungsprodukt erkannt/);
  assert.match(body("local-admins-check.ps1"), /S-1-5-32-544/, "sprachunabhängig über die SID");
});

test("Notaus: Vorfall-Befehle sind die Ausnahme (wie PROCESS_KILL), Automatik-Liste ist gemeinsam", () => {
  const g = require("./lib/command-guard");
  assert.equal(incidents.AUTOMATION_SOURCES, g.AUTOMATION_SOURCES, "eine Liste für Notaus und Vorfall");
  for (const state of [{ all: true, scripts: false }, { all: false, scripts: true }, { all: true, scripts: true }]) {
    assert.equal(g.isDeliverable({ type: "RUN_SCRIPT", source: "incident" }, state), true);
    assert.equal(g.isDeliverable({ type: "RUN_SCRIPT", source: "manual" }, state), false);
  }
  assert.match(g.deliverableSql({ all: true, scripts: true }, 3).sql, /source = 'incident'/);
});

test("Isolieren prüft nach dem Setzen, ob die Sperre wirkt, und nimmt sonst zurück", () => {
  const s = body("isolate-device.ps1");
  assert.match(s, /-PolicyStore ActiveStore \| Where-Object \{ \[string\]\$_\.Enabled -ne 'True' \}/);
  assert.match(s, /'1\.1\.1\.1', '8\.8\.8\.8'/);
  assert.match(s, /NICHT isoliert/);
  assert.ok(s.indexOf("$notIsolated") < s.indexOf("# --- 5. Freigaben stoppen"), "Prüfung vor dem Stoppen der Freigaben");
  assert.match(s, /DependentServices/);
  assert.match(body("unisolate-device.ps1"), /state\.lanman\.dependents/);
  assert.match(body("uninstall-kb.ps1"), /\(\^\|\[\^0-9a-z\]\)KB\$KbNumber\(\[\^0-9\]\|\$\)/);
});
