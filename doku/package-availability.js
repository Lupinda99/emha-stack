"use strict";
// Kann sendAgentPackage (server.js) für dieses Enrollment-Profil eine Datei liefern? Dieselben Bedingungen
// wie dort (409), damit die Oberfläche „Paket" und „nur Skript" mit Grund abschaltet, statt eine
// JSON-Fehlerdatei herunterzuladen (Durchklick 2026-09-30, B4). Reine Funktion, Abhängigkeiten injiziert.
function packageAvailability(row, { decrypt, isEnrollmentToken }) {
  if (!row.token_enc) return { package_available: false, package_reason: "Für diesen Token ist kein Paket verfügbar — bitte neu ausstellen." };
  let token = "";
  try {
    token = decrypt(row);
  } catch {
    return { package_available: false, package_reason: "Der Token lässt sich nicht lesen — bitte neu ausstellen." };
  }
  if (!isEnrollmentToken(token)) return { package_available: false, package_reason: "Veraltetes Token-Format — bitte einen neuen ausstellen." };
  return { package_available: true, package_reason: "" };
}

module.exports = { packageAvailability };
