const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createPrintLog, MAX_ENTRIES } = require("../lib/printLog");

function tempLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-printlog-test-"));
  return createPrintLog(path.join(dir, "print-log.json"));
}

// Wie tempLog(), gibt aber zusätzlich den Dateipfad zurück -- für Tests, die die Datei direkt
// anfassen müssen (kaputte Datei simulieren, den ".corrupt-…"-Ableger prüfen).
function tempLogWithPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-printlog-test-"));
  const filePath = path.join(dir, "print-log.json");
  return { log: createPrintLog(filePath), filePath };
}

test("list() on a store with no file yet returns an empty array", () => {
  const log = tempLog();
  assert.deepEqual(log.list(), []);
});

test("record() requires user/type/count, refuses count < 1", () => {
  const log = tempLog();
  assert.throws(() => log.record({ user: "", type: "asset", count: 3 }), /erforderlich/);
  assert.throws(() => log.record({ user: "jmueller", type: "", count: 3 }), /erforderlich/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 0 }), /erforderlich/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1.5 }), /erforderlich/);
});

test("record() + list(): neueste zuerst, mit id/ts", () => {
  const log = tempLog();
  log.record({ user: "jmueller", type: "asset", count: 5, firstValue: "INV-1", lastValue: "INV-5" });
  log.record({ user: "akeller", type: "wifi", count: 1, customerName: "Kunde AG", customerCentralId: "c1" });
  const list = log.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].user, "akeller", "neuester Eintrag zuerst");
  assert.equal(list[0].customerName, "Kunde AG");
  assert.equal(list[0].customerCentralId, "c1");
  assert.ok(list[0].id);
  assert.ok(list[0].ts);
  assert.equal(list[1].firstValue, "INV-1");
  assert.equal(list[1].lastValue, "INV-5");
});

test("list() filtert optional nach customerCentralId", () => {
  const log = tempLog();
  log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "c1" });
  log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "c2" });
  log.record({ user: "jmueller", type: "asset", count: 1 });
  assert.equal(log.list({ customerCentralId: "c1" }).length, 1);
  assert.equal(log.list({ customerCentralId: "c1" })[0].customerCentralId, "c1");
});

test("Ringpuffer: nach MAX_ENTRIES fliegen die aeltesten Eintraege raus", () => {
  const log = tempLog();
  for (let i = 0; i < MAX_ENTRIES + 10; i++) {
    log.record({ user: "jmueller", type: "asset", count: 1, firstValue: `n${i}` });
  }
  const all = log.list({ limit: MAX_ENTRIES });
  assert.equal(all.length, MAX_ENTRIES);
  assert.equal(all[0].firstValue, `n${MAX_ENTRIES + 9}`, "neuester Eintrag");
  assert.equal(all[all.length - 1].firstValue, "n10", "die ersten 10 sind rausgefallen");
});

// Review-Nachbesserung (Bauregel 16): statt lautlos zu kürzen, lehnt record() eine zu lange oder
// falsch geformte customerCentralId/customerName/firstValue/lastValue jetzt ab -- sonst könnte
// über viele Aufrufe hinweg beliebig viel Text im Ringpuffer landen (bis zu ~1 GB bei 1000
// Einträgen à 1 MB, dem express.json-Limit einer einzelnen Anfrage).
test("record() lehnt eine zu lange customerName/firstValue/lastValue ab (>200 Zeichen), 200 sind noch erlaubt", () => {
  const log = tempLog();
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1, customerName: "y".repeat(201) }), /customerName.*200 Zeichen/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1, firstValue: "x".repeat(201) }), /firstValue.*200 Zeichen/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1, lastValue: "x".repeat(201) }), /lastValue.*200 Zeichen/);
  assert.equal(tempLog().list().length, 0, "eine abgelehnte Zeile wird nicht gespeichert");

  const log2 = tempLog();
  log2.record({ user: "jmueller", type: "asset", count: 1, customerName: "y".repeat(200) });
  assert.equal(log2.list()[0].customerName.length, 200, "genau 200 Zeichen sind erlaubt");
});

test("record() lehnt eine ungültig geformte customerCentralId ab, erlaubt kurze ID-artige Werte", () => {
  const log = tempLog();
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "a".repeat(65) }), /customerCentralId/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "c 1; DROP TABLE" }), /customerCentralId/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "../../etc/passwd" }), /customerCentralId/);
  assert.equal(log.list().length, 0);

  log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "c-1" });
  log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "a".repeat(64) });
  assert.equal(log.list().length, 2, "kurze, ID-artige Werte (auch genau 64 Zeichen) bleiben erlaubt");
});

// Review-Nachbesserung: eine kaputte Datei darf das Protokoll nicht dauerhaft lahmlegen.
test("eine kaputte JSON-Datei wird beiseitegelegt (print-log.json.corrupt-<ts>), list() liefert leer statt zu werfen", () => {
  const { log, filePath } = tempLogWithPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "{ das ist kein gueltiges JSON");

  assert.deepEqual(log.list(), [], "liest sich nicht kaputt, sondern faengt leer an");

  const dir = fs.readdirSync(path.dirname(filePath));
  const corrupted = dir.filter((f) => f.startsWith("print-log.json.corrupt-"));
  assert.equal(corrupted.length, 1, "genau eine beiseitegelegte Fassung");
  assert.match(fs.readFileSync(path.join(path.dirname(filePath), corrupted[0]), "utf8"), /das ist kein gueltiges JSON/, "der kaputte Inhalt bleibt erhalten, nichts wird ueberschrieben");
  assert.equal(fs.existsSync(filePath), false, "die kaputte Datei liegt nicht mehr unter dem alten Namen");

  // Und das Protokoll funktioniert danach ganz normal weiter (neue Datei).
  log.record({ user: "jmueller", type: "asset", count: 1, firstValue: "INV-1" });
  assert.equal(log.list().length, 1);
});

test("eine JSON-Datei mit gueltigem Inhalt, der aber kein Array ist, wird ebenfalls beiseitegelegt", () => {
  const { log, filePath } = tempLogWithPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ nicht: "ein array" }));
  assert.deepEqual(log.list(), []);
  const corrupted = fs.readdirSync(path.dirname(filePath)).filter((f) => f.startsWith("print-log.json.corrupt-"));
  assert.equal(corrupted.length, 1);
});
