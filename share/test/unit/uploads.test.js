const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const archiver = require("archiver");
const {
  extOf,
  isBlockedExtension,
  sniffDangerousBuffer,
  sniffDangerousFile,
  sanitizeFilename,
  listZipEntryNames,
  rejectReason,
  sniffImage,
} = require("../../lib/uploads");

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "share-uploads-")), name);
}

test("isBlockedExtension matches the stack's example list (.exe/.js/.vbs) case-insensitively", () => {
  assert.ok(isBlockedExtension("installer.EXE"));
  assert.ok(isBlockedExtension("payload.js"));
  assert.ok(isBlockedExtension("script.vbs"));
  assert.ok(isBlockedExtension("run.PS1"));
  assert.ok(!isBlockedExtension("rechnung.pdf"));
  assert.ok(!isBlockedExtension("no-extension"));
});

test("isBlockedExtension is not fooled by a trailing dot, trailing space or bidi override", () => {
  // Windows drops trailing dots/spaces when saving, so these all land on disk as executables.
  assert.ok(isBlockedExtension("x.exe."));
  assert.ok(isBlockedExtension("x.hta. "));
  assert.ok(isBlockedExtension("x.ps1"));
  assert.ok(isBlockedExtension("x.exe..  ."));
  assert.ok(isBlockedExtension("x.exe‮"));
  assert.ok(isBlockedExtension("x.exe:harmlos.pdf")); // Windows alternate data stream
  assert.ok(!isBlockedExtension("rechnung.pdf."));
});

test("extOf normalizes before reading the extension", () => {
  assert.equal(extOf("x.zip."), "zip"); // sonst entfaellt die ZIP-Inhaltspruefung
  assert.equal(extOf("x.EXE. "), "exe");
  assert.equal(extOf("/tmp/../x.hta."), "hta");
  assert.equal(extOf("ohne-endung."), "");
});

test("sanitizeFilename strips trailing dots/spaces, invisible marks and stream separators", () => {
  assert.equal(sanitizeFilename("evil.hta."), "evil.hta");
  assert.equal(sanitizeFilename("evil.exe. "), "evil.exe");
  assert.equal(sanitizeFilename("re‮cht.pdf"), "recht.pdf");
  assert.equal(sanitizeFilename("evil.exe:harmlos.pdf"), "evil.exe_harmlos.pdf");
  assert.equal(sanitizeFilename("..."), "Datei");
});

test("rejectReason blocks a trailing-dot executable and still checks a trailing-dot zip", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-reject-dot-"));
  const harmless = path.join(dir, "x");
  fs.writeFileSync(harmless, "%PDF-1.4\n");
  assert.ok(rejectReason(harmless, "evil.hta."));
  assert.ok(rejectReason(harmless, "evil.exe. "));

  const zipPath = path.join(dir, "with-exe.zip");
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(zipPath);
    const archive = archiver("zip");
    out.on("close", resolve);
    archive.on("error", reject);
    archive.pipe(out);
    archive.append("data", { name: "hidden.exe" });
    archive.finalize();
  });
  assert.ok(rejectReason(zipPath, "bundle.zip."));
});

test("sniffDangerousBuffer recognizes PE, ELF and shebang headers", () => {
  assert.equal(sniffDangerousBuffer(Buffer.from([0x4d, 0x5a, 0x90, 0x00])), "Windows-Programm (PE/MZ)");
  assert.equal(sniffDangerousBuffer(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), "Linux-Programm (ELF)");
  assert.equal(sniffDangerousBuffer(Buffer.from("#!/bin/sh\n")), "ausführbares Skript (Shebang)");
  assert.equal(sniffDangerousBuffer(Buffer.from("%PDF-1.4")), null);
});

test("sniffDangerousFile reads only the head of a file on disk", () => {
  const p = tmpFile("fake.pdf");
  fs.writeFileSync(p, Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(1000)]));
  assert.equal(sniffDangerousFile(p), "Windows-Programm (PE/MZ)");
});

test("sanitizeFilename keeps only the final path segment, dropping any traversal", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\Windows\\evil.exe"), "evil.exe");
  assert.equal(sanitizeFilename(""), "Datei");
  assert.equal(sanitizeFilename("normal-name (1).pdf"), "normal-name (1).pdf");
});

test("listZipEntryNames lists filenames from a real zip without decompressing them", async () => {
  const p = tmpFile("bundle.zip");
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(p);
    const archive = archiver("zip");
    out.on("close", resolve);
    archive.on("error", reject);
    archive.pipe(out);
    archive.append("hello", { name: "readme.txt" });
    archive.append("MZ-ish but not really", { name: "nested/tool.exe" });
    archive.finalize();
  });
  const names = listZipEntryNames(p);
  assert.ok(names);
  assert.ok(names.includes("readme.txt"));
  assert.ok(names.includes("nested/tool.exe"));
});

test("rejectReason blocks by extension, by sniffed content, and by a blocked name inside a zip", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-reject-"));
  assert.ok(rejectReason(path.join(dir, "x"), "malware.exe"));

  const renamedExe = path.join(dir, "renamed.pdf");
  fs.writeFileSync(renamedExe, Buffer.from([0x4d, 0x5a, 0, 0]));
  assert.ok(rejectReason(renamedExe, "renamed.pdf"));

  const cleanPdf = path.join(dir, "clean.pdf");
  fs.writeFileSync(cleanPdf, "%PDF-1.4\n...");
  assert.equal(rejectReason(cleanPdf, "clean.pdf"), null);

  const zipPath = path.join(dir, "with-exe.zip");
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(zipPath);
    const archive = archiver("zip");
    out.on("close", resolve);
    archive.on("error", reject);
    archive.pipe(out);
    archive.append("data", { name: "notes.txt" });
    archive.append("data", { name: "hidden.exe" });
    archive.finalize();
  });
  assert.ok(rejectReason(zipPath, "with-exe.zip"));
});

test("sniffImage detects raster formats and rejects SVG (stored-XSS risk for branding logos)", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000100000000806000000", "hex");
  const JPG = Buffer.from("ffd8ffe000104a46494600010100", "hex");
  assert.deepEqual(sniffImage(PNG), { mime: "image/png", ext: "png" });
  assert.deepEqual(sniffImage(JPG), { mime: "image/jpeg", ext: "jpg" });
  assert.equal(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), null);
});
