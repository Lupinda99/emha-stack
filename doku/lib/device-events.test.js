// Geräte-Ereignisse (Paket P2 timeline, Migration 072) ohne Datenbank: die reinen Diff-Funktionen
// (Software, Hardware, Neustart, Identität, Benutzer), die Zustände an rmm_agents und die Grenzfälle
// (erste Meldung, gleiche Version, Uptime-Wrap, Sommerzeit, leere Listen, kaputte Felder).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const ev = require("./device-events");

const kinds = (list) => list.map((e) => e.kind);

// --- Katalog --------------------------------------------------------------------------------------

test("Arten: feste Liste der Spec, nach außen nur Neustart, Hardware, Software installiert/entfernt", () => {
  assert.deepEqual([...ev.KINDS].sort(), [
    "agent.installed", "agent.updated", "device.domain_changed", "device.ip_changed", "device.os_changed", "device.rebooted",
    "device.renamed", "hardware.changed", "software.installed", "software.removed", "software.updated", "user.changed",
  ]);
  assert.deepEqual([...ev.EXTERNAL_KINDS].sort(), ["device.rebooted", "hardware.changed", "software.installed", "software.removed"]);
  for (const k of ev.KINDS) assert.ok(ev.CATEGORY[k], `${k}: Kategorie`);
  assert.equal(ev.REBOOT_TOLERANCE_S, 120);
});

test("eventsAllowed: nur aktive Agenten ohne offene Freigabe", () => {
  assert.equal(ev.eventsAllowed({ status: "active" }), true);
  assert.equal(ev.eventsAllowed({ status: "active", approval_pending_at: new Date() }), false);
  assert.equal(ev.eventsAllowed({ status: "quarantined" }), false);
  assert.equal(ev.eventsAllowed({ status: "revoked" }), false);
  assert.equal(ev.eventsAllowed(null), false);
});

// --- Software -------------------------------------------------------------------------------------

const sw = (name, version, publisher = "Hersteller", key) => ({ name, version, publisher, ...(key ? { key } : {}) });

test("Software: erste Meldung, leere oder fehlende Listen → keine Ereignisse", () => {
  assert.deepEqual(ev.diffSoftware([], [sw("7-Zip", "24.08")]), []);
  assert.deepEqual(ev.diffSoftware(null, [sw("7-Zip", "24.08")]), []);
  assert.deepEqual(ev.diffSoftware(undefined, undefined), []);
  // Leere neue Liste bei vorhandenem Bestand: fehlgeschlagene Abfrage, kein Massen-„entfernt".
  assert.deepEqual(ev.diffSoftware([sw("7-Zip", "24.08")], []), []);
  assert.deepEqual(ev.diffSoftware("kaputt", { a: 1 }), []);
});

test("Software: gleicher Stand → nichts; gleiche Version → kein Update", () => {
  const list = [sw("7-Zip", "24.08"), sw("Google Chrome", "129.0.1")];
  assert.deepEqual(ev.diffSoftware(list, list.map((x) => ({ ...x }))), []);
  // Nur der Name ändert sich (Sprachzusatz), Version gleich: kein Ereignis.
  assert.deepEqual(ev.diffSoftware([sw("Mozilla Firefox (x64 de)", "131.0", "Mozilla", "mozilla firefox")],
    [sw("Mozilla Firefox (x64 en-US)", "131.0", "Mozilla", "mozilla firefox")]), []);
});

test("Software: installiert, entfernt, aktualisiert (Version alt → neu) mit Name, Version, Hersteller", () => {
  const out = ev.diffSoftware(
    [sw("7-Zip", "24.07", "Igor Pavlov"), sw("Java 8 Update 401", "8.0.4010", "Oracle", "java update"), sw("TeamViewer", "15.1", "TeamViewer")],
    [sw("7-Zip", "24.08", "Igor Pavlov"), sw("Java 8 Update 411", "8.0.4110", "Oracle", "java update"), sw("Notepad++", "8.7", "Notepad++ Team")],
  );
  const by = Object.fromEntries(out.map((e) => [`${e.kind}:${e.detail.name}`, e]));
  assert.equal(out.length, 4);
  assert.deepEqual(by["software.updated:7-Zip"].detail, { name: "7-Zip", version: "24.08", publisher: "Igor Pavlov", from: "24.07" });
  assert.match(by["software.updated:7-Zip"].summary, /^Programm aktualisiert: 7-Zip 24\.07 → 24\.08$/);
  assert.equal(by["software.updated:Java 8 Update 411"].detail.from, "8.0.4010", "Name mit Version im Titel ist dasselbe Programm (Schlüssel)");
  assert.deepEqual(by["software.removed:TeamViewer"].detail, { name: "TeamViewer", version: "15.1", publisher: "TeamViewer" });
  assert.match(by["software.removed:TeamViewer"].summary, /^Programm entfernt: TeamViewer 15\.1$/);
  assert.deepEqual(by["software.installed:Notepad++"].detail, { name: "Notepad++", version: "8.7", publisher: "Notepad++ Team" });
  assert.match(by["software.installed:Notepad++"].summary, /^Programm installiert: Notepad\+\+ 8\.7$/);
});

test("Software: zwei Fassungen unter einem Schlüssel (x86/x64) — nur die geänderte zählt", () => {
  const k = "microsoft visual c++ 2015-2022 redistributable";
  const out = ev.diffSoftware(
    [sw("Microsoft Visual C++ 2015-2022 Redistributable (x64)", "14.38", "Microsoft", k), sw("Microsoft Visual C++ 2015-2022 Redistributable (x86)", "14.38", "Microsoft", k)],
    [sw("Microsoft Visual C++ 2015-2022 Redistributable (x64)", "14.40", "Microsoft", k), sw("Microsoft Visual C++ 2015-2022 Redistributable (x86)", "14.38", "Microsoft", k)],
  );
  assert.deepEqual(kinds(out), ["software.updated"]);
  assert.equal(out[0].detail.from, "14.38");
  assert.equal(out[0].detail.version, "14.40");
});

test("Software: Doppelte, leere Namen und Steuerzeichen stören nicht; Zusammenfassung höchstens 200 Zeichen", () => {
  const long = "X".repeat(400);
  const out = ev.diffSoftware([sw("A", "1"), sw("A", "1"), sw("", "1")], [sw("A", "1"), sw(`${long}\u0000\n`, "2"), { name: null, version: 3 }]);
  assert.deepEqual(kinds(out), ["software.installed"]);
  assert.ok(out[0].summary.length <= 200);
  assert.ok(!/[\u0000-\u001f]/.test(out[0].summary));
});

test("Software: höchstens MAX_SOFTWARE_EVENTS Zeilen je Lauf", () => {
  const old = [sw("Basis", "1")];
  const fresh = [sw("Basis", "1"), ...Array.from({ length: ev.MAX_SOFTWARE_EVENTS + 50 }, (_, i) => sw(`Programm ${String(i).padStart(4, "0")}`, "1"))];
  assert.equal(ev.diffSoftware(old, fresh).length, ev.MAX_SOFTWARE_EVENTS);
});

// --- Hardware -------------------------------------------------------------------------------------

test("Hardware: RAM-Ausbau, Platte größer, Platte dazu/weg; Rundung schluckt Messrauschen", () => {
  const old = { memGb: 7.8, disks: [{ drive: "C:", totalGb: 237.9 }, { drive: "D:", totalGb: 931.5 }] };
  const now = { memGb: 15.9, disks: [{ drive: "C:", totalGb: 476.3 }, { drive: "E:", totalGb: 1863 }] };
  const out = ev.diffHardware(old, now);
  const fields = out.map((e) => `${e.detail.field}:${e.detail.from}→${e.detail.to}`);
  assert.deepEqual(fields, ["memory:8 GB→16 GB", "disk:C: 238 GB→C: 476 GB", "disk:D: 932 GB→", "disk:→E: 1863 GB"]);
  assert.ok(out.every((e) => e.kind === "hardware.changed" && e.summary.startsWith("Hardware geändert: ")));
  assert.match(out[0].summary, /Arbeitsspeicher 8 GB → 16 GB/);
  assert.match(out[2].summary, /Laufwerk D: entfernt/);
  assert.match(out[3].summary, /Laufwerk E: hinzugekommen \(1863 GB\)/);
  // 15,9 ↔ 16,0 und 237,9 ↔ 238,2: dieselbe Hardware.
  assert.deepEqual(ev.diffHardware({ memGb: 15.9, disks: [{ drive: "C:", totalGb: 237.9 }] }, { memGb: 16.0, disks: [{ drive: "c:", totalGb: 238.2 }] }), []);
});

test("Hardware: Hersteller, Modell, Seriennummer nur, wenn beide Seiten etwas melden", () => {
  const out = ev.diffHardware({ manufacturer: "Dell Inc.", model: "OptiPlex 7010", serial: "ABC123" }, { manufacturer: "dell inc.", model: "OptiPlex 7020", serial: "XYZ789" });
  assert.deepEqual(out.map((e) => e.detail.field), ["model", "serial"]);
  assert.match(out[0].summary, /Modell OptiPlex 7010 → OptiPlex 7020/);
  assert.deepEqual(ev.diffHardware({ manufacturer: "", model: "" }, { manufacturer: "HP", model: "EliteBook" }), [], "neu gemeldet ist keine Änderung");
});

test("Hardware: fehlende, alte oder kaputte Felder werfen nie (leeres Diff)", () => {
  assert.deepEqual(ev.diffHardware(null, { memGb: 16 }), []);
  assert.deepEqual(ev.diffHardware({ memGb: null }, { memGb: 16 }), []);
  assert.deepEqual(ev.diffHardware({ memGb: "acht" }, { memGb: 16 }), []);
  assert.deepEqual(ev.diffHardware({ disks: "kaputt" }, { disks: [{ drive: "C:", totalGb: 100 }] }), []);
  assert.deepEqual(ev.diffHardware({ disks: [] }, { disks: [{ drive: "C:", totalGb: 100 }] }), [], "erste Laufwerksliste");
  assert.deepEqual(ev.diffHardware({ disks: [{ drive: "C:", totalGb: null }] }, { disks: [{ drive: "C:", totalGb: 100 }] }), []);
  assert.deepEqual(ev.diffHardware(undefined, undefined), []);
});

// --- Neustart -------------------------------------------------------------------------------------

const T0 = Date.parse("2026-10-01T08:00:00Z");
const at = (sec) => new Date(T0 + sec * 1000);

test("Neustart: Uptime fällt → Ereignis, Zeitpunkt = jetzt − Uptime", () => {
  const r = ev.detectReboot(86400, at(0), 240, at(600));
  assert.equal(r.kind, "device.rebooted");
  assert.equal(r.at.toISOString(), at(360).toISOString());
  assert.equal(r.detail.uptimeSeconds, 240);
  assert.equal(r.detail.previousUptimeSeconds, 86400);
  assert.match(r.summary, /^Neustart erkannt/);
});

test("Neustart: normaler Lauf, Toleranz, Sommerzeit-Umstellung und Wrap sind keiner", () => {
  assert.equal(ev.detectReboot(86400, at(0), 86700, at(300)), null, "läuft weiter");
  assert.equal(ev.detectReboot(86400, at(0), 86400 + 300 - 100, at(300)), null, "Messabweichung unter 120 s");
  // Herbst: die lokale Uhr springt eine Stunde zurück, die Uptime aus LastBootUpTime fällt um 3600 s.
  assert.equal(ev.detectReboot(86400, at(0), 86400 + 300 - 3600, at(300)), null, "Sommerzeit");
  // Zähler-Wrap (2^32 ms): nach 49,7 Tagen beginnt ein 32-Bit-Zähler bei 0.
  const prev = ev.UPTIME_WRAP_S - 100;
  assert.equal(ev.detectReboot(prev, at(0), 300 - 100, at(300)), null, "Wrap");
});

test("Neustart: erste Meldung, rückwärts gereichte Pakete und kaputte Werte → nichts", () => {
  assert.equal(ev.detectReboot(null, null, 100, at(0)), null);
  assert.equal(ev.detectReboot(undefined, at(0), 100, at(300)), null);
  assert.equal(ev.detectReboot(86400, at(600), 100, at(300)), null, "älter als der gemerkte Stand");
  assert.equal(ev.detectReboot(86400, at(0), -5, at(300)), null);
  assert.equal(ev.detectReboot(86400, "kein Datum", 100, at(300)), null);
  assert.equal(ev.detectReboot("viel", at(0), 100, at(300)), null);
});

// --- Identität ------------------------------------------------------------------------------------

test("Identität: Name, IP, Betriebssystem, Domäne; Groß/Klein und Reihenfolge zählen nicht", () => {
  const old = { hostname: "PC-WEBER", ips: ["192.168.1.20"], os: "Windows 11 Pro 23H2", domain: "firma.local" };
  assert.deepEqual(ev.diffIdentity(old, { ...old, hostname: "pc-weber" }), []);
  const out = ev.diffIdentity(old, { hostname: "PC-WEBER-NEU", ips: ["192.168.1.44"], os: "Windows 11 Pro 24H2", domain: "" });
  assert.deepEqual(kinds(out), ["device.renamed", "device.ip_changed", "device.os_changed", "device.domain_changed"]);
  assert.match(out[0].summary, /Gerätename geändert: PC-WEBER → PC-WEBER-NEU/);
  assert.deepEqual(out[1].detail, { from: ["192.168.1.20"], to: ["192.168.1.44"] });
  assert.match(out[2].summary, /23H2 → Windows 11 Pro 24H2/);
  assert.match(out[3].summary, /Domäne geändert: firma\.local → keine \(Arbeitsgruppe\)/);
  assert.deepEqual(ev.diffIdentity({ ips: ["10.0.0.2", "10.0.0.1"] }, { ips: ["10.0.0.1", "10.0.0.2"] }), []);
});

test("Identität: erste Meldung und fehlende Felder → nichts", () => {
  assert.deepEqual(ev.diffIdentity(null, { hostname: "A" }), []);
  assert.deepEqual(ev.diffIdentity({ hostname: "" }, { hostname: "A" }), []);
  assert.deepEqual(ev.diffIdentity({ ips: [] }, { ips: ["10.0.0.1"] }), []);
  assert.deepEqual(ev.diffIdentity({ hostname: "A" }, { domain: "x.local" }), [], "Domäne vorher nie gemeldet");
  assert.deepEqual(ev.diffIdentity("kaputt", 5), []);
});

test("inventoryState: nur IPv4 ohne Loopback/APIPA, sortiert, gekürzt; Felder aus server", () => {
  const s = ev.inventoryState({ server: {
    hostname: " SRV-01 ", ipAddresses: ["fe80::1", "192.168.1.5", "169.254.3.3", "127.0.0.1", "10.0.0.9", "192.168.1.5"], os: "Windows Server 2022",
    domain: "Firma.local", manufacturer: "HPE", model: "ProLiant", serialNumber: "CZ1234",
  } });
  assert.deepEqual(s, { hostname: "SRV-01", ips: ["10.0.0.9", "192.168.1.5"], os: "Windows Server 2022", domain: "Firma.local", manufacturer: "HPE", model: "ProLiant", serial: "CZ1234" });
  assert.deepEqual(ev.inventoryState(null), { hostname: "", ips: [], os: "", domain: "", manufacturer: "", model: "", serial: "" });
  assert.deepEqual(ev.inventoryState({ server: { ipAddresses: "kaputt", domain: 5 } }).ips, []);
});

test("evaluateInventory: erste Meldung merkt nur; danach Identität und Hersteller/Modell/Seriennummer", () => {
  const p = (o) => ({ server: { hostname: "PC-1", ipAddresses: ["10.0.0.5"], os: "Windows 11 Pro 24H2", domain: "firma.local", manufacturer: "Dell", model: "7010", serialNumber: "S1", ...o } });
  const first = ev.evaluateInventory(null, p({}));
  assert.deepEqual(first.events, []);
  assert.equal(first.state.hostname, "PC-1");
  const same = ev.evaluateInventory(first.state, p({}));
  assert.deepEqual(same.events, []);
  const changed = ev.evaluateInventory(first.state, p({ hostname: "PC-2", model: "7020" }));
  assert.deepEqual(kinds(changed.events), ["device.renamed", "hardware.changed"]);
});

// --- Messwerte ------------------------------------------------------------------------------------

test("Benutzer: Wechsel zählt, leer ↔ Name zählt, Groß/Klein nicht, erste Meldung nicht", () => {
  assert.equal(ev.diffUser(undefined, "FIRMA\\weber"), null);
  assert.equal(ev.diffUser("FIRMA\\weber", "firma\\WEBER"), null);
  const sw2 = ev.diffUser("FIRMA\\weber", "FIRMA\\vogel");
  assert.equal(sw2.kind, "user.changed");
  assert.deepEqual(sw2.detail, { from: "FIRMA\\weber", to: "FIRMA\\vogel" });
  assert.match(ev.diffUser("FIRMA\\weber", "").summary, /FIRMA\\weber → niemand angemeldet/);
  assert.match(ev.diffUser("", "FIRMA\\weber").summary, /niemand angemeldet → FIRMA\\weber/);
  assert.equal(ev.diffUser(null, ""), null);
});

test("evaluateMetrics: erste Meldung merkt nur; Neustart, Benutzer und RAM gegen den Stand; Rückstand ändert nichts", () => {
  const m = (o) => ({ uptimeSeconds: 86400, loggedOnUser: "FIRMA\\weber", memTotalGb: 7.8, disks: [{ drive: "C:", freeGb: 50, totalGb: 237.9 }], ...o });
  const first = ev.evaluateMetrics(null, m({}), at(0).toISOString());
  assert.deepEqual(first.events, []);
  assert.deepEqual(first.state, { at: at(0).toISOString(), uptime: 86400, uptimeAt: at(0).toISOString(), user: "FIRMA\\weber", memGb: 7.8, disks: [{ drive: "C:", totalGb: 237.9 }] });

  const quiet = ev.evaluateMetrics(first.state, m({ uptimeSeconds: 86700 }), at(300).toISOString());
  assert.deepEqual(quiet.events, []);
  assert.equal(quiet.state.uptime, 86700);

  const boot = ev.evaluateMetrics(quiet.state, m({ uptimeSeconds: 120, loggedOnUser: "", memTotalGb: 15.9 }), at(900).toISOString());
  assert.deepEqual(kinds(boot.events), ["device.rebooted", "user.changed", "hardware.changed"]);
  assert.equal(boot.events[0].at.toISOString(), at(780).toISOString());

  // Nachgereichtes Paket mit älterer Sammelzeit: kein Ereignis, Stand bleibt (state null = nicht schreiben).
  const late = ev.evaluateMetrics(boot.state, m({ uptimeSeconds: 99999 }), at(600).toISOString());
  assert.deepEqual(late, { state: null, events: [] });
});

test("evaluateMetrics: fehlende Uptime/RAM/Platten behalten den gemerkten Wert; kaputte Pakete werfen nicht", () => {
  const s0 = ev.evaluateMetrics(null, { uptimeSeconds: 5000, memTotalGb: 16, disks: [{ drive: "C:", totalGb: 500 }] }, at(0).toISOString()).state;
  const s1 = ev.evaluateMetrics(s0, { loggedOnUser: "" }, at(300).toISOString());
  assert.equal(s1.state.uptime, 5000);
  assert.equal(s1.state.uptimeAt, at(0).toISOString());
  assert.equal(s1.state.memGb, 16);
  assert.deepEqual(s1.state.disks, [{ drive: "C:", totalGb: 500 }]);
  // Uptime fehlte einmal: der Vergleich rechnet vom letzten bekannten Wert.
  const s2 = ev.evaluateMetrics(s1.state, { uptimeSeconds: 5000 + 600, loggedOnUser: "" }, at(600).toISOString());
  assert.deepEqual(s2.events, []);
  for (const bad of [null, "x", { uptimeSeconds: "viel", memTotalGb: {}, disks: "C:" }]) {
    assert.doesNotThrow(() => ev.evaluateMetrics(s0, bad, at(900).toISOString()));
    assert.doesNotThrow(() => ev.evaluateMetrics("kaputt", bad, "kein Datum"));
  }
});

// --- Zeilen für die Datenbank -------------------------------------------------------------------

test("rowsFor: Zeit, Zusammenfassung ≤ 200, Detail als JSON-Text, unbekannte Arten fallen weg", () => {
  const now = new Date("2026-10-02T10:00:00Z");
  const rows = ev.rowsFor([
    { kind: "software.installed", summary: "Programm installiert: A 1", detail: { name: "A", version: "1", publisher: "" } },
    { kind: "device.rebooted", at: new Date("2026-10-02T09:58:00Z"), summary: "Neustart erkannt", detail: { uptimeSeconds: 120 } },
    { kind: "erfunden", summary: "x", detail: {} },
    { kind: "user.changed", summary: "y".repeat(300), detail: null },
  ], now);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].at, now.toISOString());
  assert.equal(rows[1].at, "2026-10-02T09:58:00.000Z");
  assert.equal(rows[2].summary.length, 200);
  assert.equal(typeof rows[0].detail, "string");
  assert.deepEqual(JSON.parse(rows[0].detail), { name: "A", version: "1", publisher: "" });
  assert.equal(rows[2].detail, "{}");
});

test("Agent: installiert und aktualisiert", () => {
  assert.equal(ev.agentInstalled("2.7.3").kind, "agent.installed");
  assert.match(ev.agentInstalled("2.7.3").summary, /Agent installiert \(Version 2\.7\.3\)/);
  assert.match(ev.agentInstalled("", { reinstall: true }).summary, /^Agent neu installiert$/);
  assert.equal(ev.agentUpdated("2.7.2", "2.7.3").kind, "agent.updated");
  assert.deepEqual(ev.agentUpdated("2.7.2", "2.7.3").detail, { from: "2.7.2", to: "2.7.3" });
  assert.equal(ev.agentUpdated("2.7.3", "2.7.3"), null);
  assert.equal(ev.agentUpdated("", "2.7.3"), null, "erste Versionsmeldung ist keine Aktualisierung");
  assert.equal(ev.agentUpdated("2.7.3", ""), null);
});

// --- Inventar-Tiefe (Agent 2.9): Speicherriegel, Platten, Monitore ------------------------------------
const hwBlock = (over = {}) => ({
  memory: { totalGb: 16, slotsTotal: 4, slots: [{ bankLabel: "DIMM 1", capacityGb: 8, speedMHz: 3200, manufacturer: "Samsung", partNumber: "M471A1" },
    { bankLabel: "DIMM 2", capacityGb: 8, speedMHz: 3200, manufacturer: "Samsung", partNumber: "M471A1" }] },
  disks: [{ model: "Samsung SSD 980 1TB", serial: "S1234567", sizeGb: 932, mediaType: "NVMe", busType: "NVMe", firmware: "1" }],
  monitors: [{ manufacturer: "Dell", model: "U2720Q", serial: "CN0001", yearOfManufacture: 2021, sizeInches: 27 }],
  ...over,
});
const invPayload = (hardware, deviceType = "PC") => ({ server: { hostname: "PC-1", deviceType }, hardware });

test("Hardware-Listen: erster Stand merkt nur; Riegel, Platte und Monitor hinzu/weg → je ein Ereignis mit gekürzter Seriennummer", () => {
  const first = ev.evaluateInventory(null, invPayload(hwBlock()));
  assert.deepEqual(first.events, []);
  assert.equal(first.state.ram.length, 2);
  const same = ev.evaluateInventory(first.state, invPayload(hwBlock()));
  assert.deepEqual(same.events, [], "gleiches Inventar");
  const changed = ev.evaluateInventory(first.state, invPayload(hwBlock({
    memory: { totalGb: 24, slots: [...hwBlock().memory.slots, { bankLabel: "DIMM 3", capacityGb: 8, manufacturer: "Kingston", partNumber: "KF432" }] },
    disks: [{ model: "WD Blue SN580 1TB", serial: "W9876543", sizeGb: 931, mediaType: "NVMe" }],
    monitors: [{ manufacturer: "Dell", model: "P2422H", serial: "CN0002" }],
  })));
  const texts = changed.events.map((e) => e.summary);
  assert.ok(texts.includes("Hardware geändert: Speicherriegel eingebaut (DIMM 3: 8 GB Kingston KF432)"), texts.join(" | "));
  assert.ok(texts.includes("Hardware geändert: Platte eingebaut (WD Blue SN580 1TB (NVMe, 931 GB, S/N …6543))"));
  assert.ok(texts.includes("Hardware geändert: Platte entfernt (Samsung SSD 980 1TB (NVMe, 932 GB, S/N …4567))"));
  assert.ok(texts.includes("Hardware geändert: Monitor entfernt (Dell U2720Q (S/N …0001))"));
  assert.ok(texts.includes("Hardware geändert: Monitor angeschlossen (Dell P2422H (S/N …0002))"));
  assert.ok(changed.events.every((e) => e.kind === "hardware.changed"));
  assert.ok(!JSON.stringify(changed.events).includes("S1234567"), "volle Seriennummer nie im Ereignis");
});

test("Hardware-Listen: fehlt ein Teil, bleibt der gemerkte Stand; Notebooks ohne Monitor-Ereignisse; höchstens zehn plus Sammelzeile", () => {
  const first = ev.evaluateInventory(null, invPayload(hwBlock()));
  const without = ev.evaluateInventory(first.state, invPayload({ ...hwBlock(), memory: null, disks: null, monitors: null }));
  assert.deepEqual(without.events, []);
  assert.deepEqual(without.state.ram, first.state.ram, "Speicherriegel weiter gemerkt");
  const old = ev.evaluateInventory(first.state, { server: { hostname: "PC-1" } });
  assert.deepEqual(old.state.pdisks, first.state.pdisks, "Agent vor 2.9: Stand bleibt");
  const back = ev.evaluateInventory(without.state, invPayload(hwBlock({ monitors: [{ manufacturer: "Dell", model: "P2422H", serial: "CN0002" }] })));
  assert.equal(back.events.length, 2, "nur der Monitortausch — Riegel und Platte unverändert gegen den gemerkten Stand");
  // Arbeitsplatz, Monitor aus/im Ruhezustand (leere Liste) und wieder an: kein Ereignis, der gemerkte Stand bleibt.
  const dark = ev.evaluateInventory(first.state, invPayload(hwBlock({ monitors: [] })));
  assert.deepEqual(dark.events, []);
  assert.deepEqual(dark.state.monitors, first.state.monitors);
  assert.deepEqual(ev.evaluateInventory(dark.state, invPayload(hwBlock())).events, []);
  // Virtuelle Maschine (Hyper-V-Server: deviceType „Server“, Modell „Virtual Machine“): keine Speicherriegel-Ereignisse.
  const vmPayload = (hardware) => ({ server: { hostname: "SRV-1", deviceType: "Server", manufacturer: "Microsoft Corporation", model: "Virtual Machine" }, hardware });
  const vm1 = ev.evaluateInventory(null, vmPayload(hwBlock()));
  assert.equal(vm1.state.ram, undefined);
  assert.deepEqual(ev.evaluateInventory(vm1.state, vmPayload(hwBlock({ memory: { slots: [{ bankLabel: "M0002", capacityGb: 2, partNumber: "" }] } }))).events, []);
  assert.equal(ev.evaluateInventory(null, { server: { hostname: "VM-2", deviceType: "VM" }, hardware: hwBlock() }).state.ram, undefined);
  // Externe USB-Platte an/ab ist kein Ein-/Ausbau.
  const usb = { model: "WD Elements 25A3", serial: "WX1", sizeGb: 1863, mediaType: "HDD", busType: "USB" };
  assert.deepEqual(ev.evaluateInventory(first.state, invPayload(hwBlock({ disks: [...hwBlock().disks, usb] }))).events, []);
  const nb1 = ev.evaluateInventory(null, invPayload(hwBlock(), "Notebook"));
  assert.equal(nb1.state.monitors, undefined);
  const nb2 = ev.evaluateInventory(nb1.state, invPayload(hwBlock({ monitors: [] }), "Notebook"));
  assert.deepEqual(nb2.events, [], "Dockingstation an/ab ist kein Ereignis");
  const many = Array.from({ length: 14 }, (_, i) => ({ bankLabel: `S${i}`, capacityGb: 4, partNumber: `P${i}` }));
  const m1 = ev.evaluateInventory(first.state, invPayload(hwBlock({ memory: { slots: many } })));
  assert.equal(m1.events.length, 11);
  assert.match(m1.events[10].summary, /^Hardware geändert: \d+ weitere Änderungen/);
});
