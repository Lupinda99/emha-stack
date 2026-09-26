"use strict";
// Tiefe-Runde 2026-09-26 (Audit A6): Verlauf gepuffert/asynchron statt synchron je Prüfung,
// Wochen-Digest mit gespeichertem letzten Lauf, Watchlist-Knöpfe ohne Doppelwirkung.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHistoryStore } = require("../lib/history-store");
const { createDigestSchedule, isDue, WEEK_MS } = require("../lib/digest-schedule");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lookup-a6-"));

test("history-store: paralleles Anhängen verliert nichts, Kappung auf maxEntries, flush schreibt", async () => {
  const file = path.join(tmpDir(), "history.json");
  fs.writeFileSync(file, JSON.stringify([{ id: "alt" }]));
  const store = createHistoryStore({ file, maxEntries: 5, debounceMs: 10_000 });
  await Promise.all(Array.from({ length: 4 }, (_, i) => Promise.resolve().then(() => store.append({ id: `n${i}` }))));
  assert.equal(store.all().length, 5);
  assert.equal(store.all()[4].id, "alt");
  store.append({ id: "n4" });
  assert.equal(store.all().length, 5, "gekappt");
  // Noch nicht geschrieben (Debounce), erst flush schreibt.
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).length, 1);
  await store.flush();
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(onDisk.map((e) => e.id), ["n4", "n3", "n2", "n1", "n0"]);
  assert.equal(store.find("n2").id, "n2");
  assert.equal(store.find("fehlt"), null);
});

test("history-store: kaputte oder fehlende Datei ergibt leere Liste", async () => {
  const dir = tmpDir();
  const broken = path.join(dir, "broken.json");
  fs.writeFileSync(broken, "{kaputt");
  assert.deepEqual(createHistoryStore({ file: broken }).all(), []);
  const missing = createHistoryStore({ file: path.join(dir, "fehlt.json"), debounceMs: 1 });
  missing.append({ id: "x" });
  await missing.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "fehlt.json"), "utf8"))[0].id, "x");
});

test("digest: isDue", () => {
  assert.equal(isDue(undefined, 1000), false);
  assert.equal(isDue(0, WEEK_MS - 1), false);
  assert.equal(isDue(0, WEEK_MS), true);
});

test("digest: erster Start merkt den Beginn, nach einer Woche läuft er — auch über einen Neustart hinweg", async () => {
  const file = path.join(tmpDir(), "digest-state.json");
  let clock = 1_000_000;
  let runs = 0;
  const make = () => createDigestSchedule({ file, run: async () => { runs++; }, now: () => clock });
  assert.equal(await make().checkAndRun(), false);
  assert.equal(runs, 0);
  clock += WEEK_MS - 1;
  // „Neustart": neue Instanz, gleicher Zustand auf dem Volume
  assert.equal(await make().checkAndRun(), false);
  clock += 1;
  assert.equal(await make().checkAndRun(), true);
  assert.equal(runs, 1);
  assert.equal(await make().checkAndRun(), false, "direkt danach nicht noch einmal");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).lastDigestAt, clock);
});

test("digest: ein Fehlschlag zählt als Lauf und wird vermerkt", async () => {
  const file = path.join(tmpDir(), "digest-state.json");
  fs.writeFileSync(file, JSON.stringify({ lastDigestAt: 0 }));
  const sched = createDigestSchedule({ file, run: async () => { throw new Error("kaputt"); }, now: () => WEEK_MS, log: { error() {} } });
  assert.equal(await sched.checkAndRun(), true);
  const s = sched.state();
  assert.equal(s.lastDigestAt, WEEK_MS);
  assert.equal(s.lastError, "kaputt");
});

test("Watchlist-UI: Bericht-Handler nur an .wl-report-btn, Entfernen mit stackDialog-Rückfrage", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.doesNotMatch(src, /querySelectorAll\("\.wl-digest-btn"\)/, "die Stilklasse darf keinen Bericht-Handler mehr tragen");
  assert.match(src, /querySelectorAll\("\.wl-report-btn"\)/);
  assert.match(src, /class="btn btn-ghost wl-digest-btn wl-to-status"/);
  const removeBlock = src.slice(src.indexOf('querySelectorAll(".wl-remove")'), src.indexOf('querySelectorAll(".wl-report-btn")'));
  assert.match(removeBlock, /stackDialog\.confirm\(/);
});

test("Server: Digest-Zeitplan persistiert, Verlauf über history-store, DELETE mit Papierkorb-Prüfung", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /createDigestSchedule\(\{ file: path\.join\(DATA_DIR, "digest-state\.json"\)/);
  assert.doesNotMatch(src, /setInterval\(\(\) => runWeeklyDigests\(\)/);
  assert.match(src, /createHistoryStore\(\{ file: HISTORY_FILE/);
  assert.doesNotMatch(src, /fs\.writeFileSync\(tmp, JSON\.stringify\(list\)\);\n  fs\.renameSync\(tmp, HISTORY_FILE\)/);
  assert.match(src, /app\.delete\("\/api\/watchlist\/:id", async \(req, res\) => \{[\s\S]{0,300}guardTrashedEntry\(req\.params\.id, res\)/);
  assert.match(src, /timeZone: "Europe\/Berlin"/);
});

test("L-R1: erster Start mit firstRunDelayMs — erster Lauf nach 10 min statt nach einer Woche", async () => {
  const file = path.join(tmpDir(), "digest-state.json");
  let clock = 5_000_000_000;
  let runs = 0;
  const sched = createDigestSchedule({ file, run: async () => { runs++; }, now: () => clock, firstRunDelayMs: 10 * 60 * 1000 });
  assert.equal(await sched.checkAndRun(), false);
  clock += 10 * 60 * 1000 - 1;
  assert.equal(await sched.checkAndRun(), false);
  clock += 1;
  assert.equal(await sched.checkAndRun(), true);
  assert.equal(runs, 1);
  clock += 60 * 60 * 1000;
  assert.equal(await sched.checkAndRun(), false, "danach wieder wöchentlich");
});
