// Köderdateien (Paket H4): der reine Teil — Pfad- und Adressregeln wie im Agenten (CanaryConfig), der Block
// für den Heartbeat, die bereinigte Meldung und die Wörter für Alarm, Karte und Zeitleiste.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const c = require("./canary");
const incidents = require("./incidents");

test("Pfade: lokale Ordner und %VARIABLE% gehen, Freigaben, Platzhalter, \"..\" und Relatives nicht", () => {
  assert.equal(c.validPath("D:\\Daten"), "D:\\Daten");
  assert.equal(c.validPath("  D:\\Daten\\\\ "), "D:\\Daten", "abschließende Backslashes und Ränder weg");
  assert.equal(c.validPath("%PUBLIC%\\Daten"), "%PUBLIC%\\Daten");
  assert.equal(c.validPath("%USERPROFILE%"), "%USERPROFILE%");
  assert.equal(c.validPath("C:\\Users\\Public\\Documents\\Buchhaltung 2024, alt"), "C:\\Users\\Public\\Documents\\Buchhaltung 2024, alt", "Leerzeichen und Komma sind erlaubt");
  for (const bad of ["\\\\server\\freigabe", "//server/freigabe", "D:\\*", "D:\\Daten?", "D:\\..\\Windows", "D:/Daten/../x", "Daten", "C:", "C:\\",
    "%1%\\x", "%%\\x", "D:\\a\"b", "D:\\a<b", "D:\\a|b", `D:\\${"x".repeat(240)}`, "D:\\a\u0007b", "", null, undefined]) {
    assert.equal(c.validPath(bad), null, String(bad));
  }
  assert.match(c.pathProblem("\\\\srv\\share"), /Netzwerkfreigaben/);
  assert.match(c.pathProblem("D:\\*.docx"), /Platzhalter/);
  assert.match(c.pathProblem("D:\\..\\x"), /„\.\.“/);
  assert.match(c.pathProblem("Daten"), /kein lokaler Ordner/);
  assert.match(c.pathProblem(`D:\\${"x".repeat(300)}`), /zu lang/);
  assert.equal(c.pathProblem("D:\\Daten"), null);
});

test("Pfad- und Adresslisten: ablehnend, gekappt, ohne Doppelte (Groß-/Kleinschreibung zählt nicht)", () => {
  assert.deepEqual(c.checkPaths(["D:\\Daten", "d:\\daten\\", "%PUBLIC%\\Daten"]), { value: ["d:\\daten", "%PUBLIC%\\Daten"] });
  assert.match(c.checkPaths(Array.from({ length: 11 }, (_, i) => `D:\\D${i}`), "Zusätzliche Ordner").error, /Zusätzliche Ordner: höchstens 10 Ordner/);
  assert.match(c.checkPaths(["D:\\ok", "\\\\srv\\x"]).error, /„\\\\srv\\x“ — Netzwerkfreigaben/);
  assert.match(c.checkPaths("D:\\Daten").error, /Liste/);
  assert.match(c.checkPaths([42]).error, /als Text/);
  assert.deepEqual(c.checkHosts(["Proxy.Kunde.Example", "10.0.0.5", "proxy.kunde.example"]), { value: ["proxy.kunde.example", "10.0.0.5"] });
  for (const bad of ["http://proxy", "a b", "-x.example", "x_y.example", ""]) assert.match(c.checkHosts([bad]).error || "", /kein Hostname/, bad);
  assert.match(c.checkHosts(Array.from({ length: 11 }, (_, i) => `h${i}.example`)).error, /höchstens 10/);
});

test("Adressregeln sind dieselben wie im Vorfall-Modus (lib/incidents.js)", () => {
  assert.equal(c.HOST_RE.source, incidents.HOST_RE.source);
  assert.equal(c.IPV4_RE.source, incidents.IPV4_RE.source);
  assert.equal(c.MAX_DEADMAN_HOURS, incidents.DEADMAN_MAX_HOURS);
  assert.equal(c.DEFAULT_DEADMAN_HOURS, incidents.DEADMAN_DEFAULT_HOURS);
});

test("Block für den Agenten: Vorgabe aus, Feldnamen wie im Agenten, Grenzen gekappt, Adressen wie im Vorfall-Modus", () => {
  const off = c.agentBlock({}, {});
  assert.deepEqual(off, { enabled: false, action: "alert", count: 3, paths: [], isolateDelaySeconds: 0, allowHosts: [], deadmanHours: 24 });
  const env = { DOMAIN: "example.test", REMOTE_HOST: "remote.example.test", INCIDENT_ALLOW_HOSTS: "proxy.example.test" };
  const on = c.agentBlock({
    canaryEnabled: true, canaryAction: "isolate", canaryCount: 9, canaryPaths: ["D:\\Daten", "\\\\srv\\x", "D:\\DATEN"],
    canaryIsolateDelaySeconds: 2000, canaryAllowHosts: ["Extra.Example.Test", "remote.example.test"], canaryDeadmanHours: 0,
  }, env);
  assert.equal(on.enabled, true);
  assert.equal(on.action, "isolate");
  assert.equal(on.count, 6, "höchstens sechs Köder");
  assert.deepEqual(on.paths, ["D:\\DATEN"], "ungültige fallen weg, Doppelte zählen einmal");
  assert.equal(on.isolateDelaySeconds, 900);
  assert.equal(on.deadmanHours, 0, "0 = Totmannschalter aus");
  assert.deepEqual(on.allowHosts, ["doku.example.test", "remote.example.test", "proxy.example.test", "extra.example.test"]);
  assert.equal(c.agentBlock({ canaryEnabled: "ja", canaryAction: "boom" }, {}).enabled, false, "nur true schaltet ein");
  const many = c.agentBlock({ canaryAllowHosts: Array.from({ length: 12 }, (_, i) => `h${i}.example`) }, env);
  assert.equal(many.allowHosts.length, 10);
  assert.equal(many.allowHosts[0], "doku.example.test", "der eigene Server bleibt vorn");
  assert.equal(c.policyText({}), "aus");
  assert.equal(c.policyText({ canaryEnabled: true }), "an — nur melden");
  assert.equal(c.policyText({ canaryEnabled: true, canaryAction: "isolate" }), "an — melden und Gerät isolieren");
});

// Wie CanaryReport.Body im Agenten.
const AGENT_BODY = {
  user: "Köderdatei (Ransomware-Verdacht)",
  text: "KÖDERDATEI AUSGELÖST (Ransomware-Verdacht): C:\\Users\\Public\\Documents\\!Archiv_Rechnungen_2023.xlsx geändert um 09:12:01; Prozess: WINWORD.EXE (PID 4711); Benutzer: MUSTER\\anna; Treffer: 1; Aktion: nur Meldung",
  kind: "canary",
  canary: {
    event: "modified", path: "C:\\Users\\Public\\Documents\\!Archiv_Rechnungen_2023.xlsx", at: "2026-10-02T07:12:01.000Z",
    process: "WINWORD.EXE", pid: 4711, loggedOnUser: "MUSTER\\anna", hits: 1, action: "alert", isolation: "none",
  },
};
const NOW = Date.parse("2026-10-02T07:12:30.000Z");

test("Meldung: Felder des Agenten bereinigt übernommen", () => {
  const h = c.normalizeReport(AGENT_BODY, { now: NOW });
  assert.deepEqual(h, {
    structured: true, event: "modified", path: AGENT_BODY.canary.path, newPath: "", at: "2026-10-02T07:12:01.000Z", process: "WINWORD.EXE",
    pid: 4711, user: "MUSTER\\anna", hits: 1, action: "alert", isolation: "none", isolateInSeconds: null, detail: "", text: AGENT_BODY.text,
  });
  const iso = c.normalizeReport({ kind: "canary", canary: { ...AGENT_BODY.canary, hits: 0, action: "isolate", isolation: "pending", isolateInSeconds: 120, detail: "x\u0000y\nz" } }, { now: NOW });
  assert.equal(iso.hits, 0, "0 = Zustandsmeldung");
  assert.equal(iso.isolation, "pending");
  assert.equal(iso.isolateInSeconds, 120);
  assert.equal(iso.detail, "x y z", "Steuerzeichen raus");
});

test("Meldung: nachsichtig — Unvollständiges wird trotzdem ein Treffer, Unplausibles fällt weg", () => {
  const bare = c.normalizeReport({ kind: "canary", user: "x", text: "Köder" }, { now: NOW });
  assert.equal(bare.structured, false);
  assert.equal(bare.event, "unknown");
  assert.equal(bare.hits, 1);
  assert.equal(bare.isolation, "none");
  assert.equal(bare.text, "Köder");
  const odd = c.normalizeReport({ canary: { event: "exploded", at: "2030-01-01T00:00:00Z", pid: -1, hits: 1.5, isolation: "weird", action: "nuke", path: "x".repeat(400) } }, { now: NOW });
  assert.equal(odd.event, "unknown");
  assert.equal(odd.at, null, "Zeit aus der Zukunft zählt nicht");
  assert.equal(odd.pid, null);
  assert.equal(odd.hits, 1);
  assert.equal(odd.isolation, "none");
  assert.equal(odd.action, "alert");
  assert.equal(odd.path.length, 300);
  assert.equal(c.normalizeReport(null).event, "unknown");
  assert.equal(c.normalizeReport({ canary: { at: "2026-09-20T00:00:00Z" } }, { now: NOW }).at, null, "älter als 7 Tage zählt nicht");
});

test("Wörter: Überschrift, Isolierung, Alarmtitel und -text, Zeitleiste", () => {
  const h = c.normalizeReport(AGENT_BODY, { now: NOW });
  assert.equal(c.fileName(h.path), "!Archiv_Rechnungen_2023.xlsx");
  assert.equal(c.hitHeadline(h), "!Archiv_Rechnungen_2023.xlsx geändert");
  assert.equal(c.hitHeadline({ event: "renamed", path: "" }), "Köderdatei umbenannt oder verschoben");
  assert.equal(c.isolationText(h), "nur melden");
  assert.equal(c.isolationText({ action: "isolate", isolation: "waiting" }), "Isolierung wartet auf einen zweiten Köder");
  assert.equal(c.isolationText({ action: "isolate", isolation: "pending", isolateInSeconds: 120 }), "Isolierung in 120 s");
  assert.equal(c.isolationText({ action: "isolate", isolation: "isolated" }), "isoliert durch Köder");
  assert.equal(c.alertTitle("none"), "Köderdatei ausgelöst: Ransomware-Verdacht");
  assert.equal(c.alertTitle("isolated"), "Köderdatei ausgelöst: Gerät isoliert");
  assert.equal(c.alertTitle("skipped"), "Köderdatei ausgelöst: Gerät isoliert");
  assert.equal(c.alertTitle("failed"), "Köderdatei ausgelöst: Isolierung gescheitert");
  for (const s of Object.keys(c.ISOLATION)) assert.ok(c.alertTitle(s).startsWith(c.TITLE_PREFIX));
  const d = c.alertDetail(h, { deviceName: "PC-ANNA", totalHits: 3, agentState: "pending", linked: false, incidentUrl: "https://doku.example.test/#/rmm/vorfaelle/7" });
  assert.match(d, /^!Archiv_Rechnungen_2023\.xlsx geändert auf PC-ANNA \(C:\\Users\\Public\\Documents\\!Archiv_Rechnungen_2023\.xlsx\)\./);
  assert.match(d, /Prozess: WINWORD\.EXE \(PID 4711\); Benutzer: MUSTER\\anna\./);
  assert.match(d, /Treffer bisher: 3\./);
  assert.match(d, /Aktion: nur melden\./);
  assert.match(d, /wartet noch auf Freigabe/);
  assert.match(d, /keinem Doku-Gerät zugeordnet/);
  assert.match(d, /Vorfall mit Zeitleiste: https:\/\/doku\.example\.test\/#\/rmm\/vorfaelle\/7/);
  assert.match(d, /Fehlalarm → Vorfall mit Ergebnis abschließen/);
  assert.ok(d.length <= 2000);
  const row = { id: 5, event: "modified", path: h.path, new_path: "", process: "WINWORD.EXE", pid: 4711, logged_on_user: "MUSTER\\anna", hits: 2, action: "isolate", isolation: "waiting", isolate_in_seconds: null, detail: "" };
  assert.deepEqual(c.timelineText(row), {
    title: "Köderdatei geändert: !Archiv_Rechnungen_2023.xlsx",
    detail: `${h.path}\nProzess: WINWORD.EXE (PID 4711); Benutzer: MUSTER\\anna; Treffer: 2\nAktion: Isolierung wartet auf einen zweiten Köder`,
  });
  assert.deepEqual(c.timelineText({ ...row, hits: 0, isolation: "isolated", detail: "ERGEBNIS: isoliert" }), {
    title: "Köderdatei: isoliert durch Köder", detail: `${h.path}\nAgent: ERGEBNIS: isoliert`,
  });
});
