// Parser des Bibliotheksskripts av-monitor (Virenschutz-Überwachung, Welle 4 2026-09-30):
// productState mit echten Werten, Ausgaben eines deutschen und eines englischen Windows, Server
// ohne Sicherheitscenter, Erkennungsstatus als Zahl und Wort, gekürzte Pfade, gekürzte Ausgabe.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const p = require("./av-parse");

const line = (o) => `${p.MARKER}${JSON.stringify(o)}`;
const NOW = Date.UTC(2026, 8, 30, 10, 0, 0);
const u = (ms) => Math.floor(ms / 1000);

test("productState: echte Werte aus dem Sicherheitscenter", () => {
  const on = p.decodeProductState(397568);        // 0x061100 Defender an, aktuell
  assert.equal(on.state, "on");
  assert.equal(on.enabled, true);
  assert.equal(on.upToDate, true);
  assert.equal(on.microsoft, true);
  assert.equal(on.hex, "0x061100");
  const off = p.decodeProductState(393472);       // 0x060100 Defender aus
  assert.equal(off.state, "off");
  assert.equal(off.enabled, false);
  assert.equal(off.microsoft, true);
  const third = p.decodeProductState(266240);     // 0x041000 Drittprodukt an, aktuell
  assert.equal(third.state, "on");
  assert.equal(third.enabled, true);
  assert.equal(third.upToDate, true);
  assert.equal(third.microsoft, false);
  const old = p.decodeProductState(397584);       // 0x061110 Defender an, Signaturen veraltet
  assert.equal(old.enabled, true);
  assert.equal(old.upToDate, false);
  assert.equal(p.decodeProductState(262144).state, "off");        // 0x040000 Drittprodukt aus
  const snoozed = p.decodeProductState(270352);   // 0x042010 pausiert, veraltet
  assert.equal(snoozed.state, "snoozed");
  assert.equal(snoozed.enabled, true);
  assert.equal(snoozed.upToDate, false);
  assert.equal(p.decodeProductState(0x043000).state, "expired");
  assert.equal(p.decodeProductState(0x043000).enabled, false);
  // Als Text (ConvertTo-Json ältere Fassungen) und Unsinn
  assert.equal(p.decodeProductState("397568").state, "on");
  assert.equal(p.decodeProductState(null).valid, false);
  assert.equal(p.decodeProductState("abc").valid, false);
  assert.equal(p.decodeProductState(-1).valid, false);
  assert.equal(p.decodeProductState(0x1000000).valid, false);
});

test("Hersteller aus dem Anzeigenamen", () => {
  assert.equal(p.vendorOf("Windows Defender"), "defender");
  assert.equal(p.vendorOf("Microsoft Defender Antivirus"), "defender");
  assert.equal(p.vendorOf("Sophos Intercept X"), "sophos");
  assert.equal(p.vendorOf("ESET Endpoint Security"), "eset");
  assert.equal(p.vendorOf("Bitdefender Endpoint Security Tools Antimalware"), "bitdefender");
  assert.equal(p.vendorOf("Kaspersky Endpoint Security für Windows"), "kaspersky");
  assert.equal(p.vendorOf("Trend Micro Apex One Antivirus"), "trend");
  assert.equal(p.vendorOf("Sentinel Agent"), "sentinelone");
  assert.equal(p.vendorOf("CrowdStrike Falcon Sensor"), "crowdstrike");
  assert.equal(p.vendorOf("Webroot SecureAnywhere"), "webroot");
  assert.equal(p.vendorOf("G DATA Security Client"), "gdata");
  assert.equal(p.vendorOf("AVG AntiVirus FREE"), "avast");
  assert.equal(p.vendorOf("Avast Business Antivirus"), "avast");
  assert.equal(p.vendorOf("Irgendein Schutz"), null);
});

test("Erkennungsstatus: Zahl, deutsches und englisches Wort, Rückfall auf die Maßnahme", () => {
  assert.equal(p.threatStatus({ statusId: 3 }), "quarantined");
  assert.equal(p.threatStatus({ statusId: 1 }), "active");
  assert.equal(p.threatStatus({ statusId: 2 }), "removed");
  assert.equal(p.threatStatus({ statusId: 4 }), "removed");
  assert.equal(p.threatStatus({ statusId: 5 }), "allowed");
  assert.equal(p.threatStatus({ statusId: 6 }), "blocked");
  assert.equal(p.threatStatus({ statusId: 103 }), "failed");
  assert.equal(p.threatStatus({ statusId: "Quarantined" }), "quarantined");
  assert.equal(p.threatStatus({ statusId: "In Quarantäne verschoben" }), "quarantined");
  assert.equal(p.threatStatus({ statusId: "Entfernt" }), "removed");
  assert.equal(p.threatStatus({ statusId: "Entfernen fehlgeschlagen" }), "failed");
  assert.equal(p.threatStatus({ text: "Erkannt" }), "active");
  assert.equal(p.threatStatus({ statusId: 0, actionSuccess: true, cleaningAction: 2 }), "quarantined");
  assert.equal(p.threatStatus({ statusId: 0, actionSuccess: "Falsch", cleaningAction: 3 }), "failed");
  assert.equal(p.threatStatus({}), "unknown");
});

test("Pfade werden gekürzt (Präfix weg, kein Benutzerordner)", () => {
  assert.equal(p.shortenPath("file:_C:\\Users\\max.mustermann\\Downloads\\Rechnung.pdf.exe"), "C:\\…\\Downloads\\Rechnung.pdf.exe");
  assert.equal(p.shortenPath("containerfile:_C:\\Users\\anna\\AppData\\Local\\Temp\\x.zip"), "C:\\…\\Temp\\x.zip");
  assert.equal(p.shortenPath("C:\\Temp\\a.exe"), "C:\\Temp\\a.exe");
  assert.equal(p.shortenPath(""), "");
  assert.ok(p.shortenPath(`C:\\${"a".repeat(300)}\\b\\c\\d.exe`).length <= 120);
});

test("Wahrheitswerte deutsch/englisch", () => {
  for (const v of [true, "True", "Wahr", 1, "ja"]) assert.equal(p.bool(v), true, String(v));
  for (const v of [false, "False", "Falsch", 0, "nein"]) assert.equal(p.bool(v), false, String(v));
  assert.equal(p.bool(null), null);
  assert.equal(p.bool("vielleicht"), null);
});

// Ausgabe eines englischen Windows-11-Arbeitsplatzes mit Sophos (Defender passiv) und einer Erkennung.
function workstationOutput({ withEnd = true } = {}) {
  return [
    "ERGEBNIS: Virenschutz gelesen - Sicherheitscenter: ok, 2 Produkt(e)",
    line({ k: "hdr", v: 1, host: "PC-VOGEL", at: u(NOW), os: "Microsoft Windows 11 Pro", pt: 1, sc: { state: "ok", detail: "" }, partial: [] }),
    line({ k: "prod", n: "Sophos Intercept X", ps: 266240, exe: "C:\\Program Files\\Sophos\\x.exe" }),
    line({ k: "prod", n: "Windows Defender", ps: 393472, exe: "windowsdefender://" }),
    line({ k: "fw", profiles: { Domain: "True", Private: "True", Public: "False" }, prods: [] }),
    line({ k: "def", present: true, mode: "Passive Mode", svc: true, av: true, rtp: false, tp: null, sigAge: 0, sigAt: u(NOW - 3600000), sigVer: "1.419.1.0",
      engVer: "1.1.1", prodVer: "4.18.1", qs: u(NOW - 86400000), fs: null, svcState: "Running" }),
    line({ k: "tp", key: "sophos", inst: true, run: true, svc: "SEDService", svcs: 3, ver: "2024.3.1.2", n: "Sophos Endpoint Agent" }),
    line({ k: "thr", id: "{ABC-123}", tid: 2147735505, n: "Trojan:Win32/Wacatac.B!ml", sev: 5, st: 3, ok: true, act: 2, t: u(NOW - 2 * 86400000), rt: u(NOW - 2 * 86400000 + 60000),
      p: "file:_C:\\Users\\max\\Downloads\\invoice.pdf.exe", nres: 1 }),
    ...(withEnd ? [line({ k: "end", prods: 2, tps: 1, thr: 1, thrTotal: 1 })] : []),
  ].join("\r\n");
}

test("Arbeitsplatz (englisch): Sicherheitscenter, Defender passiv, Sophos, Erkennung", () => {
  const r = p.parseOutput(workstationOutput(), { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.complete, true);
  assert.equal(r.host, "PC-VOGEL");
  assert.equal(r.os.server, false);
  assert.equal(r.securityCenter.state, "ok");
  assert.equal(r.scProducts.length, 2);
  assert.equal(r.scProducts[0].vendor, "sophos");
  assert.equal(r.scProducts[0].decoded.enabled, true);
  assert.equal(r.scProducts[1].decoded.enabled, false);
  assert.equal(r.defender.mode, "Passive Mode");
  assert.equal(r.defender.rtp, false);
  assert.equal(r.defender.serviceState, "running");
  assert.equal(r.defender.sigUpdatedAt.getTime(), u(NOW - 3600000) * 1000);
  assert.deepEqual(r.firewall.profiles, { Domain: true, Private: true, Public: false });
  assert.equal(r.thirdParty[0].key, "sophos");
  assert.equal(r.thirdParty[0].running, true);
  assert.equal(r.threats.length, 1);
  assert.equal(r.threats[0].status, "quarantined");
  assert.equal(r.threats[0].severity, "schwerwiegend");
  assert.equal(r.threats[0].path, "C:\\…\\Downloads\\invoice.pdf.exe");
  assert.equal(r.threats[0].key, "abc-123");
});

test("Server (deutsch): kein Sicherheitscenter, Defender direkt, Zeiten als deutscher Text", () => {
  const out = [
    line({ k: "hdr", v: 1, host: "SRV-DC01", at: u(NOW), os: "Microsoft Windows Server 2022 Standard", pt: 2, sc: { state: "not_available", detail: "Server-Betriebssystem ohne Sicherheitscenter" }, partial: [] }),
    line({ k: "fw", profiles: { Domain: "Wahr" }, prods: [] }),
    line({ k: "def", present: true, mode: "Normal", svc: "Wahr", av: "Wahr", rtp: "Wahr", tp: "Falsch", sigAge: 1, sigAt: "29.09.2026 06:12:00", qs: "28.09.2026 02:00", svcState: "Wird ausgeführt" }),
    line({ k: "thr", id: "", tid: 42, n: "", st: "Entfernt", t: "27.09.2026 14:00:00", p: "C:\\Temp\\eicar.com" }),
    line({ k: "end", prods: 0, tps: 0, thr: 1, thrTotal: 1 }),
  ].join("\n");
  const r = p.parseOutput(out, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.complete, true);
  assert.equal(r.os.server, true);
  assert.equal(r.securityCenter.state, "not_available");
  assert.equal(r.defender.rtp, true);
  assert.equal(r.defender.tamper, false);
  assert.equal(r.defender.serviceState, "running");
  // 29.09.2026 06:12 Ortszeit Berlin (Sommerzeit) = 04:12 UTC
  assert.equal(r.defender.sigUpdatedAt.toISOString(), "2026-09-29T04:12:00.000Z");
  assert.equal(r.threats[0].status, "removed");
  assert.equal(r.threats[0].name, "Bedrohung 42");
  assert.match(r.threats[0].key, /^42:/);
});

test("gekürzte Ausgabe: ohne Schlusszeile unvollständig, kaputte Zeile übersprungen", () => {
  const out = workstationOutput({ withEnd: false }) + `\n${p.MARKER}{"k":"prod","n":"abgeschnit`;
  const r = p.parseOutput(out, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.complete, false);
  assert.equal(r.skipped, 1);
});

test("Fehlerfälle: leer, Skriptfehler, Cmdlet fehlt, Fremdtext — wirft nie", () => {
  assert.equal(p.parseOutput("").ok, false);
  assert.match(p.parseOutput(null).error, /Leere Ausgabe/);
  assert.match(p.parseOutput(line({ k: "err", m: "Zugriff verweigert" })).error, /Skriptfehler: Zugriff verweigert/);
  assert.match(p.parseOutput("Get-CimInstance : Der Begriff wird nicht als Name eines Cmdlet erkannt").error, /nicht vorhanden/);
  assert.match(p.parseOutput("irgendwas").error, /Kein auswertbares Ergebnis/);
  assert.doesNotThrow(() => p.parseOutput({ toString() { return "x"; } }));
});

test("av-monitor.ps1: nur lesend, ohne Parameter, Markierung wie im Parser, nur ASCII", () => {
  const body = fs.readFileSync(path.join(__dirname, "..", "data", "script-library", "av-monitor.ps1"), "utf8");
  assert.doesNotMatch(body, /\bparam\s*\(/i, "kein param()-Block: nichts von außen");
  assert.doesNotMatch(body, /\$(Args|input)\b/i);
  assert.doesNotMatch(body, /\b(Set|Remove|Stop|Restart|Start|Enable|Disable|Clear|Invoke|Export|Out|Update|Reset|Suspend|Resume|Add)-[A-Z][A-Za-z]+/);
  assert.doesNotMatch(body, /\b(Add-Content|New-Item|Copy-Item|Move-Item|Rename-Item)\b/i);
  assert.match(body, new RegExp(`'${p.MARKER}'`), "Markierung wie im Parser");
  assert.ok(/^[\x00-\x7f]*$/.test(body), "nur ASCII-Zeichen");
  const entry = require("../rmm/script-library").get("av-monitor");
  assert.equal(entry.changesSystem, false);
  assert.deepEqual(entry.parameters, []);
});
