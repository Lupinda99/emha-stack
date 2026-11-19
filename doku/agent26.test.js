// Tests für Agent 2.6 auf dem Server: Proben-Checks, SNMP-Checks, Softwarebestand/CVE-Zuordnung,
// Update-Freigaben für Treiber und Funktionsupdates, Eingangstür der Messwerte.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const checks = require("./rmm/checks");
const patches = require("./rmm/patches");
const inventory = require("./rmm/software-inventory");
const extras = require("./rmm/agent-extras");
const reboot = require("./rmm/reboot-requests");

test("Probe-Schlüssel: gleiche Frage = gleicher Schlüssel, Schwellen zählen nicht", () => {
  const a = checks.probeKey({ type: "cert_expiry", params: { host: "mail.firma.de", days: 21 } });
  const b = checks.probeKey({ type: "cert_expiry", params: { host: "mail.firma.de", port: 443, days: 7 } });
  const c = checks.probeKey({ type: "cert_expiry", params: { host: "www.firma.de", days: 21 } });
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(a, b, "Port 443 ist Standard, die Tage sind Schwelle");
  assert.notEqual(a, c);
});

test("Proben auswerten: Ereignisse, Ping, Port, HTTP, Zertifikat", () => {
  const ev = { type: "eventlog_match", params: { log: "System", minCount: 2, minutes: 15 } };
  const k = checks.probeKey(ev);
  const metrics = (r) => ({ watch: { probes: { [k]: r } } });
  assert.equal(checks.evaluateCheck(ev, { metrics: metrics({ n: 1 }) }).failed, false);
  assert.equal(checks.evaluateCheck(ev, { metrics: metrics({ n: 3, last: "Kernel-Power 41" }) }).failed, true);
  assert.equal(checks.evaluateCheck(ev, { metrics: {} }).failed, false, "ohne Messung kein Fehlschlag");

  const ping = { type: "ping_host", params: { host: "1.1.1.1", maxMs: 50 } };
  const pk = checks.probeKey(ping);
  assert.equal(checks.evaluateCheck(ping, { metrics: { watch: { probes: { [pk]: { ok: true, ms: 20 } } } } }).failed, false);
  assert.equal(checks.evaluateCheck(ping, { metrics: { watch: { probes: { [pk]: { ok: true, ms: 90 } } } } }).failed, true);
  assert.equal(checks.evaluateCheck(ping, { metrics: { watch: { probes: { [pk]: { ok: false } } } } }).failed, true);

  const http = { type: "http_check", params: { url: "https://x.de/", contains: "OK" } };
  const hk = checks.probeKey(http);
  assert.equal(checks.evaluateCheck(http, { metrics: { watch: { probes: { [hk]: { status: 200, ok: true, ms: 10 } } } } }).failed, false);
  assert.equal(checks.evaluateCheck(http, { metrics: { watch: { probes: { [hk]: { status: 200, ok: false, ms: 10 } } } } }).value, "HTTP 200, Text fehlt");
  assert.equal(checks.evaluateCheck(http, { metrics: { watch: { probes: { [hk]: { status: 503 } } } } }).failed, true);

  const cert = { type: "cert_expiry", params: { host: "x.de", days: 14 } };
  const ck = checks.probeKey(cert);
  assert.equal(checks.evaluateCheck(cert, { metrics: { watch: { probes: { [ck]: { daysLeft: 30.2, ok: true } } } } }).failed, false);
  assert.equal(checks.evaluateCheck(cert, { metrics: { watch: { probes: { [ck]: { daysLeft: 3.5, ok: true } } } } }).failed, true);
});

test("Festplatten und Hyper-V aus den Messwerten", () => {
  const disk = { type: "disk_health", params: {} };
  assert.equal(checks.evaluateCheck(disk, { metrics: { disk_health: [{ name: "SSD", health: "Healthy" }] } }).failed, false);
  assert.match(checks.evaluateCheck(disk, { metrics: { disk_health: [{ name: "HDD", health: "Warning", operational: "Predictive Failure" }] } }).value, /HDD: Warning/);
  const vms = [{ name: "DC01", state: "Running", autoStart: true }, { name: "Test", state: "Off", autoStart: false }, { name: "SQL", state: "Off", autoStart: true }];
  assert.equal(checks.evaluateCheck({ type: "hyperv_vm", params: { vm: "*" } }, { metrics: { vms } }).value, "SQL: Off");
  assert.equal(checks.evaluateCheck({ type: "hyperv_vm", params: { vm: "test" } }, { metrics: { vms } }).failed, true);
  assert.equal(checks.evaluateCheck({ type: "hyperv_vm", params: { vm: "gibtsnicht" } }, { metrics: { vms } }).failed, false);
});

test("Check-Prüfung: optionale Parameter und Grenzen", () => {
  const base = { name: "x", severity: "warning", failure_threshold: 1 };
  assert.equal(checks.validateCheck({ ...base, type: "tcp_port", params: { host: "srv01", port: 445 } }), null);
  assert.match(checks.validateCheck({ ...base, type: "tcp_port", params: { host: "srv01; rm", port: 445 } }), /Host/);
  assert.equal(checks.validateCheck({ ...base, type: "eventlog_match", params: { log: "System", minCount: 1, minutes: 15 } }), null);
  assert.match(checks.validateCheck({ ...base, type: "eventlog_match", params: { log: "System", source: "x']", minCount: 1, minutes: 15 } }), /Quelle/);
  assert.match(checks.validateCheck({ ...base, type: "http_check", params: { url: "file:///c:/x" } }), /http/);
  assert.equal(checks.validateCheck({ ...base, type: "disk_health", params: {} }), null);
  assert.match(checks.validateCheck({ ...base, type: "printer_supply_low", params: { lessThan: 0 } }), /Prozent/);
});

test("SNMP-Checks: Erreichbarkeit, Toner, USV, Port", () => {
  const now = new Date("2026-09-24T10:00:00Z");
  const fresh = (data, ok = true) => ({ ok, error: ok ? "" : "Zeitüberschreitung", collected_at: "2026-09-24T09:58:00Z", data });
  assert.equal(checks.evaluateSnmp({ type: "snmp_unreachable" }, fresh({}, false), now).failed, true);
  assert.equal(checks.evaluateSnmp({ type: "snmp_unreachable" }, { ok: true, collected_at: "2026-09-24T09:00:00Z" }, now).failed, true, "veraltet");
  const toner = fresh({ supplies: [{ name: "Black", percent: 5 }, { name: "Cyan", percent: 60 }, { name: "Waste", percent: null }] });
  assert.equal(checks.evaluateSnmp({ type: "printer_supply_low", params: { lessThan: 10 } }, toner, now).value, "Black: 5 %");
  assert.equal(checks.evaluateSnmp({ type: "ups_on_battery" }, fresh({ ups: { onBattery: true, minutesLeft: 12 } }), now).failed, true);
  assert.equal(checks.evaluateSnmp({ type: "ups_charge_low", params: { lessThan: 50 } }, fresh({ ups: { chargePercent: 90 } }), now).failed, false);
  const ports = fresh({ interfaces: [{ name: "Gi1/0/1", adminUp: true, operUp: false }, { name: "Gi1/0/2", adminUp: false, operUp: false }] });
  assert.equal(checks.evaluateSnmp({ type: "snmp_interface_down", params: { interface: "gi1/0/1" } }, ports, now).failed, true);
  assert.equal(checks.evaluateSnmp({ type: "snmp_interface_down", params: { interface: "Gi1/0/2" } }, ports, now).failed, false, "abgeschaltet ist kein Ausfall");
});

test("Softwarebestand: Namen normalisieren, CPE vorsichtig zuordnen", () => {
  assert.equal(inventory.nameKey("Mozilla Firefox (x64 de)"), "mozilla firefox");
  assert.equal(inventory.nameKey("Mozilla Firefox 130.0.1 (x64 en-US)"), "mozilla firefox");
  assert.equal(inventory.cpeVersion("130.0.1"), "130.0.1");
  assert.equal(inventory.cpeVersion("2026-02-16 01:43"), "2026");
  assert.equal(inventory.cpeVersion("v1.2"), "");
  const products = [
    { cpe: { cpeName: "cpe:2.3:a:mozilla:firefox:130.0:*:*:*:*:*:*:*", titles: [{ lang: "en", title: "Mozilla Firefox 130.0" }] } },
    { cpe: { cpeName: "cpe:2.3:a:mozilla:firefox_esr:115.0:*:*:*:*:*:*:*", titles: [{ lang: "en", title: "Mozilla Firefox ESR 115.0" }] } },
  ];
  assert.deepEqual(inventory.pickCpe("mozilla firefox", "Mozilla", products) && { v: inventory.pickCpe("mozilla firefox", "Mozilla", products).vendor, p: inventory.pickCpe("mozilla firefox", "Mozilla", products).product }, { v: "mozilla", p: "firefox" });
  assert.equal(inventory.pickCpe("mozilla firefox", "Irgendwer", [{ cpe: { cpeName: "cpe:2.3:a:evil:firefox_clone:1:*:*:*:*:*:*:*", titles: [{ lang: "en", title: "Firefox Clone" }] } }]), null, "Hersteller passt nicht");
  assert.equal(inventory.pickCpe("7-zip", "Igor Pavlov", [{ cpe: { cpeName: "cpe:2.3:o:x:7-zip:1:*:*:*:*:*:*:*", titles: [] } }]), null, "nur Anwendungen (a)");
});

test("Updates: Funktionsupdates nie automatisch, Treiber nur mit driverUpdates auto", () => {
  const policy = { patchMode: "auto", patchAutoApprove: "all", driverUpdates: "approve" };
  const feature = { title: "Funktionsupdate für Windows 11, Version 25H2", categories: ["Upgrades"], update_type: 1 };
  const driver = { title: "Intel - Display - 31.0", categories: ["Drivers"], update_type: 2 };
  assert.equal(patches.decide(feature, [], policy, 1).decision, "pending");
  assert.equal(patches.decide(driver, [], policy, 1).decision, "pending");
  assert.equal(patches.decide(driver, [], { ...policy, driverUpdates: "auto" }, 1).decision, "approved");
  assert.equal(patches.decide(feature, [{ customer_id: null, decision: "approved", decided_at: "2026-09-01" }], policy, 1).decision, "approved", "ausdrückliche Freigabe geht");
});

test("Messwerte: Proben, Platten, VMs nur in fester Form", () => {
  const p = extras.normalizeProbes({ "0123456789abcdef": { ok: true, ms: 12.7, last: "x\u0000y", extra: "weg" }, bad: { ok: true } });
  assert.deepEqual(p, { "0123456789abcdef": { ok: true, ms: 13, last: "xy" } });
  assert.equal(JSON.parse(extras.normalizeDiskHealth([{ name: "A", health: "Healthy", temperature: 40, junk: 1 }]))[0].temperature, 40);
  assert.equal(extras.normalizeVms("kaputt"), null);
});

test("Neustart-Rückfrage: Text mit Aufschub und Frist", () => {
  const t = reboot.promptText({ reason: "Windows-Updates", defer_minutes: 120, deadline_at: "2026-09-25T18:00:00Z" }, false);
  assert.match(t, /Grund: Windows-Updates/);
  assert.match(t, /in 120 Minuten erneut/);
  assert.match(t, /Spätestens/);
  assert.match(reboot.promptText({ reason: "", defer_minutes: 60 }, true), /Frist für den Neustart ist erreicht/);
});

// Nachzug rp, Befund F3: keine neue Rückfrage an ein stilles Gerät oder neben einer offenen. „Offline“ heißt dasselbe wie
// in der Agentenliste (central-customers.js OFFLINE_WHERE_SQL mit einer Stunde); gegen echte Zeilen prüft rmm-hold-routes-db.
test("Neustart-Rückfrage: offline wie in der Agentenliste, offene Rückfragen in allen noch zustellbaren Zuständen", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const central = fs.readFileSync(path.join(__dirname, "central-customers.js"), "utf8");
  const contact = /function OFFLINE_CONTACT_SQL\(alias\) \{\s+return `([^`]+)`;/.exec(central)[1].replace(/\$\{alias\}/g, "a");
  assert.equal(reboot.OFFLINE_SQL, `(${contact} IS NULL OR ${contact} < now() - interval '1 hour')`);
  assert.match(central, /OFFLINE_WHERE_SQL\("a", "1 hour"\)/);
  assert.deepEqual(reboot.OPEN_PROMPT_STATUSES, ["queued", "delivered", "running", "held", "awaiting_signature"]);
  const src = fs.readFileSync(path.join(__dirname, "rmm", "reboot-requests.js"), "utf8");
  const loop = src.slice(src.indexOf("for (const r of due)"), src.indexOf("commandQueue.enqueue(client"));
  assert.match(loop, /if \(r\.a_offline \|\| r\.open_prompt\) \{/, "die Prüfung steht vor dem Einreihen");
  assert.match(loop, /continue;/);
});
