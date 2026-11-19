"use strict";
// Software-Updates (Drittanbieter, WinGet) als Richtlinie — reine Teile: Tabellen-Parser mit
// echten WinGet-Ausgaben (Englisch, Deutsch, gekürzte Spalten, breite Zeichen, angeheftete
// Pakete), Ergebnis-Wörter, Paket-ID-Sperre (keine Shell-Injection), Entscheidung, Ringe, Fenster.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const winget = require("./lib/winget");
const swupdates = require("./rmm/swupdates");
const policies = require("./rmm/policies");
const schedule = require("./rmm/job-schedule");

// --- Echte Ausgaben ---------------------------------------------------------------------------

// winget 1.8, Windows 11 en-US, als SYSTEM umgeleitet: Drehzeichen mit \r vorne, Fortschrittsbalken
// beim Quellen-Update, Namen UND Versionen gekürzt.
const EN = [
  "   - \r   \\ \r   | \r   / \r",
  "  ██████████████████████████████  2.00 MB / 2.00 MB",
  "Name                                            Id                                    Version          Available        Source",
  "-----------------------------------------------------------------------------------------------------------------------------",
  "Microsoft Visual C++ 2015-2022 Redistributable… Microsoft.VCRedist.2015+.x64          14.36.32532.0    14.38.33135.0    winget",
  "Microsoft Windows Desktop Runtime - 6.0.25 (x6… Microsoft.DotNet.DesktopRuntime.6     6.0.25           6.0.26           winget",
  "Google Chrome                                   Google.Chrome                         128.0.6613.120   129.0.6668.59    winget",
  "7-Zip 19.00 (x64)                               7zip.7zip                             19.00            24.08            winget",
  "Unknown Vendor Tool                             Vendor.Tool                           Unknown          2.1.0            winget",
  "5 upgrades available.",
  "",
  "The following packages have an upgrade available, but require explicit targeting for upgrade:",
  "Name    Id              Version  Available Source",
  "-------------------------------------------------",
  "Discord Discord.Discord 1.0.9028 1.0.9030  winget",
].join("\r\n");

// winget 1.9, Windows 11 de-DE: deutsche Kopfzeile, Store-Paket, gekürzte ID.
const DE = [
  "Name                                   ID                                  Version          Verfügbar        Quelle",
  "------------------------------------------------------------------------------------------------------------------",
  "Mozilla Firefox (x64 de)               Mozilla.Firefox.de                  130.0            131.0.2          winget",
  "Adobe Acrobat Reader (64-bit)          Adobe.Acrobat.Reader.64-bit         24.003.20112     24.003.20180     winget",
  "Notepad++ (64-bit x64)                 Notepad++.Notepad++                 8.6.9            8.7              winget",
  "WhatsApp                               9NKSQGP7F2NH                        2.2440.9.0       2.2442.6.0       msstore",
  "Windows App Runtime 1.5 (x64)          Microsoft.WindowsAppRuntime.1…      5001.178.1908.0  5001.214.1843.0  winget",
  "5 Aktualisierungen verfügbar.",
  "1 Paket(e) verfügen über Versionsnummern, die nicht ermittelt werden können. Verwenden Sie \"--include-unknown\", um alle Ergebnisse anzuzeigen.",
].join("\n");

// Breite Zeichen: WinGet richtet nach Anzeigespalten aus (微信 = 4 Spalten, 2 Zeichen).
const CJK = [
  "Name        Id              Version   Available  Source",
  "-------------------------------------------------------",
  "微信        Tencent.WeChat  3.9.10.19 3.9.12.17  winget",
  "Firefox     Mozilla.Firefox 130.0     131.0.2    winget",
].join("\n");

test("Parser: englische Ausgabe mit Fortschrittsbalken, gekürzten Namen und Versionen", () => {
  const { rows, tables } = winget.parseUpgradeTable(EN);
  assert.equal(tables, 2);
  const ids = rows.map((r) => r.id);
  assert.deepEqual(ids, ["Microsoft.VCRedist.2015+.x64", "Microsoft.DotNet.DesktopRuntime.6", "Google.Chrome", "7zip.7zip", "Vendor.Tool", "Discord.Discord"]);
  const vc = rows[0];
  assert.equal(vc.name, "Microsoft Visual C++ 2015-2022 Redistributable…");
  assert.equal(vc.version, "14.36.32532.0");
  assert.equal(vc.available, "14.38.33135.0");
  assert.equal(vc.source, "winget");
  assert.equal(vc.truncated, false);
  assert.equal(rows.find((r) => r.id === "Google.Chrome").available, "129.0.6668.59");
  assert.equal(rows.find((r) => r.id === "Vendor.Tool").version, "Unknown");
  // Zweite Tabelle = angeheftet („require explicit targeting")
  assert.equal(rows.find((r) => r.id === "Discord.Discord").pinned, true);
  assert.equal(rows.find((r) => r.id === "Google.Chrome").pinned, false);
});

test("Parser: deutsche Ausgabe (ID/Verfügbar/Quelle), Store-Paket und gekürzte ID", () => {
  const { rows } = winget.parseUpgradeTable(DE);
  assert.equal(rows.length, 5, "Fußzeilen sind keine Pakete");
  const ff = rows.find((r) => r.id === "Mozilla.Firefox.de");
  assert.deepEqual({ ...ff }, { name: "Mozilla Firefox (x64 de)", id: "Mozilla.Firefox.de", version: "130.0", available: "131.0.2", source: "winget", truncated: false, pinned: false });
  assert.equal(rows.find((r) => r.id === "Notepad++.Notepad++").available, "8.7");
  assert.equal(rows.find((r) => r.id === "9NKSQGP7F2NH").source, "msstore");
  const cut = rows.find((r) => r.truncated);
  assert.equal(cut.id, "Microsoft.WindowsAppRuntime.1…");
  assert.equal(cut.available, "5001.214.1843.0");
});

test("Parser: breite Zeichen verschieben die Spalten nicht", () => {
  const { rows } = winget.parseUpgradeTable(CJK);
  assert.deepEqual(rows.map((r) => [r.name, r.id, r.version, r.available]), [
    ["微信", "Tencent.WeChat", "3.9.10.19", "3.9.12.17"],
    ["Firefox", "Mozilla.Firefox", "130.0", "131.0.2"],
  ]);
});

test("Parser: keine Tabelle (keine Aktualisierungen, Fehlermeldung) → leer", () => {
  assert.deepEqual(winget.parseUpgradeTable("No installed package found matching input criteria.").rows, []);
  assert.deepEqual(winget.parseUpgradeTable("Es wurden keine Aktualisierungen gefunden.").rows, []);
  assert.deepEqual(winget.parseUpgradeTable("").rows, []);
});

test("normalizeUpgrades: Agent-Zeilen (2.5–2.7) und Rohtabelle, Quelle abgeleitet, Unbrauchbares weg", () => {
  const fromAgent = winget.normalizeUpgrades({ upgrades: [
    { name: "Google Chrome", id: "Google.Chrome", version: "128.0", available: "129.0" },
    { name: "WhatsApp", id: "9NKSQGP7F2NH", version: "2.1", available: "2.2" },
    { name: "Böse", id: "x; Remove-Item C:\\ -Recurse", version: "1", available: "2" },
    { name: "Doppelt", id: "google.chrome", version: "128.0", available: "129.0" },
    { name: "Steuerzeichen\u0007", id: "7zip.7zip", version: "19.00\u0000", available: "24.08" },
  ] });
  assert.deepEqual(fromAgent.map((r) => [r.package_id, r.source]), [["Google.Chrome", "winget"], ["9NKSQGP7F2NH", "msstore"], ["7zip.7zip", "winget"]]);
  assert.equal(fromAgent[2].name, "Steuerzeichen");
  assert.equal(fromAgent[2].installed_version, "19.00");
  const fromRaw = winget.normalizeUpgrades({ raw: DE });
  assert.equal(fromRaw.length, 5);
  const cut = fromRaw.find((r) => r.truncated);
  assert.equal(cut.source, "unknown");
  assert.equal(winget.unmanagedReason(cut), "Paket-ID von WinGet gekürzt");
  assert.equal(winget.unmanagedReason(fromRaw.find((r) => r.package_id === "9NKSQGP7F2NH")), "Quelle Microsoft Store");
  assert.equal(winget.unmanagedReason(fromRaw.find((r) => r.package_id === "Mozilla.Firefox.de")), "");
  assert.equal(winget.unmanagedReason({ package_id: "Discord.Discord", pinned: true, source: "winget", available: "1" }), "in WinGet angeheftet");
});

test("Paket-ID: Whitelist-Form — keine Shell-Injection, keine Optionen, keine Leerzeichen", () => {
  for (const ok of ["Google.Chrome", "7zip.7zip", "Notepad++.Notepad++", "Microsoft.VCRedist.2015+.x64", "Adobe.Acrobat.Reader.64-bit", "Mozilla.Firefox_de"]) {
    assert.ok(winget.validPackageId(ok), ok);
  }
  for (const bad of ["", "a", "--all", "-h", "Google.Chrome; shutdown /s", "a&b", "a|b", "$(calc)", "`calc`", "x y", "a\"b", "a'b",
    "..\\..\\x", "a/b", "Google.Chrome\nrm", "Microsoft.WindowsAppRuntime.1…", "x".repeat(130)]) {
    assert.ok(!winget.validPackageId(bad), JSON.stringify(bad));
  }
  // Dieselbe Sperre in der Richtlinie (Frei- und Ausschlussliste)
  assert.match(policies.validateLayer({ swUpdateBlock: ["Google.Chrome", "x; del"] }).error, /keine gültige Paket-ID/);
  assert.match(policies.validateLayer({ swUpdateAllow: "Google.Chrome" }).error, /Liste/);
  assert.match(policies.validateLayer({ swUpdateAllow: Array(201).fill("a.b") }).error, /höchstens/);
  // Alarm-Schwelle höchstens 3 (= Versuche je Version), sonst käme der Alarm nie.
  assert.match(policies.validateLayer({ swUpdateAlertAfter: 4 }).error, /erlaubt sind 1 bis 3/);
  assert.equal(policies.validateLayer({ swUpdateAlertAfter: 3 }).error, undefined);
  assert.ok(policies.SETTINGS.swUpdateAlertAfter.max <= swupdates.MAX_ATTEMPTS);
  assert.deepEqual(policies.validateLayer({ swUpdateAllow: ["Google.Chrome", "google.chrome", "7zip.7zip"] }).settings, { swUpdateAllow: ["google.chrome", "7zip.7zip"] });
});

test("Ergebnis je Paket als Wort (WinGet- und Installer-Codes, Ausgabe englisch/deutsch)", () => {
  const c = (status, exit_code, output = "") => winget.classifyResult({ status, exit_code, output });
  assert.deepEqual(c("success", 0, "Successfully installed"), { outcome: "success", reason: "erfolgreich" });
  assert.deepEqual(c("success", 0, "Erledigt — ein Neustart ist nötig, um abzuschließen.\nErfolgreich installiert"), { outcome: "reboot", reason: "erfolgreich, Neustart nötig" });
  assert.equal(c("success", 3010).outcome, "reboot");
  assert.equal(c("success", 0x8a150109 | 0).outcome, "reboot");
  assert.equal(c("success", -1978335189 /* 0x8A15002B */).outcome, "not_applicable");
  assert.equal(c("success", 0, "Kein anwendbares Upgrade gefunden.").outcome, "not_applicable");
  assert.deepEqual(c("failed", -1978334975 /* 0x8A150101 */, "WinGet Exitcode 0x8A150101"), { outcome: "failed", reason: "Programm läuft gerade (in Benutzung)" });
  assert.equal(c("failed", -1978335212 /* 0x8A150014 */).reason, "Paket nicht gefunden");
  assert.equal(c("failed", -1978335215 /* 0x8A150011 */).reason, "Prüfsumme des Installers stimmt nicht");
  assert.equal(c("failed", -1978335226 /* 0x8A150006 */, "Installer failed with exit code: 1603").reason, "Installationsfehler (MSI 1603)");
  assert.equal(c("failed", null, "Installationsprogramm ist mit Exitcode fehlgeschlagen: 1618").reason, "eine andere Installation läuft gerade");
  assert.equal(c("failed", -1, "Zeitgrenze erreicht").reason, "Zeitüberschreitung");
  assert.deepEqual(winget.classifyResult({ status: "expired", delivered: true }), { outcome: "failed", reason: "Zeitüberschreitung" });
  assert.equal(winget.classifyResult({ status: "expired", delivered: false }).outcome, "cancelled");
  assert.equal(c("failed", 2, "WinGet ist auf diesem Gerät nicht verfügbar").reason, "WinGet fehlt auf dem Gerät");
  assert.equal(c("failed", 0x12345, "").reason, "Fehler 0x00012345");
  assert.equal(c("expired").outcome, "cancelled");
  assert.equal(c("cancelled", null, "Abgebrochen: Patch-Notbremse").reason, "abgebrochen (Patch-Notbremse)");
  assert.ok(c("failed", null, "").reason.length > 0, "nie leer");
});

// --- Entscheidung, Ringe, Fenster ---------------------------------------------------------------

const NOW = new Date("2026-09-30T10:00:00Z");
const days = (n) => new Date(NOW.getTime() - n * 86400000);
const base = { ...policies.effectivePolicy([]).values, swUpdateMode: "auto", swUpdateRing: 0, swUpdateDelayDays: 2, patchGateHours: 24 };
const row = (over = {}) => ({ package_id: "Google.Chrome", source: "winget", available: "129.0", available_since: days(1), status: "detected", attempts: 0, ...over });

test("Vorgabe der Richtlinie: nur melden, täglich 12 Uhr, Ring 3, Benutzer fragen", () => {
  const v = policies.effectivePolicy([]).values;
  assert.equal(v.swUpdateMode, "report");
  assert.equal(v.swUpdateDay, "daily");
  assert.equal(v.swUpdateHour, 12);
  assert.equal(v.swUpdateRing, 3);
  assert.equal(v.swUpdateReboot, "notify");
  assert.deepEqual(v.swUpdateAllow, []);
  // Nur Server: die Liste reist nicht zum Agenten.
  assert.equal(policies.agentView(v).swUpdateMode, undefined);
});

test("Entscheidung: aus, nicht verwaltbar, Ausschlussliste, nie, nur melden, Freigabeliste, automatisch", () => {
  const d = (r, v, approvals = []) => swupdates.decide(r, approvals, { ...base, ...v }, 7, NOW);
  assert.equal(d(row(), { swUpdateMode: "off" }).decision, "off");
  assert.equal(d(row({ source: "msstore", package_id: "9NKSQGP7F2NH" }), {}).decision, "unmanaged");
  assert.equal(d(row({ package_id: "Microsoft.WindowsAppRuntime.1…", truncated: true }), {}).decision, "unmanaged");
  assert.equal(d(row(), { swUpdateBlock: ["google.chrome"] }).decision, "excluded");
  assert.equal(d(row(), {}, [{ customer_id: 7, decision: "declined", decided_at: days(3) }]).decision, "excluded");
  assert.equal(d(row(), { swUpdateMode: "report" }).decision, "pending");
  assert.equal(d(row(), { swUpdateAllow: ["7zip.7zip"] }).decision, "pending");
  assert.equal(d(row(), { swUpdateAllow: ["Google.Chrome"] }).decision, "approved");
  const auto = d(row(), {});
  assert.equal(auto.decision, "approved");
  assert.equal(auto.since.getTime(), days(1).getTime());
  // Kundenentscheidung vor globaler
  assert.equal(d(row(), {}, [{ customer_id: null, decision: "declined", decided_at: days(3) }, { customer_id: 7, decision: "approved", decided_at: days(0.5), effective_at: days(0.5) }]).decision, "approved");
});

test("Jetzt freigeben: gilt im Modus „nur melden“, überspringt Ringe, nur für schon gemeldete Versionen, Bedenkzeit", () => {
  const ap = { customer_id: 7, decision: "approved", decided_at: days(0.5), effective_at: days(0.5), skip_rings: true };
  const v = { ...base, swUpdateMode: "report", swUpdateRing: 3, swUpdateDelayDays: 5 };
  const d = swupdates.decide(row(), [ap], v, 7, NOW);
  assert.equal(d.decision, "approved");
  assert.equal(d.skipRings, true);
  assert.equal(swupdates.readiness(row(), d, v, null, NOW).ok, true);
  // Eine neuere Version (nach der Freigabe gemeldet) läuft wieder nach der Richtlinie.
  assert.equal(swupdates.decide(row({ available: "130.0", available_since: days(0.1) }), [ap], v, 7, NOW).decision, "pending");
  // Bedenkzeit: Freigabe wirkt erst ab effective_at.
  const held = swupdates.decide(row(), [{ ...ap, effective_at: new Date(NOW.getTime() + 15 * 60000) }], v, 7, NOW);
  assert.equal(held.decision, "pending");
  assert.match(held.reason, /Bedenkzeit/);
});

test("Ringe: Ring n wartet n × Verzögerung; Beobachtungszeit des Rings darunter; drei Versuche je Version", () => {
  const v = { ...base, swUpdateRing: 2, swUpdateDelayDays: 2 };
  const d = (r) => swupdates.decide(r, [], v, 7, NOW);
  assert.equal(swupdates.readiness(row({ available_since: days(3) }), d(row({ available_since: days(3) })), v, null, NOW).ok, false, "Ring 2 erst nach 4 Tagen");
  assert.match(swupdates.readiness(row({ available_since: days(3) }), d(row({ available_since: days(3) })), v, null, NOW).reason, /Ring 2 ist ab/);
  const r5 = row({ available_since: days(5) });
  assert.equal(swupdates.readiness(r5, d(r5), v, null, NOW).ok, true, "ohne niedrigeren Ring nur die Zeit");
  // Ring 1 hat Geräte, aber noch nicht installiert → warten
  const info = new Map([[1, { devices: 2, firstInstalledAt: null }]]);
  assert.match(swupdates.readiness(r5, d(r5), v, info, NOW).reason, /Gesundheits-Tor: Ring 1 hat es noch nicht installiert/);
  // Ring 1 hat vor 30 h installiert → frei (24 h Beobachtung)
  assert.equal(swupdates.readiness(r5, d(r5), v, new Map([[1, { devices: 2, firstInstalledAt: new Date(NOW.getTime() - 30 * 3600000) }]]), NOW).ok, true);
  // Nach drei Fehlversuchen angehalten
  const failed = row({ available_since: days(5), status: "failed", attempts: 3 });
  assert.match(swupdates.readiness(failed, d(failed), v, null, NOW).reason, /Fehlversuchen/);
  // Ring 0 sofort
  assert.equal(swupdates.ringAllows({ swUpdateRing: 0, swUpdateDelayDays: 9 }, NOW, NOW), true);
});

test("Ring-Info je Kunde, Paket UND Version (Chrome 129 im Testring sagt nichts über 130)", () => {
  const agents = new Map([
    [1, { customer_id: 7, ring: 0, stale: false, canInstall: () => true }],
    [2, { customer_id: 7, ring: 1, stale: false, canInstall: () => true }],
  ]);
  const t = new Date(NOW.getTime() - 48 * 3600000);
  const info = swupdates.ringInfo([
    { agent_id: 1, package_id: "Google.Chrome", available: "129.0", status: "installed", installed_at: t },
    { agent_id: 2, package_id: "Google.Chrome", available: "129.0", status: "detected" },
    { agent_id: 2, package_id: "Google.Chrome", available: "130.0", status: "detected" },
  ], agents);
  assert.equal(info.get("7|Google.Chrome|129.0").get(0).firstInstalledAt.getTime(), t.getTime());
  assert.equal(info.get("7|Google.Chrome|130.0").get(0), undefined);
});

test("Wartungsfenster in Europe/Berlin: täglich/Wochentag, über Mitternacht, nächster Beginn", () => {
  const hour = schedule.partsIn(NOW, "Europe/Berlin").hour; // 12 Uhr (MESZ)
  assert.ok(swupdates.currentWindow({ swUpdateDay: "daily", swUpdateHour: hour, swUpdateHours: 2 }, NOW));
  assert.equal(swupdates.currentWindow({ swUpdateDay: "daily", swUpdateHour: (hour + 1) % 24, swUpdateHours: 2 }, NOW), null);
  // Mittwoch 2026-09-30: ein Fenster „Dienstag 23 Uhr + 12 h" reicht bis Mittwoch 11 Uhr — vorbei.
  assert.equal(swupdates.currentWindow({ swUpdateDay: "tue", swUpdateHour: 23, swUpdateHours: 12 }, NOW), null);
  const late = new Date("2026-09-30T06:30:00Z"); // 08:30 Berlin
  assert.ok(swupdates.currentWindow({ swUpdateDay: "tue", swUpdateHour: 23, swUpdateHours: 12 }, late), "über Mitternacht");
  assert.equal(swupdates.currentWindow({ swUpdateDay: "mon", swUpdateHour: hour, swUpdateHours: 2 }, NOW), null, "falscher Tag");
  const next = swupdates.nextWindowStart({ swUpdateDay: "sat", swUpdateHour: 20 }, NOW);
  assert.equal(schedule.partsIn(next, "Europe/Berlin").weekday, "sat");
  assert.equal(schedule.partsIn(next, "Europe/Berlin").hour, 20);
});

test("Zählung ausstehend: Store-, gekürzte, angeheftete und versionslose Zeilen zählen nicht (Lagebild = Kundenseite)", () => {
  const rows = [
    { status: "detected", source: "winget", package_id: "7zip.7zip", available: "25.01" },
    { status: "failed", source: "winget", package_id: "Google.Chrome", available: "130" },
    { status: "detected", source: "msstore", package_id: "9NKSQGP7F2NH", available: "2.2" },
    { status: "detected", source: "winget", package_id: "X.Y", available: "1", pinned: true },
    { status: "detected", source: "winget", package_id: "Z.Z", available: "unknown" },
    { status: "installed", source: "winget", package_id: "A.B", available: "1" },
  ];
  assert.deepEqual(swupdates.countOpen(rows), { open: 2, failed: 1, unmanaged: 3 });
  assert.deepEqual(swupdates.countOpen([]), { open: 0, failed: 0, unmanaged: 0 });
});
