"use strict";
// Inventar-Tiefe ab Agent 2.9 (lib/hardware-inventory.js): ablehnende/begrenzende Prüfung des Blocks hardware vor
// dem Speichern, Wörter für Gruppen und Bericht, geschätztes Alter, Fingerabdrücke für die Zeitleiste.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./hardware-inventory");

const NOW = Date.parse("2026-10-05T10:00:00Z");

// Form wie vom echten Rauchtest (Windows 11, Agent 2.9.0) — Kennungen erfunden.
function sample() {
  return {
    cpu: { name: "11th Gen Intel(R) Core(TM) i5-11500 @ 2.70GHz", cores: 6, logicalProcessors: 12, maxClockMHz: 2712, sockets: 1 },
    memory: { totalGb: 32, slotsTotal: 4, slots: [
      { bankLabel: "Controller0-ChannelA-DIMM0 (BANK 0)", capacityGb: 8, speedMHz: 2400, manufacturer: "SK Hynix", partNumber: "HMA81GU6AFR8N-UH" },
      { bankLabel: "Controller0-ChannelA-DIMM1 (BANK 0)", capacityGb: 8, speedMHz: 2400, manufacturer: "Samsung", partNumber: "M391A1G43EB1-CRC" },
    ] },
    disks: [{ model: "TS512GMTE110S", serial: "G1TEST0003", sizeGb: 477, mediaType: "NVMe", busType: "NVMe", firmware: "S0905C3" }],
    nics: [{ name: "Ethernet", description: "Intel(R) Ethernet Connection (14) I219-V", mac: "50:EB:F6:00:00:01", ipv4: ["192.168.178.184"], ipv6: ["2001:db8::5"],
      dhcp: true, speedMbps: 1000, up: true, driverVersion: "12.19.1.37" }],
    bios: { vendor: "American Megatrends Inc.", version: "9022", releaseDate: "2022-04-02", smbiosVersion: "3.3", firmwareType: "UEFI" },
    tpm: { present: true, version: "2.0", ready: true, manufacturer: "INTC" },
    secureBoot: false,
    battery: { present: false, designCapacity: null, fullChargeCapacity: null, cycleCount: null, healthPercent: null },
    monitors: [{ manufacturer: "Iiyama", model: "PLE2483H", serial: "11TEST58", yearOfManufacture: 2013, sizeInches: 24 }],
    usb: [{ name: "USB-Eingabegerät", vendorId: "046A", productId: "B090", class: "hid" }],
    entra: { joined: "none", tenantId: null, tenantName: null, deviceId: null },
    os: {
      edition: "Professional", displayVersion: "25H2", build: "26200.9457", installDate: "2026-02-25T14:10:28Z", lastBootTime: "2026-09-30T10:39:00Z",
      locale: "de-DE", timeZone: "W. Europe Standard Time", netVersions: ["Framework 4.8.1", ".NET 8.0.31"], powershellVersion: "5.1.26100.8875",
      powershellCoreVersion: "", officeVersion: "16.0.20430.20092", officeProduct: "O365BusinessRetail",
      browsers: [{ name: "Google Chrome", version: "154.0.8037.59" }], javaVersions: [], windowsFeatures: ["MediaPlayback", "NetFx4-AdvSrvs"],
      storeApps: [{ name: "Microsoft.WindowsCalculator", version: "11.2508.4.0", publisher: "Microsoft Corporation" }],
    },
    lastLogon: null,
    notes: { lastLogon: "keine interaktive Anmeldung im Sicherheitsprotokoll gefunden" },
    collectedAt: "2026-10-05T08:16:55.256Z",
  };
}

test("ein gültiger Block bleibt erhalten — alle Teile, notes und collectedAt", () => {
  const n = H.normalizeHardware(sample(), { now: NOW });
  assert.equal(n.cpu.name, "11th Gen Intel(R) Core(TM) i5-11500 @ 2.70GHz");
  assert.equal(n.memory.slots.length, 2);
  assert.equal(n.disks[0].mediaType, "NVMe");
  assert.deepEqual(n.nics[0].ipv6, ["2001:db8::5"]);
  assert.equal(n.bios.releaseDate, "2022-04-02");
  assert.deepEqual(n.tpm, { present: true, version: "2.0", ready: true, manufacturer: "INTC" });
  assert.equal(n.secureBoot, false);
  assert.equal(n.battery.present, false);
  assert.equal(n.monitors[0].yearOfManufacture, 2013);
  assert.equal(n.entra.joined, "none");
  assert.equal(n.os.officeVersion, "16.0.20430.20092");
  assert.equal(n.lastLogon, null);
  assert.equal(n.notes.lastLogon, "keine interaktive Anmeldung im Sicherheitsprotokoll gefunden");
  assert.equal(n.collectedAt, "2026-10-05T08:16:55.256Z");
  for (const p of H.PARTS) assert.ok(Object.prototype.hasOwnProperty.call(n, p), p);
});

test("abgelehnt wird der ganze Block nur, wenn er kein Objekt oder zu groß ist", () => {
  for (const bad of [null, undefined, "x", 5, [], [sample()]]) assert.equal(H.normalizeHardware(bad, { now: NOW }), null);
  const big = sample();
  big.os.storeApps = Array.from({ length: 4000 }, (_, i) => ({ name: `App.${"x".repeat(60)}.${i}`, version: "1.0.0.0", publisher: "y".repeat(40) }));
  assert.equal(H.normalizeHardware(big, { now: NOW }), null, `größer als ${H.MAX_BYTES} Byte`);
  const cyclic = sample();
  cyclic.self = cyclic;
  assert.equal(H.normalizeHardware(cyclic, { now: NOW }), null);
});

test("Feld für Feld: falsche Typen werden null, unbekannte Schlüssel fallen weg, Text wird gekürzt und gereinigt", () => {
  const raw = sample();
  raw.cpu = { name: "A\u0000B\r\nC", cores: "6", logicalProcessors: 12.5, maxClockMHz: -1, sockets: 1, evil: "x" };
  raw.tpm = { present: "yes" };
  raw.secureBoot = "true";
  raw.battery = { present: true, designCapacity: 50000, fullChargeCapacity: 42000, cycleCount: 99, healthPercent: 140 };
  raw.entra = { joined: "azure", tenantId: "x" };
  raw.bios = { vendor: "V".repeat(500), version: "1", releaseDate: "2022-02-30", smbiosVersion: "3.3; DROP", firmwareType: "EFI" };
  raw.extra = { anything: true };
  const n = H.normalizeHardware(raw, { now: NOW });
  assert.deepEqual(n.cpu, { name: "A B C", cores: null, logicalProcessors: null, maxClockMHz: null, sockets: 1 });
  assert.equal(n.tpm, null);
  assert.equal(n.secureBoot, null);
  assert.equal(n.battery.healthPercent, null, "über 100 % ist kein Wert");
  assert.equal(n.battery.cycleCount, 99);
  assert.equal(n.entra, null);
  assert.equal(n.bios.vendor.length, 120);
  assert.equal(n.bios.releaseDate, "");
  assert.equal(n.bios.smbiosVersion, "");
  assert.equal(n.bios.firmwareType, "");
  assert.equal(n.extra, undefined);
});

test("Musterfelder nur als Zeichenkette — eine Liste, die als Text wie ein Wert aussieht, wird nicht gespeichert", () => {
  const raw = sample();
  raw.bios.smbiosVersion = ["3.3"];
  raw.tpm = { present: true, version: [["2.0"]], ready: true };
  raw.os.build = [26200];
  raw.os.locale = ["de-DE"];
  raw.usb = [{ name: "Maus", vendorId: ["046D"], productId: "C077", class: "hid" }, { name: "Tastatur", vendorId: "046d", productId: "c31c", class: "hid" }];
  const n = H.normalizeHardware(raw, { now: NOW });
  assert.equal(n.bios.smbiosVersion, "");
  assert.equal(n.tpm.version, "");
  assert.equal(n.os.build, "");
  assert.equal(n.os.locale, "");
  assert.deepEqual(n.usb, [{ name: "Tastatur", vendorId: "046D", productId: "C31C", class: "hid" }]);
  for (const v of [n.bios.smbiosVersion, n.tpm.version, n.os.build, n.os.locale]) assert.equal(typeof v, "string");
});

test("Listen: gekürzt, ungültige Einträge fallen weg, Adressen und Kennungen streng", () => {
  const raw = sample();
  raw.disks = [...Array.from({ length: 40 }, (_, i) => ({ model: `D${i}`, mediaType: "Floppy" })), "kaputt"];
  raw.nics = [{ name: "LAN", mac: "50-eb-f6-00-00-01", ipv4: ["10.0.0.1", "999.1.1.1", "fe80::1", 5], ipv6: ["::g", "2001:db8::1"], up: "true", speedMbps: 1e12 }];
  raw.usb = [{ name: "x", vendorId: "046A", productId: "B090", class: "camera" }, { name: "y", vendorId: "ZZZZ", productId: "0001" }];
  raw.monitors = [{ manufacturer: "", model: "" }, { manufacturer: "Dell", model: "U2720Q", yearOfManufacture: 1850, sizeInches: 27 }];
  raw.entra = { joined: "hybrid", tenantId: "11111111-2222-3333-4444-555555555555", tenantName: "Firma", deviceId: "nicht-guid" };
  const n = H.normalizeHardware(raw, { now: NOW });
  assert.equal(n.disks.length, H.LIMITS.disks);
  assert.equal(n.disks[0].mediaType, "", "unbekannter Medientyp");
  assert.equal(n.nics[0].mac, "", "MAC nur in der Form AA:BB:…");
  assert.deepEqual(n.nics[0].ipv4, ["10.0.0.1"]);
  assert.deepEqual(n.nics[0].ipv6, ["2001:db8::1"]);
  assert.equal(n.nics[0].up, false);
  assert.equal(n.nics[0].speedMbps, null);
  assert.deepEqual(n.usb, [{ name: "x", vendorId: "046A", productId: "B090", class: "other" }]);
  assert.deepEqual(n.monitors, [{ manufacturer: "Dell", model: "U2720Q", serial: "", yearOfManufacture: null, sizeInches: 27 }]);
  assert.equal(n.entra.tenantId, "11111111-2222-3333-4444-555555555555");
  assert.equal(n.entra.deviceId, null);
});

test("Zeitpunkte: ISO, nicht mehr als eine Stunde in der Zukunft; ohne Beitritt keine Mandantenangaben", () => {
  const raw = sample();
  raw.collectedAt = "2026-10-05T12:00:00Z";
  raw.os.installDate = "gestern";
  raw.lastLogon = { user: "FIRMA\\anna", at: "2026-10-05T07:00:00Z" };
  raw.entra = { joined: "none", tenantId: "11111111-2222-3333-4444-555555555555", tenantName: "Firma" };
  const n = H.normalizeHardware(raw, { now: NOW });
  assert.equal(n.collectedAt, null);
  assert.equal(n.os.installDate, null);
  assert.deepEqual(n.lastLogon, { user: "FIRMA\\anna", at: "2026-10-05T07:00:00.000Z" });
  assert.deepEqual(n.entra, { joined: "none", tenantId: null, tenantName: null, deviceId: null });
  assert.equal(H.normalizeHardware({ ...sample(), lastLogon: { user: "", at: "2026-10-05T07:00:00Z" } }, { now: NOW }).lastLogon, null);
});

test("notes: nur Schlüssel aus Buchstaben, nur Text, höchstens 30", () => {
  const notes = { tpm: "kein Zugriff", "bad key": "x", "a.b": "ok", num: 5 };
  for (let i = 0; i < 40; i++) notes[`k${i}`] = "v";
  const n = H.normalizeHardware({ ...sample(), notes }, { now: NOW });
  assert.equal(n.notes.tpm, "kein Zugriff");
  assert.equal(n.notes["a.b"], "ok");
  assert.equal(n.notes["bad key"], undefined);
  assert.equal(n.notes.num, undefined);
  assert.equal(Object.keys(n.notes).length, H.LIMITS.notes);
});

test("Wörter: TPM und Entra ID", () => {
  assert.equal(H.tpmWord({ present: true, ready: true }), "bereit");
  assert.equal(H.tpmWord({ present: true, ready: false }), "nicht bereit");
  assert.equal(H.tpmWord({ present: true, ready: null }), "vorhanden");
  assert.equal(H.tpmWord({ present: false }), "fehlt");
  assert.equal(H.tpmWord(null), null);
  assert.equal(H.entraWord({ joined: "azureAd" }), "entra");
  assert.equal(H.entraWord({ joined: "hybrid" }), "hybrid");
  assert.equal(H.entraWord({ joined: "workplace" }), "registriert");
  assert.equal(H.entraWord({ joined: "none" }), "keine");
  assert.equal(H.entraWord({ joined: "x" }), null);
});

test("Gruppenfelder hw.* und sw.*; ohne Block leer", () => {
  const n = H.normalizeHardware(sample(), { now: NOW });
  assert.deepEqual(H.snapshotFields(n), {
    hw: { tpm: "bereit", secureBoot: false, entra: "keine", cpuName: "11th Gen Intel(R) Core(TM) i5-11500 @ 2.70GHz" },
    sw: { officeVersion: "16.0.20430.20092" },
  });
  const nb = H.normalizeHardware({ ...sample(), battery: { present: true, designCapacity: 50000, fullChargeCapacity: 30000, cycleCount: 1, healthPercent: 60 } }, { now: NOW });
  assert.equal(H.snapshotFields(nb).hw.batteryHealth, 60);
  assert.deepEqual(H.snapshotFields(null), { hw: {}, sw: {} });
});

test("Alter: geschätzt aus dem BIOS-Datum, sonst Monitor-Baujahr — nie mit Anschaffungsdatum", () => {
  const n = H.normalizeHardware(sample(), { now: NOW });
  const a = H.estimateAge(n, { today: "2026-10-05" });
  assert.equal(a.source, "bios");
  assert.equal(a.years, 4.5);
  assert.match(a.text, /^mindestens 4,5 Jahre \(geschätzt aus dem BIOS-Datum\)$/);
  assert.equal(H.estimateAge(n, { today: "2026-10-05", purchaseDate: "2020-01-15" }), null, "Anschaffungsdatum gewinnt");
  const noBios = { ...n, bios: { ...n.bios, releaseDate: "" } };
  const m = H.estimateAge(noBios, { today: "2026-10-05" });
  assert.equal(m.source, "monitor");
  assert.match(m.text, /Baujahr des Monitors/);
  assert.equal(H.estimateAge({ ...noBios, monitors: [] }, { today: "2026-10-05" }), null);
  assert.equal(H.estimateAge({ ...n, bios: { releaseDate: "2027-01-01" }, monitors: [] }, { today: "2026-10-05" }), null, "Zukunft ist kein Alter");
  assert.equal(H.estimateAge({ ...n, bios: { releaseDate: "2027-01-01" } }, { today: "2026-10-05" }).source, "monitor", "dann zählt der Monitor");
});

test("Zeitleiste: Fingerabdrücke je Riegel, Platte, Monitor — Seriennummern nur gekürzt im Text", () => {
  const n = H.normalizeHardware(sample(), { now: NOW });
  const l = H.eventLists(n);
  assert.equal(l.ram.length, 2);
  assert.match(l.ram[0].text, /^Controller0-ChannelA-DIMM0 \(BANK 0\): 8 GB SK Hynix HMA81GU6AFR8N-UH$/);
  assert.equal(l.pdisks[0].text, "TS512GMTE110S (NVMe, 477 GB, S/N …0003)");
  assert.equal(l.monitors[0].text, "Iiyama PLE2483H (S/N …ST58)");
  assert.ok(!JSON.stringify(l.pdisks.map((x) => x.text)).includes("G1TEST0003"));
  assert.deepEqual(H.eventLists({ ...n, memory: null, disks: null, monitors: null }), {});
});

test("Zeitleiste: steckbare Datenträger zählen nicht, eine leere Monitorliste heißt „nicht gelesen“", () => {
  const n = H.normalizeHardware(sample(), { now: NOW });
  const usbDisk = { model: "WD Elements 25A3", serial: "WX1", sizeGb: 1863, mediaType: "HDD", busType: "USB", firmware: "1" };
  const sd = { model: "SD Card", serial: "", sizeGb: 59, mediaType: "", busType: "SD", firmware: "" };
  const l = H.eventLists({ ...n, disks: [...n.disks, usbDisk, sd], monitors: [] });
  assert.deepEqual(l.pdisks.map((d) => d.text), ["TS512GMTE110S (NVMe, 477 GB, S/N …0003)"]);
  assert.equal(l.monitors, undefined, "Monitor aus/Ruhezustand ist kein Ausbau");
  assert.deepEqual(H.eventLists({ ...n, disks: [usbDisk] }).pdisks, [], "nur eine externe Platte → keine eingebaute");
});
