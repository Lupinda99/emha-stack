#!/usr/bin/env node
// Demo-Seed für speak (Whitelabel-Demo, siehe
// docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6): legt für die drei
// fiktiven Demo-Kunden je einen Kunden-Ordner und zwei Ansagen ("Begrüßung", "Außerhalb der
// Geschäftszeiten") in der Bibliothek an, Texte passend zur jeweiligen Branche. Die Audiodateien
// werden lokal mit Piper gerendert (Stimme "de_DE-thorsten-high", im Image bereits vorhanden,
// siehe Dockerfile/voices.js) — keine ElevenLabs-/Azure-Aufrufe, keine externen Netzwerkzugriffe.
//
// Idempotent über Kunde+Titel: ein zweiter Lauf legt nichts doppelt an.
//
// Aufruf (im Container bzw. via docker compose exec):
//   node seed-demo.js            legt fehlende Kunden/Ansagen an, überspringt vorhandene.
//   node seed-demo.js --dry-run  zeigt nur, was angelegt würde (liest die DB, schreibt nichts).
//   node seed-demo.js --help     diese Hilfe.
"use strict";

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const { createDb } = require("./db");
const libraryDb = require("./library");
const presetsMod = require("./presets");
const { isPiperVoice } = require("./voices");

const CREATED_BY = "seed-demo";
const DEMO_TAG = "demo";
// Baked into the speak-Image (siehe Dockerfile) — läuft komplett offline, keine Zugangsdaten nötig.
const PIPER_VOICE = "de_DE-thorsten-high";

// Gleiches Volume/Verzeichnis wie server.js (LIBRARY_DIR = "/data/library"), aber über eine
// eigene Umgebungsvariable überschreibbar — so kann der Test (und ein lokaler Trockenlauf) eine
// temporäre SQLite-Datei/ein temporäres Verzeichnis verwenden, ohne die echte Bibliothek
// anzufassen. Wird beim Laden dieses Moduls gelesen, muss also vor dem `require` gesetzt sein.
const LIBRARY_DIR = process.env.SPEAK_LIBRARY_DIR || "/data/library";
const DB_PATH = path.join(LIBRARY_DIR, "speak.db");

const HELP = `Demo-Seed für speak

Legt für die drei fiktiven Demo-Kunden (Musterbau GmbH, Zahnarztpraxis Dr. Beispiel, Kanzlei
Muster & Partner) je einen Kunden-Ordner und zwei Ansagen an ("Begrüßung", "Außerhalb der
Geschäftszeiten"), mit Piper lokal vertont (keine externen Aufrufe). Erkennt vorhandene Kunden/
Ansagen an Name bzw. Titel und legt nichts doppelt an.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben (liest nur die Datenbank)
  --help, -h  diese Hilfe anzeigen
`;

// Reine Daten, kein DB-/Dateizugriff — kann unabhängig von runSeed() gelesen/getestet werden.
function buildDemoData() {
  return [
    {
      name: "Musterbau GmbH",
      announcements: [
        {
          title: "Begrüßung",
          text:
            "Willkommen bei der Musterbau GmbH in Ulm. Unsere Geschäftszeiten sind Montag bis " +
            "Freitag von 7 bis 16 Uhr. Bitte bleiben Sie in der Leitung, Sie werden mit dem " +
            "nächsten freien Mitarbeiter verbunden.",
        },
        {
          title: "Außerhalb der Geschäftszeiten",
          text:
            "Sie erreichen die Musterbau GmbH außerhalb unserer Geschäftszeiten. Unsere " +
            "Geschäftszeiten sind Montag bis Freitag von 7 bis 16 Uhr. Bitte hinterlassen Sie " +
            "uns eine Nachricht, oder besuchen Sie uns unter musterbau.example. Wir melden uns " +
            "am nächsten Werktag bei Ihnen zurück.",
        },
      ],
    },
    {
      name: "Zahnarztpraxis Dr. Beispiel",
      announcements: [
        {
          title: "Begrüßung",
          text:
            "Willkommen in der Zahnarztpraxis Dr. Beispiel in Augsburg. Unsere Sprechzeiten " +
            "sind Montag bis Donnerstag von 8 bis 18 Uhr und Freitag von 8 bis 13 Uhr. Bitte " +
            "bleiben Sie in der Leitung, Sie werden gleich mit unserem Praxisteam verbunden.",
        },
        {
          title: "Außerhalb der Geschäftszeiten",
          text:
            "Sie erreichen die Zahnarztpraxis Dr. Beispiel außerhalb unserer Sprechzeiten. " +
            "Unsere Sprechzeiten sind Montag bis Donnerstag von 8 bis 18 Uhr und Freitag von 8 " +
            "bis 13 Uhr. Bei zahnärztlichen Notfällen wenden Sie sich bitte an den " +
            "zahnärztlichen Notdienst. Für alle anderen Anliegen hinterlassen Sie uns gerne " +
            "eine Nachricht.",
        },
      ],
    },
    {
      name: "Kanzlei Muster & Partner",
      announcements: [
        {
          title: "Begrüßung",
          text:
            "Willkommen bei der Kanzlei Muster und Partner in Stuttgart. Unsere " +
            "Geschäftszeiten sind Montag bis Donnerstag von 8 bis 17 Uhr und Freitag von 8 bis " +
            "14 Uhr. Bitte bleiben Sie in der Leitung, Sie werden mit dem nächsten freien " +
            "Mitarbeiter verbunden.",
        },
        {
          title: "Außerhalb der Geschäftszeiten",
          text:
            "Sie erreichen die Kanzlei Muster und Partner außerhalb unserer Geschäftszeiten. " +
            "Unsere Geschäftszeiten sind Montag bis Donnerstag von 8 bis 17 Uhr und Freitag " +
            "von 8 bis 14 Uhr. Bitte hinterlassen Sie uns eine Nachricht mit Ihrem Anliegen " +
            "und Ihrer Rückrufnummer, oder schreiben Sie uns unter kontakt@kanzlei-muster.example.",
        },
      ],
    },
  ];
}

function findCustomer(db, name) {
  return db.prepare("SELECT * FROM customers WHERE name = ?").get(name);
}

function findLibraryItemByName(db, customerId, name) {
  const row = db.prepare("SELECT * FROM library WHERE customer_id = ? AND name = ?").get(customerId, name);
  if (!row) return row;
  return { ...row, tags: JSON.parse(row.tags || "[]") };
}

// `synth` wird injiziert (statt fest `require("./synth")`), damit der Test die eigentliche
// Piper-/ffmpeg-Ausführung stubben kann, ohne Binärdateien im Testlauf zu brauchen.
async function runSeed(db, synth, { dryRun = false } = {}) {
  if (!isPiperVoice(PIPER_VOICE)) {
    throw new Error(`Unbekannte Piper-Stimme "${PIPER_VOICE}" — voices.js geändert?`);
  }
  const preset = presetsMod.resolvePreset("generic");
  const summary = {
    customersCreated: 0,
    customersExisting: 0,
    announcementsCreated: 0,
    announcementsExisting: 0,
  };

  for (const customerDef of buildDemoData()) {
    let customer = findCustomer(db, customerDef.name);
    if (customer) {
      summary.customersExisting++;
    } else {
      summary.customersCreated++;
      if (!dryRun) {
        customer = libraryDb.createCustomer(db, customerDef.name);
      }
    }
    // Im --dry-run auf einem noch nicht existierenden Kunden gibt es keine id — die Ansagen
    // werden dann nur gezählt ("würden angelegt"), nie geschrieben.
    const customerId = customer ? customer.id : null;

    for (const ann of customerDef.announcements) {
      const existing = customerId ? findLibraryItemByName(db, customerId, ann.title) : null;
      if (existing) {
        summary.announcementsExisting++;
        continue;
      }
      summary.announcementsCreated++;
      if (dryRun || !customerId) continue;

      const id = crypto.randomUUID();
      const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
      try {
        await synth.synthesizePhoneAnnouncement(
          { engine: "piper", text: ann.text, voice: PIPER_VOICE, speed: 1, volume: 1, preset, bitDepth: "16" },
          finalPath
        );
      } catch (err) {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        throw new Error(`Sprachausgabe für "${customerDef.name} – ${ann.title}" fehlgeschlagen: ${err.message}`);
      }
      libraryDb.insertLibraryItem(db, {
        id,
        customerId,
        name: ann.title,
        text: ann.text,
        engine: "piper",
        voice: PIPER_VOICE,
        bitDepth: "16",
        speed: 1,
        volume: 1,
        preset: preset.id,
        tags: [DEMO_TAG],
        createdBy: CREATED_BY,
      });
    }
  }

  return summary;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`speak Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Ansagen ${verb}: ${summary.announcementsCreated} (bereits vorhanden: ${summary.announcementsExisting})`);
  if (!dryRun && summary.customersCreated === 0 && summary.announcementsCreated === 0) {
    console.log("  Bereits vorhanden — nichts zu tun.");
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  const db = createDb(DB_PATH);
  const synth = require("./synth");
  runSeed(db, synth, { dryRun })
    .then((summary) => printSummary(summary, dryRun))
    .catch((err) => {
      console.error("seed-demo fehlgeschlagen:", err.message || err);
      process.exitCode = 1;
    });
}

module.exports = { buildDemoData, runSeed, findCustomer, findLibraryItemByName, LIBRARY_DIR, DB_PATH, PIPER_VOICE };
