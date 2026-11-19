// Tests für Runde F: Softwarekatalog (software-routes.js), Netzwerk-Knoten (network-routes.js),
// Compliance-Bericht (rmm-report.js) und die neuen Befehlstypen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const software = require("./rmm/software-routes");
const network = require("./network-routes");
const report = require("./rmm/rmm-report");
const commandState = require("./rmm/command-state");

test("Katalogeintrag: WinGet-ID, Version und Kunde werden geprüft", () => {
  assert.deepEqual(software.cleanEntry({ name: " Firefox ", wingetId: "Mozilla.Firefox" }),
    { name: "Firefox", wingetId: "Mozilla.Firefox", version: "", description: "", customerId: null });
  assert.equal(software.cleanEntry({ name: "x", wingetId: "Notepad++.Notepad++", version: "8.6.9", customerId: "4" }).customerId, 4);
  assert.match(software.cleanEntry({ name: "", wingetId: "A.B" }).error, /Name/);
  assert.match(software.cleanEntry({ name: "x", wingetId: "A.B; rm -rf" }).error, /WinGet-ID/);
  assert.match(software.cleanEntry({ name: "x", wingetId: "--all" }).error, /WinGet-ID/);
  assert.match(software.cleanEntry({ name: "x", wingetId: "A.B", version: "1 && calc" }).error, /Version/);
  assert.match(software.cleanEntry({ name: "x", wingetId: "A.B", customerId: "abc" }).error, /Kunde/);
});

test("Befehlstypen: WinGet-Paket-IDs und Wake-on-LAN-MAC", () => {
  assert.equal(commandState.validateParams("WINGET_UPGRADE", { packageId: "--all" }), null);
  assert.equal(commandState.validateParams("WINGET_UPGRADE", { packageId: "7zip.7zip" }), null);
  assert.ok(commandState.validateParams("WINGET_UNINSTALL", { packageId: "--all" }), "alles entfernen gibt es nicht");
  assert.ok(commandState.validateParams("WINGET_INSTALL", { packageId: "x --source evil" }));
  assert.equal(commandState.validateParams("WAKE_ON_LAN", { mac: "AA:BB:CC:DD:EE:FF" }), null);
  assert.ok(commandState.validateParams("WAKE_ON_LAN", { mac: "AA:BB:CC" }));
  assert.equal(commandState.validateParams("NETWORK_SCAN", {}), null);
  assert.equal(commandState.validateParams("NETWORK_SCAN", { cidr: "192.168.1.0/24" }), null);
  assert.ok(commandState.validateParams("NETWORK_SCAN", { cidr: "10.0.0.0/8" }), "größer als /22 wird abgelehnt");
  assert.ok(commandState.validateParams("NETWORK_SCAN", { community: "public" }), "Community nie in params");
  for (const t of ["SOFTWARE_LIST", "WINGET_INSTALL", "WAKE_ON_LAN", "NETWORK_SCAN"]) {
    assert.equal(commandState.commandDef(t).minAgent, "2.5.0");
  }
  assert.equal(commandState.commandDef("WINGET_INSTALL").capability, "softwareEnabled");
  assert.equal(commandState.commandDef("WINGET_INSTALL").dedicatedRoute, true, "Installieren nur aus dem Katalog");
});

test("Ergebnisdaten: Nullzeichen fallen weg (Postgres nimmt sie in JSONB nicht an)", () => {
  const nul = String.fromCharCode(0);
  const out = commandState.redactData({ software: [{ name: `emha.app Fernsteuerung${nul}`, [`k${nul}`]: 1 }] });
  assert.equal(out.software[0].name, "emha.app Fernsteuerung");
  assert.equal(out.software[0].k, 1);
  assert.ok(!JSON.stringify(out).includes("\\u0000"));
  assert.equal(commandState.redactOutput(`a${nul}b`), "ab");
});

test("Jobschritte: Befehle mit eigener Route nur als Skript oder Katalogpaket", async () => {
  const jobEngine = require("./rmm/job-engine");
  const noVersion = async () => null;
  for (const type of ["FILE_PUSH", "TERMINAL_OPEN", "REMOTE_INSTALL", "WAKE_ON_LAN", "NETWORK_SCAN"]) {
    const r = await jobEngine.prepareSteps([{ type, params: {} }], noVersion, commandState);
    assert.match(r.error || "", /geht nicht als Jobschritt/, type);
  }
  const catalog = { 5: { id: 5, winget_id: "7zip.7zip", version: "", customer_id: 33 } };
  const catalogLookup = async (id) => catalog[id] || null;
  const miss = await jobEngine.prepareSteps([{ type: "WINGET_INSTALL", params: { packageId: "Evil.Tool" } }], noVersion, commandState, { catalogLookup });
  assert.match(miss.error, /nicht im Softwarekatalog/);
  const ok = await jobEngine.prepareSteps([{ type: "WINGET_INSTALL", params: { catalogId: 5, packageId: "Evil.Tool" } }], noVersion, commandState, { catalogLookup });
  assert.deepEqual(ok.steps[0].params, { packageId: "7zip.7zip" }, "Paket-ID kommt aus dem Katalog, nicht aus der Anfrage");
  assert.equal(ok.steps[0].catalogCustomerId, 33);
  const up = await jobEngine.prepareSteps([{ type: "WINGET_UPGRADE", params: { packageId: "--all" } }], noVersion, commandState);
  assert.equal(up.error, undefined);
});

test("Netzwerksuche nur in privaten Netzen; Version ohne führenden Bindestrich", () => {
  for (const c of ["10.1.0.0/22", "172.20.5.0/24", "192.168.178.0/24", "100.64.1.0/24"]) assert.ok(network.isPrivateCidr(c), c);
  for (const c of ["8.8.8.0/24", "172.32.0.0/24", "192.169.0.0/24", "100.128.0.0/24", "x"]) assert.ok(!network.isPrivateCidr(c), c);
  assert.match(software.cleanEntry({ name: "x", wingetId: "A.B", version: "--force" }).error, /Version/);
  assert.ok(commandState.validateParams("WINGET_INSTALL", { packageId: "A.B", version: "-x" }));
});

test("MAC normalisieren und /24 bestimmen", () => {
  assert.equal(network.normMac("aa-bb-cc-dd-ee-ff"), "AA:BB:CC:DD:EE:FF");
  assert.equal(network.normMac("aabbccddeeff"), "AA:BB:CC:DD:EE:FF");
  assert.equal(network.normMac("aa:bb"), "");
  assert.equal(network.subnet24("192.168.10.44"), "192.168.10");
  assert.equal(network.subnet24("192.168.10.44, 10.0.0.2"), "192.168.10");
  assert.equal(network.subnet24("fe80::1"), "");
});

test("Wecken: wer wecken kann und warum nicht", () => {
  const target = { location_id: 3, ip_address: "192.168.1.20" };
  const net = network.subnet24(target.ip_address);
  const ok = { silent_seconds: 40, service_mode: true, agent_version: "2.7.3", eff_location_id: 3, ip_address: "10.0.0.5" };
  assert.equal(network.relayRejection(ok, target, net), "");
  // Heartbeat alle 5 Minuten (Richtlinie) zählt noch als online.
  assert.equal(network.relayRejection({ ...ok, silent_seconds: 300 }, target, net), "");
  assert.match(network.relayRejection({ ...ok, silent_seconds: 900 }, target, net), /offline seit 15 Minuten/);
  assert.equal(network.relayRejection({ ...ok, silent_seconds: null }, target, net), "hat sich noch nie gemeldet");
  assert.equal(network.relayRejection({ ...ok, service_mode: false }, target, net), "läuft nicht als Dienst");
  assert.match(network.relayRejection({ ...ok, agent_version: "2.4.0" }, target, net), /ab 2\.5/);
  assert.equal(network.relayRejection({ ...ok, eff_location_id: 4 }, target, net), "anderer Standort");
  // Ohne Standort: im selben /24 darf er, sonst nicht.
  assert.equal(network.relayRejection({ ...ok, eff_location_id: null, ip_address: "192.168.1.7" }, target, net), "");
  assert.equal(network.relayRejection({ ...ok, eff_location_id: null }, target, net), "Standort unbekannt und anderes Netz");
  // Ziel ohne Standort: jeder Agent des Kunden.
  assert.equal(network.relayRejection({ ...ok, eff_location_id: 9 }, { location_id: null, ip_address: "" }, ""), "");
  assert.match(network.noRelayText([{ hostname: "PC-TAB", why: "anderer Standort" }]), /PC-TAB: anderer Standort/);
  assert.match(network.noRelayText([]), /kein weiterer Agent/);
});

function fakeDb(tables) {
  return {
    async query(sql) {
      if (sql.includes("FROM general_devices")) return { rows: tables.devices };
      if (sql.includes("FROM rmm_agents")) return { rows: tables.agents };
      throw new Error("unerwartete Abfrage");
    },
  };
}

test("Netzwerksuche: Abgleich über MAC, sonst IP; Agenten zählen als bekannt", async () => {
  const db = fakeDb({
    devices: [{ id: 7, name: "Drucker EG", ip_adresse: "192.168.1.50", mac_adresse: "00-11-22-33-44-55" },
              { id: 8, name: "NAS", ip_adresse: "192.168.1.20", mac_adresse: "" }],
    agents: [{ id: 3, hostname: "PC-01", ip_address: "192.168.1.30", mac_address: "66:77:88:99:AA:BB" }],
  });
  const out = await network.matchDevices(db, 1, [
    { ip: "192.168.1.99", mac: "00:11:22:33:44:55" },   // MAC gewinnt, obwohl die IP anders ist
    { ip: "192.168.1.20", mac: "" },                    // nur IP
    { ip: "192.168.1.30", mac: "66-77-88-99-aa-bb" },   // Agent
    { ip: "192.168.1.77", mac: "DE:AD:BE:EF:00:01" },   // unbekannt
  ]);
  assert.deepEqual(out.map((d) => d.known && d.known.kind + ":" + d.known.id), ["device:7", "device:8", "agent:3", null]);
  assert.equal(out[2].mac, "66:77:88:99:AA:BB");
});

test("Compliance: Bewertung je Kriterium", () => {
  const now = Date.parse("2026-09-23T12:00:00Z");
  const good = {
    last_contact: "2026-09-23T11:50:00Z", agent_version: "2.5.0", patches_scanned: true, patches_open: 0,
    defender_ok: true, firewall_ok: true, bitlocker: "Aktiviert", disks: [{ drive: "C:", freeGb: 100, totalGb: 200 }],
    pending_reboot: false, open_alerts: 0,
    // Agent 2.9 (Inventar-Tiefe): TPM und Secure Boot aus rmm_device_hardware
    hw_at: "2026-09-23T06:00:00Z", hw_tpm: { present: true, version: "2.0", ready: true }, hw_secure_boot: true, hw_firmware: "UEFI",
  };
  const a = report.assess(good, { now, recommended: "2.4.0" });
  assert.equal(a.compliant, true);
  assert.ok(Object.values(a.checks).every(([s]) => s === "ok"));

  const bad = report.assess({ ...good, patches_open: 3, patches_critical: 1, disks: [{ drive: "D:", freeGb: 1, totalGb: 100 }] }, { now, recommended: "2.4.0" });
  assert.equal(bad.compliant, false);
  assert.equal(bad.checks.patches[0], "fail");
  assert.equal(bad.checks.disk[0], "fail");
  assert.match(bad.checks.disk[1], /^D: 1 %/);

  const unknown = report.assess({ last_contact: "2026-09-20T12:00:00Z" }, { now });
  assert.equal(unknown.compliant, true, "fehlende Daten sind kein Verstoß");
  assert.equal(unknown.checks.online[0], "warn");
  assert.equal(unknown.checks.patches[0], "unknown");
  assert.equal(unknown.checks.defender[0], "unknown");

  assert.equal(report.assess({ ...good, last_contact: null }, { now }).checks.online[0], "fail");
  assert.equal(report.assess({ ...good, agent_version: "2.3.0" }, { now, recommended: "2.4.0" }).checks.agent[0], "warn");
  assert.equal(report.assess({ ...good, open_alerts: 2, worst_alert: "critical" }, { now }).checks.alerts[0], "fail");
});

test("Compliance: TPM und Secure Boot (Agent 2.9) — nur „prüfen“, nie Verstoß; ältere Agenten „nicht gemeldet“", () => {
  const now = Date.parse("2026-09-23T12:00:00Z");
  const base = { last_contact: "2026-09-23T11:50:00Z", hw_at: "2026-09-23T06:00:00Z", hw_firmware: "UEFI" };
  const tpm = (t) => report.assess({ ...base, hw_tpm: t }, { now }).checks.tpm;
  assert.deepEqual(tpm({ present: true, version: "2.0", ready: true }), ["ok", "2.0 bereit"]);
  assert.deepEqual(tpm({ present: false, version: "", ready: false }), ["warn", "fehlt"]);
  assert.deepEqual(tpm({ present: true, version: "2.0", ready: false }), ["warn", "2.0 nicht bereit"]);
  assert.deepEqual(tpm({ present: true, version: "2.0", ready: null }), ["unknown", "2.0 vorhanden"]);
  assert.deepEqual(tpm(null), ["unknown", "nicht lesbar"]);
  const sb = (v, fw = "UEFI") => report.assess({ ...base, hw_secure_boot: v, hw_firmware: fw }, { now }).checks.secureBoot;
  assert.deepEqual(sb(true), ["ok", "an"]);
  assert.deepEqual(sb(false), ["warn", "aus"]);
  assert.deepEqual(sb(null), ["unknown", "nicht ermittelbar"]);
  assert.deepEqual(sb(null, "BIOS"), ["unknown", "BIOS-Start"]);
  const old = report.assess({ last_contact: base.last_contact }, { now });
  assert.deepEqual(old.checks.tpm, ["unknown", "nicht gemeldet"]);
  assert.deepEqual(old.checks.secureBoot, ["unknown", "nicht gemeldet"]);
  const off = report.assess({ ...base, hw_tpm: { present: false }, hw_secure_boot: false }, { now });
  assert.notEqual(off.checks.tpm[0], "fail");
  assert.notEqual(off.checks.secureBoot[0], "fail");
  assert.ok(report.CRITERIA.some((c) => c.key === "tpm") && report.CRITERIA.some((c) => c.key === "secureBoot"));
});

test("Compliance-CSV: Semikolon, BOM, keine Formeln", () => {
  const csv = report.toCsv({
    criteria: [{ key: "online", label: "Erreichbar" }],
    devices: [{ hostname: "=HYPERLINK(\"x\")", location: "Ulm; Nord", os: "Win 11", compliant: false, checks: { online: ["fail", "nie gemeldet"] } }],
  });
  assert.ok(csv.startsWith("﻿Gerät;Standort;Betriebssystem;Konform;Erreichbar;Entra ID\r\n"));
  assert.match(csv, /"'=HYPERLINK\(""x""\)";"Ulm; Nord";Win 11;nein;nie gemeldet;\r\n/);
});
