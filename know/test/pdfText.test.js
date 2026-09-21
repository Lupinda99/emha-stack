const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("child_process");
const { pdfToText, DEFAULTS } = require("../lib/pdfText");

// pdftotext liegt im Image (poppler-utils, Dockerfile); lokal fehlt es je nach Rechner. Die
// Extraktionstests werden dann übersprungen, die Vorprüfungen (Größe, Magic Bytes) laufen immer.
const hasPdftotext = (() => {
  try {
    return spawnSync(DEFAULTS.bin, ["-v"], { windowsHide: true }).error == null;
  } catch {
    return false;
  }
})();

// Kleinste gültige PDF mit einer Textzeile — von Hand gebaut, damit der Test keine Abhängigkeit
// (pdfkit) braucht und deterministisch bleibt. xref-Offsets werden beim Zusammenbau berechnet.
function buildPdf(text) {
  const content = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

test("pdfToText liest den Text einer echten PDF", { skip: !hasPdftotext && "pdftotext nicht installiert" }, async () => {
  const text = await pdfToText(buildPdf("Hallo Import 3CX Trunk"));
  assert.match(text, /Hallo Import 3CX Trunk/);
});

test("pdfToText weist eine kaputte PDF mit Status 422 ab", { skip: !hasPdftotext && "pdftotext nicht installiert" }, async () => {
  const broken = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("garbage ".repeat(50))]);
  await assert.rejects(pdfToText(broken), (err) => err.status === 422);
});

test("pdfToText weist Nicht-PDFs vor dem Prozessstart ab", async () => {
  await assert.rejects(pdfToText(Buffer.from("Nur Text, keine PDF")), (err) => err.status === 422);
  await assert.rejects(pdfToText("kein Buffer"), (err) => err.status === 400);
});

test("pdfToText deckelt die Eingabegröße", async () => {
  const big = Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(100)]);
  await assert.rejects(pdfToText(big, { maxBytes: 50 }), (err) => err.status === 413);
});

test("pdfToText meldet fehlendes Binary als Betriebsfehler ohne HTTP-Status", async () => {
  await assert.rejects(pdfToText(buildPdf("x"), { bin: "pdftotext-gibt-es-nicht" }), (err) => err.status === undefined && /poppler-utils/.test(err.message));
});
