#!/usr/bin/env node
// Demo-Seed für know (Whitelabel-Demo, siehe
// docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6): legt eine Handvoll
// allgemeiner IT-Support-Standardeinträge an (Problem -> Lösung), damit eine frische Installation
// nicht mit einer leeren Wissensdatenbank startet. Bewusst OHNE Kundenbezug (visibility "intern",
// kein customer) -- die drei fiktiven Demo-Kunden aus der Spec sind für andere Apps (doku etc.)
// gedacht; know-Einträge hier sind generische Anleitungen, die zu jeder Installation passen.
//
// Aufruf (im Container bzw. via docker compose exec):
//   node seed-demo.js            legt fehlende Einträge an, überspringt vorhandene (per Titel,
//                                 case-insensitive) -- nie werden bestehende Einträge geändert.
//   node seed-demo.js --dry-run  zeigt nur, welche Einträge geprüft/angelegt würden (keine
//                                 Datenbankverbindung nötig).
//   node seed-demo.js --help     diese Hilfe.
//
// Nutzt dieselbe Insert-Form wie der CSV-/Bulk-Import in server.js (siehe insertEntryIfNew dort):
// title/category/tags/context/solution_steps/raw_input/created_by/visibility/customer/template.
"use strict";

const CREATED_BY = "seed-demo";
const DEFAULT_TEMPLATE = "stoerung_loesung";

// Reine Daten, kein DB-Zugriff -- damit kann `buildDemoEntries()` (und damit `--dry-run`) ohne
// Datenbankverbindung getestet werden (siehe test/seed-demo.test.js).
function buildDemoEntries() {
  return [
    {
      title: "Outlook startet nicht mehr",
      category: "Microsoft 365 & Cloud",
      tags: ["Outlook", "Profil", "Absturz", "Windows"],
      context:
        "Outlook lässt sich nicht öffnen, hängt beim Start oder stürzt sofort wieder ab, obwohl " +
        "andere Office-Anwendungen normal funktionieren.",
      solution_steps: [
        "Outlook komplett schließen (auch im Task-Manager prüfen, ob OUTLOOK.EXE noch läuft).",
        "Outlook mit `outlook.exe /safe` im abgesicherten Modus starten -- startet es dort normal, liegt es an einem Add-In.",
        "Ist das Add-In der Auslöser: unter Datei > Optionen > Add-Ins die COM-Add-Ins deaktivieren und einzeln wieder aktivieren.",
        "Startet Outlook auch im abgesicherten Modus nicht: neues Outlook-Profil anlegen (Systemsteuerung > Mail > Profile anzeigen > Hinzufügen) und als Standardprofil setzen.",
        "Weiterhin ohne Erfolg: `outlook.exe /resetnavpane` bzw. als letzten Schritt die OST-Datei umbenennen, damit Outlook sie neu aufbaut.",
      ],
    },
    {
      title: "Drucker druckt nicht mehr (Druckaufträge stapeln sich)",
      category: "Drucker & MFP",
      tags: ["Drucker", "Spooler", "Windows", "Netzwerkdrucker"],
      context:
        "Druckaufträge bleiben in der Warteschlange hängen, der Drucker reagiert nicht, andere " +
        "PCs im Netz können ebenfalls nicht mehr auf den Drucker drucken.",
      solution_steps: [
        "Druckwarteschlange öffnen und alle hängenden Aufträge löschen.",
        "Dienst **Druckwarteschlange** (Spooler) in den Diensten (services.msc) beenden.",
        "Ordner `C:\\Windows\\System32\\spool\\PRINTERS` leeren (alle Dateien darin löschen).",
        "Dienst **Druckwarteschlange** wieder starten.",
        "Testseite drucken; tritt das Problem wiederholt an diesem Drucker auf, Firmware-Update des Geräts prüfen.",
      ],
    },
    {
      title: "VPN-Verbindung bricht ständig ab",
      category: "Netzwerk",
      tags: ["VPN", "Verbindungsabbruch", "Firewall", "Client"],
      context:
        "Die VPN-Verbindung zum Firmennetz baut sich zwar auf, bricht aber nach kurzer Zeit " +
        "(Sekunden bis wenige Minuten) immer wieder ab.",
      solution_steps: [
        "Client-Version prüfen und ggf. auf die aktuelle Version aktualisieren.",
        "MTU-Größe der VPN-Verbindung reduzieren (z.B. auf 1400), da Fragmentierung häufig die Ursache ist.",
        "Energiesparoptionen des Netzwerkadapters prüfen: **USB-Selektivsuspendierung** und Adapter-Standby deaktivieren.",
        "Prüfen, ob eine lokale Firewall oder ein Sicherheitsprogramm den VPN-Tunnel nach einiger Zeit kappt (Ausnahme eintragen).",
        "Bleibt es instabil: mit dem Anbieter des VPN-Gateways die Keepalive-/Timeout-Einstellungen abgleichen.",
      ],
    },
    {
      title: "Windows-Update hängt bei der Installation",
      category: "Windows & Systeme",
      tags: ["Windows-Update", "Hängt", "Update", "Wartung"],
      context:
        "Ein Windows-Update bleibt seit längerem bei einem bestimmten Prozentsatz stehen oder der " +
        "PC lässt sich während der Installation nicht mehr bedienen.",
      solution_steps: [
        "Mindestens 30-60 Minuten abwarten -- manche Updates brauchen bei der Festplattenoptimierung wirklich lange.",
        "Bringt Warten nichts: PC über den Netzschalter neu starten (Windows setzt ein hängendes Update meist automatisch zurück).",
        "Windows Update-Problembehandlung ausführen (Einstellungen > System > Problembehandlung > Andere Problembehandlungen).",
        "Windows-Update-Zwischenspeicher zurücksetzen: Dienst **wuauserv** stoppen, Ordner `C:\\Windows\\SoftwareDistribution` umbenennen, Dienst wieder starten.",
        "Update danach erneut über Windows Update oder als eigenständigen Download (Microsoft Update-Katalog) einspielen.",
      ],
    },
    {
      title: "Microsoft-365-Passwort zurücksetzen",
      category: "Microsoft 365 & Cloud",
      tags: ["Microsoft 365", "Passwort", "Reset", "Entra ID"],
      context: "Ein Benutzer hat sein Microsoft-365-Passwort vergessen oder das Konto ist gesperrt.",
      solution_steps: [
        "Admin Center öffnen (admin.microsoft.com) unter Benutzer > Aktive Benutzer den Benutzer suchen.",
        "**Kennwort zurücksetzen** wählen und ein temporäres Kennwort vergeben (oder automatisch generieren lassen).",
        "Häkchen **Benutzer muss Kennwort bei nächster Anmeldung ändern** gesetzt lassen.",
        "Temporäres Kennwort auf sicherem Weg (Telefon, nicht E-Mail an dieselbe gesperrte Adresse) an den Benutzer übermitteln.",
        "Bei aktivierter Multi-Faktor-Authentifizierung ggf. zusätzlich die MFA-Methoden des Benutzers zurücksetzen.",
      ],
    },
    {
      title: "Netzlaufwerk ist nicht verbunden",
      category: "Netzwerk",
      tags: ["Netzlaufwerk", "net use", "Dateiserver", "Windows"],
      context:
        "Ein zugeordnetes Netzlaufwerk zeigt im Explorer ein rotes Kreuz oder ist beim Login nicht " +
        "verbunden, obwohl der Dateiserver erreichbar ist.",
      solution_steps: [
        "Erreichbarkeit des Servers prüfen: `ping <servername>` in der Eingabeaufforderung.",
        "Bestehende Verbindung trennen: `net use Z: /delete`.",
        "Laufwerk neu verbinden: `net use Z: \\\\<servername>\\<freigabe> /persistent:yes`.",
        "Bei Anmeldedaten-Problemen: gespeicherte Anmeldeinformationen prüfen (Systemsteuerung > Anmeldeinformationsverwaltung) und veraltete Einträge löschen.",
        "Bleibt es instabil: DNS-Auflösung des Servernamens prüfen (`nslookup <servername>`) statt IP-Adresse fest zu verankern.",
      ],
    },
    {
      title: "Bitlocker-Wiederherstellungsschlüssel finden",
      category: "Sicherheit",
      tags: ["Bitlocker", "Wiederherstellungsschlüssel", "Verschlüsselung", "Entra ID"],
      context:
        "Windows fragt beim Start nach dem Bitlocker-Wiederherstellungsschlüssel, z.B. nach einem " +
        "Hardware- oder BIOS-Wechsel, der Schlüssel selbst ist aber nicht griffbereit.",
      solution_steps: [
        "Ist das Gerät in Microsoft Entra ID (Azure AD) eingebunden: im Admin Center unter Geräte > das Gerät auswählen > Bitlocker-Schlüssel anzeigen.",
        "Alternativ meldet sich der Benutzer selbst unter **myaccount.microsoft.com** > Geräte an und ruft dort seinen Schlüssel ab.",
        "Bei einem lokalen Microsoft-Konto (kein Firmenkonto): unter **account.microsoft.com/devices/recoverykey** nachsehen.",
        "War das Gerät nur in Active Directory (on-prem) eingebunden: Schlüssel im AD-Objekt des Rechners unter der Bitlocker-Recovery-Registerkarte prüfen.",
        "Wurde kein Schlüssel hinterlegt, ist eine Wiederherstellung ohne Neuaufsetzen nicht möglich -- Datensicherung vorher unbedingt prüfen.",
      ],
    },
    {
      title: "Kein Ton/Mikrofon in Microsoft Teams",
      category: "Microsoft 365 & Cloud",
      tags: ["Teams", "Audio", "Mikrofon", "Meeting"],
      context:
        "In einem Teams-Meeting hört der Benutzer die anderen nicht oder wird selbst nicht gehört, " +
        "obwohl Headset/Mikrofon angeschlossen ist.",
      solution_steps: [
        "In Teams oben rechts über die drei Punkte > Einstellungen > Geräte prüfen, ob das richtige Mikrofon/Lautsprecher ausgewählt ist.",
        "Windows-Datenschutzeinstellungen prüfen: Einstellungen > Datenschutz > Mikrofon -- Zugriff für Apps (und explizit für Teams) muss erlaubt sein.",
        "Testanruf über die Teams-Einstellungen (**Testanruf durchführen**) nutzen, um Mikrofon und Lautsprecher getrennt zu prüfen.",
        "Teams-Cache leeren: Teams beenden, Ordner `%appdata%\\Microsoft\\Teams` (bzw. bei neuem Teams `%localappdata%\\Packages\\MSTeams_*\\LocalCache`) löschen, Teams neu starten.",
        "Bleibt es stumm: USB-Headset an einen anderen Port stecken bzw. Windows-Audiotreiber aktualisieren.",
      ],
    },
    {
      title: "Fritz!Box Portfreigabe einrichten",
      category: "Netzwerk",
      tags: ["Fritz!Box", "Portfreigabe", "Router", "Firewall"],
      context:
        "Ein Dienst im lokalen Netz (z.B. eine Kamera oder ein interner Server) soll von außen über " +
        "das Internet erreichbar sein.",
      solution_steps: [
        "Fritz!Box-Oberfläche öffnen (**fritz.box** im Browser) und unter Internet > Freigaben > Portfreigaben anmelden.",
        "**Gerät für Freigaben hinzufügen** wählen und das Zielgerät im Netzwerk auswählen (feste IP-Vergabe vorher empfehlenswert).",
        "Gewünschten Dienst aus der Vorlage wählen oder **andere Anwendung** für einen eigenen Port angeben.",
        "Bei eigenem Port: externen und internen Port sowie Protokoll (TCP/UDP) exakt eintragen.",
        "Freigabe speichern und von außerhalb des lokalen Netzes (z.B. per Mobilfunk) testen, nie nur aus dem eigenen WLAN.",
      ],
    },
    {
      title: "Hyper-V VM startet nicht mehr",
      category: "Windows & Systeme",
      tags: ["Hyper-V", "VM", "Checkpoint", "Virtualisierung"],
      context:
        "Eine virtuelle Maschine im Hyper-V-Manager lässt sich nicht mehr starten, oft nach einem " +
        "Stromausfall, einer fehlgeschlagenen Sicherung oder direkt nach dem Anlegen eines Checkpoints.",
      solution_steps: [
        "Fehlermeldung im Hyper-V-Manager bzw. in der Ereignisanzeige (Windows-Protokolle > System, Quelle Hyper-V-*) genau lesen -- oft steht dort direkt die betroffene Datei.",
        "Prüfen, ob genug freier Speicherplatz auf dem Datenträger vorhanden ist, auf dem die VHDX-Dateien liegen.",
        "Ist ein Checkpoint die Ursache: im Hyper-V-Manager unter Checkpoints den zuletzt erstellten Checkpoint löschen und den Zusammenführungsvorgang abwarten, bevor die VM erneut gestartet wird.",
        "Bei gesperrten Dateien: sicherstellen, dass kein Backup-Programm gerade auf die VHDX-Datei zugreift, dann die VM erneut starten.",
        "Als letzten Schritt die VM-Konfiguration prüfen (Integritätsprüfung über `Test-VHD` in PowerShell) und im Zweifel aus dem letzten funktionierenden Backup wiederherstellen.",
      ],
    },
  ].map((entry) => ({
    category: "Sonstiges",
    visibility: "intern",
    customer: "",
    template: DEFAULT_TEMPLATE,
    ...entry,
  }));
}

// Gleiche Grundform wie insertEntryIfNew() in server.js (Titel-Duplikatsprüfung case-insensitive,
// dieselben Spalten) -- eigenständig hier gehalten, weil server.js seine Funktion nicht exportiert
// und dieses Skript ohne den laufenden Express-Server auskommen muss.
async function insertIfNew(pool, entry) {
  const dup = await pool.query(`SELECT 1 FROM entries WHERE lower(title) = lower($1) LIMIT 1`, [entry.title]);
  if (dup.rows.length > 0) return false;
  await pool.query(
    `INSERT INTO entries (title, category, tags, context, solution_steps, raw_input, created_by, visibility, customer, template)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      entry.title,
      entry.category,
      entry.tags,
      entry.context,
      JSON.stringify(entry.solution_steps),
      "",
      CREATED_BY,
      entry.visibility,
      entry.customer,
      entry.template,
    ]
  );
  return true;
}

// `pool` ist bei dryRun=true nie nötig und wird dann auch nicht angefasst -- so kann `--dry-run`
// vollständig ohne Datenbankverbindung laufen (siehe test/seed-demo.test.js).
async function runSeed(pool, { dryRun = false } = {}) {
  const entries = buildDemoEntries();
  if (dryRun) {
    return { dryRun: true, titles: entries.map((e) => e.title) };
  }
  let created = 0;
  let skipped = 0;
  for (const entry of entries) {
    const inserted = await insertIfNew(pool, entry);
    if (inserted) created++;
    else skipped++;
  }
  return { dryRun: false, created, skipped, total: entries.length };
}

function printHelp() {
  console.log(
    [
      "Demo-Seed für know -- legt allgemeine IT-Support-Standardeinträge an.",
      "",
      "Aufruf:",
      "  node seed-demo.js            Fehlende Einträge anlegen, vorhandene (per Titel) überspringen.",
      "  node seed-demo.js --dry-run  Nur anzeigen, was angelegt würde (keine Datenbankverbindung).",
      "  node seed-demo.js --help     Diese Hilfe anzeigen.",
      "",
      "Verbindungsdaten kommen wie beim Server selbst aus PGHOST/PGUSER/PGPASSWORD/PGDATABASE.",
    ].join("\n")
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  const dryRun = args.includes("--dry-run");

  if (dryRun) {
    const result = await runSeed(null, { dryRun: true });
    console.log(`[dry-run] ${result.titles.length} Demo-Einträge würden geprüft/angelegt (bereits vorhandene Titel werden übersprungen):`);
    for (const title of result.titles) console.log(`  - ${title}`);
    return;
  }

  // pg erst hier laden/verbinden -- ein `--dry-run`/`--help`-Aufruf braucht nie eine Datenbank.
  const { Pool } = require("pg");
  const pool = new Pool({
    host: process.env.PGHOST || "postgresql",
    user: process.env.PGUSER || "know",
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE || "know",
  });
  try {
    const result = await runSeed(pool, { dryRun: false });
    if (result.created === 0) {
      console.log(`know-Demo-Seed: bereits vorhanden (0 von ${result.total} neu angelegt).`);
    } else {
      console.log(`know-Demo-Seed: ${result.created} neu angelegt, ${result.skipped} bereits vorhanden (von ${result.total}).`);
    }
  } finally {
    await pool.end();
  }
}

module.exports = { buildDemoEntries, runSeed, insertIfNew };

if (require.main === module) {
  main().catch((err) => {
    console.error("seed-demo fehlgeschlagen:", err);
    process.exitCode = 1;
  });
}
