// Parser der Backup-Überwachung (lib/backup-parse.js) mit realistischen Ausgaben des
// Bibliotheksskripts backup-monitor: Veeam B&R über das PowerShell-Modul (englisch), Veeam über das
// Ereignisprotokoll und die Windows-Server-Sicherung (deutsch), leer, Modul fehlt, gekürzt,
// Skriptfehler, Schwärzung; Zeiten über die Zeitumstellung. Läuft ohne Datenbank.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const p = require("./backup-parse");
const commandState = require("../rmm/command-state");

const NOW = Date.parse("2026-09-30T08:00:00Z");
const u = (iso) => Math.floor(Date.parse(iso) / 1000);
const line = (o) => `${p.MARKER}${JSON.stringify(o)}`;

// So sieht eine echte Ausgabe aus (ConvertTo-Json -Compress unter PowerShell 5.1).
const VEEAM_EN = [
  "ERGEBNIS: 3 Sicherungsjob(s) gelesen - Veeam B&R: ok, Veeam Agent: not_installed, Windows-Server-Sicherung: not_installed",
  line({ k: "hdr", v: 1, host: "HV-01", at: u("2026-09-30T07:59:00Z"), tz: "W. Europe Standard Time", cap: 14,
    products: { veeam_br: { state: "ok", detail: "" }, veeam_agent: { state: "not_installed", detail: "" }, wsb: { state: "not_installed", detail: "" } } }),
  line({ k: "job", p: "veeam_br", n: "Server täglich", t: "Backup", tg: "NAS-Serverraum", nx: u("2026-09-30T20:00:00Z"), nxr: "30.09.2026 22:00:00", en: true,
    runs: [
      { s: u("2026-09-29T20:00:00Z"), e: u("2026-09-29T20:42:00Z"), r: "Success", st: "Stopped", b: 40802189312 },
      { s: u("2026-09-28T20:00:00Z"), e: u("2026-09-28T20:40:00Z"), r: "Warning", st: "Stopped", b: 40000000000 },
      { s: u("2026-09-27T20:00:00Z"), e: u("2026-09-27T20:45:00Z"), r: "Failed", st: "Stopped", b: null },
    ] }),
  line({ k: "job", p: "veeam_br", n: "Offsite-Kopie", t: "BackupSync", tg: "Cloud Connect", nx: null, nxr: "<After job: Server täglich>", en: true,
    runs: [{ s: u("2026-09-30T07:30:00Z"), e: null, r: "None", st: "Working", b: null }] }),
  line({ k: "job", p: "veeam_br", n: "Alt deaktiviert", t: "Backup", tg: "", nx: null, nxr: "<not scheduled>", en: false, runs: [] }),
  line({ k: "end", jobs: 3 }),
].join("\r\n");

test("Veeam B&R (Modul, englisch): Kopf, Jobs, Läufe, Größe, Dauer, nächster Lauf, laufender Lauf", () => {
  const r = p.parseOutput(VEEAM_EN, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.complete, true);
  assert.equal(r.host, "HV-01");
  assert.equal(r.products.veeam_br.state, "ok");
  assert.equal(r.products.wsb.state, "not_installed");
  assert.equal(r.jobs.length, 3);
  const [daily, copy, old] = r.jobs;
  assert.equal(daily.key, "veeam_br:server täglich");
  assert.deepEqual(daily.runs.map((x) => x.result), ["success", "warning", "failed"]);
  assert.equal(daily.runs[0].durationSeconds, 42 * 60);
  assert.equal(daily.runs[0].sizeBytes, 40802189312);
  assert.equal(daily.nextRunAt.toISOString(), "2026-09-30T20:00:00.000Z");
  assert.equal(copy.runs[0].result, "running");
  assert.equal(copy.runs[0].endedAt, null);
  assert.equal(copy.nextRunAt, null);
  assert.equal(copy.nextRunNote, "After job: Server täglich");
  assert.equal(old.scheduleEnabled, false);
  assert.equal(old.nextRunNote, "not scheduled");
});

test("Ereignisprotokoll und Windows-Server-Sicherung (deutsch): Stufe, Ereignis-ID, Meldungstext, HRESULT", () => {
  const out = [
    "ERGEBNIS: 3 Sicherungsjob(s) gelesen",
    line({ k: "hdr", v: 1, host: "SRV-DC01", products: { veeam_br: { state: "ok", detail: "PowerShell-Modul nicht ladbar - Auswertung ueber das Ereignisprotokoll" }, veeam_agent: { state: "ok" }, wsb: { state: "ok" } } }),
    line({ k: "job", p: "veeam_br", n: "Tagessicherung", t: "", runs: [
      { s: u("2026-09-29T20:30:00Z"), e: u("2026-09-29T20:30:00Z"), l: 4, m: "Backup job 'Tagessicherung' finished with Success." },
      { s: u("2026-09-28T20:30:00Z"), e: u("2026-09-28T20:30:00Z"), l: 3, m: "Backup job 'Tagessicherung' finished with Warning." },
      { s: u("2026-09-27T20:30:00Z"), e: u("2026-09-27T20:30:00Z"), l: 2, m: "Backup job 'Tagessicherung' finished with Failed." },
    ] }),
    line({ k: "job", p: "veeam_agent", n: "Laptop-Sicherung", t: "EndpointBackup", runs: [
      { s: u("2026-09-29T11:00:00Z"), e: u("2026-09-29T11:20:00Z"), l: 4, m: "Veeam Agent 'Laptop-Sicherung' finished with Success." },
      // Stufe 4, aber der Text sagt Warnung — der Text gewinnt.
      { s: u("2026-09-28T11:00:00Z"), e: u("2026-09-28T11:20:00Z"), l: 4, m: "Veeam Agent 'Laptop-Sicherung' finished with Warning." },
    ] }),
    line({ k: "job", p: "wsb", n: "Windows-Server-Sicherung", t: "Zeitplan", tg: "USB-Platte", nx: "01.10.2026 21:00:00", ls: "29.09.2026 21:18:07", lr: "29.09.2026 21:00:00", hr: 0, runs: [
      { s: u("2026-09-29T19:00:00Z"), l: 4, id: 4, m: "Die Sicherung wurde erfolgreich abgeschlossen." },
      { s: u("2026-09-28T19:00:00Z"), l: 2, id: 5, m: "Der Sicherungsvorgang, der um '28.09.2026 19:00:00' gestartet wurde, ist fehlgeschlagen." },
      { s: u("2026-09-27T19:00:00Z"), l: 4, id: 49, m: "Das Sicherungsziel wurde nicht gefunden." },
    ] }),
    line({ k: "end", jobs: 3 }),
  ].join("\n");
  const r = p.parseOutput(out, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.complete, true);
  const [veeam, agent, wsb] = r.jobs;
  assert.deepEqual(veeam.runs.map((x) => x.result), ["success", "warning", "failed"]);
  assert.deepEqual(agent.runs.map((x) => x.result), ["success", "warning"]);
  assert.equal(agent.runs[0].durationSeconds, 20 * 60);
  assert.deepEqual(wsb.runs.map((x) => x.result), ["success", "failed", "failed"], "Ereignis 49 (Ziel fehlt) ist ein Fehlschlag, auch mit Stufe Info");
  // Deutsche Zeitangaben ohne Zone = Ortszeit Berlin (Sommerzeit: UTC+2).
  assert.equal(wsb.nextRunAt.toISOString(), "2026-10-01T19:00:00.000Z");
  assert.equal(wsb.lastSuccessAt.toISOString(), "2026-09-29T19:18:07.000Z");
  assert.equal(wsb.target, "USB-Platte");
});

test("Windows-Server-Sicherung nur mit Get-WBSummary (keine Jobliste): letzter Lauf aus HRESULT", () => {
  const out = [
    line({ k: "hdr", products: { wsb: { state: "ok" } } }),
    line({ k: "job", p: "wsb", n: "Windows-Server-Sicherung", lr: u("2026-09-29T19:00:00Z"), ls: u("2026-09-25T19:30:00Z"), hr: -2147024784, runs: [] }),
    line({ k: "end", jobs: 1 }),
  ].join("\n");
  const r = p.parseOutput(out, { now: NOW });
  assert.equal(r.jobs[0].runs.length, 1);
  assert.equal(r.jobs[0].runs[0].result, "failed");
  assert.equal(r.jobs[0].lastSuccessAt.toISOString(), "2026-09-25T19:30:00.000Z");
});

test("leere Ausgabe, reiner Text, Skriptfehler: ok false mit Grund — nie eine Ausnahme", () => {
  assert.deepEqual(p.parseOutput("", { now: NOW }), { ok: false, error: "Leere Ausgabe — das Skript hat nichts gemeldet." });
  assert.equal(p.parseOutput(null).ok, false);
  assert.equal(p.parseOutput(undefined).ok, false);
  const txt = p.parseOutput("ERGEBNIS: irgendwas anderes\nZeile 2", { now: NOW });
  assert.equal(txt.ok, false);
  assert.match(txt.error, /Kein auswertbares Ergebnis: ERGEBNIS: irgendwas anderes/);
  const err = p.parseOutput(`ERGEBNIS: Fehler bei der Backup-Abfrage - Zugriff verweigert\n${line({ k: "err", m: "Zugriff verweigert" })}`, { now: NOW });
  assert.deepEqual(err, { ok: false, error: "Skriptfehler: Zugriff verweigert" });
});

test("Modul fehlt (englisch/deutsch) → Produkte „nicht installiert“, kein Fehler", () => {
  for (const raw of [
    "Get-VBRJob : The term 'Get-VBRJob' is not recognized as the name of a cmdlet, function, script file, or operable program.",
    "Get-WBSummary : Die Benennung \"Get-WBSummary\" wurde nicht als Name eines Cmdlet, einer Funktion, einer Skriptdatei oder eines ausführbaren Programms erkannt.",
    "Import-Module : The specified module 'Veeam.Backup.PowerShell' was not loaded because no valid module file was found in any module directory.",
    "Add-PSSnapin : Es wurden keine Snap-Ins für Windows PowerShell, Version 5, registriert.",
  ]) {
    const r = p.parseOutput(raw, { now: NOW });
    assert.equal(r.ok, true, raw);
    assert.equal(r.jobs.length, 0);
    assert.equal(r.products.veeam_br.state, "not_installed", raw);
    assert.equal(r.products.wsb.state, "not_installed");
  }
});

test("gekürzte Ausgabe (16 KB): lesbare Jobs bleiben, Ergebnis gilt als unvollständig", () => {
  const cut = VEEAM_EN.slice(0, VEEAM_EN.indexOf('"Alt deaktiviert"') + 5);
  const r = p.parseOutput(cut, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.complete, false);
  assert.equal(r.jobs.length, 2);
  assert.equal(r.skipped, 1, "die abgeschnittene Zeile fällt weg");
  // Schlusszeile da, aber eine Jobzeile kaputt → ebenfalls unvollständig.
  const broken = VEEAM_EN.replace('"n":"Offsite-Kopie"', '"n":"Offsite-Kopie');
  const b = p.parseOutput(broken, { now: NOW });
  assert.equal(b.complete, false);
  assert.equal(b.jobs.length, 2);
});

test("Schwärzung der Ausgabe (command-state.redactOutput) zerstört höchstens eine Zeile", () => {
  const out = [
    line({ k: "hdr", products: { veeam_br: { state: "ok" } } }),
    line({ k: "job", p: "veeam_br", n: "Job A", runs: [{ s: u("2026-09-29T20:00:00Z"), e: u("2026-09-29T20:10:00Z"), r: "Failed", m: "Login failed, password=Geheim123 rejected" }] }),
    line({ k: "job", p: "veeam_br", n: "Job B", runs: [{ s: u("2026-09-29T21:00:00Z"), e: u("2026-09-29T21:10:00Z"), r: "Success" }] }),
    line({ k: "end", jobs: 2 }),
  ].join("\n");
  const redacted = commandState.redactOutput(out);
  assert.doesNotMatch(redacted, /Geheim123/);
  const r = p.parseOutput(redacted, { now: NOW });
  assert.equal(r.ok, true);
  const b = r.jobs.find((j) => j.name === "Job B");
  assert.equal(b.runs[0].result, "success");
  const a = r.jobs.find((j) => j.name === "Job A");
  if (a) assert.equal(a.runs[0].result, "failed");
});

test("Unsinn wird verworfen: unbekanntes Produkt, Läufe ohne Zeit, Jahr 1900, riesige Werte", () => {
  const out = [
    line({ k: "hdr", products: { veeam_br: { state: "installiert" }, wsb: "nicht installiert" } }),
    line({ k: "job", p: "acronis", n: "X", runs: [] }),
    line({ k: "job", p: "veeam_br", n: "Y", runs: [{ s: null, r: "Success" }, { s: "01.01.1900 00:00:00", r: "Success" }, { s: u("2026-09-29T20:00:00Z"), r: "Quatsch" }, { s: u("2026-09-29T21:00:00Z"), r: 0, b: "12,5 GB" }] }),
    line({ k: "end", jobs: 2 }),
  ].join("\n");
  const r = p.parseOutput(out, { now: NOW });
  assert.equal(r.products.veeam_br.state, "ok");
  assert.equal(r.products.wsb.state, "not_installed");
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].runs.length, 1);
  assert.equal(r.jobs[0].runs[0].sizeBytes, Math.round(12.5 * 1024 ** 3));
  assert.equal(r.complete, false, "eine Jobzeile war unbrauchbar");
});

test("parseWhen: Unix, ISO, /Date()/, deutsch, englisch; Ortszeit Berlin über die Zeitumstellung", () => {
  const iso = (v) => { const d = p.parseWhen(v, { now: NOW }); return d && d.toISOString(); };
  assert.equal(iso(u("2026-09-29T20:00:00Z")), "2026-09-29T20:00:00.000Z");
  assert.equal(iso(Date.parse("2026-09-29T20:00:00Z")), "2026-09-29T20:00:00.000Z");
  assert.equal(iso("/Date(1790712000000)/"), new Date(1790712000000).toISOString());
  assert.equal(iso("2026-09-29T22:00:00+02:00"), "2026-09-29T20:00:00.000Z");
  assert.equal(iso("2026-09-29T20:00:00Z"), "2026-09-29T20:00:00.000Z");
  assert.equal(iso("2026-09-29 22:00:00"), "2026-09-29T20:00:00.000Z");
  // Sommerzeit (UTC+2) und Winterzeit (UTC+1)
  assert.equal(iso("30.09.2026 22:00:00"), "2026-09-30T20:00:00.000Z");
  assert.equal(iso("15.01.2026 22:00"), "2026-01-15T21:00:00.000Z");
  assert.equal(iso("9/30/2026 10:00:00 PM"), "2026-09-30T20:00:00.000Z");
  assert.equal(iso("1/15/2026 12:30 AM"), "2026-01-14T23:30:00.000Z");
  // Herbst: 25.10.2026 um 3 Uhr wird 2 Uhr — 02:30 gibt es zweimal, gemeint ist das erste (Sommerzeit).
  assert.equal(iso("25.10.2026 02:30:00"), "2026-10-25T00:30:00.000Z");
  assert.equal(iso("25.10.2026 03:30:00"), "2026-10-25T02:30:00.000Z");
  assert.equal(iso("25.10.2026 01:30:00"), "2026-10-24T23:30:00.000Z");
  // Frühjahr: 29.03.2026 um 2 Uhr wird 3 Uhr — 02:30 gibt es nicht, die Uhr zeigte 03:30 (Sommerzeit).
  assert.equal(iso("29.03.2026 02:30"), "2026-03-29T01:30:00.000Z");
  assert.equal(iso("29.03.2026 03:30"), "2026-03-29T01:30:00.000Z");
  assert.equal(iso("29.03.2026 01:30"), "2026-03-29T00:30:00.000Z");
  for (const bad of ["", null, "morgen", "31.02.2026 10:00", "01.01.1900 00:00:00", "13/45/2026", true, "32.01.2026"]) assert.equal(iso(bad), null, String(bad));
  assert.equal(iso(u("2030-01-01T00:00:00Z")), null, "mehr als ein Jahr in der Zukunft");
});

test("normResult: Veeam-Enum, deutsch/englisch, Stufe, HRESULT, Text", () => {
  const cases = [
    ["Success", {}, "success"], ["Warning", {}, "warning"], ["Failed", {}, "failed"], ["None", { state: "Working" }, "running"],
    ["None", { state: "Stopped" }, "failed"], [0, {}, "success"], [1, {}, "warning"], [2, {}, "failed"], ["2", {}, "failed"],
    ["Erfolgreich", {}, "success"], ["Warnung", {}, "warning"], ["Fehlgeschlagen", {}, "failed"], ["Fehler", {}, "failed"],
    [null, { level: 2 }, "failed"], [null, { level: 3 }, "warning"], [null, { level: 4 }, "success"],
    [null, { hr: 0 }, "success"], [null, { hr: -2147024784 }, "failed"],
    [null, { level: 4, message: "Job 'X' finished with Failed." }, "failed"],
    [null, { level: 4, message: "Sicherung beendet mit Warnung" }, "warning"],
    [null, { eventId: 49, level: 4 }, "failed"], [null, { eventId: 4, level: 4 }, "success"],
    ["Quatsch", {}, null], [null, {}, null],
  ];
  for (const [v, ctx, want] of cases) assert.equal(p.normResult(v, ctx), want, `${JSON.stringify(v)} ${JSON.stringify(ctx)}`);
});

test("parseSize: Zahl, deutsch und englisch", () => {
  assert.equal(p.parseSize(123), 123);
  assert.equal(p.parseSize("123"), 123);
  assert.equal(p.parseSize("1,5 KB"), 1536);
  assert.equal(p.parseSize("1.234,5 MB"), Math.round(1234.5 * 1024 ** 2));
  assert.equal(p.parseSize("1,234.5 MB"), Math.round(1234.5 * 1024 ** 2));
  assert.equal(p.parseSize("2 TB"), 2 * 1024 ** 4);
  assert.equal(p.parseSize("viel"), null);
  assert.equal(p.parseSize(-5), null);
});

test("backup-monitor.ps1: nur lesend, ohne Parameter, Markierung wie im Parser", () => {
  const body = fs.readFileSync(path.join(__dirname, "..", "data", "script-library", "backup-monitor.ps1"), "utf8");
  assert.doesNotMatch(body, /\bparam\s*\(/i, "kein param()-Block: nichts von außen");
  assert.doesNotMatch(body, /\$(Args|input)\b/i);
  // Keine verändernden Cmdlets (Start-VBRJob, Set-*, Remove-*, Stop-* …) und keine Ausführung von Text.
  assert.doesNotMatch(body, /\b(Set|Remove|Stop|Restart|Start|Enable|Disable|Clear|Invoke|Export|Out|Update|Reset|Suspend|Resume)-[A-Z][A-Za-z]+/);
  assert.doesNotMatch(body, /\b(Add-Content|New-Item|Copy-Item|Move-Item|Rename-Item)\b/i);
  assert.match(body, new RegExp(`'${p.MARKER}'`), "Markierung wie im Parser");
  // Nur ASCII: Windows PowerShell 5.1 liest Dateien ohne BOM als ANSI.
  assert.ok(/^[\x00-\x7f]*$/.test(body), "nur ASCII-Zeichen");
  const entry = require("../rmm/script-library").get("backup-monitor");
  assert.equal(entry.changesSystem, false);
  assert.deepEqual(entry.parameters, []);
});
