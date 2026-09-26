#!/usr/bin/env node
// Demo-Seed für runbooks: fünf Prozessvorlagen mit realistischen Schritten, die drei fiktiven
// Demo-Kunden, drei fiktive Kolleginnen/Kollegen für die Zuständigen-Liste und sechs Durchläufe in
// unterschiedlichen Zuständen (einer überfällig, einer erledigt mit vollständigem Nachweis).
// Idempotent: Vorlagen und Kunden werden am Namen erkannt, Durchläufe am Titel — ein zweiter Lauf
// legt nichts doppelt an. Läuft im Container per `node seed-demo.js`.
"use strict";

const { getDb } = require("./lib/db");
const { computeProgress, deriveStatus } = require("./lib/progress");

const HELP = `Demo-Seed für runbooks

Legt fünf Prozessvorlagen (Mitarbeiter-Onboarding, Mitarbeiter-Offboarding, Neukunden-Aufnahme,
Monatliche Serverwartung, Notfallübung Ransomware), drei fiktive Demo-Kunden und sechs Durchläufe
in unterschiedlichen Zuständen an. Erkennt vorhandene Daten am Namen bzw. Titel und legt nichts
doppelt an.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

const DEMO_CUSTOMERS = ["Musterbau GmbH", "Zahnarztpraxis Dr. Beispiel", "Kanzlei Muster & Partner"];

const DEMO_USERS = [
  { username: "m.weber", name: "Martin Weber", email: "m.weber@systemhaus.example" },
  { username: "s.keller", name: "Sabine Keller", email: "s.keller@systemhaus.example" },
  { username: "j.brandt", name: "Jonas Brandt", email: "j.brandt@systemhaus.example" },
];

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

// extra: optionale Formularfelder je Schritt (Tiefe-Runde runbooks-tiefe, R4) — in der Demo nie
// Pflicht, damit die vorbereiteten, schon abgehakten Schritte stimmig bleiben.
function step(title, description, role, required, estimate_minutes, extra = null) {
  return { title, description, role, required: required ? 1 : 0, estimate_minutes, ...(extra || {}) };
}

function demoTemplates() {
  return [
    {
      name: "Mitarbeiter-Onboarding",
      category: "Personal",
      description: "Neuer Mitarbeiter beim Kunden: Konten, Lizenzen, Hardware und Zugänge einrichten. Bitte spätestens zwei Arbeitstage vor dem ersten Arbeitstag starten.",
      steps: [
        step("Stammdaten vom Kunden einholen", "Vor- und Nachname, Abteilung, Vorgesetzter, Eintrittsdatum, Standort und Telefonbedarf per Ticket bestätigen lassen.", "Service Desk", true, 15),
        step("AD-Benutzerkonto anlegen", "Konto nach Namensschema vorname.nachname im Container der Abteilung anlegen, Ablaufdatum nur bei befristeten Verträgen setzen.", "Systemadministration", true, 10),
        step("Gruppen und Dateifreigaben zuweisen", "Abteilungsgruppen aus der Berechtigungsmatrix übernehmen; keine Einzelberechtigungen auf Ordner vergeben.", "Systemadministration", true, 15),
        step("M365-Lizenz zuweisen und Postfach prüfen", "Lizenz Business Standard zuweisen, Postfach nach der Synchronisation prüfen, Abwesenheitsassistent leer.", "Systemadministration", true, 10, {
          fields: [{ key: "lizenz", label: "Lizenz", type: "select", required: false, options: ["Business Basic", "Business Standard", "Business Premium"] }],
        }),
        step("Telefon und Rufnummer einrichten", "Nebenstelle in der Telefonanlage anlegen, Tischtelefon oder Softphone provisionieren, Rufnummer im Kundenverzeichnis eintragen.", "Telefonie", false, 20),
        step("Notebook vorbereiten", "Gerät aus dem Lager nehmen, per Autopilot-Profil der Abteilung aufsetzen, Seriennummer in der Dokumentation erfassen.", "Technik", true, 60, {
          fields: [
            { key: "seriennummer", label: "Seriennummer", type: "text", required: false },
            { key: "uebergabeprotokoll", label: "Übergabeprotokoll (Foto/PDF)", type: "file", required: false },
          ],
        }),
        step("VPN-Zugang und MFA einrichten", "VPN-Profil zuweisen, Authenticator-App beim Übergabetermin gemeinsam registrieren.", "Systemadministration", true, 15),
        step("Fachanwendungen freischalten", "Zugänge zu ERP und Branchensoftware laut Abteilungsprofil beantragen bzw. anlegen.", "Fachanwendungen", false, 20),
        step("Zugangskarte und Schlüssel ausgeben", "Zugangskarte im Zutrittssystem anlegen, Kartennummer im Übergabeprotokoll notieren.", "Kunde / Verwaltung", false, 10),
        step("Willkommens-E-Mail mit Erstpasswort senden", "Erstpasswort ausschließlich über den vereinbarten zweiten Kanal (Telefon oder Vorgesetzter) übermitteln.", "Service Desk", true, 5),
        step("Übergabegespräch am ersten Arbeitstag", "Anmeldung, Passwortwechsel, MFA-Test, Drucker und Telefon gemeinsam durchgehen.", "Service Desk", true, 30),
        step("Dokumentation abschließen", "Benutzer, Geräte und Zugänge in der Kundendokumentation ergänzen, Ticket schließen.", "Service Desk", true, 15),
      ],
    },
    {
      name: "Mitarbeiter-Offboarding",
      category: "Personal",
      description: "Austritt eines Mitarbeiters beim Kunden: Zugänge sperren, Daten sichern, Hardware zurücknehmen. Sperrung am letzten Arbeitstag ab der vereinbarten Uhrzeit.",
      steps: [
        step("Austrittsdatum und Uhrzeit bestätigen", "Mit Vorgesetztem oder Personalabteilung des Kunden abstimmen, ab wann die Sperrung greifen soll.", "Service Desk", true, 10),
        step("AD-Konto deaktivieren und Passwort zurücksetzen", "Konto deaktivieren, zufälliges Passwort setzen, aktive Sitzungen beenden.", "Systemadministration", true, 10),
        step("MFA-Geräte und VPN-Profil entfernen", "Registrierte Authenticator-Geräte löschen, VPN-Zugang zurückziehen.", "Systemadministration", true, 10),
        step("E-Mail-Weiterleitung und Abwesenheitsnotiz einrichten", "Weiterleitung an die vom Kunden benannte Person, Abwesenheitsnotiz mit neuem Ansprechpartner, Laufzeit 3 Monate.", "Systemadministration", true, 15),
        step("Postfach in freigegebenes Postfach umwandeln", "Postfach in Shared Mailbox umwandeln, Lizenz erst danach entziehen.", "Systemadministration", false, 10),
        step("M365-Lizenz entziehen", "Erst nach Umwandlung des Postfachs; OneDrive-Daten dem Vorgesetzten für 30 Tage freigeben.", "Systemadministration", true, 5),
        step("Telefon und Rufnummer abmelden", "Nebenstelle deaktivieren, Rufumleitung auf Zentrale oder Nachfolger einrichten.", "Telefonie", false, 10),
        step("Hardware zurücknehmen", "Notebook, Dockingstation, Headset, Token und Zugangskarte entgegennehmen und im Rücknahmeprotokoll erfassen.", "Technik", true, 20),
        step("Fachanwendungen sperren", "Zugänge in ERP und Branchensoftware deaktivieren, nicht löschen (Revisionssicherheit).", "Fachanwendungen", true, 15),
        step("Dokumentation aktualisieren und Ticket schließen", "Benutzer als ausgeschieden markieren, Geräte auf Lager setzen, Ticket mit Protokoll schließen.", "Service Desk", true, 15),
      ],
    },
    {
      name: "Neukunden-Aufnahme",
      category: "Vertrieb & Betrieb",
      description: "Ein neuer Kunde wird in Betreuung genommen: Bestandsaufnahme, Zugänge, Monitoring, Dokumentation und Übergabe an den Service Desk.",
      steps: [
        step("Kickoff-Termin mit Ansprechpartnern", "Ansprechpartner Geschäftsführung und IT-Verantwortliche benennen lassen, Eskalationswege festhalten.", "Vertrieb", true, 60),
        step("Bestandsaufnahme Infrastruktur", "Server, Netzwerk, Endgeräte, Drucker, Telefonanlage und Cloud-Dienste erfassen.", "Technik", true, 240),
        step("Administrative Zugänge übernehmen", "Alle Admin-Zugänge in den Passwortmanager übernehmen, alte Dienstleister-Zugänge entfernen.", "Systemadministration", true, 90),
        step("Kundenakte in der Dokumentation anlegen", "Standorte, Netze, Geräte und Verträge in der Kundendokumentation anlegen.", "Service Desk", true, 120),
        step("Monitoring einrichten", "Server, Internetzugang, Zertifikate und Backup-Heartbeat im Monitoring anlegen.", "Systemadministration", true, 60),
        step("Backup prüfen und Wiederherstellung testen", "Bestehende Sicherung prüfen, eine Testwiederherstellung durchführen und protokollieren.", "Systemadministration", true, 120),
        step("Fernwartung ausrollen", "Fernwartungsagent auf allen Servern und Arbeitsplätzen installieren.", "Technik", true, 90),
        step("SLA und Wartungsfenster vereinbaren", "Reaktionszeiten, Wartungsfenster und Erreichbarkeit schriftlich bestätigen.", "Vertrieb", false, 30),
        step("Übergabe an den Service Desk", "Kurzeinweisung des Service Desk in Besonderheiten des Kunden, Kickoff-Protokoll ablegen.", "Service Desk", true, 30),
      ],
    },
    {
      name: "Monatliche Serverwartung",
      category: "Wartung",
      description: "Wiederkehrende Wartung der Serverumgebung eines Kunden im vereinbarten Wartungsfenster. Vor Beginn Kunden informieren.",
      steps: [
        step("Wartungsfenster ankündigen", "Kunden mindestens zwei Arbeitstage vorher per E-Mail informieren.", "Service Desk", true, 10),
        step("Backup-Status prüfen", "Letzte Sicherung erfolgreich? Vor Änderungen keine Wartung ohne aktuelle Sicherung.", "Systemadministration", true, 10),
        step("Windows-Updates auf Domänencontrollern", "Updates installieren, nacheinander neu starten, Replikation prüfen.", "Systemadministration", true, 45),
        step("Windows-Updates auf Anwendungsservern", "Anwendungen vorher sauber beenden, nach Neustart Dienste prüfen.", "Systemadministration", true, 60),
        step("Hypervisor und Firmware prüfen", "Hypervisor-Patches und Firmware-Stände gegen Herstellerempfehlung abgleichen.", "Systemadministration", false, 30),
        step("Speicherplatz und Ereignisprotokolle prüfen", "Datenträger unter 15 % frei melden, kritische Ereignisse der letzten 30 Tage sichten.", "Systemadministration", true, 20),
        step("Funktionstest nach Wartung", "Anmeldung, Dateifreigaben, E-Mail, ERP und Drucken stichprobenartig prüfen.", "Technik", true, 20),
        step("Wartungsbericht an den Kunden senden", "Durchgeführte Arbeiten, Auffälligkeiten und Empfehlungen zusammenfassen.", "Service Desk", true, 15),
      ],
    },
    {
      name: "Notfallübung Ransomware",
      category: "Sicherheit",
      description: "Jährliche Übung des Notfallplans: Erkennung, Isolierung, Wiederherstellung und Kommunikation werden am Tisch durchgespielt und dokumentiert.",
      steps: [
        step("Übungsszenario und Teilnehmer festlegen", "Szenario (z. B. verschlüsselter Dateiserver) und Teilnehmer aus Kunde und Systemhaus festlegen.", "Sicherheitsbeauftragter", true, 30),
        step("Notfallkontakte prüfen", "Erreichbarkeit aller Kontakte im Notfallplan telefonisch prüfen und Änderungen nachtragen.", "Service Desk", true, 20),
        step("Isolierungsschritte durchspielen", "Netzwerktrennung des betroffenen Systems, Sperrung der Konten und Zugriffe am Tisch durchgehen.", "Systemadministration", true, 45),
        step("Wiederherstellung aus Offline-Backup testen", "Ein Testsystem aus der unveränderlichen Sicherung zurücksetzen und die Dauer messen.", "Systemadministration", true, 120),
        step("Kommunikationskette prüfen", "Interne Meldung, Information der Geschäftsführung, Meldepflichten (72 Stunden) durchgehen.", "Sicherheitsbeauftragter", true, 30),
        step("Erkenntnisse und Maßnahmen festhalten", "Schwachstellen und Verbesserungen mit Verantwortlichen und Terminen dokumentieren.", "Sicherheitsbeauftragter", true, 30),
        step("Übungsbericht an den Kunden", "Bericht mit Ablauf, gemessenen Zeiten und Maßnahmenliste versenden.", "Service Desk", false, 20),
      ],
    },
  ];
}

// Sechs Durchläufe; `steps` beschreibt je Position, was beim Seed bereits passiert ist.
function demoRuns(now) {
  return [
    {
      title: "Mitarbeiter-Onboarding – Lena Hoffmann",
      template: "Mitarbeiter-Onboarding",
      customer: "Musterbau GmbH",
      subject: "Lena Hoffmann (Bauleitung)",
      assignee: "m.weber",
      dueAt: now + 3 * DAY,
      createdAt: now - 2 * DAY,
      notes: "Eintritt am kommenden Montag, Notebook liegt bereits im Lager.",
      done: { 1: ["Martin Weber", now - 2 * DAY + 2 * HOUR], 2: ["Martin Weber", now - 1 * DAY], 3: ["Martin Weber", now - 1 * DAY + HOUR], 4: ["Martin Weber", now - 1 * DAY + 2 * HOUR], 6: ["Jonas Brandt", now - 5 * HOUR] },
      notesBySteps: { 6: "Seriennummer NB-2026-0417, Autopilot-Profil Bauleitung." },
    },
    {
      title: "Mitarbeiter-Offboarding – Tobias Krüger",
      template: "Mitarbeiter-Offboarding",
      customer: "Zahnarztpraxis Dr. Beispiel",
      subject: "Tobias Krüger (Empfang)",
      assignee: "s.keller",
      dueAt: now - 1 * DAY,
      createdAt: now - 4 * DAY,
      notes: "Letzter Arbeitstag war gestern — Sperrung noch nicht bestätigt.",
      done: {},
    },
    {
      title: "Neukunden-Aufnahme – Kanzlei Muster & Partner",
      template: "Neukunden-Aufnahme",
      customer: "Kanzlei Muster & Partner",
      subject: "Betreuungsstart 1. Quartal",
      assignee: "m.weber",
      dueAt: now - 20 * DAY,
      createdAt: now - 45 * DAY,
      notes: "Übergabe an den Service Desk erfolgt, Kickoff-Protokoll liegt in der Kundenakte.",
      done: {
        1: ["Martin Weber", now - 44 * DAY],
        2: ["Jonas Brandt", now - 40 * DAY],
        3: ["Martin Weber", now - 39 * DAY],
        4: ["Sabine Keller", now - 36 * DAY],
        5: ["Martin Weber", now - 35 * DAY],
        6: ["Jonas Brandt", now - 33 * DAY],
        7: ["Jonas Brandt", now - 31 * DAY],
        9: ["Sabine Keller", now - 25 * DAY],
      },
      skipped: { 8: ["Martin Weber", now - 30 * DAY, "SLA bereits im Rahmenvertrag vom Vorjahr geregelt, keine separate Vereinbarung nötig."] },
      notesBySteps: { 6: "Testwiederherstellung einer 40-GB-VM in 38 Minuten." },
      completedAt: now - 25 * DAY,
    },
    {
      title: "Monatliche Serverwartung – Musterbau GmbH (September)",
      template: "Monatliche Serverwartung",
      customer: "Musterbau GmbH",
      subject: "September",
      assignee: "j.brandt",
      dueAt: now + 6 * DAY,
      createdAt: now - 1 * DAY,
      notes: "",
      done: { 1: ["Jonas Brandt", now - 1 * DAY + HOUR], 2: ["Jonas Brandt", now - 3 * HOUR], 3: ["Jonas Brandt", now - 2 * HOUR] },
      notesBySteps: { 2: "Letzte Vollsicherung heute 02:10 Uhr erfolgreich." },
    },
    {
      title: "Notfallübung Ransomware – Zahnarztpraxis Dr. Beispiel",
      template: "Notfallübung Ransomware",
      customer: "Zahnarztpraxis Dr. Beispiel",
      subject: "Jahresübung",
      assignee: "s.keller",
      dueAt: now + 14 * DAY,
      createdAt: now - 3 * HOUR,
      notes: "",
      done: {},
    },
    {
      title: "Monatliche Serverwartung – Kanzlei Muster & Partner (August)",
      template: "Monatliche Serverwartung",
      customer: "Kanzlei Muster & Partner",
      subject: "August",
      assignee: "j.brandt",
      dueAt: now - 30 * DAY,
      createdAt: now - 36 * DAY,
      notes: "Abgebrochen: Kunde hat das Wartungsfenster wegen Fristsachen verschoben, Neuplanung im September.",
      done: { 1: ["Jonas Brandt", now - 35 * DAY] },
      cancelled: true,
    },
  ];
}

function findTemplate(db, name) {
  return db.prepare("SELECT * FROM templates WHERE name = ?").get(name);
}
function findCustomer(db, name) {
  return db.prepare("SELECT * FROM customers WHERE name = ?").get(name);
}
function findRun(db, title) {
  return db.prepare("SELECT * FROM runs WHERE title = ?").get(title);
}

function run({ dryRun = false } = {}) {
  const db = getDb();
  const now = Date.now();
  const summary = {
    templatesCreated: 0, templatesExisting: 0,
    customersCreated: 0, customersExisting: 0,
    usersCreated: 0, usersExisting: 0,
    runsCreated: 0, runsExisting: 0,
  };

  const insertTemplate = db.prepare(
    `INSERT INTO templates (name, description, category, steps_json, version, archived, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, 'Demo-Seed', ?, ?)`
  );
  const insertVersion = db.prepare("INSERT INTO template_versions (template_id, version, steps_json, created_at) VALUES (?, ?, ?, ?)");
  const insertCustomer = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)");
  const findUser = db.prepare("SELECT username FROM users_seen WHERE username = ?");
  const insertUser = db.prepare("INSERT INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, ?)");
  const insertRun = db.prepare(
    `INSERT INTO runs (template_id, template_version, customer_id, title, subject, assignee, due_at, status, notes, created_by, created_at, started_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Demo-Seed', ?, ?, ?)`
  );
  const insertStep = db.prepare(
    `INSERT INTO run_steps (run_id, position, title, description, role, required, estimate_minutes, done, done_by, done_at, skipped, skip_reason, note, fields_json, condition_json, role_group)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const tx = db.transaction(() => {
    const templateIds = {};
    for (const t of demoTemplates()) {
      const existing = findTemplate(db, t.name);
      if (existing) {
        summary.templatesExisting++;
        templateIds[t.name] = existing;
        continue;
      }
      summary.templatesCreated++;
      if (!dryRun) {
        const json = JSON.stringify(t.steps);
        const info = insertTemplate.run(t.name, t.description, t.category, json, now, now);
        insertVersion.run(info.lastInsertRowid, 1, json, now);
        templateIds[t.name] = { id: info.lastInsertRowid, version: 1, steps_json: json, name: t.name };
      }
    }

    const customerIds = {};
    for (const name of DEMO_CUSTOMERS) {
      const existing = findCustomer(db, name);
      if (existing) {
        summary.customersExisting++;
        customerIds[name] = existing.id;
        continue;
      }
      summary.customersCreated++;
      if (!dryRun) customerIds[name] = insertCustomer.run(name, now).lastInsertRowid;
    }

    for (const u of DEMO_USERS) {
      if (findUser.get(u.username)) {
        summary.usersExisting++;
        continue;
      }
      summary.usersCreated++;
      if (!dryRun) insertUser.run(u.username, u.name, u.email, now - 7 * DAY);
    }

    for (const r of demoRuns(now)) {
      if (findRun(db, r.title)) {
        summary.runsExisting++;
        continue;
      }
      const template = templateIds[r.template];
      const customerId = customerIds[r.customer];
      if (!dryRun && (!template || !customerId)) throw new Error(`Durchlauf „${r.title}“: Vorlage oder Kunde fehlt`);
      summary.runsCreated++;
      if (dryRun) continue;
      const steps = JSON.parse(template.steps_json);
      const stepStates = steps.map((s, i) => {
        const pos = i + 1;
        const d = r.done && r.done[pos];
        const sk = r.skipped && r.skipped[pos];
        return { done: d ? 1 : 0, skipped: sk ? 1 : 0 };
      });
      const status = r.cancelled ? "abgebrochen" : deriveStatus("offen", stepStates);
      const p = computeProgress(stepStates);
      const startedAt = p.finished > 0 ? r.createdAt + HOUR : null;
      const completedAt = status === "erledigt" ? r.completedAt || now : null;
      const info = insertRun.run(template.id, template.version, customerId, r.title, r.subject, r.assignee, r.dueAt, status, r.notes, r.createdAt, startedAt, completedAt);
      steps.forEach((s, i) => {
        const pos = i + 1;
        const d = r.done && r.done[pos];
        const sk = r.skipped && r.skipped[pos];
        const note = (r.notesBySteps && r.notesBySteps[pos]) || "";
        insertStep.run(
          info.lastInsertRowid, pos, s.title, s.description || "", s.role || "", s.required ? 1 : 0, s.estimate_minutes == null ? null : s.estimate_minutes,
          d ? 1 : 0, d ? d[0] : sk ? sk[0] : null, d ? d[1] : sk ? sk[1] : null,
          sk ? 1 : 0, sk ? sk[2] : null, note,
          JSON.stringify(Array.isArray(s.fields) ? s.fields : []), s.condition ? JSON.stringify(s.condition) : null, s.role_group || ""
        );
      });
    }
  });
  tx();
  return summary;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`runbooks Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Vorlagen ${verb}: ${summary.templatesCreated} (bereits vorhanden: ${summary.templatesExisting})`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Demo-Benutzer ${verb}: ${summary.usersCreated} (bereits vorhanden: ${summary.usersExisting})`);
  console.log(`  Durchläufe ${verb}: ${summary.runsCreated} (bereits vorhanden: ${summary.runsExisting})`);
  if (!dryRun && summary.templatesCreated === 0 && summary.customersCreated === 0 && summary.usersCreated === 0 && summary.runsCreated === 0) {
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
  try {
    printSummary(run({ dryRun }), dryRun);
  } catch (err) {
    console.error("Demo-Seed fehlgeschlagen:", err.message);
    process.exit(1);
  }
}

module.exports = { run, DEMO_CUSTOMERS, DEMO_USERS, demoTemplates, demoRuns };
