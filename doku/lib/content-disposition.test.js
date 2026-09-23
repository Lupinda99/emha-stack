// Tests für lib/content-disposition.js — läuft ohne node_modules und ohne Datenbank.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { attachmentHeader, asciiFallback } = require("./content-disposition");

test("Umlaute und Zeichen oberhalb von U+00FF ergeben einen gültigen Header", () => {
  const res = new http.ServerResponse({ method: "GET" });
  for (const name of ["Łódź Netzplan.md", "Übersicht.pdf", "Ω-Typ.csv", "日本.md"]) {
    const value = attachmentHeader(name);
    assert.doesNotThrow(() => res.setHeader("Content-Disposition", value), name);
    assert.match(value, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    assert.equal(decodeURIComponent(value.split("UTF-8''")[1]), name);
  }
});

test("ASCII-Rückfall ersetzt Umlaute lesbar und kennt keine Anführungszeichen", () => {
  assert.equal(asciiFallback("Übersicht Müller.pdf"), "Uebersicht Mueller.pdf");
  assert.equal(asciiFallback('a"b\\c.md'), "a_b_c.md");
  assert.equal(asciiFallback(""), "download");
});
