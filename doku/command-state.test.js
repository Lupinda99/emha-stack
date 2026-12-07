// Tests für command-state.js — Katalog, Zustandsautomat, Versionsvergleich.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const cs = require("./rmm/command-state");

test("Datei- und Registry-Parameter: absolute Pfade, keine Jokerzeichen, gültige Namen", () => {
  assert.equal(cs.validateParams("FILE_LIST", {}), null);
  assert.equal(cs.validateParams("FILE_LIST", { path: "C:\\Windows" }), null);
  assert.equal(cs.validateParams("FILE_LIST", { path: "\\\\srv\\share\\x" }), null);
  assert.match(cs.validateParams("FILE_LIST", { path: "relativ\\pfad" }), /unzulässige Zeichen/);
  assert.match(cs.validateParams("FILE_LIST", { path: "C:\\*.txt" }), /unzulässige Zeichen/);
  assert.equal(cs.validateParams("FILE_RENAME", { path: "C:\\a.txt", newName: "b.txt" }), null);
  assert.match(cs.validateParams("FILE_RENAME", { path: "C:\\a.txt", newName: "..\\b" }), /unzulässige Zeichen/);
  assert.equal(cs.validateParams("REG_LIST", { hive: "HKLM", path: "SOFTWARE\\Microsoft" }), null);
  assert.match(cs.validateParams("REG_LIST", { hive: "HKXX" }), /unzulässigen Wert/);
  assert.equal(cs.validateParams("REG_SET_VALUE", { hive: "HKLM", path: "SOFTWARE\\EMHA\\Test", name: "x", type: "REG_DWORD", data: "1" }), null);
  assert.equal(cs.COMMAND_TYPES.FILE_PUSH.dedicatedRoute, true);
  assert.equal(cs.COMMAND_TYPES.TERMINAL_OPEN.dedicatedRoute, true);
});

// Audit 2026-09-23: Schlüssel des Objekt-Prototyps sind keine Befehlstypen.
test("validateParams: constructor/__proto__/toString sind unbekannte Typen", () => {
  for (const t of ["constructor", "__proto__", "toString"]) {
    assert.match(cs.validateParams(t, {}), /Unbekannter Befehlstyp/);
  }
});

test("Zustandsübergänge folgen Kap. 103", () => {
  assert.equal(cs.canTransition("queued", "delivered"), true);
  assert.equal(cs.canTransition("delivered", "running"), true);
  assert.equal(cs.canTransition("delivered", "success"), true); // schneller Befehl ohne running
  assert.equal(cs.canTransition("running", "success"), true);
  assert.equal(cs.canTransition("running", "failed"), true);
  assert.equal(cs.canTransition("success", "running"), false);  // abgeschlossen ist final
  assert.equal(cs.canTransition("expired", "delivered"), false);
  assert.equal(cs.canTransition("queued", "cancelled"), true);
  // Seit Agent 2.7 erlaubt — aber nur, weil der AGENT es meldet (CANCEL_COMMAND hat den
  // Prozessbaum beendet). Die Abbrechen-Route setzt selbst weiterhin nur queued → cancelled.
  assert.equal(cs.canTransition("running", "cancelled"), true);
  assert.equal(cs.canTransition("success", "cancelled"), false);
  assert.equal(cs.canTransition("nonsense", "success"), false);
});

// --- Warnung als eigener Zustand (vorbereitet für die nächste signierte Agent-Version) --------

test("Warnung ist ein eigener, finaler Zustand — erreichbar aus delivered/running, nichts geht danach weiter", () => {
  assert.equal(cs.canTransition("delivered", "warning"), true);
  assert.equal(cs.canTransition("running", "warning"), true);
  assert.equal(cs.canTransition("warning", "running"), false);
  assert.equal(cs.canTransition("warning", "success"), false);
  assert.equal(cs.canTransition("queued", "warning"), false); // nur nach delivered/running, wie success/failed
});

test("normalizeResultStatus: ein altes 'failed' + Exitcode 1 bei einem Skript wird zur Warnung", () => {
  assert.equal(cs.normalizeResultStatus("RUN_SCRIPT", "failed", 1), "warning");
  // Exitcode 2 (Fehler laut Bibliothekskonvention) bleibt ein echter Fehlschlag.
  assert.equal(cs.normalizeResultStatus("RUN_SCRIPT", "failed", 2), "failed");
  // Ohne Exitcode (alte Zusatzinfo fehlt) nichts umbiegen — kein Rätselraten.
  assert.equal(cs.normalizeResultStatus("RUN_SCRIPT", "failed", null), "failed");
  // Andere Befehlstypen (von Hand eingegebenes PowerShell/CMD, Werkzeuge, ...): Exitcode 1 bleibt
  // ein echter Fehlschlag, die Bibliothekskonvention gilt nur für RUN_SCRIPT.
  assert.equal(cs.normalizeResultStatus("RUN_POWERSHELL", "failed", 1), "failed");
  assert.equal(cs.normalizeResultStatus("RUN_CMD", "failed", 1), "failed");
  assert.equal(cs.normalizeResultStatus("USER_MESSAGE", "failed", 1), "failed");
  // Ein neuer Agent, der schon direkt "warning" meldet: reines Durchreichen.
  assert.equal(cs.normalizeResultStatus("RUN_SCRIPT", "warning", 1), "warning");
  // success/running bleiben unangetastet.
  assert.equal(cs.normalizeResultStatus("RUN_SCRIPT", "success", 0), "success");
  assert.equal(cs.normalizeResultStatus("RUN_SCRIPT", "running", null), "running");
});

test("Parameter werden gegen den Katalog geprüft", () => {
  assert.equal(cs.validateParams("REBOOT", {}), null);
  assert.equal(cs.validateParams("RUN_INVENTORY", undefined), null);
  assert.equal(cs.validateParams("RESTART_SERVICE", { service: "Spooler" }), null);
  assert.match(cs.validateParams("RESTART_SERVICE", {}), /service/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "a; b" }), /Dienstname/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "Spooler", extra: 1 }), /Unbekannter Parameter/);
  assert.match(cs.validateParams("REBOOT", { force: true }), /Unbekannter Parameter/);
  assert.match(cs.validateParams("RUN_ANYTHING", {}), /Unbekannter Befehlstyp/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "x".repeat(81) }), /Dienstname/);
});

test("Versionsvergleich ist numerisch, nicht alphabetisch", () => {
  assert.equal(cs.compareVersions("1.10.0", "1.9.2"), 1);
  assert.equal(cs.compareVersions("2.0.0", "2.0.0"), 0);
  assert.equal(cs.compareVersions("1.2", "1.2.1"), -1);
});

test("Versionsstatus nach Kap. 153", () => {
  const m = { current_version: "1.5.0", recommended_version: "1.4.0", minimum_version: "1.2.0" };
  assert.equal(cs.versionStatus("1.5.0", m), "current");
  assert.equal(cs.versionStatus("1.6.0", m), "current");
  assert.equal(cs.versionStatus("1.4.2", m), "update_available");
  assert.equal(cs.versionStatus("1.3.0", m), "outdated");
  assert.equal(cs.versionStatus("1.1.9", m), "unsupported");
  assert.equal(cs.versionStatus("", m), "unsupported");
});

test("leere Matrix (frisch migriert) nennt jede Version current statt alles zu blockieren", () => {
  assert.equal(cs.versionStatus("1.3.0", { current_version: "", recommended_version: "", minimum_version: "1.0.0" }), "current");
});

// --- AP-4: Karenz für den running-Zombie ----------------------------------------------------

test("running darf ablaufen — der Übergang existiert und die Karenz ist gesetzt", () => {
  assert.equal(cs.canTransition("running", "expired"), true);
  assert.equal(Number.isInteger(cs.RUNNING_GRACE_MINUTES), true);
  // Länger als der längste Windows-Neustart, kürzer als ein Arbeitsvormittag.
  assert.equal(cs.RUNNING_GRACE_MINUTES >= 10 && cs.RUNNING_GRACE_MINUTES <= 60, true);
});

// --- AP-10: Redaktion der Befehlsausgabe ----------------------------------------------------

test("Redaktion entfernt unsere eigenen Token", () => {
  const out = cs.redactOutput("Fehler: Bearer emha_AbCdEf0123456789_-XyZabcdefgh abgelehnt");
  assert.equal(out.includes("emha_AbCdEf"), false);
  assert.match(out, /\[entfernt\]/);
  assert.match(out, /^Fehler: Bearer /);   // Kontext bleibt lesbar
});

test("Redaktion entfernt Kennwörter in allen üblichen Schreibweisen, lässt den Schlüssel stehen", () => {
  for (const line of [
    "password=Sommer2026!",
    "Passwort: Sommer2026!",
    "PWD=Sommer2026!",
    "token = abc123XYZ",
    "api_key: abc123XYZ",
    'Password="Sommer 2026"',
    "Server=sql01;User Id=sa;Password=Sommer2026!;",
    "net use X: \\\\srv\\share /P:Sommer2026!",
    "sqlcmd -S srv -U sa -p Sommer2026!",
  ]) {
    const out = cs.redactOutput(line);
    assert.equal(out.includes("Sommer2026!") || out.includes("abc123XYZ"), false, line);
    assert.match(out, /\[entfernt\]/, line);
  }
});

test("Redaktion entfernt lange base64-artige Blobs, aber keine Hex-Hashes und keine Pfade", () => {
  const blob = "QWxsZXMgR2VoZWltZTAxMjM0NTY3ODlhYmNkZWZnaGlqa2xtbm9w";
  assert.equal(cs.redactOutput(`key: ${blob}`).includes(blob), false);

  const hex = "a".repeat(20) + "0".repeat(44);           // 64 Zeichen, nur klein+Ziffern
  assert.equal(cs.redactOutput(`sha256 ${hex}`).includes(hex), true);
  const path = "C:\\Program Files\\EMHA\\Collector\\EmhaCollector.exe";
  assert.equal(cs.redactOutput(path), path);
});

test("Redaktion lässt gewöhnliche Ausgaben unverändert — sie soll nichts kaputt machen", () => {
  for (const line of [
    "Spooler neu gestartet",
    "Neustart in 30 s eingeleitet",
    "Inventar gesendet",
    "Messwerte: Exitcode 4",
    "Der Dienst 'W32Time' wurde erfolgreich gestartet.",
  ]) {
    assert.equal(cs.redactOutput(line), line, line);
  }
  assert.equal(cs.redactOutput(""), "");
  assert.equal(cs.redactOutput(null), "");
  assert.equal(cs.redactOutput(undefined), "");
});

// --- Agent-Ausbau 2026-09-23: Werkzeuge, Parameterarten, Ergebnisse ---------------------------

test("Werkzeug-Parameter: Zahlen, Auswahl, Text werden streng geprüft", () => {
  assert.equal(cs.validateParams("PROCESS_KILL", { pid: 1234 }), null);
  assert.equal(cs.validateParams("PROCESS_KILL", { pid: 1234, tree: true }), null);
  assert.match(cs.validateParams("PROCESS_KILL", { pid: "1234" }), /ganze Zahl/);
  assert.match(cs.validateParams("PROCESS_KILL", { pid: 0 }), /zu klein/);
  assert.match(cs.validateParams("PROCESS_KILL", { pid: 5, tree: "ja" }), /wahr oder falsch/);
  assert.equal(cs.validateParams("SERVICE_SET_STARTUP", { service: "Spooler", startup: "delayed" }), null);
  assert.match(cs.validateParams("SERVICE_SET_STARTUP", { service: "Spooler", startup: "boot" }), /unzulässigen Wert/);
  assert.equal(cs.validateParams("EVENTLOG_QUERY", { log: "System", level: "error", sinceHours: 24, max: 100 }), null);
  assert.equal(cs.validateParams("EVENTLOG_QUERY", { log: "Microsoft-Windows-PowerShell/Operational" }), null);
  assert.match(cs.validateParams("EVENTLOG_QUERY", { log: "System'] or 1=1" }), /unzulässige Zeichen/);
  assert.match(cs.validateParams("EVENTLOG_QUERY", { log: "System", text: "a\nb" }), /Steuerzeichen/);
  assert.match(cs.validateParams("EVENTLOG_QUERY", { log: "System", max: 5000 }), /zu groß/);
  assert.match(cs.validateParams("EVENTLOG_QUERY", {}), /log fehlt/);
});

test("neue Typen verlangen Agent 2.1, die alten vier bleiben bei 2.0", () => {
  assert.equal(cs.COMMAND_TYPES.REBOOT.minAgent, "2.0.0");
  assert.equal(cs.COMMAND_TYPES.SERVICE_LIST.minAgent, "2.1.0");
  for (const [type, def] of Object.entries(cs.COMMAND_TYPES)) {
    assert.ok(def.permission, `${type} ohne Recht`);
    assert.ok(["interactive", "job"].includes(def.lane), `${type} ohne Spur`);
  }
});

test("publicCatalog ist JSON-tauglich (keine RegExp) und enthält Label und Recht", () => {
  const cat = cs.publicCatalog();
  const round = JSON.parse(JSON.stringify(cat));
  assert.deepEqual(round, cat);
  assert.equal(cat.SERVICE_LIST.label, "Dienste anzeigen");
  assert.equal(cat.SERVICE_LIST.result, true);
  assert.equal("params" in cat.EVENTLOG_QUERY, false);
});

test("redactData redigiert Zeichenketten in Listen und begrenzt Tiefe und Schlüssel", () => {
  const out = cs.redactData({ processes: [{ name: "x.exe", commandLine: "x.exe --password Geheim123" }], __proto__: { a: 1 } });
  assert.match(out.processes[0].commandLine, /\[entfernt\]/);
  assert.doesNotMatch(out.processes[0].commandLine, /Geheim123/);
  let deep = {}; const root = deep;
  for (let i = 0; i < 20; i++) { deep.x = {}; deep = deep.x; }
  assert.doesNotThrow(() => cs.redactData(root));
  assert.equal(cs.redactData(Number.NaN), null);
  assert.equal(cs.redactData(() => 1), null);
});

// --- Signierte Befehle (Paket H2, Signaturformat v1 §5 und Festlegung §7.7) ---------------------
// Dieselbe Liste führt der Agent 2.8 fest (agent/Emha.Collector/Core/SignaturePolicy.cs, README §2.8):
// weicht sie ab, scheitern in enforce Befehle, die der Server unsigniert schickt — oder der Server
// verlangt Signaturen, die das Gerät gar nicht prüft. scripts/test/signature-agent-parity.test.js
// vergleicht zusätzlich mit der C#-Datei, sobald sie im Baum liegt.
const AGENT_ALWAYS = ["RUN_POWERSHELL", "RUN_CMD", "RUN_SCRIPT", "TERMINAL_OPEN",
  "FILE_PUSH", "FILE_MKDIR", "FILE_RENAME", "FILE_COPY", "FILE_MOVE", "FILE_DELETE",
  "REG_SET_VALUE", "REG_DELETE_VALUE", "REG_CREATE_KEY", "REG_DELETE_KEY", "REMOTE_INSTALL",
  // Agent 2.9 (Paket B): Programm starten, Aufgabe mit Befehl hinterlegen.
  "PROCESS_START", "TASK_CREATE", "TASK_RUN", "TASK_ENABLE", "TASK_DELETE",
  // Abgleich Nr. 32: lokale Konten ändern.
  "LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP"];
const AGENT_ON_SERVERS = ["REBOOT", "SHUTDOWN", "REBOOT_PROMPT"];

test("Signaturpflicht je Typ: genau die Liste des Agenten 2.8 (immer bzw. nur auf Servern)", () => {
  const always = Object.keys(cs.COMMAND_TYPES).filter((t) => cs.COMMAND_TYPES[t].signed === true).sort();
  const servers = Object.keys(cs.COMMAND_TYPES).filter((t) => cs.COMMAND_TYPES[t].signed === "server").sort();
  assert.deepEqual(always, [...AGENT_ALWAYS].sort());
  assert.deepEqual(servers, [...AGENT_ON_SERVERS].sort());
  for (const [t, d] of Object.entries(cs.COMMAND_TYPES)) {
    assert.ok([true, "server", false].includes(d.signed), `${t}: signed muss true, "server" oder false sein`);
  }
  // Ausdrücklich NICHT pflichtig (README §2.8): Katalog-Installationen, LAPS/BitLocker, Deinstallation, Lesen.
  for (const t of ["WINGET_INSTALL", "LAPS_ROTATE", "BITLOCKER_BACKUP", "UNINSTALL_AGENT", "RUN_INVENTORY", "FILE_LIST", "REG_LIST", "RESTART_SERVICE", "CANCEL_COMMAND", "REMOTE_RESET"]) {
    assert.equal(cs.COMMAND_TYPES[t].signed, false, t);
  }
});

test("signatureRequired: Server-Typen nur auf Servern, unbekannte Typen nie", () => {
  assert.equal(cs.signatureRequired("RUN_POWERSHELL", false), true);
  assert.equal(cs.signatureRequired("REBOOT", false), false);
  assert.equal(cs.signatureRequired("REBOOT", true), true);
  assert.equal(cs.signatureRequired("REBOOT_PROMPT", true), true);
  assert.equal(cs.signatureRequired("RUN_INVENTORY", true), false);
  assert.equal(cs.signatureRequired("GIBT_ES_NICHT", true), false);
  assert.equal(cs.signatureKind("RUN_SCRIPT"), "script");
  assert.equal(cs.signatureKind("RUN_CMD"), "command");
  assert.equal(cs.SIGNED_MIN_AGENT, "2.8.0");
  assert.equal(cs.publicCatalog().REBOOT.signed, "server");
  assert.equal(cs.publicCatalog().RUN_CMD.signed, true);
  assert.equal(cs.publicCatalog().RUN_INVENTORY.signed, false);
});

test("Zustand awaiting_signature: nicht zustellbar, nur nach queued/held (Signatur) oder cancelled/expired", () => {
  assert.equal(cs.canTransition("awaiting_signature", "queued"), true);
  assert.equal(cs.canTransition("awaiting_signature", "held"), true);
  assert.equal(cs.canTransition("awaiting_signature", "cancelled"), true);
  assert.equal(cs.canTransition("awaiting_signature", "expired"), true);
  assert.equal(cs.canTransition("awaiting_signature", "delivered"), false);
  assert.equal(cs.canTransition("awaiting_signature", "running"), false);
  assert.equal(cs.canTransition("queued", "awaiting_signature"), false);
  assert.equal(cs.AGENT_RESULT_STATUSES.includes("awaiting_signature"), false);
});
