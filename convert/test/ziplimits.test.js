// F1 (Audit-Nachprüfung 2026-12-02): eine xlsx unter 1 MB, die entpackt mehrere hundert MB groß
// ist, brachte den convert-Prozess per OOM zum Absturz (ExcelJS/JSZip entpacken alles in den
// Speicher). Die Grenze greift jetzt VOR dem Laden, gezählt wird die tatsächlich entpackte Größe.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assertZipWithinLimits } = require("../ziplimits");

const { makeZip } = require("./fixtures/make-zip");

const MB = 1024 * 1024;

test("normale Datei geht durch", async () => {
  const zip = makeZip([{ name: "xl/workbook.xml", data: Buffer.from("<workbook/>") }, { name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(2 * MB, 0x20) }]);
  const r = await assertZipWithinLimits(zip);
  assert.equal(r.entries, 2);
  assert.equal(r.total, 2 * MB + 11);
});

test("Bombe über der Gesamtgrenze → 413, ohne alles zu entpacken", async () => {
  const zip = makeZip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(30 * MB, 0x20) }]);
  assert.ok(zip.length < MB);
  const before = process.memoryUsage().rss;
  await assert.rejects(assertZipWithinLimits(zip, { maxTotal: 10 * MB }), (e) => e.status === 413 && e.userFacing === true);
  assert.ok(process.memoryUsage().rss - before < 50 * MB, "streamend gezählt, nicht im Speicher gehalten");
});

test("zu klein angegebene Größe im Verzeichnis hilft nicht", async () => {
  const zip = makeZip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(30 * MB, 0x20), declared: 1024 }]);
  await assert.rejects(assertZipWithinLimits(zip, { maxTotal: 10 * MB }), (e) => e.status === 413);
});

test("zu viele Einträge → 413", async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.xml`, data: Buffer.from("x") }));
  await assert.rejects(assertZipWithinLimits(makeZip(many), { maxEntries: 20 }), (e) => e.status === 413);
});

test("kein Zip → verständlicher Fehler statt Absturz", async () => {
  await assert.rejects(assertZipWithinLimits(Buffer.from("kein zip, nur Text ".repeat(10))), (e) => e.userFacing === true && e.status !== 413);
});
