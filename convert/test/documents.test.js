const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const documents = require("../documents");

function hasBinary(cmd) {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("categoryFor/targetsFor cover the supported office formats", () => {
  assert.equal(documents.categoryFor("docx"), "text");
  assert.deepEqual(documents.targetsFor("docx"), ["pdf", "odt"]);
  assert.equal(documents.categoryFor("xlsx"), "sheet");
  assert.deepEqual(documents.targetsFor("xls"), ["pdf", "xlsx", "ods"]);
  assert.deepEqual(documents.targetsFor("xlsx"), ["pdf", "ods"]);
  assert.equal(documents.categoryFor("pptx"), "slide");
  assert.equal(documents.categoryFor("pdf"), "pdf");
  assert.deepEqual(documents.targetsFor("pdf"), ["docx"]);
  assert.equal(documents.categoryFor("exe"), null);
  assert.deepEqual(documents.targetsFor("exe"), []);
});

test("convert rejects an unsupported source extension", async () => {
  await assert.rejects(() => documents.convert(Buffer.from("x"), "exe", "pdf"), /nicht unterstützt/);
});

test("convert rejects an invalid target for the given source", async () => {
  await assert.rejects(() => documents.convert(Buffer.from("x"), "docx", "xlsx"), /Ungültiges Zielformat/);
});

test("convert rejects source === target", async () => {
  await assert.rejects(() => documents.convert(Buffer.from("x"), "docx", "docx"), /gleich/);
});

// Real LibreOffice conversion — only runs where soffice is installed (the Docker image); building
// a minimal valid .docx by hand isn't worth it when the CLI itself is the thing under test.
test("convert turns a real ODT file into a PDF (skipped without soffice)", async (t) => {
  if (!hasBinary("soffice")) {
    t.skip("soffice not available in this environment (present in the Docker image)");
    return;
  }
  const path = require("node:path");
  const fs = require("node:fs");
  const odtPath = path.join(__dirname, "fixtures/sample.odt");
  if (!fs.existsSync(odtPath)) {
    t.skip("no sample.odt fixture present");
    return;
  }
  const buf = fs.readFileSync(odtPath);
  const pdf = await documents.convert(buf, "odt", "pdf");
  assert.equal(pdf.slice(0, 5).toString("latin1"), "%PDF-");
});
