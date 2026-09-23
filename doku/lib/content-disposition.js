// content-disposition.js — Download-Header für Dateinamen aus Nutzerdaten (Audit 2026-09-23).
//
// Anlass: exportFilename()/csvFilename() lassen jeden Unicode-Buchstaben stehen (\p{L}). Node
// lehnt in Headern aber jedes Zeichen oberhalb von U+00FF ab (ERR_INVALID_CHAR) — ein Dokument
// „Łódź" oder ein Asset-Typ mit griechischem Buchstaben endete beim Export als 500.
//
// Deshalb zwei Angaben nach RFC 6266: `filename` als reiner ASCII-Rückfall für alte Programme,
// `filename*` mit dem vollen UTF-8-Namen (Prozent-kodiert), den jeder aktuelle Browser bevorzugt.
// Ohne Abhängigkeit, damit die Tests im nackten node:20-alpine ohne node_modules laufen.
"use strict";

const UMLAUTS = { "Ä": "Ae", "Ö": "Oe", "Ü": "Ue", "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };

function asciiFallback(name) {
  // Umlaute VOR der Zerlegung: NFKD machte aus „ü" sonst „u" + Trema, und die Regel griffe nie.
  const out = String(name || "")
    .normalize("NFC")
    .replace(/[ÄÖÜäöüß]/g, (c) => UMLAUTS[c])
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  return out.trim() || "download";
}

function encodeRfc5987(value) {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function attachmentHeader(name) {
  const full = String(name || "download").replace(/[\r\n"\\]/g, "_");
  return `attachment; filename="${asciiFallback(full)}"; filename*=UTF-8''${encodeRfc5987(full)}`;
}

module.exports = { attachmentHeader, asciiFallback };
