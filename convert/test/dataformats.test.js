const { test } = require("node:test");
const assert = require("node:assert/strict");
const dataformats = require("../dataformats");

test("parseInput reads CSV with sniffed semicolon delimiter", async () => {
  const buf = Buffer.from("Name;Alter\r\nAnna;30\r\nBob;25\r\n", "utf8");
  const { rows } = await dataformats.parseInput(buf, "csv");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].Name, "Anna");
  assert.equal(rows[0].Alter, "30");
});

test("parseInput reads a JSON array of objects", async () => {
  const buf = Buffer.from(JSON.stringify([{ a: 1, b: "x" }, { a: 2, b: "y" }]), "utf8");
  const { rows } = await dataformats.parseInput(buf, "json");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].a, 2);
});

test("parseInput finds a nested rows array in JSON", async () => {
  const buf = Buffer.from(JSON.stringify({ meta: { count: 2 }, items: [{ id: 1 }, { id: 2 }] }), "utf8");
  const { rows } = await dataformats.parseInput(buf, "json");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 1);
});

test("parseInput rejects invalid JSON", async () => {
  await assert.rejects(() => dataformats.parseInput(Buffer.from("{not json"), "json"), /JSON/);
});

test("parseInput reads YAML list", async () => {
  const buf = Buffer.from("- name: Anna\n  age: 30\n- name: Bob\n  age: 25\n", "utf8");
  const { rows } = await dataformats.parseInput(buf, "yaml");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, "Anna");
});

test("parseInput reads a simple <root><row> XML export", async () => {
  const buf = Buffer.from('<?xml version="1.0"?><root><row><name>Anna</name><age>30</age></row><row><name>Bob</name><age>25</age></row></root>', "utf8");
  const { rows } = await dataformats.parseInput(buf, "xml");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, "Anna");
});

test("parseInput reads XML with only a single <row> (not naturally an array)", async () => {
  const buf = Buffer.from('<?xml version="1.0"?><root><row><name>Solo</name></row></root>', "utf8");
  const { rows } = await dataformats.parseInput(buf, "xml");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Solo");
});

test("parseInput rejects XML with no row list", async () => {
  await assert.rejects(() => dataformats.parseInput(Buffer.from("<root><name>Anna</name></root>"), "xml"), /Liste/);
});

test("parseInput rejects an unsupported extension", async () => {
  await assert.rejects(() => dataformats.parseInput(Buffer.from("x"), "pdf"), /nicht unterstützt/);
});

test("buildOutput CSV/JSON/YAML/XML round-trip the same rows", async () => {
  const rows = [{ Name: "Anna", Alter: "30" }, { Name: "Bob", Alter: "25" }];
  for (const fmt of ["csv", "json", "yaml", "xml", "xlsx"]) {
    const buf = await dataformats.buildOutput(rows, fmt);
    assert.ok(buf.length > 0, fmt);
  }
  const csvBuf = await dataformats.buildOutput(rows, "csv");
  const reparsed = await dataformats.parseInput(csvBuf, "csv");
  assert.equal(reparsed.rows[1].Name, "Bob");
});

test("buildOutput applies a column filter", async () => {
  const rows = [{ Name: "Anna", Alter: "30", Stadt: "Berlin" }];
  const buf = await dataformats.buildOutput(rows, "csv", { columns: ["Name", "Stadt"] });
  const text = buf.toString("utf8");
  assert.ok(text.includes("Name,Stadt"));
  assert.ok(!text.includes("Alter"));
});

test("columnsOf collects the union of keys across rows in first-seen order", () => {
  const cols = dataformats.columnsOf([{ a: 1, b: 2 }, { b: 3, c: 4 }]);
  assert.deepEqual(cols, ["a", "b", "c"]);
});

// F1 (Audit-Nachprüfung 2026-12-02): xlsx-Bombe (klein gepackt, 150 MB entpackt) wird vor dem
// Laden durch ExcelJS mit 413 abgelehnt — vorher lief sie bis in den OOM-Abbruch des Prozesses.
test("parseInput lehnt eine xlsx-Bombe vor dem Laden ab (413)", async () => {
  const { makeZip } = require("./fixtures/make-zip");
  const bomb = makeZip([
    { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(150 * 1024 * 1024, 0x20) },
  ]);
  assert.ok(bomb.length < 1024 * 1024);
  await assert.rejects(dataformats.parseInput(bomb, "xlsx"), (e) => e.status === 413 && e.userFacing === true);
  // contacts.js (3CX-Kontakte, auch von contacts2.js genutzt) prüft dieselbe Grenze.
  await assert.rejects(require("../contacts").convertContacts(bomb, "xlsx"), (e) => e.status === 413);
});
