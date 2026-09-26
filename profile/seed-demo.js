#!/usr/bin/env node
"use strict";

// Demo-Seed für profile: Kontakt, Einwilligungen und Abwesenheit für die beiden vorhandenen
// Demo-Mitarbeiter des Stacks (a.schmidt, b.keller — dieselben Benutzernamen, unter denen sie in
// tickets/seed-demo.js und in der Authentik-Attrappe settings/lib/authentik/fake.js auftauchen).
// Der dritte Demo-Benutzer dort (c.wagner) ist bewusst ausgeschieden/inaktiv — dessen Profil
// räumt profile beim Abgleich mit Authentik automatisch leer (siehe lib/directory-sync.js), ein
// Seed hier würde vom nächsten Lauf sofort wieder gelöscht.
//
// Benachrichtigungs-Einstellungen liegen NICHT in profile/schema.sql, sondern in der eigenen
// Datenbank von settings (notification_prefs/-defaults, settings/lib/db.js) und werden von
// profile nur über die interne settings-API angezeigt/geschaltet — außerhalb dieses Pakets.
//
// Idempotent über den Benutzernamen (authentik_username): ein bereits vorhandener Datensatz wird
// übersprungen, nie überschrieben (Bauregel 16 sinngemäß — kein stiller Zwangs-Reset eines evtl.
// schon von Hand geänderten Demo-Profils). Zweiter Lauf: 0 neu.
//
// Dieselbe Validierung wie die App (Bauregel 16): validateProfileBody() aus lib/app.js, damit ein
// Formatfehler in den Demo-Werten hier auffällt statt erst live im Formular.
//
// Aufruf im Container: `node seed-demo.js` (bzw. `docker compose exec profile node seed-demo.js`)

const { validateProfileBody } = require("./lib/app");
const { createSettingsClient } = require("./lib/settings-client");

// Review-Befund M1: der Benutzername allein (a.schmidt/b.keller) beweist nicht, dass es wirklich
// das Demo-Konto ist -- ein echter, gleichnamiger Mitarbeiter (Vor-/Nachname-Schema) koennte
// denselben Benutzernamen in Authentik bekommen haben. Vor dem Schreiben wird deshalb über
// settings (dieselbe Authentik-Abfrage wie lib/directory-sync.js) bestätigt, dass die E-Mail zu
// einer der bekannten Platzhalter-Domains gehört (RFC 2606: .invalid/.example/.test bzw.
// example.com/net/org -- genau das Muster aus der Authentik-Attrappe settings/lib/authentik/
// fake.js, "a.schmidt@example.invalid"). Fehlt die Bestätigung (Verzeichnis nicht erreichbar,
// Konto unbekannt, echte Domain), wird NICHTS geschrieben, nur ein Hinweis ausgegeben.
function isDemoEmailDomain(email) {
  const domain = String(email || "").split("@")[1] || "";
  return /\.(invalid|example|test)$/i.test(domain) || /^example\.(com|net|org)$/i.test(domain);
}

const HELP = `Demo-Seed für profile

Befüllt "Mein Konto" für die beiden vorhandenen Demo-Mitarbeiter (a.schmidt/Anna Schmidt,
b.keller/Ben Keller) mit Anschrift, Telefon/Mobil, den beiden Einwilligungen (Signatur/Notfall)
und — bei Ben Keller — einer laufenden Abwesenheit mit Vertretung. Erkennt ein bereits
vorhandenes Profil am Benutzernamen und überschreibt es nicht.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen

Umgebung (wie bei server.js): PGHOST, PGUSER, PGPASSWORD, PGDATABASE.
`;

// today() relativ zum Lauf (wie doku/seed-demo.js): eine feste Abwesenheit von letzter Woche wäre
// nach ein paar Monaten nur noch ein sinnloses Datum aus der Vergangenheit.
function todayIso(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}

// Reine Daten (kein Funktionsaufruf), damit --dry-run dieselbe Struktur auszählen kann wie der
// Schreiblauf, ohne Datenbank — siehe doku/seed-demo.js.
function demoProfiles() {
  return [
    {
      username: "a.schmidt",
      anzeigeName: "Anna Schmidt",
      email: "a.schmidt@example.invalid",
      body: {
        strasse: "Industriestraße 4",
        plz: "89073",
        ort: "Ulm",
        telefon: "+49 731 1234567",
        mobil: "+49 170 1234567",
        signaturFreigabe: true,
        notfallFreigabe: true,
        abwesendVon: "",
        abwesendBis: "",
        vertreter: "",
      },
    },
    {
      username: "b.keller",
      anzeigeName: "Ben Keller",
      email: "b.keller@example.invalid",
      body: {
        strasse: "Bahnhofstraße 21",
        plz: "86150",
        ort: "Augsburg",
        telefon: "",
        mobil: "+49 170 7654321",
        signaturFreigabe: false,
        notfallFreigabe: true,
        // Abwesenheit läuft gerade (gestern bis in einer Woche), damit tickets beim Zuweisen
        // sofort den Hinweis samt Vertretung zeigt.
        abwesendVon: todayIso(-1),
        abwesendBis: todayIso(7),
        vertreter: "a.schmidt",
      },
    },
  ];
}

function buildRow(def) {
  const { error, values } = validateProfileBody(def.body, {}, { self: def.username });
  if (error) throw new Error(`Demo-Daten für ${def.username} ungültig: ${error}`);
  return values;
}

function dryRunReport(defs) {
  const lines = [`profile Demo-Seed (--dry-run) — es wird nichts geschrieben.`, ""];
  for (const def of defs) {
    buildRow(def); // wirft, falls die Demo-Daten selbst das Validierungsmuster verfehlen
    const abwesend = def.body.abwesendVon ? `Abwesenheit ${def.body.abwesendVon} – ${def.body.abwesendBis} (Vertretung ${def.body.vertreter})` : "keine Abwesenheit";
    lines.push(`  würde angelegt: ${def.username} (${def.anzeigeName}) — ${def.body.ort}, ${abwesend}`);
  }
  lines.push("");
  lines.push("  Hinweis: der echte Lauf bestätigt zusätzlich über settings/Authentik, dass es wirklich");
  lines.push("  Demo-Konten sind (E-Mail-Domain) -- --dry-run prüft das nicht (bleibt offline).");
  return lines.join("\n");
}

async function run() {
  // Erst hier geladen (wie doku/seed-demo.js): --dry-run/--help funktionieren ohne node_modules
  // und ohne Datenbank.
  const { Pool } = require("pg");
  const pool = new Pool({
    host: process.env.PGHOST || "postgresql",
    user: process.env.PGUSER || "profile",
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE || "profile",
  });
  const settingsClient = createSettingsClient();
  const dirResult = await settingsClient.users();
  const directory = dirResult.ok && dirResult.data && Array.isArray(dirResult.data.users)
    ? new Map(dirResult.data.users.filter((u) => u && u.username).map((u) => [u.username, u]))
    : null;

  let created = 0;
  let skipped = 0;
  try {
    for (const def of demoProfiles()) {
      const existing = await pool.query("SELECT 1 FROM user_profiles WHERE authentik_username = $1", [def.username]);
      if (existing.rows.length > 0) {
        console.log(`übersprungen: "${def.username}" hat bereits ein Profil.`);
        skipped++;
        continue;
      }
      // Review-Befund M1: erst bestätigen, dass es wirklich das Demo-Konto ist, dann schreiben.
      if (!directory) {
        console.log(`übersprungen: "${def.username}" — Authentik-Verzeichnis (über settings) nicht erreichbar, kann nicht als Demo-Konto bestätigt werden.`);
        skipped++;
        continue;
      }
      const dirUser = directory.get(def.username);
      if (!dirUser || !isDemoEmailDomain(dirUser.email)) {
        console.log(`übersprungen: "${def.username}" ist in Authentik kein erkennbares Demo-Konto (unbekannt oder echte E-Mail-Domain) — echtes Konto bleibt unangetastet.`);
        skipped++;
        continue;
      }
      const values = buildRow(def);
      await pool.query(
        `INSERT INTO user_profiles (authentik_username, strasse, plz, ort, telefon, mobil, signatur_freigabe, notfall_freigabe,
                                    abwesend_von, abwesend_bis, vertreter, anzeige_name, email, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())`,
        [
          def.username, values.strasse, values.plz, values.ort, values.telefon, values.mobil,
          values.signaturFreigabe, values.notfallFreigabe, values.abwesendVon, values.abwesendBis, values.vertreter,
          dirUser.name || def.anzeigeName, dirUser.email,
        ]
      );
      console.log(`angelegt: "${def.username}" (${def.anzeigeName})`);
      created++;
    }
  } finally {
    await pool.end();
  }

  console.log("");
  console.log(`Fertig: ${created} Profil(e) angelegt, ${skipped} übersprungen.`);
  if (created === 0 && skipped > 0) console.log("Bereits vorhanden — nichts zu tun.");
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (args.includes("--dry-run")) {
    console.log(dryRunReport(demoProfiles()));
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

module.exports = { demoProfiles, buildRow, dryRunReport, HELP, main };
