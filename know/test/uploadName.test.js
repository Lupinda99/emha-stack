"use strict";
// Anhang-Dateinamen mit Umlauten (Tiefe-Runde 2026-09-26): multer liefert latin1-gelesene Bytes.
const test = require("node:test");
const assert = require("node:assert/strict");
const { decodeUploadName } = require("../lib/uploadName");

test("decodeUploadName: UTF-8-Bytes als latin1 gelesen → richtige Umlaute", () => {
  const mangled = Buffer.from("Prüfbericht_ä.pdf", "utf8").toString("latin1");
  assert.notEqual(mangled, "Prüfbericht_ä.pdf");
  assert.equal(decodeUploadName(mangled), "Prüfbericht_ä.pdf");
});

test("decodeUploadName: ASCII bleibt, echtes latin1 (kein gültiges UTF-8) bleibt", () => {
  assert.equal(decodeUploadName("report.pdf"), "report.pdf");
  assert.equal(decodeUploadName("Grüße.txt"), "Grüße.txt");
  assert.equal(decodeUploadName(undefined), "");
});
