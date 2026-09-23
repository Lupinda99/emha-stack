// Tests für command-state.js — Katalog, Zustandsautomat, Versionsvergleich.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const cs = require("./command-state");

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
  assert.equal(cs.canTransition("running", "cancelled"), false); // läuft schon
  assert.equal(cs.canTransition("nonsense", "success"), false);
});

test("Parameter werden gegen den Katalog geprüft", () => {
  assert.equal(cs.validateParams("REBOOT", {}), null);
  assert.equal(cs.validateParams("RUN_INVENTORY", undefined), null);
  assert.equal(cs.validateParams("RESTART_SERVICE", { service: "Spooler" }), null);
  assert.match(cs.validateParams("RESTART_SERVICE", {}), /service/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "a; b" }), /Dienstname/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "Spooler", extra: 1 }), /Unbekannter Parameter/);
  assert.match(cs.validateParams("REBOOT", { force: true }), /Unbekannter Parameter/);
  assert.match(cs.validateParams("RUN_POWERSHELL", {}), /Unbekannter Befehlstyp/);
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
