"use strict";
// Inventar-Tiefe auf der Geräteseite (public/hardware-ui.js, Agent 2.9): reiner Teil ohne DOM — Zustände mit
// Zeichen UND Wort, „nicht gemeldet (ab Agent 2.9)“ für ältere Agenten, Gründe für fehlende Teile, kein style=,
// alles maskiert.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const U = require("./public/hardware-ui.js");

const hw = (over = {}) => ({
  cpu: { name: "Intel(R) Core(TM) i5-1345U", cores: 10, logicalProcessors: 12, maxClockMHz: 1600, sockets: 1 },
  memory: { totalGb: 16, slotsTotal: 2, slots: [{ bankLabel: "DIMM 1", capacityGb: 8, speedMHz: 4800, manufacturer: "Samsung", partNumber: "M425R1GB4BB0-CQK" },
    { bankLabel: "DIMM 2", capacityGb: 8, speedMHz: 4800, manufacturer: "Samsung", partNumber: "M425R1GB4BB0-CQK" }] },
  disks: [{ model: "KIOXIA KXG80ZNV512G", serial: "DEMO-NVME1", sizeGb: 477, mediaType: "NVMe", busType: "NVMe", firmware: "AEGA0102" }],
  nics: [{ name: "WLAN", description: "Intel(R) Wi-Fi 6E AX211", mac: "02:AA:BB:CC:DD:EE", ipv4: ["10.20.1.44"], ipv6: [], dhcp: true, speedMbps: 1201, up: true, driverVersion: "23.60.0.10" },
    { name: "Ethernet", description: "I219-V", mac: "02:AA:BB:CC:DD:EF", ipv4: [], ipv6: [], dhcp: true, speedMbps: null, up: false, driverVersion: "12.19.2.45" }],
  bios: { vendor: "LENOVO", version: "1.12.0", releaseDate: "2024-03-01", smbiosVersion: "3.4", firmwareType: "UEFI" },
  tpm: { present: true, version: "2.0", ready: true, manufacturer: "INTC" },
  secureBoot: true,
  battery: { present: true, designCapacity: 57000, fullChargeCapacity: 30200, cycleCount: 612, healthPercent: 53 },
  monitors: [{ manufacturer: "Dell", model: "DELL P2723DE", serial: "DEMO-MON1", yearOfManufacture: 2023, sizeInches: 27 }],
  usb: [{ name: "Jabra Evolve2 65", vendorId: "0B0E", productId: "24DC", class: "audio" }],
  entra: { joined: "azureAd", tenantId: "11111111-2222-3333-4444-555555555555", tenantName: "Musterbau GmbH", deviceId: null },
  os: { edition: "Professional", displayVersion: "24H2", build: "26100.6584", installDate: "2024-01-10T09:00:00Z", lastBootTime: "2026-10-03T07:00:00Z",
    locale: "de-DE", timeZone: "W. Europe Standard Time", netVersions: ["Framework 4.8.1"], powershellVersion: "5.1.26100.6584", powershellCoreVersion: "7.5.3",
    officeVersion: "16.0.19127.20264", officeProduct: "O365BusinessRetail", browsers: [{ name: "Google Chrome", version: "141.0.7390.66" }],
    javaVersions: [], windowsFeatures: ["MediaPlayback"], storeApps: [{ name: "Microsoft.CompanyPortal", version: "11.2.1495.0", publisher: "Microsoft Corporation" }] },
  lastLogon: { user: "MUSTERBAU\\schmitt", at: "2026-10-05T06:00:00Z" },
  notes: {},
  ...over,
});
const resp = (over = {}, extra = {}) => ({ agentId: 7, agentVersion: "2.9.0", minAgent: "2.9.0", reported: true, notReported: "", collectedAt: "2026-10-05T05:00:00Z", age: null, hardware: hw(over), ...extra });

test("Zustände mit Zeichen und Wort", () => {
  assert.deepEqual(U.tpmView(hw()), { kind: "ok", word: "TPM 2.0 bereit" });
  // Hinweis b (Nachzug rp): kein TPM / Secure Boot aus sind Hinweise („!“) wie im Compliance-Bericht, keine Störung („✕“).
  assert.deepEqual(U.tpmView(hw({ tpm: { present: false } })), { kind: "warn", word: "kein TPM" });
  assert.equal(U.tpmView(hw({ tpm: { present: true, version: "2.0", ready: null }, notes: { tpm: "Bereitschaft: kein Zugriff" } })).word, "TPM 2.0 vorhanden, Bereitschaft nicht lesbar (Bereitschaft: kein Zugriff)");
  assert.deepEqual(U.secureBootView(hw({ secureBoot: false })), { kind: "warn", word: "aus" });
  assert.equal(U.secureBootView(hw({ secureBoot: null, bios: { firmwareType: "BIOS" } })).word, "nicht möglich (BIOS-Start)");
  assert.equal(U.entraView(hw()).word, "Entra ID (Cloud)");
  assert.equal(U.entraView(hw({ entra: { joined: "none" } })).kind, "unknown");
  assert.deepEqual(U.batteryView(hw()), { kind: "warn", word: "53 % — schwach" });
  assert.deepEqual(U.batteryView(hw({ battery: { present: true, healthPercent: 41 } })), { kind: "fail", word: "41 % — verbraucht" });
  assert.equal(U.batteryView(hw({ battery: { present: true, healthPercent: 87 } })).kind, "ok");
  assert.equal(U.batteryView(hw({ battery: { present: false } })).word, "kein Akku");
  assert.match(U.stateHtml("ok", "an"), /^<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓<\/span> an<\/span>$/);
  assert.match(U.stateHtml("quatsch", "x"), /st-none/);
});

test("Agent vor 2.9: überall „nicht gemeldet (ab Agent 2.9)“ mit der Version dieses Agenten, nie eine leere Karte", () => {
  const old = { agentId: 7, agentVersion: "2.8.0", minAgent: "2.9.0", reported: false, notReported: "nicht gemeldet (ab Agent 2.9)", hardware: null };
  for (const fn of [U.hardwareHtml, U.disksHtml, U.nicsHtml, U.systemHtml]) {
    const html = fn(old);
    assert.match(html, /nicht gemeldet \(ab Agent 2\.9\)/);
    assert.match(html, /Dieser Agent: 2\.8\.0/);
    assert.match(html, /<section class="card">/);
  }
});

test("Hardware und BIOS: Prozessor, Riegel, Firmware/TPM/Secure Boot/Entra, Akku, Monitore, USB", () => {
  const html = U.hardwareHtml(resp());
  for (const s of ["Prozessor", "Arbeitsspeicher", "Firmware und Sicherheit", "Akku", "Monitore", "USB-Geräte", "2 von 2 Steckplätzen belegt", "M425R1GB4BB0-CQK",
    "TPM 2.0 bereit", "Entra ID (Cloud)", "Musterbau GmbH", "53 % — schwach", "DELL P2723DE", "Jabra Evolve2 65", "Audio", "0B0E:24DC", "1,6 GHz"]) {
    assert.ok(html.includes(s), s);
  }
  assert.match(html, /data-label="Steckplatz"/);
  assert.doesNotMatch(html, /style=/);
  const noBattery = U.hardwareHtml(resp({ battery: { present: false } }));
  assert.ok(!noBattery.includes(">Akku<"), "Desktop ohne Akku: keine Akku-Karte");
  const aged = U.hardwareHtml(resp({}, { age: { years: 2.6, source: "bios", date: "2024-03-01", text: "mindestens 2,6 Jahre (geschätzt aus dem BIOS-Datum)" } }));
  assert.match(aged, /mindestens 2,6 Jahre \(geschätzt aus dem BIOS-Datum\)/);
  assert.match(aged, /Geschätzt, weil am Gerät kein Anschaffungsdatum gepflegt ist/);
});

test("fehlende Teile nennen den Grund statt leer zu bleiben", () => {
  const html = U.hardwareHtml(resp({ cpu: null, monitors: null, usb: [], notes: { cpu: "Zeitgrenze erreicht", monitors: "auf diesem System nicht verfügbar" } }));
  assert.match(html, /Nicht lesbar: Zeitgrenze erreicht\./);
  assert.match(html, /Nicht lesbar: auf diesem System nicht verfügbar\./);
  assert.match(html, /Keine USB-Geräte angeschlossen\./);
  const sys = U.systemHtml(resp({ lastLogon: null, notes: { lastLogon: "kein Zugriff (Administratorrechte nötig)", storeApps: "nur Apps des aufrufenden Kontos" } }));
  assert.match(sys, /nicht lesbar \(kein Zugriff \(Administratorrechte nötig\)\)/);
  assert.match(sys, /nur Apps des aufrufenden Kontos/);
});

test("Laufwerke und Adapter: Typ, Anschluss, Firmware; verbunden/getrennt mit Wort", () => {
  const d = U.disksHtml(resp());
  for (const s of ["KIOXIA KXG80ZNV512G", "NVMe", "AEGA0102", "DEMO-NVME1", "477 GB"]) assert.ok(d.includes(s), s);
  const n = U.nicsHtml(resp());
  assert.match(n, /<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓<\/span> verbunden, 1,2 Gbit\/s<\/span>/);
  assert.match(n, /<span class="st-text st-none"><span aria-hidden="true">–<\/span> getrennt<\/span>/);
  assert.match(n, /02:AA:BB:CC:DD:EE/);
  assert.match(n, /23\.60\.0\.10/);
});

test("Betriebssystem und Software: Edition, letzte Anmeldung, Office, Browser, Laufzeiten, Funktionen, Store-Apps", () => {
  const html = U.systemHtml(resp());
  for (const s of ["Professional 24H2", "26100.6584", "MUSTERBAU\\schmitt", "16.0.19127.20264 · O365BusinessRetail", "Google Chrome 141.0.7390.66",
    "Framework 4.8.1", "keines installiert", "Windows PowerShell 5.1.26100.6584, PowerShell 7.5.3", "1 eingeschaltete Funktion", "Microsoft.CompanyPortal"]) {
    assert.ok(html.includes(s), s);
  }
  assert.doesNotMatch(html, /style=/);
});

test("alles maskiert — auch Werte, die vom Gerät kommen", () => {
  const html = U.hardwareHtml(resp({ cpu: { name: "<img src=x onerror=alert(1)>", cores: 1, logicalProcessors: 1 }, usb: [{ name: "\"><script>", vendorId: "0001", productId: "0002", class: "other" }] }));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes("<script>"));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// Hinweis b (Nachzug rp): Geräteseite und Compliance-Bericht zeigen für TPM und Secure Boot dasselbe Zeichen je Zustand —
// der Bericht stuft „kein TPM“/„aus“ als „warn“ (prüfen, nie Verstoß), die Seite jetzt ebenso („!“).
test("TPM und Secure Boot: dieselbe Stufe auf der Geräteseite wie im Compliance-Bericht", () => {
  const report = require("./rmm/rmm-report");
  const base = { last_contact: new Date().toISOString(), hw_at: "2026-10-05T05:00:00Z", hw_firmware: "UEFI" };
  const cases = [
    [{ present: false }, false],
    [{ present: true, version: "2.0", ready: false }, true],
    [{ present: true, version: "2.0", ready: true }, true],
  ];
  for (const [tpm, sb] of cases) {
    const r = report.assess({ ...base, hw_tpm: tpm, hw_secure_boot: sb }, { now: Date.now() }).checks;
    assert.equal(U.tpmView(hw({ tpm })).kind, r.tpm[0], `TPM ${JSON.stringify(tpm)}`);
    assert.equal(U.secureBootView(hw({ secureBoot: sb })).kind, r.secureBoot[0], `Secure Boot ${sb}`);
  }
  assert.match(U.stateHtml(U.tpmView(hw({ tpm: { present: false } })).kind, "kein TPM"), /<span aria-hidden="true">!<\/span> kein TPM/);
});
