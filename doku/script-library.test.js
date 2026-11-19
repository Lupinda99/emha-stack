// Tests für script-library.js: Schema von index.json, Bijektion Datei<->Eintrag, Pflichtkopf-
// und Exit-Code-Konvention der *.ps1 (Textprüfung — PowerShell selbst ist im Testcontainer nicht
// verfügbar, ein echter Syntax-Parse lief einmalig manuell gegen mcr.microsoft.com/powershell,
// siehe Bericht), verbotene Muster, Versionsvergleich. Läuft ohne Datenbank/Docker mit
// node --test.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const library = require("./rmm/script-library");

const DIR = library.DIR;

// --- die echte Bibliothek -----------------------------------------------------------------------

test("die echte Bibliothek lädt ohne Fehler (Schema, Bijektion, Prüfung durch scripts.js)", () => {
  library.resetCache();
  const items = library.load();
  assert.ok(Array.isArray(items));
  assert.ok(items.length >= 15 && items.length <= 40, `15-40 Bausteine erwartet, ${items.length} gefunden`);
});

test("jede id ist eindeutig, klein geschrieben und kebab-case", () => {
  const items = library.load();
  const ids = items.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "keine doppelten ids");
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9-]{1,59}$/, id);
});

test("jede Kategorie, jeder Name und jede Beschreibung ist gesetzt", () => {
  for (const e of library.load()) {
    assert.ok(e.name && e.name.trim(), `${e.id}: name fehlt`);
    assert.ok(e.category && e.category.trim(), `${e.id}: category fehlt`);
    assert.ok(e.description && e.description.trim().length > 10, `${e.id}: description zu kurz`);
    assert.ok(e.requiredRights, `${e.id}: requiredRights fehlt`);
    assert.ok(e.estimatedRuntime, `${e.id}: estimatedRuntime fehlt`);
    assert.ok(e.minWindowsVersion, `${e.id}: minWindowsVersion fehlt`);
    assert.equal(typeof e.changesSystem, "boolean", `${e.id}: changesSystem muss ein Bool sein`);
  }
});

test("jede Datei im Ordner steht in index.json und umgekehrt (unabhängig vom Lader per fs geprüft)", () => {
  const index = JSON.parse(fs.readFileSync(path.join(DIR, "index.json"), "utf8"));
  const filesInIndex = new Set(index.map((e) => e.file));
  const filesOnDisk = new Set(fs.readdirSync(DIR).filter((f) => f.endsWith(".ps1")));
  assert.deepEqual([...filesOnDisk].filter((f) => !filesInIndex.has(f)).sort(), [], "Datei ohne Indexeintrag");
  assert.deepEqual([...filesInIndex].filter((f) => !filesOnDisk.has(f)).sort(), [], "Indexeintrag ohne Datei");
  assert.equal(filesInIndex.size, index.length, "ein Dateiname wird von mehreren Einträgen referenziert");
});

// --- Pflichtkopf und Exit-Code-Konvention --------------------------------------------------------

const REQUIRED_MARKERS = [
  { label: "#Requires -Version 5.1", re: /^#Requires -Version 5\.1/m },
  { label: "strikte Fehlerbehandlung ($ErrorActionPreference = 'Stop')", re: /\$ErrorActionPreference\s*=\s*'Stop'/ },
  { label: "try-Block", re: /\btry\s*\{/ },
  { label: "catch-Block", re: /\bcatch\s*\{/ },
  { label: "kurzes ERGEBNIS: in der Ausgabe", re: /ERGEBNIS:/ },
  { label: "Exit-Code-Konvention im Kopf dokumentiert", re: /Exit 0 = OK.*1 = Warnung.*2 = Fehler/ },
  { label: "mindestens ein exit-Aufruf", re: /\bexit\s+(\$|\d)/ },
];

for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith(".ps1"))) {
  test(`${file}: Pflichtkopf und Konvention vollständig`, () => {
    const body = fs.readFileSync(path.join(DIR, file), "utf8");
    for (const m of REQUIRED_MARKERS) {
      assert.match(body, m.re, `${file}: fehlt — ${m.label}`);
    }
  });
}

test("jede .ps1 hat im letzten catch-Block einen exit-Aufruf mit gültigem Code (0/1/2)", () => {
  // Meist "exit 2" (unerwarteter Fehler) — ein Skript darf einen erwartbaren, harmlosen
  // Ausnahmefall (z. B. "BitLocker-Cmdlet auf dieser Windows-Edition nicht vorhanden") bewusst
  // als Warnung (1) statt als Fehler (2) werten. Verboten ist nur ein fehlender/ungültiger Code.
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith(".ps1"))) {
    const body = fs.readFileSync(path.join(DIR, file), "utf8");
    const catchBlock = body.slice(body.lastIndexOf("catch"));
    assert.match(catchBlock, /exit [012]\b/, `${file}: catch-Block ohne gültigen exit-Code`);
  }
});

// --- verbotene Muster -----------------------------------------------------------------------------

test("keine verbotene Anweisung in irgendeinem Bibliotheksskript (Netzwerk, dynamisches Ausführen, Klartext-Kennwort)", () => {
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith(".ps1"))) {
    const body = fs.readFileSync(path.join(DIR, file), "utf8");
    const hits = library.checkForbidden(body);
    assert.deepEqual(hits, [], `${file}: verbotenes Muster gefunden: ${hits.join(", ")}`);
  }
});

test("checkForbidden erkennt tatsächlich, was es soll (positiver Test gegen synthetischen Text)", () => {
  assert.deepEqual(library.checkForbidden("Invoke-WebRequest https://example.com"), ["Invoke-WebRequest"]);
  assert.deepEqual(library.checkForbidden("iwr https://example.com"), ["iwr (Alias)"]);
  assert.deepEqual(library.checkForbidden("curl https://example.com"), ["curl"]);
  assert.deepEqual(library.checkForbidden("wget https://example.com"), ["wget"]);
  assert.deepEqual(library.checkForbidden("(New-Object Net.WebClient).DownloadString('x')"), ["DownloadString/DownloadFile"]);
  assert.deepEqual(library.checkForbidden("Invoke-Expression $x"), ["Invoke-Expression"]);
  assert.deepEqual(library.checkForbidden("iex $x"), ["iex (Alias)"]);
  assert.deepEqual(library.checkForbidden('$password = "geheim123"'), ["Klartext-Kennwort (Zuweisung)"]);
  assert.deepEqual(library.checkForbidden("Write-Output 'ganz normaler Text ohne irgendwas'"), []);
  // "Expression" im Kommentar allein loest nicht an (Wortgrenze):
  assert.deepEqual(library.checkForbidden("# regulaerer Ausdruck (regular expression)"), []);
});

test("keine destruktive Aktion ohne den Apply-Schalter — jedes changesSystem:true-Skript liest einen Apply-Parameter", () => {
  for (const e of library.load()) {
    if (!e.changesSystem) continue;
    const hasApplyParam = (e.parameters || []).some((p) => p.name === "Apply" && p.type === "boolean");
    assert.ok(hasApplyParam, `${e.id}: changesSystem=true, aber kein boolescher Apply-Parameter deklariert`);
    const body = fs.readFileSync(path.join(DIR, e.file), "utf8");
    assert.match(body, /\$Apply\b/, `${e.id}: $Apply wird im Skripttext gar nicht gelesen`);
  }
});

// --- Versionsvergleich -----------------------------------------------------------------------------

test("isOutdated: nur wenn beide Werte ganze Zahlen sind und die aktuelle größer ist", () => {
  assert.equal(library.isOutdated(1, 2), true);
  assert.equal(library.isOutdated(2, 2), false);
  assert.equal(library.isOutdated(3, 2), false);
  assert.equal(library.isOutdated(undefined, 2), false);
  assert.equal(library.isOutdated(null, 2), false);
  assert.equal(library.isOutdated(1, undefined), false);
  assert.equal(library.isOutdated(1.5, 2), false);
});

// --- Fehlerpfade: eine Fixture-Bibliothek mit absichtlichen Fehlern --------------------------------

function withFixtureDir(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-scriptlib-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content, "utf8");
    }
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const MINIMAL_PS1 = "#Requires -Version 5.1\nWrite-Output 'ERGEBNIS: OK'\nexit 0\n";

test("loadRaw wirft bei doppelter id", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([
        { id: "ab", name: "A", file: "a.ps1", version: 1, language: "powershell" },
        { id: "ab", name: "A2", file: "b.ps1", version: 1, language: "powershell" },
      ]),
      "a.ps1": MINIMAL_PS1,
      "b.ps1": MINIMAL_PS1,
    },
    (dir) => assert.throws(() => library.loadRaw(dir), /doppelte id/)
  );
});

test("loadRaw wirft bei fehlender Datei", () => {
  withFixtureDir(
    { "index.json": JSON.stringify([{ id: "ab", name: "A", file: "fehlt.ps1", version: 1, language: "powershell" }]) },
    (dir) => assert.throws(() => library.loadRaw(dir), /fehlt im Ordner/)
  );
});

test("loadRaw wirft bei Datei ohne Indexeintrag", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([{ id: "ab", name: "A", file: "a.ps1", version: 1, language: "powershell" }]),
      "a.ps1": MINIMAL_PS1,
      "verwaist.ps1": MINIMAL_PS1,
    },
    (dir) => assert.throws(() => library.loadRaw(dir), /ohne Indexeintrag/)
  );
});

test("loadRaw wirft bei verbotenem Muster im Skripttext", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([{ id: "ab", name: "A", file: "a.ps1", version: 1, language: "powershell" }]),
      "a.ps1": "#Requires -Version 5.1\nInvoke-WebRequest https://example.com\nexit 0\n",
    },
    (dir) => assert.throws(() => library.loadRaw(dir), /verbotenes Muster/)
  );
});

test("loadRaw wirft, wenn scripts.validateVersionInput den Text ablehnt (z. B. unbekannte Sprache)", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([{ id: "ab", name: "A", file: "a.ps1", version: 1, language: "bash" }]),
      "a.ps1": MINIMAL_PS1,
    },
    (dir) => assert.throws(() => library.loadRaw(dir), /Unbekannte Sprache/)
  );
});

test("loadRaw wirft bei ungültiger id (Großbuchstaben/Leerzeichen)", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([{ id: "Groß Id", name: "A", file: "a.ps1", version: 1, language: "powershell" }]),
      "a.ps1": MINIMAL_PS1,
    },
    (dir) => assert.throws(() => library.loadRaw(dir), /ungültige id/)
  );
});

test("loadRaw wirft bei version < 1 oder nicht-ganzzahlig", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([{ id: "ab", name: "A", file: "a.ps1", version: 0, language: "powershell" }]),
      "a.ps1": MINIMAL_PS1,
    },
    (dir) => assert.throws(() => library.loadRaw(dir), /version muss/)
  );
});

test("loadRaw akzeptiert eine saubere Minimal-Bibliothek", () => {
  withFixtureDir(
    {
      "index.json": JSON.stringify([
        { id: "sauber", name: "Sauberes Skript", category: "Test", description: "Nur zum Testen.", file: "sauber.ps1", version: 3, language: "powershell", requiredRights: "Standardbenutzer", estimatedRuntime: "kurz", minWindowsVersion: "Windows 10", changesSystem: false },
      ]),
      "sauber.ps1": MINIMAL_PS1,
    },
    (dir) => {
      const items = library.loadRaw(dir);
      assert.equal(items.length, 1);
      assert.equal(items[0].version, 3);
      assert.equal(items[0].category, "Test");
    }
  );
});
