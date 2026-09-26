#!/usr/bin/env node
"use strict";

// Demo-Seed für pass: zwei erfundene Einmal-Geheimnis-Links für die vorhandenen Demo-Mitarbeiter
// a.schmidt/b.keller (dieselben Benutzernamen wie in tickets/seed-demo.js und der
// Authentik-Attrappe settings/lib/authentik/fake.js). Verschlüsselt über dieselbe Funktion wie
// die Oberfläche (public/lib/crypto-envelope.js#encryptText -- läuft laut deren eigenem Kommentar
// unverändert unter Node ≥20 über globalThis.crypto.subtle, "same code, same test coverage") und
// legt über dieselbe Geschäftslogik ab wie server.js (lib/secrets.js#createSecret) -- der Server
// sieht dabei, genau wie live, nur Chiffrat+IV, nie den Klartext.
//
// Idempotent über (label, created_by): ein noch AKTIVER Demo-Eintrag mit demselben Label
// desselben Erstellers (lib/secrets.js#listActive, status "aktiv") wird nicht doppelt angelegt.
// Anders als bei den anderen Seeds ist das aber kein Dauerbestand: ein Einmal-Link löscht sein
// Chiffrat nach dem letzten Abruf (reveal()) und die Zeile fällt nach Ablauf + 30 Tagen
// Aufbewahrung ganz weg (sweepExpired()) -- das ist der Zweck des Werkzeugs, kein Fehler. Ein
// erneuter Lauf NACH einem dieser beiden Ereignisse legt den Demo-Link deshalb bewusst neu an.
//
// Aufruf im Container: `node seed-demo.js`

const HELP = `Demo-Seed für pass

Legt zwei erfundene Einmal-Geheimnis-Links an (Demo-Gäste-WLAN von a.schmidt, Demo-Servicezugang
mit Passphrase von b.keller), verschlüsselt genau wie die Oberfläche, und gibt die fertigen
Freigabelinks (inklusive Schlüssel im Anker) auf der Konsole aus -- das ist die einzige Stelle,
an der der Schlüssel je im Klartext auftaucht; der Server speichert nie mehr als Chiffrat+IV.
Ein noch aktiver Demo-Link desselben Labels/Erstellers wird nicht doppelt angelegt.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen

Umgebung (wie bei server.js): PASS_DATA_DIR, DOMAIN.
`;

// Reine Daten (kein Funktionsaufruf), damit --dry-run dieselbe Struktur auszählen kann wie der
// Schreiblauf, ohne Datenbank.
function demoSecrets() {
  return [
    {
      label: "Demo: Gäste-WLAN Musterbau GmbH",
      text: "SSID: Musterbau-Gast\nPasswort: Demo-Gast-2026!\n(frei erfunden, nur zur Vorführung)",
      ttl: "1d",
      maxReads: 1,
      passphrase: undefined,
      createdBy: "a.schmidt@example.invalid",
    },
    {
      label: "Demo: Servicezugang (mit Passphrase)",
      text: "Benutzer: demo-service\nPasswort: Demo!Service-99\n(frei erfunden, nur zur Vorführung)",
      ttl: "7d",
      maxReads: 3,
      passphrase: "Vorfuehrung-123",
      createdBy: "b.keller@example.invalid",
    },
  ];
}

function publicBaseUrl() {
  return `https://pass.${process.env.DOMAIN || "localhost"}`;
}

async function run() {
  // Erst hier geladen (wie doku/seed-demo.js): --dry-run/--help brauchen weder node_modules
  // noch eine Datenbank.
  const { getDb } = require("./lib/db");
  const secrets = require("./lib/secrets");
  const PassCrypto = require("./public/lib/crypto-envelope.js");

  const db = getDb();
  let created = 0;
  let skipped = 0;
  for (const def of demoSecrets()) {
    const active = secrets.listActive(db, { createdBy: def.createdBy, status: "aktiv" });
    const existing = active.find((s) => s.label === def.label);
    if (existing) {
      console.log(`übersprungen: "${def.label}" (${def.createdBy}) ist noch aktiv (#${existing.id}).`);
      skipped++;
      continue;
    }
    const labelCheck = secrets.validateLabel(def.label);
    if (!labelCheck.ok) throw new Error(`Demo-Label ungültig: ${labelCheck.error}`);
    const { keyB64, ciphertextB64, ivB64 } = await PassCrypto.encryptText(def.text);
    const result = secrets.createSecret(db, {
      ciphertext: ciphertextB64,
      iv: ivB64,
      ttl: def.ttl,
      maxReads: def.maxReads,
      passphrase: def.passphrase,
      label: labelCheck.value,
      createdBy: def.createdBy,
    });
    const link = `${publicBaseUrl()}/s/${result.id}#${keyB64}`;
    console.log(`angelegt: "${def.label}" von ${def.createdBy}`);
    console.log(`  ${link}`);
    console.log(`  gültig bis ${new Date(result.expiresAt).toISOString()}, max. ${result.maxReads} Abruf(e)${result.hasPassphrase ? ", mit Passphrase" : ""}`);
    created++;
  }
  console.log("");
  console.log(`Fertig: ${created} Geheimnis(se) angelegt, ${skipped} übersprungen (noch aktiv).`);
}

function dryRunReport() {
  const lines = ["pass Demo-Seed (--dry-run) — es wird nichts geschrieben.", ""];
  for (const def of demoSecrets()) {
    lines.push(`  würde angelegt: "${def.label}" von ${def.createdBy} (${def.ttl}, max. ${def.maxReads} Abruf(e)${def.passphrase ? ", mit Passphrase" : ""})`);
  }
  return lines.join("\n");
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (args.includes("--dry-run")) {
    console.log(dryRunReport());
    return 0;
  }
  const unknown = args.filter((a) => a.startsWith("-"));
  if (unknown.length > 0) {
    console.error(`Unbekannte Option: ${unknown.join(", ")}\n`);
    process.stdout.write(HELP);
    return 2;
  }
  await run();
  return 0;
}

if (require.main === module) {
  main(process.argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error("Seed fehlgeschlagen:", err.message);
      process.exitCode = 1;
    });
}

module.exports = { demoSecrets, publicBaseUrl, dryRunReport, HELP, main };
