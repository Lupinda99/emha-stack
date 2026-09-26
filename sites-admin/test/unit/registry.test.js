"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isValidSlug, loadRegistry, getEntry, saveRegistry, withRegistry, cleanupStaleTmp, RegistryCorruptError } = require("../../lib/registry");

test("isValidSlug accepts lowercase alnum and hyphen", () => {
  assert.equal(isValidSlug("kunde-xy"), true);
  assert.equal(isValidSlug("kunde123"), true);
  assert.equal(isValidSlug("a1"), true);
  assert.equal(isValidSlug("a".repeat(63)), true);
});

test("isValidSlug rejects uppercase, dots, empty, traversal, too short/long, leading hyphen", () => {
  assert.equal(isValidSlug("Kunde"), false);
  assert.equal(isValidSlug("kunde.xy"), false);
  assert.equal(isValidSlug(""), false);
  assert.equal(isValidSlug("a"), false);
  assert.equal(isValidSlug("-kunde"), false);
  assert.equal(isValidSlug("../etc"), false);
  assert.equal(isValidSlug("a".repeat(64)), false);
  assert.equal(isValidSlug(undefined), false);
});

test("isValidSlug rejects __proto__; getEntry filters inherited keys like constructor", () => {
  assert.equal(isValidSlug("__proto__"), false);
  const registry = { kunde: { label: "K" } };
  assert.equal(getEntry(registry, "__proto__"), null);
  assert.equal(getEntry(registry, "constructor"), null);
  assert.equal(getEntry(registry, "hasownproperty"), null);
  assert.deepEqual(getEntry(registry, "kunde"), { label: "K" });
  assert.equal(getEntry(registry, "fehlt"), null);
});

test("loadRegistry returns empty object only when the file is legitimately missing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  assert.deepEqual(loadRegistry(dir), {});
});

// A7-Audit (hohes Schadenspotenzial): loadRegistry gab frueher bei jedem Lese-/Parse-Fehler still
// {} zurueck. Der naechste Schreibvorgang haette dann alle Kundenwebsites bis auf eine geloescht.
// Ein kaputter Zustand muss AUFFALLEN (werfen), nicht als "leere Registry" durchgehen.
test("loadRegistry throws RegistryCorruptError on invalid JSON, wrong shape, or unreadable file — never silently {}", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  fs.writeFileSync(path.join(dir, "registry.json"), "not json");
  assert.throws(() => loadRegistry(dir), RegistryCorruptError);
  fs.writeFileSync(path.join(dir, "registry.json"), "[]");
  assert.throws(() => loadRegistry(dir), RegistryCorruptError);
  fs.writeFileSync(path.join(dir, "registry.json"), "42");
  assert.throws(() => loadRegistry(dir), RegistryCorruptError);
  fs.writeFileSync(path.join(dir, "registry.json"), "null");
  assert.throws(() => loadRegistry(dir), RegistryCorruptError);
  // Eine RegistryCorruptError traegt .status = 503, damit Aufrufer "kaputt" von "fehlt"
  // unterscheiden koennen, ohne die Fehlerklasse selbst zu kennen.
  try {
    loadRegistry(dir);
    assert.fail("haette werfen muessen");
  } catch (err) {
    assert.equal(err.status, 503);
  }
});

test("saveRegistry writes atomically and loadRegistry reads it back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  const data = { kunde1: { label: "Kunde 1", createdAt: "2026-09-17T00:00:00.000Z", passwordHash: null } };
  saveRegistry(dir, data);
  assert.deepEqual(loadRegistry(dir), data);
  const leftoverTmp = fs.readdirSync(dir).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftoverTmp, []);
});

// A7-Audit: Sperre gegen parallele Schreiber. Ohne sie kann ein "lost update" entstehen, wenn
// zwei Schreibvorgaenge sich ueberlappen (laden, warten, speichern).
test("withRegistry serializes overlapping read-modify-write cycles (no lost update)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  saveRegistry(dir, {});
  // Zwei "gleichzeitige" Schreiber, die je einen eigenen Schluessel setzen. Ohne Sperre wuerde
  // der zweite (schneller fertige) Schreiber den ersten beim Speichern ueberschreiben, weil beide
  // von derselben, vor dem Warten geladenen Kopie ausgehen wuerden.
  const slow = withRegistry(dir, async (registry) => {
    await new Promise((r) => setTimeout(r, 30));
    registry.langsam = { label: "Langsam" };
  });
  const fast = withRegistry(dir, (registry) => {
    registry.schnell = { label: "Schnell" };
  });
  await Promise.all([slow, fast]);
  const result = loadRegistry(dir);
  assert.deepEqual(Object.keys(result).sort(), ["langsam", "schnell"]);
});

test("withRegistry does not save when the mutator throws", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  saveRegistry(dir, { vorhanden: { label: "V" } });
  await assert.rejects(
    withRegistry(dir, (registry) => {
      registry.neu = { label: "wird nicht gespeichert" };
      throw new Error("abgelehnt");
    }),
    /abgelehnt/
  );
  assert.deepEqual(loadRegistry(dir), { vorhanden: { label: "V" } });
});

test("withRegistry loads a FRESH registry for each mutator, never a stale snapshot from before a wait", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  saveRegistry(dir, {});
  const first = withRegistry(dir, async (registry) => {
    registry.a = { label: "A" };
    await new Promise((r) => setTimeout(r, 20));
    // Zum Zeitpunkt dieses Schreibens hat "second" laengst fertig gewartet und wartet in der
    // Warteschlange -- es darf aber erst NACH diesem Speichern laden, nie vorher.
  });
  await first;
  const second = await withRegistry(dir, (registry) => {
    // Sieht "a" aus dem ersten Zyklus, weil es frisch von der Platte laedt statt eine alte
    // In-Memory-Kopie zu benutzen.
    assert.ok(Object.hasOwn(registry, "a"));
    registry.b = { label: "B" };
  });
  const result = loadRegistry(dir);
  assert.deepEqual(Object.keys(result).sort(), ["a", "b"]);
});

// Review-Nachbesserung (MITTEL): vor jedem Schreiben ein Backup des noch gültigen alten Stands,
// gedeckelt auf die letzten drei.
test("saveRegistry sichert den bisherigen Stand als .bak-<Zeitstempel> vor jedem Schreiben, hoechstens die letzten drei", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  // Erstes Schreiben: es gibt noch keine Datei -> kein Backup.
  saveRegistry(dir, { v: 1 });
  let baks = fs.readdirSync(dir).filter((f) => f.includes(".bak-"));
  assert.equal(baks.length, 0, "kein Backup, wenn vorher noch keine Datei existierte");

  for (let i = 2; i <= 6; i++) saveRegistry(dir, { v: i });
  baks = fs.readdirSync(dir).filter((f) => f.includes(".bak-"));
  assert.ok(baks.length <= 3, `hoechstens 3 Backups, gefunden: ${baks.length}`);
  assert.ok(baks.length >= 1, "mindestens ein Backup nach mehreren Schreibvorgaengen");
  // Der aktuelle Stand (v: 6) ist die echte Datei, keines der Backups darf ihn ueberschreiben.
  assert.equal(loadRegistry(dir).v, 6);
});

test("saveRegistry laesst keine .tmp-Datei liegen, auch nach mehreren Schreibvorgaengen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  saveRegistry(dir, { a: 1 });
  saveRegistry(dir, { a: 2 });
  const leftoverTmp = fs.readdirSync(dir).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftoverTmp, []);
});

// Review-Nachbesserung (MITTEL): eine liegen gebliebene .tmp-Datei von einem Absturz mitten in
// saveRegistry() (zwischen Schreiben und rename) wird beim Start aufgeraeumt.
test("cleanupStaleTmp entfernt liegen gebliebene .tmp-Dateien, laesst registry.json und Backups unberuehrt", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  saveRegistry(dir, { echt: true });
  fs.writeFileSync(path.join(dir, "registry.json.tmp-12345-999"), "halb geschrieben");
  fs.writeFileSync(path.join(dir, "registry.json.bak-111"), "{}");

  cleanupStaleTmp(dir);

  const remaining = fs.readdirSync(dir);
  assert.ok(!remaining.some((f) => f.includes(".tmp-")), "keine .tmp-Datei mehr");
  assert.ok(remaining.includes("registry.json"), "registry.json bleibt unberuehrt");
  assert.ok(remaining.includes("registry.json.bak-111"), "Backups bleiben unberuehrt");
  assert.deepEqual(loadRegistry(dir), { echt: true });
});

test("cleanupStaleTmp ist ein No-Op, wenn das Verzeichnis noch gar nicht existiert", () => {
  const dir = path.join(os.tmpdir(), `sites-admin-nichtvorhanden-${Date.now()}`);
  assert.doesNotThrow(() => cleanupStaleTmp(dir));
});
