"use strict";

// Scan-Token eines Geräts (Migration 062: general_devices.scan_token und devices.scan_token).
// 16 Zufallsbytes als base64url ohne Auffüllung = 22 Zeichen. Er ist eine opake Kennung ohne
// Bedeutung — der QR-Code auf dem Etikett trägt nur ihn (Kurzadresse über go), nie Kunden- oder
// Gerätenamen. Wer die Adresse aufruft, braucht trotzdem einen Login; doku löst den Token erst
// dahinter zu einem Gerät auf und sagt sonst „Nicht gefunden".
//
// Dasselbe Muster prüft go in go/lib/device-scan.js (eigene Kopie, keine Importe über Apps hinweg).

const SCAN_TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

function isScanToken(value) {
  return typeof value === "string" && SCAN_TOKEN_RE.test(value);
}

// Kurzadresse für den QR-Code. go liegt auf go.<DOMAIN>, die Domain kommt wie überall aus der
// Umgebung. Ohne gültigen Token oder ohne Domain: leer (der Aufrufer lässt die Adresse dann weg).
function scanShortUrl(domain, token) {
  if (!domain || !isScanToken(token)) return "";
  return `https://go.${domain}/d/${token}`;
}

module.exports = { SCAN_TOKEN_RE, isScanToken, scanShortUrl };
