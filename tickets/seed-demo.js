#!/usr/bin/env node
// Demo-Seed für tickets: die drei fiktiven Demo-Kunden mit je einem Vertrag (Stundenpaket,
// Flatrate mit Vorgabe-Zeitart MSP2, Einzelabrechnung), zwölf Tickets in verschiedenen Zuständen
// mit Kommentaren, Tätigkeiten verschiedener Zeitarten (AZ0, AZN, MSP1/2, AZG, AZOB, ANF, mit
// „Betrifft", Ort und Von–Bis) und Verlauf, darunter ein SLA-verletztes Ticket und zwei „schon
// erledigte" kleine Leistungen; ein Kunde hat das Meldeformular aktiv. Idempotent über den Kundennamen bzw. den Tickettitel je Kunde: ein zweiter Lauf legt
// nichts doppelt an. Läuft im Container per `node seed-demo.js`.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
const { serviceFetch } = serviceAuth;

// Wie server.js: jeder fetch() an customers bekommt das dienst-eigene Kundenstamm-Geheimnis
// (lib/customers-caller.js). Ohne das lehnt customers die Kontaktliste mit 401 ab.
require("@emha/stack-core/customers-caller").install({ app: "tickets" });
const crypto = require("crypto");
const { getDb, nextTicketNumber, newPublicToken } = require("./lib/db");
const { computeDueDates } = require("./lib/sla");
const { todayIso, addDays } = require("./lib/contracts");
const recurring = require("./lib/recurring");
const AU = require("./lib/automations");
const billing = require("./lib/billing");
const unitPricing = require("./lib/unit-pricing");
const { zonedDayStart } = require("./lib/appointments");
const { seedQuotes } = require("./lib/quotes-seed");
const WEBHOOKS = require("./lib/webhooks");
const MR = require("./lib/monthly-report");
const RECUR = require("./lib/recurrence");
const dokuDevices = require("./lib/doku-devices");
const knowSearch = require("./lib/know-search");

const HELP = `Demo-Seed für tickets

Legt drei fiktive Demo-Kunden (Musterbau GmbH, Zahnarztpraxis Dr. Beispiel, Kanzlei Muster &
Partner) mit je einem Wartungsvertrag, zwölf Tickets mit Kommentaren, Tätigkeiten (Zeitarten
AZ0, AZN, MSP1/MSP2, AZG, AZOB, ANF mit „Betrifft" und Ort) und Verlauf sowie einem aktiven
Meldeformular an. Dazu vier Tags an einigen Tickets, neun Textbausteine (Team und persönlich, mit Kürzel und Variablen, darunter eine Antwort mit {{kunde}} und dem Vornamen des Ansprechpartners) und drei Ticket-Vorlagen
mit Aufgaben (Neuer Mitarbeiter einrichten, Gerät austauschen, Störung Drucker), zwei Wartungspläne, drei Automatisierungsregeln (die RMM-Regel ist AUS) und an
vier Tickets der Musterbau GmbH je zwei bis drei Material-Positionen sowie Termine (drei
geplant, einer erledigt). Dazu fünf Beispielartikel im Artikelstamm (Hardware, Lizenz, Pauschalen; Erkennung über die Artikelnummer). Dazu zwei Demo-Postfächer für den E-Mail-Eingang (inaktiv, Server
example.invalid, ohne Zugangsdaten) und zwei Routing-Regeln (aus). Dazu drei Angebote der Musterbau GmbH (Entwurf, versendet, angenommen mit Auftrag) und fünf Tickets der Musterbau GmbH im Vormonat (mit Antwort, Lösung und Tätigkeiten), damit der Monatsbericht alle Abschnitte füllt. So lassen sich alle Bearbeiten-Dialoge mit Autosave live ausprobieren.
Wiederkehrende Störungen: drei gleichartige Tickets der Musterbau GmbH („Outlook startet nicht“)
und ein Demo-Alarm, der in drei Wochen dreimal ausgelöst hat — daraus zwei Muster in
„Auswertung → Wiederkehrende Störungen“ (ohne Problem-Ticket, das legt man beim Vorführen an).
Ist die IT-Dokumentation erreichbar und der Kunde mit zentraler Kennung synchronisiert, bekommen zwei
Demo-Tickets der Musterbau GmbH ein Gerät (FW-01 am VPN-Ticket, PC-LAGER an den Office-Lizenzen), damit
die Karte „Gerät“ der Ticketakte etwas zeigt; sonst holt ein späterer Lauf das nach.
Ist know erreichbar, bekommt das Demo-Ticket „Drucker im Bauleiterbüro druckt nicht“ einen Verweis auf den
passenden Demo-Eintrag der Wissensdatenbank (Chip „Verknüpft“ am Eintrag); ohne den Eintrag gibt es keinen
Verweis, und ein Verweis auf einen nicht vorhandenen Eintrag wird durch den vorhandenen ersetzt.
Erkennt vorhandene Demo-Daten am Kunden-, Tag- und Vorlagennamen sowie am Tickettitel (Material
und Termine: Demo-Ticket + Bezeichnung/Notiz) und legt nichts doppelt an. Nicht-Demo-Tickets
fasst der Seed nicht an.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const DEMO_USERS = [
  { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example" },
  { username: "b.keller", name: "Ben Keller", email: "b.keller@example" },
];

// Tags und eine Vorlage, damit Filter, Etiketten und „Neu aus Vorlage" sofort etwas zeigen.
// Farben nur aus der festen Palette (grau, blau, gruen, gelb, rot).
const DEMO_TAGS = [
  { name: "Hardware", color: "blau" },
  { name: "Netzwerk", color: "gruen" },
  { name: "Rückruf", color: "gelb" },
  { name: "Vor Ort", color: "grau" },
];

// Welcher Tag an welchem Demo-Ticket hängt (über den Tickettitel zugeordnet).
const DEMO_TICKET_TAGS = {
  "Drucker im Bauleiterbüro druckt nicht": ["Hardware"],
  "VPN-Zugang für neuen Polier einrichten": ["Netzwerk"],
  "Server: Backup-Job seit 3 Tagen fehlgeschlagen": ["Hardware", "Vor Ort"],
  "Praxissoftware startet auf Behandlungsplatz 2 nicht": ["Rückruf"],
  "beA-Anbindung: Signaturkarte wird nicht erkannt": ["Hardware", "Rückruf"],
};

// Ticket-Vorlagen mit Aufgaben (D3): beim Anlegen eines Tickets werden die Aufgaben mit angelegt; „Pflicht“ =
// die Aufgaben müssen vor dem Schließen erledigt sein (Rückfrage). Die erste Vorlage hieß früher „Neuer
// Mitarbeiter“ (5 Punkte): ein vorhandener Bestand wird umbenannt und erweitert, nicht doppelt angelegt.
const DEMO_TEMPLATES = [
  {
    name: "Neuer Mitarbeiter einrichten",
    legacyName: "Neuer Mitarbeiter",
    title: "Arbeitsplatz für neue Kollegin/neuen Kollegen einrichten",
    description: "Bitte Name, Abteilung, Starttermin und benötigte Software ergänzen.",
    priority: "normal",
    category: "Änderung",
    tags: ["Hardware"],
    requireChecklistBeforeClose: true,
    checklist: [
      "Benutzerkonto anlegen", "Postfach einrichten", "Notebook aufsetzen und übergeben", "Telefon/Durchwahl zuweisen",
      "Zugang zu Fachanwendungen und Freigaben einrichten", "Einweisung terminieren", "Übergabeprotokoll unterschreiben lassen", "Gerät im Bestand erfassen",
    ],
  },
  {
    name: "Gerät austauschen",
    title: "Gerät austauschen",
    description: "Bitte Gerät, Standort, Ansprechpartner und gewünschten Termin ergänzen.",
    priority: "normal",
    category: "Änderung",
    tags: ["Hardware", "Vor Ort"],
    requireChecklistBeforeClose: true,
    checklist: [
      "Ersatzgerät vorbereiten und aktualisieren", "Daten und Einstellungen sichern", "Gerät tauschen und anschließen",
      "Daten zurückspielen und Funktion prüfen", "Altgerät zurücknehmen und sicher löschen", "Gerätebestand und Dokumentation aktualisieren",
    ],
  },
  {
    name: "Störung Drucker",
    title: "Drucker druckt nicht",
    description: "Bitte Gerät, Standort und Fehlerbild (Meldung am Display, betroffene Arbeitsplätze) ergänzen.",
    priority: "normal",
    category: "Störung",
    tags: ["Hardware"],
    requireChecklistBeforeClose: false,
    checklist: ["Druckerstatus und Netzwerkverbindung prüfen", "Treiber und Druckwarteschlange prüfen", "Testseite drucken", "Ergebnis mit dem Anwender bestätigen"],
  },
];
const DEMO_TEMPLATE = DEMO_TEMPLATES[0];

// Textbausteine (Migration 12, Bereiche seit 54): Antworten an den Melder und Tätigkeitsbeschreibungen. Idempotent
// über Art + Titel (bei persönlichen zusätzlich der Besitzer). Variablen löst der Server beim Einfügen auf
// (lib/reply-templates.js); Texte an Kunden stehen in Sie-Form. Bestehende Zeilen behalten ihren Text und
// bekommen nur Kürzel und Kategorie, wenn dort noch nichts steht.
const DEMO_TEXT_TEMPLATES = [
  { kind: "reply", scope: "team", title: "Eingangsbestätigung", shortcut: "eingang", category: "Eingang", body: "{{ansprechpartner.anrede}},\n\nvielen Dank für Ihre Meldung. Wir haben sie unter {{ticket.nummer}} ({{ticket.betreff}}) aufgenommen und melden uns, sobald wir mehr wissen.\n\nMit freundlichen Grüßen\n{{techniker.name}}\n{{firma}}" },
  { kind: "reply", scope: "team", title: "Rückfrage: Erreichbarkeit", shortcut: "erreichbar", category: "Rückfrage", body: "{{ansprechpartner.anrede}},\n\nwann sind Sie heute telefonisch erreichbar? Dann schauen wir uns das Problem gemeinsam per Fernwartung an.\n\nMit freundlichen Grüßen\n{{techniker.name}}" },
  { kind: "reply", scope: "team", title: "Erledigt — bitte bestätigen", shortcut: "erledigt", category: "Abschluss", body: "{{ansprechpartner.anrede}},\n\nwir haben das Problem behoben. Bitte prüfen Sie kurz, ob alles wieder funktioniert. Wenn wir nichts von Ihnen hören, schließen wir {{ticket.nummer}} in drei Tagen.\n\nMit freundlichen Grüßen\n{{techniker.name}}" },
  { kind: "reply", scope: "team", title: "Fernwartung vorschlagen", shortcut: "fernwartung", category: "Termin", body: "{{ansprechpartner.anrede}},\n\nwir würden das Problem gern per Fernwartung lösen. Bitte halten Sie dafür Ihren Rechner bereit und melden Sie sich kurz bei uns, wenn es Ihnen passt.\n\nMit freundlichen Grüßen\n{{techniker.name}}" },
  { kind: "reply", scope: "team", title: "Frist nennen", shortcut: "frist", category: "Information", body: "{{ansprechpartner.anrede}},\n\nwir kümmern uns um {{ticket.nummer}} und rechnen mit einer Lösung bis {{frist}}. Sollte sich daran etwas ändern, melden wir uns bei Ihnen.\n\nMit freundlichen Grüßen\n{{techniker.name}}" },
  { kind: "reply", scope: "team", title: "Rückruf anbieten", shortcut: "rueckruf", category: "Rückruf", body: "Guten Tag {{ansprechpartner.vorname}},\n\nzu {{ticket.nummer}} ({{ticket.betreff}}) haben wir für {{kunde}} einiges klären können und rufen Sie gern kurz an. Wann passt es Ihnen heute?\n\nMit freundlichen Grüßen\n{{techniker.name}}\n{{firma}}" },
  { kind: "reply", scope: "personal", owner: "a.schmidt", title: "Nicht erreicht", shortcut: "nichterreicht", category: "Rückruf", body: "{{ansprechpartner.anrede}},\n\nwir haben Sie telefonisch leider nicht erreicht. Wir versuchen es morgen erneut; Sie können uns auch gern zurückrufen.\n\nMit freundlichen Grüßen\n{{techniker.vorname}}" },
  { kind: "activity", scope: "team", title: "Windows-Updates", shortcut: "updates", category: "Wartung", body: "Windows-Updates installiert, Neustart durchgeführt, Funktion geprüft." },
  { kind: "activity", scope: "team", title: "Fernwartung Analyse", shortcut: "analyse", category: "Wartung", body: "Fernwartung: Fehlerbild mit dem Anwender nachgestellt, Ereignisprotokolle geprüft, Ursache eingegrenzt." },
];

// Wartungspläne und Automatisierungsregeln, damit Board, Verwaltung und der Minutenjob in einer
// frischen Installation nicht leer dastehen. Idempotent über Titel bzw. Namen.
const DEMO_RECURRING = [
  {
    customer: "Musterbau GmbH",
    title: "Monatliche Serverprüfung",
    description: "Sichtprüfung der Server, Backups kontrollieren, Updates einspielen.",
    priority: "normal",
    category: "Projekt",
    assignee: "a.schmidt",
    interval: "monatlich",
    dayOfMonth: 1,
    checklist: ["Backup-Protokoll prüfen", "Freien Speicher prüfen", "Sicherheitsupdates einspielen", "Ergebnis im Ticket festhalten"],
  },
  {
    customer: "Zahnarztpraxis Dr. Beispiel",
    title: "Wöchentlicher Blick auf die Datensicherung",
    description: "Kurzkontrolle der nächtlichen Sicherung der Praxissoftware.",
    priority: "hoch",
    category: "Projekt",
    assignee: "b.keller",
    interval: "woechentlich",
    weekday: 1,
    checklist: ["Sicherungsprotokoll lesen", "Bei Fehlern Rücksprache mit der Praxis"],
  },
];

// Material und Termine der Musterbau-Demo-Tickets (Autosave-Dialoge „Material bearbeiten" und
// „Termin bearbeiten"). Zuordnung über den Tickettitel — nur Tickets mit der exakten Demo-Beschreibung
// (demoDescription) des Demo-Kunden werden bestückt. Material wird nach dem Abrechnungslauf angelegt,
// bleibt also offen (ein Demo-Lauf ändert sich nicht).
const DEMO_MATERIALS = {
  "Drucker im Bauleiterbüro druckt nicht": [
    { name: "Trommeleinheit DR-3400", articleNo: "DR-3400", quantity: 1, unit: "Stk", unitPriceCents: 8900, note: "Demo: getauscht, Testdruck ok", daysAgo: 0, by: "a.schmidt" },
    { name: "Tonerkartusche schwarz", articleNo: "TN-3480", quantity: 2, unit: "Stk", unitPriceCents: 4590, daysAgo: 0, by: "a.schmidt" },
    { name: "Netzwerkkabel Cat6, 5 m", articleNo: "KAB-C6-5", quantity: 1, unit: "Stk", unitPriceCents: 490, daysAgo: 0, by: "a.schmidt" },
  ],
  "VPN-Zugang für neuen Polier einrichten": [
    { name: "VPN-Benutzerlizenz", articleNo: "LIC-VPN", quantity: 1, unit: "Stk", unitPriceCents: 3900, note: "Demo: für den neuen Polier", daysAgo: 1, by: "b.keller" },
    { name: "Hardware-Sicherheitsschlüssel", articleNo: "SEC-KEY", quantity: 1, unit: "Stk", unitPriceCents: 5500, serialNo: "DEMO-0042", daysAgo: 1, by: "b.keller" },
  ],
  "Server: Backup-Job seit 3 Tagen fehlgeschlagen": [
    { name: "USB-Festplatte 4 TB", articleNo: "HDD-4TB", quantity: 1, unit: "Stk", unitPriceCents: 11900, serialNo: "DEMO-HDD-7781", note: "Demo: Ersatz für das Sicherungsmedium", daysAgo: 0, by: "b.keller" },
    { name: "Netzteil 500 W", articleNo: "PSU-500", quantity: 1, unit: "Stk", unitPriceCents: 7400, daysAgo: 0, by: "b.keller" },
    { name: "Einrichtung Sicherungsjob", articleNo: null, quantity: 1, unit: "Pausch.", unitPriceCents: 4500, daysAgo: 0, by: "b.keller" },
  ],
  "Office-Lizenzen verlängern": [
    { name: "Microsoft 365 Business Standard, 12 Monate", articleNo: "M365-BS", quantity: 5, unit: "Stk", unitPriceCents: 13800, note: "Demo: Verlängerung", daysAgo: 3, by: "b.keller" },
    { name: "Lizenzverwaltung", articleNo: null, quantity: 1, unit: "Pausch.", unitPriceCents: 2500, daysAgo: 3, by: "b.keller" },
  ],
};
// dayOffset: Tage ab heute (Ortszeit), von/bis in Stunden. Die Notiz ist die Demo-Marke.
const DEMO_APPOINTMENTS = {
  "Drucker im Bauleiterbüro druckt nicht": [
    { username: "a.schmidt", dayOffset: 1, from: 9, to: 10.5, location: "vor_ort", status: "geplant", note: "Demo-Termin: Drucker vor Ort prüfen" },
  ],
  "VPN-Zugang für neuen Polier einrichten": [
    { username: "b.keller", dayOffset: 2, from: 14, to: 15, location: "remote", status: "geplant", note: "Demo-Termin: VPN gemeinsam einrichten" },
  ],
  "Server: Backup-Job seit 3 Tagen fehlgeschlagen": [
    { username: "b.keller", dayOffset: 1, from: 13, to: 15, location: "vor_ort", status: "geplant", note: "Demo-Termin: Sicherungsmedium tauschen" },
  ],
  "Office-Lizenzen verlängern": [
    { username: "b.keller", dayOffset: -1, from: 10, to: 11, location: "remote", status: "erledigt", note: "Demo-Termin: Lizenzen zuweisen" },
  ],
};

// Disposition (Dispositionstafel): Termine der Demo-Techniker in der AKTUELLEN Woche, egal an welchem
// Wochentag der Seed läuft. weekday: 0 = Montag … 4 = Freitag. Mittwoch 10–12 bei b.keller überschneidet
// sich absichtlich mit 9–11 (Konflikthinweis zum Vorführen); Tickets ohne Termin (Zahnarztpraxis,
// Kanzlei) bleiben in der Liste „zu planende Tickets". Die Notiz ist die Demo-Marke (idempotent).
const DEMO_DISPO_APPOINTMENTS = {
  "Drucker im Bauleiterbüro druckt nicht": [
    { username: "a.schmidt", weekday: 0, from: 8, to: 9, location: "remote", status: "geplant", note: "Demo-Dispo: Remote-Vorprüfung Drucker" },
    { username: "a.schmidt", weekday: 3, from: 13, to: 14.5, location: "vor_ort", status: "geplant", note: "Demo-Dispo: Treiber vor Ort neu installieren" },
  ],
  "VPN-Zugang für neuen Polier einrichten": [
    { username: "b.keller", weekday: 0, from: 10, to: 11, location: "remote", status: "geplant", note: "Demo-Dispo: VPN-Zugang vorbereiten" },
    { username: "b.keller", weekday: 2, from: 9, to: 11, location: "vor_ort", status: "geplant", note: "Demo-Dispo: Token beim Polier einrichten" },
  ],
  "Server: Backup-Job seit 3 Tagen fehlgeschlagen": [
    { username: "b.keller", weekday: 2, from: 10, to: 12, location: "vor_ort", status: "geplant", note: "Demo-Dispo: Sicherungsmedium prüfen (überschneidet sich absichtlich)" },
    { username: "a.schmidt", weekday: 4, from: 14, to: 16, location: "remote", status: "geplant", note: "Demo-Dispo: Backup-Nachkontrolle" },
  ],
  "Office-Lizenzen verlängern": [
    { username: "b.keller", weekday: 1, from: 15, to: 16, location: "remote", status: "erledigt", note: "Demo-Dispo: Lizenzen zuweisen (erledigt)" },
  ],
};

const DEMO_AUTOMATIONS = [
  {
    name: "Meldungen aus dem Formular übernehmen",
    trigger: "anlage",
    conditions: { source: "formular" },
    actions: { assignee: "a.schmidt", comment: "Automatisch zugewiesen: Meldung kam über das Kundenformular." },
  },
  {
    name: "Liegengebliebene Tickets melden",
    trigger: "inaktiv",
    conditions: { days: 14 },
    actions: { priority: "hoch", comment: "Seit 14 Tagen keine Änderung — bitte beim Kunden nachfassen." },
  },
  // Workflow-Regeln zum Ausprobieren (Bedingungsgruppen UND/ODER, mehrere Aktionen, Wartezeit). AUS und
  // auf die Musterbau GmbH beschränkt: sie sollen in Produktion nie an echten Tickets etwas tun. `flow`
  // = Gruppen und Schritte der Version 2 (lib/automations.js); die Kundenbedingung setzt der Seed je Gruppe.
  {
    name: "Demo: Dringende Kundenantwort eskalieren",
    trigger: "kunden_kommentar",
    customer: "Musterbau GmbH",
    flow: {
      groups: [
        [{ type: "text", field: "text", contains: "dringend" }],
        [{ type: "text", field: "text", contains: "Notfall" }, { type: "priority", value: "hoch", not: true }],
      ],
      once: false,
      steps: [
        { type: "priority", value: "hoch" },
        { type: "note", text: "Der Kunde meldet Dringlichkeit — bitte sofort prüfen." },
        { type: "notify", username: "a.schmidt" },
      ],
    },
    active: false,
  },
  {
    name: "Demo: Außerhalb der Geschäftszeit nachfassen",
    trigger: "anlage",
    customer: "Musterbau GmbH",
    flow: {
      groups: [[{ type: "time", when: "ausserhalb", weekdays: [] }, { type: "priority", value: "niedrig", not: true }]],
      once: false,
      steps: [
        { type: "note", text: "Außerhalb der Geschäftszeit angelegt — Bearbeitung am nächsten Werktag." },
        { type: "wait", minutes: 60 },
        { type: "notify", username: "a.schmidt" },
      ],
    },
    active: false,
  },
  // RMM-Regel zum Ausprobieren der Maske. AUS: sie soll in Produktion keine echten Tickets anlegen.
  {
    name: "Demo: Server länger offline",
    trigger: "rmm_offline",
    customer: "Musterbau GmbH", // Bedingung Kunde: eingeschaltet träfe sie nie die Server echter Kunden
    conditions: { device: "server", skipMaintenance: true, minutes: 20, skipShutdown: true },
    actions: { priority: "kritisch", autoClose: true },
    active: false,
  },
];

// period_start: erster Tag des laufenden Monats, damit der Kontingentbalken sofort etwas zeigt.
// Kunde mit dem festgeschriebenen Demo-Abrechnungslauf.
const DEMO_BILLING_CUSTOMER = "Musterbau GmbH";
// Demo-Kunde mit Kundenportal (derselbe wie PORTAL_DEMO_CUSTOMER in customers/seed-demo.js).
const PORTAL_DEMO_CUSTOMER = "Musterbau GmbH";

// Beschreibung eines Demo-Tickets -- zugleich die Demo-Marke: nur Zeilen mit GENAU diesem Text
// (plus Kunde und Titel) behandelt der Seed nachträglich als seine eigenen (Portal-Freigabe unten).
function demoDescription(title) {
  return `${title}.\n\nDemo-Ticket: Beschreibung des gemeldeten Problems, Schritte zur Reproduktion und betroffene Geräte stünden hier.`;
}

function monthStart(today) {
  return today.slice(0, 8) + "01";
}

function demoCustomers(today) {
  return [
    {
      name: "Musterbau GmbH",
      contactName: "Petra Musterfrau",
      contactEmail: "it@musterbau.example",
      notes: "Bauunternehmen in Ulm, 25 Arbeitsplätze, ein Server, Baustellen-Tablets.",
      formEnabled: true,
      // slaCalendar: Musterbau rechnet Fristen in Geschäftszeit (Mo–Fr 8–17, Feiertage Baden-Württemberg).
      contract: { slaCalendar: "business", stagedRenewal: true, name: "Wartung Basis 10 h", kind: "stundenpaket", hoursIncluded: 10, period: "monat", periodStart: monthStart(today), renewsAt: addDays(today, 20), hourlyRate: 95, feeCents: 85000, overageCents: 11000, sla: { response: { kritisch: 1, hoch: 4, normal: 8, niedrig: 24 }, resolve: { kritisch: 8, hoch: 24, normal: 48, niedrig: 120 } } },
    },
    {
      name: "Zahnarztpraxis Dr. Beispiel",
      contactName: "Dr. Beispiel",
      contactEmail: "praxis@dr-beispiel.example",
      notes: "Praxis in Augsburg, Praxissoftware auf Terminalserver, Röntgen-PC.",
      formEnabled: false,
      // MSP-Flatrate: Tätigkeiten laufen standardmäßig als MSP Level 2 (pauschal, zählt aufs Kontingent).
      contract: { name: "Rundum-sorglos Flatrate", kind: "flatrate", hoursIncluded: null, period: "jahr", periodStart: addDays(today, -100), renewsAt: addDays(today, 20), hourlyRate: null, feeCents: 1250000, defaultActivityType: "MSP2", sla: { response: { kritisch: 1, hoch: 2, normal: 4, niedrig: 24 }, resolve: { kritisch: 4, hoch: 8, normal: 24, niedrig: 72 } } },
    },
    {
      name: "Kanzlei Muster & Partner",
      contactName: "RA Max Muster",
      contactEmail: "kanzlei@muster-partner.example",
      notes: "Anwaltskanzlei in Stuttgart, beA-Anbindung, DMS.",
      formEnabled: false,
      contract: { name: "Einzelabrechnung nach Aufwand", kind: "einzelabrechnung", hoursIncluded: null, period: "einmalig", periodStart: addDays(today, -400), renewsAt: null, hourlyRate: 110, sla: null },
    },
  ];
}

// ageHours: Alter des Tickets in Stunden. Bei "SLA verletzt" ist es alt und ohne Reaktion.
function demoTickets() {
  return [
    { customer: "Musterbau GmbH", title: "Drucker im Bauleiterbüro druckt nicht", priority: "normal", category: "Störung", status: "offen", assignee: "a.schmidt", ageHours: 5, responseAfterHours: 1,
      reporter: { name: "Petra Musterfrau", email: "it@musterbau.example" }, source: "formular",
      comments: [{ author: "a.schmidt", internal: 0, body: "Vielen Dank für die Meldung, wir schauen uns den Drucker heute noch an.", afterHours: 1 }, { author: "a.schmidt", internal: 1, body: "Vermutlich Treiber nach Windows-Update, Remote-Sitzung 14 Uhr.", afterHours: 1.5 }],
      time: [{ author: "a.schmidt", minutes: 30, type: "AZ0", description: "Fehleranalyse per Fernwartung", startedAt: "09:10", endedAt: "09:40", subject: { kind: "device", id: "demo-drucker-1", name: "Drucker Bauleiterbüro" } }] },
    { customer: "Musterbau GmbH", title: "VPN-Zugang für neuen Polier einrichten", priority: "niedrig", category: "Anfrage", status: "neu", assignee: null, ageHours: 3,
      reporter: { name: "Petra Musterfrau", email: "it@musterbau.example" }, source: "formular", comments: [], time: [] },
    // Bald fällig: hoch = 4 h Reaktion, 3,2 h alt, noch keine Antwort (unter 25 % Rest).
    { customer: "Musterbau GmbH", title: "Server: Backup-Job seit 3 Tagen fehlgeschlagen", priority: "hoch", category: "Störung", status: "offen", assignee: null, ageHours: 3.2, responseAfterHours: null,
      reporter: { name: "Petra Musterfrau", email: "it@musterbau.example" }, source: "intern", comments: [{ author: "b.keller", internal: 1, body: "Meldung aus dem Monitoring übernommen.", afterHours: 0.2 }], time: [] },
    { customer: "Musterbau GmbH", title: "Office-Lizenzen verlängern", priority: "normal", category: "Änderung", status: "geloest", assignee: "b.keller", ageHours: 80, responseAfterHours: 2, resolvedAfterHours: 20,
      reporter: { name: "Petra Musterfrau", email: "it@musterbau.example" }, source: "intern",
      comments: [{ author: "b.keller", internal: 0, body: "Lizenzen sind verlängert und zugewiesen.", afterHours: 20 }],
      time: [{ author: "b.keller", minutes: 45, type: "AZ0", description: "Lizenzverwaltung, Zuweisung" }, { author: "b.keller", minutes: 15, type: "AZOB", description: "Rückfrage Hersteller (Kulanz)" }] },
    { customer: "Zahnarztpraxis Dr. Beispiel", title: "Praxissoftware startet auf Behandlungsplatz 2 nicht", priority: "kritisch", category: "Störung", status: "offen", assignee: "a.schmidt", ageHours: 2, responseAfterHours: 0.3,
      reporter: { name: "Dr. Beispiel", email: "praxis@dr-beispiel.example" }, source: "intern",
      comments: [{ author: "a.schmidt", internal: 0, body: "Wir sind dran, Fernwartung läuft.", afterHours: 0.3 }],
      time: [
        { author: "a.schmidt", minutes: 60, type: "MSP2", description: "Fernwartung, Profilreparatur", subject: { kind: "device", id: "demo-bp2", name: "Behandlungsplatz 2" } },
        { author: "a.schmidt", minutes: 25, type: "AZN", description: "Abends Nachkontrolle nach Praxisschluss" },
      ] },
    { customer: "Zahnarztpraxis Dr. Beispiel", title: "Röntgen-PC: Windows-Update-Fenster verschieben", priority: "niedrig", category: "Anfrage", status: "wartet_kunde", assignee: "b.keller", ageHours: 50, responseAfterHours: 3,
      reporter: { name: "Dr. Beispiel", email: "praxis@dr-beispiel.example" }, source: "intern",
      comments: [{ author: "b.keller", internal: 0, body: "Welches Zeitfenster passt Ihnen? Vorschlag: Mittwoch 19 Uhr.", afterHours: 3 }], time: [{ author: "b.keller", minutes: 10, type: "MSP1", description: "Abstimmung Update-Fenster per Telefon" }] },
    { customer: "Zahnarztpraxis Dr. Beispiel", title: "Neuer Mitarbeiter-Account Empfang", priority: "normal", category: "Änderung", status: "geschlossen", assignee: "a.schmidt", ageHours: 200, responseAfterHours: 1, resolvedAfterHours: 6, closedAfterHours: 30,
      reporter: { name: "Dr. Beispiel", email: "praxis@dr-beispiel.example" }, source: "intern",
      comments: [{ author: "a.schmidt", internal: 0, body: "Account ist angelegt, Zugangsdaten per Telefon übermittelt.", afterHours: 6 }],
      time: [{ author: "a.schmidt", minutes: 40, type: "MSP1", description: "Benutzer angelegt, Gruppen, Postfach", subject: { kind: "user", id: "demo-empfang", name: "Empfang (neu)" } }] },
    // SLA verletzt: Vertrag ohne eigene SLA-Tabelle → Standard-Reaktion 4 h bei "hoch"; 12 h alt,
    // noch keine Reaktion.
    { customer: "Kanzlei Muster & Partner", title: "beA-Anbindung: Signaturkarte wird nicht erkannt", priority: "hoch", category: "Störung", status: "neu", assignee: null, ageHours: 12, responseAfterHours: null,
      reporter: { name: "RA Max Muster", email: "kanzlei@muster-partner.example" }, source: "intern", comments: [], time: [] },
    { customer: "Kanzlei Muster & Partner", title: "DMS-Migration auf neuen Server planen", priority: "niedrig", category: "Projekt", status: "offen", assignee: "b.keller", ageHours: 120, responseAfterHours: 4,
      reporter: { name: "RA Max Muster", email: "kanzlei@muster-partner.example" }, source: "intern",
      comments: [{ author: "b.keller", internal: 0, body: "Angebot für die Migration folgt bis Freitag.", afterHours: 4 }, { author: "b.keller", internal: 1, body: "Aufwand grob 16 h, Wochenende einplanen.", afterHours: 5 }],
      time: [
        { author: "b.keller", minutes: 90, type: "AZ0", description: "Bestandsaufnahme DMS, Serverkapazität", location: "vor_ort", startedAt: "08:30", endedAt: "10:00" },
        { author: "b.keller", minutes: 35, type: "ANF", description: "Anfahrt Stuttgart", location: "vor_ort" },
        { author: "a.schmidt", minutes: 30, type: "AZ0", description: "Angebotsvorbereitung" },
      ] },
    { customer: "Kanzlei Muster & Partner", title: "Outlook-Regel für Fristenpostfach", priority: "niedrig", category: "Anfrage", status: "geloest", assignee: "a.schmidt", ageHours: 60, responseAfterHours: 5, resolvedAfterHours: 8,
      reporter: { name: "RA Max Muster", email: "kanzlei@muster-partner.example" }, source: "intern",
      comments: [{ author: "a.schmidt", internal: 0, body: "Regel ist eingerichtet und getestet: Mails mit dem Betreff „Frist“ landen jetzt im Ordner „Fristen“. Die Regel läuft serverseitig in Exchange und gilt damit auch auf dem Handy und im Webmail.", afterHours: 8 }],
      time: [{ author: "a.schmidt", minutes: 20, type: "AZ0", description: "Regel angelegt, Test" }] },
    // „Schon erledigt": kleine Leistungen, beim Anlegen gleich mit Tätigkeit und Status „Gelöst".
    { customer: "Zahnarztpraxis Dr. Beispiel", title: "Passwort am Empfang zurückgesetzt", priority: "normal", category: "Anfrage", status: "geloest", assignee: "b.keller", ageHours: 26, responseAfterHours: 0, resolvedAfterHours: 0.2,
      reporter: { name: "Dr. Beispiel", email: "praxis@dr-beispiel.example" }, source: "intern",
      // Demo-Passwort mit Absicht im Text: die Karte „Wissen sichern?" entfernt es vor der Übergabe an know.
      comments: [{ author: "b.keller", internal: 1, body: "Temporäres Passwort: Empfang2026! (Demo), beim ersten Anmelden ändern lassen. Anmeldung am Empfangsrechner mit der Kollegin getestet, danach das Profil im Browser neu synchronisiert.", afterHours: 0.2 }],
      time: [{ author: "b.keller", minutes: 10, type: "MSP1", description: "Passwort zurückgesetzt, Anmeldung mit der Kollegin getestet", subject: { kind: "user", id: "demo-empfang", name: "Empfang (neu)" } }] },
    { customer: "Kanzlei Muster & Partner", title: "Garantiefall: Netzteil Scanner getauscht", priority: "normal", category: "Störung", status: "geloest", assignee: "a.schmidt", ageHours: 30, responseAfterHours: 1, resolvedAfterHours: 3,
      reporter: { name: "RA Max Muster", email: "kanzlei@muster-partner.example" }, source: "intern", comments: [],
      time: [{ author: "a.schmidt", minutes: 25, type: "AZG", description: "Netzteil im Rahmen der Herstellergarantie getauscht", location: "vor_ort", subject: { kind: "device", id: "demo-scanner", name: "Scanner Sekretariat" } }] },
  ];
}

// Kundenbericht (P10 monatsbericht): fünf Tickets der Musterbau GmbH im VORMONAT mit Antwort, Lösung und
// Tätigkeiten (eines mit verfehlter Reaktionsfrist, eines noch offen), damit der Monatsbericht in
// Tickets und SLA sowie Zeiten Werte zeigt, egal an welchem Tag der Seed läuft (die übrigen Demo-
// Tickets sind nur Stunden bis Tage alt). Der Monat steht im Titel, so legt der Seed im Folgemonat
// neue an und ein zweiter Lauf im selben Monat nichts doppelt.
function demoHistoryTickets(now = Date.now()) {
  const key = MR.previousMonthKey(now);
  const start = MR.monthBounds(key).start;
  const at = (day, hour) => start + (day - 1) * DAY + hour * HOUR;
  const reporter = { name: "Petra Musterfrau", email: "it@musterbau.example" };
  const def = (day, fields) => ({ customer: "Musterbau GmbH", reporter, source: "intern", ageHours: (now - at(day, 8)) / HOUR, comments: [], ...fields });
  const tag = `(Verlauf ${key})`;
  return [
    def(6, { title: `Outlook meldet Zertifikatsfehler ${tag}`, priority: "normal", category: "Störung", status: "geschlossen", assignee: "b.keller", responseAfterHours: 1, resolvedAfterHours: 3, closedAfterHours: 30,
      comments: [{ author: "b.keller", internal: 0, body: "Zertifikat erneuert, Outlook-Profile geprüft.", afterHours: 3 }],
      time: [{ author: "b.keller", minutes: 45, type: "AZ0", description: "Zertifikat erneuert, Outlook-Profile geprüft" }] }),
    def(14, { title: `Drucker im Bauleiterbüro: Treiber aktualisiert ${tag}`, priority: "normal", category: "Anfrage", status: "geloest", assignee: "a.schmidt", responseAfterHours: 0.5, resolvedAfterHours: 5,
      time: [{ author: "a.schmidt", minutes: 30, type: "AZ0", description: "Treiber auf allen Arbeitsplätzen aktualisiert" }] }),
    def(21, { title: `WLAN auf der Baustelle instabil ${tag}`, priority: "hoch", category: "Störung", status: "geloest", assignee: "b.keller", responseAfterHours: 2, resolvedAfterHours: 20,
      time: [{ author: "b.keller", minutes: 90, type: "AZ0", description: "Access-Point getauscht, Kanalplan angepasst", location: "vor_ort" }, { author: "b.keller", minutes: 30, type: "AZOB", description: "Rückfrage Hersteller (Kulanz)" }] }),
    def(23, { title: `Zugriff auf das Projektlaufwerk fehlt ${tag}`, priority: "normal", category: "Anfrage", status: "geloest", assignee: "a.schmidt", responseAfterHours: 30, resolvedAfterHours: 32,
      time: [{ author: "a.schmidt", minutes: 20, type: "AZ0", description: "Gruppenmitgliedschaft ergänzt" }] }),
    def(27, { title: `Server-Umzug in die neue Halle planen ${tag}`, priority: "niedrig", category: "Projekt", status: "offen", assignee: "a.schmidt", responseAfterHours: 2,
      time: [{ author: "a.schmidt", minutes: 60, type: "AZ0", description: "Bestandsaufnahme und Zeitplan" }] }),
  ];
}

function findCustomer(db, name) {
  return db.prepare("SELECT * FROM customers WHERE name = ?").get(name);
}
function findContract(db, customerId, name) {
  return db.prepare("SELECT * FROM contracts WHERE customer_id = ? AND name = ?").get(customerId, name);
}
function findTicket(db, customerId, title) {
  return db.prepare("SELECT * FROM tickets /* mit Papierkorb: Demo-Seed legt gelöschte Demo-Tickets nicht neu an */ WHERE customer_id = ? AND title = ?").get(customerId, title);
}

function run({ dryRun = false, contacts = null, devices = null, knowEntries = null } = {}) {
  const db = getDb();
  const now = Date.now();
  const today = todayIso(now);
  const summary = {
    customersCreated: 0, customersExisting: 0, contractsCreated: 0, contractsExisting: 0, contractsUpdated: 0, contractRenewalsSet: 0, ticketsCreated: 0, ticketsExisting: 0,
    tagsCreated: 0, templatesCreated: 0, textTemplatesCreated: 0, recurringCreated: 0, recurringExisting: 0, automationsCreated: 0, automationsExisting: 0,
  };

  const seedUsers = db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, ?)");
  if (!dryRun) for (const u of DEMO_USERS) seedUsers.run(u.username, u.name, u.email, now);

  // Tags: über den Namen erkannt (UNIQUE COLLATE NOCASE), ein zweiter Lauf legt keine doppelten an.
  const tagIds = new Map();
  for (const tag of DEMO_TAGS) {
    const existing = db.prepare("SELECT id FROM tags WHERE name = ?").get(tag.name);
    if (existing) {
      tagIds.set(tag.name, existing.id);
      continue;
    }
    summary.tagsCreated++;
    if (!dryRun) tagIds.set(tag.name, db.prepare("INSERT INTO tags (name, color, created_at) VALUES (?, ?, ?)").run(tag.name, tag.color, now).lastInsertRowid);
  }

  // Ticket-Vorlagen mit Aufgaben. Die erste hieß früher „Neuer Mitarbeiter“: ein vorhandener Bestand wird
  // in derselben Zeile umbenannt und erweitert (Tickets daraus bleiben unberührt).
  for (const tpl of DEMO_TEMPLATES) {
    const ids = tpl.tags.map((n) => tagIds.get(n)).filter(Boolean);
    const fields = [tpl.title, tpl.description, tpl.priority, tpl.category, JSON.stringify(ids), JSON.stringify(tpl.checklist), tpl.requireChecklistBeforeClose ? 1 : 0];
    if (db.prepare("SELECT id FROM ticket_templates WHERE name = ?").get(tpl.name)) continue;
    const legacy = tpl.legacyName ? db.prepare("SELECT id FROM ticket_templates WHERE name = ?").get(tpl.legacyName) : null;
    if (legacy) {
      if (!dryRun) {
        db.prepare("UPDATE ticket_templates SET name = ?, title = ?, description = ?, priority = ?, category = ?, tags_json = ?, checklist_json = ?, require_checklist_before_close = ?, updated_at = ? WHERE id = ?")
          .run(tpl.name, ...fields, now, legacy.id);
      }
      continue;
    }
    summary.templatesCreated++;
    if (!dryRun) {
      db.prepare("INSERT INTO ticket_templates (name, title, description, priority, category, tags_json, checklist_json, require_checklist_before_close, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)")
        .run(tpl.name, ...fields, now, now);
    }
  }

  // Textbausteine. Gleiche Art + Titel (bei persönlichen auch der Besitzer) gilt als vorhanden: dann nur Kürzel und
  // Kategorie nachtragen, wo noch nichts steht (und das Kürzel nicht schon vergeben ist) — der Text bleibt.
  for (const tt of DEMO_TEXT_TEMPLATES) {
    const owner = tt.scope === "personal" ? tt.owner : null;
    const existing = db.prepare("SELECT id, shortcut, category FROM text_templates WHERE kind = ? AND title = ? AND scope = ? AND owner IS ?").get(tt.kind, tt.title, tt.scope, owner);
    if (existing) {
      if (!dryRun && (!existing.shortcut || !existing.category)) {
        const taken = !existing.shortcut && tt.shortcut && db.prepare("SELECT 1 FROM text_templates WHERE shortcut = ? AND scope = ? AND owner IS ?").get(tt.shortcut, tt.scope, owner);
        db.prepare("UPDATE text_templates SET shortcut = ?, category = ? WHERE id = ?")
          .run(existing.shortcut || (taken ? null : tt.shortcut || null), existing.category || tt.category || null, existing.id);
      }
      continue;
    }
    summary.textTemplatesCreated++;
    if (!dryRun) {
      db.prepare("INSERT INTO text_templates (kind, scope, owner, title, body, category, shortcut, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)")
        .run(tt.kind, tt.scope, owner, tt.title, tt.body, tt.category || null, tt.shortcut || null, owner || DEMO_USERS[0].username, now, now);
    }
  }

  const contractsByCustomer = new Map();
  for (const def of demoCustomers(today)) {
    let customer = findCustomer(db, def.name);
    if (customer) {
      summary.customersExisting++;
    } else {
      summary.customersCreated++;
      if (!dryRun) {
        const token = def.formEnabled ? crypto.randomBytes(24).toString("base64url") : null;
        const info = db
          .prepare("INSERT INTO customers (name, contact_name, contact_email, notes, form_token, form_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(def.name, def.contactName, def.contactEmail, def.notes, token, def.formEnabled ? 1 : 0, now);
        customer = { id: info.lastInsertRowid, name: def.name };
      }
    }
    const customerId = customer ? customer.id : null;
    let contract = customerId ? findContract(db, customerId, def.contract.name) : null;
    if (contract) {
      summary.contractsExisting++;
      // Bestand aus der Zeit vor dem Geschäftszeiten-Kalender (Migration 35 setzt 24/7): der
      // Demo-Vertrag wird nachgezogen. Nur der Vertrag — bestehende Tickets behalten ihre Fristen.
      // P17 fristen: der Demo-Vertrag der Musterbau GmbH läuft „in 20 Tagen“ ab, damit Vertragsstufe,
      // Attention und Fristen-Zentrale etwas zeigen. Ein Bestandsvertrag ohne nahes Ablaufdatum (leer,
      // abgelaufen oder > 60 Tage) wird nachgezogen; ein bereits naher Termin bleibt, wie er ist.
      if (def.contract.renewsAt && def.contract.stagedRenewal) {
        const left = contract.renews_at ? Math.round((Date.parse(contract.renews_at) - Date.parse(today)) / 86400000) : null;
        if (left === null || left < 0 || left > 60) {
          summary.contractRenewalsSet++;
          if (!dryRun) {
            db.prepare("UPDATE contracts SET renews_at = ? WHERE id = ?").run(def.contract.renewsAt, contract.id);
            contract = { ...contract, renews_at: def.contract.renewsAt };
          }
        }
      }
      if (!dryRun && def.contract.slaCalendar && contract.sla_calendar !== def.contract.slaCalendar) {
        db.prepare("UPDATE contracts SET sla_calendar = ? WHERE id = ?").run(def.contract.slaCalendar, contract.id);
        contract = { ...contract, sla_calendar: def.contract.slaCalendar };
        summary.contractsUpdated++;
      }
    } else {
      summary.contractsCreated++;
      if (!dryRun && customerId) {
        const c = def.contract;
        const info = db
          .prepare(
            `INSERT INTO contracts (customer_id, name, kind, hours_included, period, period_start, renews_at, hourly_rate, sla_response_hours, sla_resolve_hours, active, notes, default_activity_type, created_at,
               hourly_rate_cents, period_fee_cents, overage_rate_cents, sla_calendar)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?)`
          )
          .run(customerId, c.name, c.kind, c.hoursIncluded, c.period, c.periodStart, c.renewsAt, c.hourlyRate, c.sla ? JSON.stringify(c.sla.response) : null, c.sla ? JSON.stringify(c.sla.resolve) : null, c.defaultActivityType || null, now,
            c.hourlyRate != null ? Math.round(c.hourlyRate * 100) : null, c.feeCents || null, c.overageCents || null, c.slaCalendar || "24x7");
        contract = db.prepare("SELECT * FROM contracts WHERE id = ?").get(info.lastInsertRowid);
      }
    }
    if (customerId) contractsByCustomer.set(def.name, { customerId, contract });
  }

  const insertTicket = db.prepare(
    `INSERT INTO tickets (number, customer_id, contract_id, title, description, status, priority, category, assignee, reporter_name, reporter_email, source,
       first_response_at, resolved_at, closed_at, sla_response_due_at, sla_resolve_due_at, created_by, public_token, portal_ref, created_at, updated_at, sla_calendar)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertComment = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, ?, ?)");
  // Tätigkeiten mit Zeitart; `billable` folgt der Zeitart (wie im Server), „Betrifft" als
  // Schnappschuss mit fiktiver doku-Kennung.
  const typeBillable = new Map(db.prepare("SELECT code, billable FROM activity_types").all().map((r) => [r.code, r.billable]));
  const insertTime = db.prepare(
    `INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, description, worked_on, created_at,
       activity_type, started_at, ended_at, location, internal_note, subject_kind, subject_ref_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
  );
  const insertEvent = db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)");

  const tx = db.transaction((defs) => {
    for (const t of defs) {
      const link = contractsByCustomer.get(t.customer);
      const existing = link ? findTicket(db, link.customerId, t.title) : null;
      if (existing) { summary.ticketsExisting++; continue; }
      summary.ticketsCreated++;
      if (dryRun || !link) continue;
      const createdAt = now - t.ageHours * HOUR;
      const due = computeDueDates({ createdAt, priority: t.priority, contract: link.contract });
      const firstResponseAt = t.responseAfterHours != null ? createdAt + t.responseAfterHours * HOUR : null;
      const resolvedAt = t.resolvedAfterHours != null ? createdAt + t.resolvedAfterHours * HOUR : null;
      const closedAt = t.closedAfterHours != null ? createdAt + t.closedAfterHours * HOUR : null;
      const updatedAt = Math.max(createdAt, firstResponseAt || 0, resolvedAt || 0, closedAt || 0);
      const actor = t.source === "formular" ? null : "a.schmidt";
      const description = demoDescription(t.title);
      const info = insertTicket.run(
        nextTicketNumber(db), link.customerId, link.contract ? link.contract.id : null, t.title, description, t.status, t.priority, t.category, t.assignee,
        t.reporter.name, t.reporter.email, t.source, firstResponseAt, resolvedAt, closedAt, due.slaResponseDueAt, due.slaResolveDueAt, actor, newPublicToken(),
        // Review 2026-09-24, Befund 12: ohne eigene portal_ref bliebe jedes Demo-Ticket über das
        // Kundenportal unerreichbar (WHERE portal_ref = ? fände nie eine Zeile mit NULL).
        crypto.randomUUID(), createdAt, updatedAt, due.slaCalendar
      );
      const ticketId = info.lastInsertRowid;
      insertEvent.run(ticketId, actor, "created", JSON.stringify({ source: t.source, priority: t.priority }), createdAt);
      if (t.assignee) {
        insertEvent.run(ticketId, "a.schmidt", "assignee", JSON.stringify({ from: null, to: t.assignee }), createdAt + 10 * 60 * 1000);
        insertEvent.run(ticketId, "a.schmidt", "status", JSON.stringify({ from: "neu", to: "offen", auto: true }), createdAt + 10 * 60 * 1000);
      }
      if (t.status === "wartet_kunde") insertEvent.run(ticketId, t.assignee, "status", JSON.stringify({ from: "offen", to: "wartet_kunde" }), firstResponseAt || createdAt);
      if (resolvedAt) insertEvent.run(ticketId, t.assignee, "status", JSON.stringify({ from: "offen", to: "geloest" }), resolvedAt);
      if (closedAt) insertEvent.run(ticketId, t.assignee, "status", JSON.stringify({ from: "geloest", to: "geschlossen" }), closedAt);
      for (const name of DEMO_TICKET_TAGS[t.title] || []) {
        const tagId = tagIds.get(name);
        if (tagId) db.prepare("INSERT OR IGNORE INTO ticket_tags (ticket_id, tag_id, created_at) VALUES (?, ?, ?)").run(ticketId, tagId, createdAt);
      }
      for (const c of t.comments) insertComment.run(ticketId, c.author, c.body, c.internal, createdAt + c.afterHours * HOUR);
      for (const e of t.time) {
        const workedAt = resolvedAt || firstResponseAt || createdAt;
        const subject = e.subject ? JSON.stringify({ app: "doku", customerCentralId: null, id: e.subject.id, name: e.subject.name }) : null;
        insertTime.run(
          ticketId, link.customerId, link.contract ? link.contract.id : null, e.author, e.minutes, typeBillable.get(e.type) ? 1 : 0, e.description, todayIso(workedAt), workedAt,
          e.type, e.startedAt || null, e.endedAt || null, e.location || "remote", e.subject ? e.subject.kind : null, subject, e.author
        );
        insertEvent.run(ticketId, e.author, "time_added", JSON.stringify({ minutes: e.minutes, billable: !!typeBillable.get(e.type), zeitart: e.type }), workedAt);
      }
    }
  });
  tx(demoTickets());
  // Verlaufs-Tickets des Vormonats für den Kundenbericht: zählen getrennt, die Zähler der Standard-Tickets bleiben.
  {
    const base = { created: summary.ticketsCreated, existing: summary.ticketsExisting };
    tx(demoHistoryTickets(now));
    summary.historyTicketsCreated = summary.ticketsCreated - base.created;
    summary.ticketsCreated = base.created;
    summary.ticketsExisting = base.existing;
  }

  // Kundenportal-Vorführung (Härtung 2026-09-26): customers/seed-demo.js schaltet das Portal für
  // den Demo-Kunden erst JETZT ein (Stichtag portal_enabled_at = Seed-Zeitpunkt), die Demo-Tickets
  // sind aber Stunden bis Tage „alt“ -- nach der Stichtag-Regel (lib/portal-internal.js
  // VISIBLE_SQL) zeigte das Portal deshalb 0 Vorgänge. Statt den Stichtag zu verbiegen, gibt der
  // Seed seine eigenen Demo-Tickets dieses Kunden einzeln frei (portal_visible = 1, derselbe Weg
  // wie „Im Portal zeigen“ in der Ticketansicht). Nur Zeilen mit Demo-Kunde + Demo-Titel +
  // Demo-Beschreibung; ein verborgenes Ticket (portal_hidden) bleibt verborgen; updated_at bleibt
  // unverändert. Zweiter Lauf: 0 neu freigegeben.
  const portalLink = contractsByCustomer.get(PORTAL_DEMO_CUSTOMER);
  summary.portalReleased = 0;
  if (portalLink) {
    const where = "customer_id = ? AND title = ? AND description = ? AND portal_visible = 0 AND COALESCE(portal_hidden, 0) = 0";
    const pending = db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND ${where}`);
    const release = db.prepare(`UPDATE tickets SET portal_visible = 1 WHERE ${where}`);
    // Auch die Verlaufs-Tickets des Vormonats (Kundenbericht): das Demo-Portal zeigt den Monatsbericht
    // mit den Tickets, die darin stehen.
    for (const t of [...demoTickets(), ...demoHistoryTickets(now)]) {
      if (t.customer !== PORTAL_DEMO_CUSTOMER) continue;
      const args = [portalLink.customerId, t.title, demoDescription(t.title)];
      summary.portalReleased += dryRun ? pending.get(...args).n : release.run(...args).changes;
    }
  }

  // Wartungspläne: über Kunde + Titel erkannt.
  for (const plan of DEMO_RECURRING) {
    const link = contractsByCustomer.get(plan.customer);
    if (!link) continue;
    if (db.prepare("SELECT id FROM recurring_tickets WHERE customer_id = ? AND title = ?").get(link.customerId, plan.title)) {
      summary.recurringExisting++;
      continue;
    }
    summary.recurringCreated++;
    if (dryRun) continue;
    const next = recurring.firstRunAt(plan, now);
    db.prepare(
      `INSERT INTO recurring_tickets (title, description, customer_id, contract_id, priority, category, assignee,
         tags_json, checklist_json, "interval", weekday, day_of_month, next_run_at, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, 1, ?)`
    ).run(plan.title, plan.description, link.customerId, link.contract ? link.contract.id : null, plan.priority, plan.category, plan.assignee,
      JSON.stringify(plan.checklist), plan.interval, plan.weekday || null, plan.dayOfMonth || null, next, now);
  }

  // Automatisierungsregeln: über den Namen erkannt.
  for (const rule of DEMO_AUTOMATIONS) {
    const scopeId = rule.customer && contractsByCustomer.get(rule.customer) ? contractsByCustomer.get(rule.customer).customerId : null;
    // Workflow-Regeln (Version 2): die Kundenbedingung steht in jeder Gruppe (UND), alle Gruppen bleiben ODER.
    let seedConditions = rule.conditions;
    let seedActions = rule.actions;
    if (rule.flow) {
      const groups = (rule.flow.groups.length ? rule.flow.groups : [[]]).map((g) => (scopeId ? [{ type: "customer", customerId: scopeId }, ...g] : g));
      const stored2 = AU.storedForm(rule.trigger, AU.canonicalFlow(rule.trigger, { groups, days: rule.flow.days, once: rule.flow.once, steps: rule.flow.steps }));
      seedConditions = stored2.conditions;
      seedActions = stored2.actions;
    } else if (scopeId) {
      rule.conditions = { ...rule.conditions, customerId: scopeId };
      seedConditions = rule.conditions;
    }
    // Ältere Demo-Regeln (flache Form) werden für Ticket-Auslöser in die Form 2 umgeschrieben.
    const moved = rule.flow ? null : AU.migrateStored(rule.trigger, JSON.stringify(seedConditions), JSON.stringify(seedActions));
    if (moved) { seedConditions = JSON.parse(moved.conditionsJson); seedActions = JSON.parse(moved.actionsJson); }
    const stored = db.prepare("SELECT id, conditions_json FROM automations WHERE name = ?").get(rule.name);
    if (stored) {
      summary.automationsExisting++;
      // Eine früher ohne Kundenbedingung angelegte Demo-Regel (nur diese, nur AUS) wird nachgezogen.
      if (!dryRun && scopeId && rule.active === false) {
        const cond = JSON.parse(stored.conditions_json || "{}");
        if (!AU.isV2(cond, null) && !cond.customerId) db.prepare("UPDATE automations SET conditions_json = ? WHERE id = ? AND active = 0").run(JSON.stringify({ ...cond, customerId: scopeId }), stored.id);
      }
      continue;
    }
    summary.automationsCreated++;
    if (dryRun) continue;
    db.prepare('INSERT INTO automations (name, "trigger", conditions_json, actions_json, active, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(rule.name, rule.trigger, JSON.stringify(seedConditions), JSON.stringify(seedActions), rule.active === false ? 0 : 1, now);
  }

  // Abrechnungslauf (Tiefe-Audit A3, Paket 1): ein festgeschriebener Demo-Lauf über den laufenden
  // Monat des Stundenpaket-Kunden (Pauschale + enthaltene Zeiten). Nur, wenn es für ihn noch
  // keinen Lauf gibt und der Entwurf keine offenen Punkte hat.
  summary.billingRunsCreated = 0;
  const billingLink = contractsByCustomer.get(DEMO_BILLING_CUSTOMER);
  if (billingLink && !db.prepare("SELECT 1 FROM billing_runs WHERE customer_ref = ?").get(billingLink.customerId)) {
    const draft = billing.computeDraft(db, { customerId: billingLink.customerId, from: monthStart(today), to: today });
    if (draft && draft.items.length && !draft.blocking) {
      summary.billingRunsCreated++;
      if (!dryRun) {
        const runId = billing.saveDraft(db, draft, { actor: DEMO_USERS[0].username, now });
        billing.finalize(db, runId, { actor: DEMO_USERS[0].username, now });
      }
    }
  }

  // Pauschalen je Gerät/Benutzer (Welle 3) — NACH dem Demo-Lauf oben, damit dessen Entwurf (ohne
  // Zählung) festschreibbar bleibt. Musterbau bekommt Preise je Server/Arbeitsplatz/Netzwerkgerät/
  // Benutzer und eine als Demo markierte Zählung für den laufenden Monat (und den Vormonat, falls
  // der Vertrag dort schon lief). Demo-Zählungen werden nie festgeschrieben (lib/unit-pricing.js),
  // die Vorschau zeigt die Beträge.
  seedUnitPricing(db, contractsByCustomer.get(DEMO_BILLING_CUSTOMER), today, now, dryRun, summary);

  // Material und Termine der Musterbau-Demo-Tickets: nur Tickets mit exakt der Demo-Beschreibung.
  summary.materialsCreated = 0;
  summary.appointmentsCreated = 0;
  const demoLink = contractsByCustomer.get(PORTAL_DEMO_CUSTOMER);
  if (demoLink || dryRun) {
    const demoCustomerId = demoLink ? demoLink.customerId : null;
    const demoTicket = (title) => (demoCustomerId ? db.prepare("SELECT * FROM tickets /* mit Papierkorb: Demo-Seed legt gelöschte Demo-Tickets nicht neu an */ WHERE customer_id = ? AND title = ? AND description = ?").get(demoCustomerId, title, demoDescription(title)) : null);
    const insertMaterial = db.prepare(
      `INSERT INTO ticket_materials (ticket_id, customer_id, name, article_no, quantity, unit, unit_price_cents, serial_no, note, used_on, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertAppointment = db.prepare(
      `INSERT INTO ticket_appointments (ticket_id, username, team_id, starts_at, ends_at, location, note, status, created_by, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    // Im Trockenlauf gibt es die Demo-Tickets evtl. noch nicht: was der Lauf anlegen würde, zählt trotzdem.
    const wouldCreate = (title) => dryRun && demoTickets().some((t) => t.customer === PORTAL_DEMO_CUSTOMER && t.title === title) && !(demoCustomerId && findTicket(db, demoCustomerId, title));
    for (const [title, items] of Object.entries(DEMO_MATERIALS)) {
      const ticket = demoTicket(title);
      if (!ticket) { if (wouldCreate(title)) summary.materialsCreated += items.length; continue; }
      for (const m of items) {
        if (db.prepare("SELECT 1 FROM ticket_materials WHERE ticket_id = ? AND name = ?").get(ticket.id, m.name)) continue;
        summary.materialsCreated++;
        if (dryRun) continue;
        const at = now - (m.daysAgo || 0) * DAY;
        insertMaterial.run(ticket.id, ticket.customer_id, m.name, m.articleNo || null, m.quantity, m.unit, m.unitPriceCents, m.serialNo || null, m.note || null, todayIso(at), m.by, at, at);
        insertEvent.run(ticket.id, m.by, "material_added", JSON.stringify({ name: m.name, quantity: m.quantity, unit: m.unit }), at);
      }
    }
    const weekdayIndex = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 = Montag
    for (const [title, items] of [...Object.entries(DEMO_APPOINTMENTS), ...Object.entries(DEMO_DISPO_APPOINTMENTS)]) {
      const ticket = demoTicket(title);
      if (!ticket) { if (wouldCreate(title)) summary.appointmentsCreated += items.length; continue; }
      for (const a of items) {
        if (db.prepare("SELECT 1 FROM ticket_appointments WHERE ticket_id = ? AND note = ?").get(ticket.id, a.note)) continue;
        summary.appointmentsCreated++;
        if (dryRun) continue;
        const day = zonedDayStart(addDays(today, a.weekday != null ? a.weekday - weekdayIndex : a.dayOffset));
        const startsAt = day + Math.round(a.from * HOUR);
        const endsAt = day + Math.round(a.to * HOUR);
        insertAppointment.run(ticket.id, a.username, startsAt, endsAt, a.location, a.note, a.status, "a.schmidt", now, now);
        insertEvent.run(ticket.id, "a.schmidt", "appointment_added", JSON.stringify({ startsAt, endsAt, location: a.location, status: a.status, username: a.username, userName: a.username, teamName: null }), now);
      }
    }
  }

  seedProjects(db, { tx, summary, contractsByCustomer, today, now, dryRun });
  seedMailboxes(db, now, dryRun, summary);
  seedTelefonie(db, now, dryRun, summary);
  seedApi(db, now, dryRun, summary);
  seedArticles(db, now, dryRun, summary);
  seedAiSuggestions(db, now, dryRun, summary);
  seedCsat(db, { now, dryRun, summary });
  // Angebote (Welle 4): ein Entwurf, ein versendetes, ein angenommenes Angebot der Musterbau GmbH.
  summary.quotesCreated = seedQuotes(db, { now, dryRun, contacts }).created;
  linkDemoContacts(db, contacts, dryRun, summary);
  seedRecurrence(db, { contractsByCustomer, now, dryRun, summary });
  linkDemoDevices(db, devices, dryRun, summary);
  linkDemoKnowEntries(db, knowEntries, dryRun, summary);
  return summary;
}

// Zufriedenheit (P16 csat): Bewertungen zu erledigten Demo-Tickets, wie sie das Kundenportal anlegt
// (Bewertung, interne Notiz, Verlaufseintrag) -- darunter eine schlechte (steht 14 Tage in der Attention
// Queue) und eine Abfrage-Mail zum geschlossenen Ticket der Zahnarztpraxis. Nur Tickets mit exakt dem
// Demo-Titel und nur, wenn noch keine Bewertung existiert; ein zweiter Lauf legt nichts doppelt an. Den
// Schalter „Zufriedenheitsabfrage“ bekommt nur der Portal-Demo-Kunde (Musterbau), und nur beim ersten
// Anlegen -- ein später bewusst ausgeschalteter Schalter bleibt aus.
const DEMO_CSAT = [
  { customer: "Musterbau GmbH", title: "Office-Lizenzen verlängern", score: 5, comment: "Schnell erledigt, vielen Dank.", ageHours: 30 },
  { customer: "Zahnarztpraxis Dr. Beispiel", title: "Neuer Mitarbeiter-Account Empfang", score: 4, comment: "", ageHours: 150, request: true },
  { customer: "Zahnarztpraxis Dr. Beispiel", title: "Passwort am Empfang zurückgesetzt", score: 2, comment: "Es hat zu lange gedauert, bis sich jemand gemeldet hat.", ageHours: 20 },
  { customer: "Kanzlei Muster & Partner", title: "Outlook-Regel für Fristenpostfach", score: 3, comment: "", ageHours: 40 },
  { customer: "Kanzlei Muster & Partner", title: "Garantiefall: Netzteil Scanner getauscht", score: 5, comment: "", ageHours: 25 },
];

function seedCsat(db, { now, dryRun, summary }) {
  summary.csatRatingsCreated = 0;
  for (const d of DEMO_CSAT) {
    const customer = findCustomer(db, d.customer);
    const ticket = customer ? findTicket(db, customer.id, d.title) : null;
    if (!ticket) {
      if (dryRun) summary.csatRatingsCreated++; // würde mit den Demo-Tickets entstehen
      continue;
    }
    if (db.prepare("SELECT 1 FROM ticket_ratings WHERE ticket_id = ?").get(ticket.id)) continue;
    summary.csatRatingsCreated++;
    if (dryRun) continue;
    const at = now - d.ageHours * HOUR;
    const who = ticket.reporter_name || "Kontakt im Kundenportal";
    db.transaction(() => {
      db.prepare("INSERT INTO ticket_ratings (ticket_id, contact_central_id, score, comment, created_at, assignee) VALUES (?, ?, ?, ?, ?, ?)")
        .run(ticket.id, ticket.contact_central_id || null, d.score, d.comment, at, ticket.assignee || null);
      db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, ?, 'portal', ?, ?, 1, ?)")
        .run(ticket.id, who, ticket.contact_central_id || null, `Zufriedenheit aus dem Kundenportal: ${d.score} von 5${d.comment ? `\nKommentar: ${d.comment}` : ""}`, at);
      db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, 'portal_rating', ?, ?)")
        .run(ticket.id, JSON.stringify({ contactName: who, score: d.score }), at);
      if (d.request) {
        db.prepare("INSERT OR IGNORE INTO csat_requests (ticket_id, contact_central_id, sent_at) VALUES (?, ?, ?)")
          .run(ticket.id, ticket.contact_central_id || null, at - 2 * HOUR);
      }
      if (d.customer === PORTAL_DEMO_CUSTOMER) db.prepare("UPDATE customers SET csat_enabled = 1 WHERE id = ?").run(customer.id);
    })();
  }
}


// Wiederkehrende Störungen (Paket D2): drei gleichartige Tickets und ein Alarm, der dreimal
// ausgelöst hat (eine Alarmzeile + zweimal „erneut ausgelöst“, das Ticket blieb offen). Der
// Alarmschlüssel beginnt mit „demo:“ — doku erzeugt nur check:<id>:device:<id>, ein echter Alarm
// landet so nie im Demo-Ticket. Danach bewertet RECUR.runAll die Muster (idempotent).
const DEMO_RECURRENCE = {
  customer: "Musterbau GmbH",
  similar: [
    { title: "Outlook startet nicht", daysAgo: 40, status: "geloest" },
    { title: "Outlook startet nicht mehr", daysAgo: 18, status: "geloest" },
    { title: "AW: Outlook startet wieder nicht", daysAgo: 2, status: "offen" },
  ],
  alarm: { title: "Dienst Druckwarteschlange gestoppt", externalId: "demo:check:spooler:device:pc-empfang", ref: "PC-EMPFANG", firedDaysAgo: [21, 9, 1] },
};
// Eigene Demo-Marke (nicht „Demo-Ticket:“): die Portal-Freigabe der übrigen Demo-Tickets fasst
// diese Vorfälle nicht an — Alarm-Tickets bleiben verborgen, die Outlook-Fälle intern.
function recurrenceDemoDescription(title) {
  return `${title}.

Demo-Vorfall (wiederkehrende Störung): Beschreibung des gemeldeten Problems stünde hier.`;
}
function seedRecurrence(db, { contractsByCustomer, now, dryRun, summary }) {
  summary.recurrenceTicketsCreated = 0;
  summary.recurrencesCreated = 0;
  const link = contractsByCustomer.get(DEMO_RECURRENCE.customer);
  const insertTicket = db.prepare(
    `INSERT INTO tickets (number, customer_id, contract_id, title, description, status, priority, category, assignee, reporter_name, reporter_email, source,
       first_response_at, resolved_at, sla_response_due_at, sla_resolve_due_at, created_by, public_token, portal_ref, portal_hidden, created_at, updated_at, sla_calendar)
     VALUES (?, ?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertEvent = db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)");
  const insertNote = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)");
  const create = (t, { createdAt, status, category, source, assignee, reporter, hidden }) => {
    const due = computeDueDates({ createdAt, priority: "normal", contract: link.contract });
    const resolvedAt = status === "geloest" ? createdAt + 4 * HOUR : null;
    const id = insertTicket.run(
      nextTicketNumber(db), link.customerId, link.contract ? link.contract.id : null, t.title, recurrenceDemoDescription(t.title), status, category, assignee,
      reporter.name, reporter.email, source, assignee ? createdAt + HOUR : null, resolvedAt, due.slaResponseDueAt, due.slaResolveDueAt,
      source === "monitoring" ? null : "a.schmidt", newPublicToken(), crypto.randomUUID(), hidden ? 1 : 0, createdAt, resolvedAt || createdAt, due.slaCalendar
    ).lastInsertRowid;
    insertEvent.run(id, source === "monitoring" ? null : "a.schmidt", "created", JSON.stringify({ source, priority: "normal" }), createdAt);
    if (resolvedAt) insertEvent.run(id, assignee, "status", JSON.stringify({ from: "offen", to: "geloest" }), resolvedAt);
    return id;
  };
  db.transaction(() => {
    for (const t of DEMO_RECURRENCE.similar) {
      if (link && findTicket(db, link.customerId, t.title)) continue;
      summary.recurrenceTicketsCreated++;
      if (dryRun || !link) continue;
      create(t, { createdAt: now - t.daysAgo * DAY, status: t.status, category: "Störung", source: "formular", assignee: t.status === "offen" ? null : "a.schmidt", reporter: { name: "Petra Musterfrau", email: "it@musterbau.example" } });
    }
    const a = DEMO_RECURRENCE.alarm;
    if (!(link && findTicket(db, link.customerId, a.title))) {
      summary.recurrenceTicketsCreated++;
      if (!dryRun && link) {
        const [first, ...again] = a.firedDaysAgo.map((d) => now - d * DAY);
        db.prepare("INSERT OR IGNORE INTO categories (name, sort_order, active, created_at) VALUES ('Alarm', 50, 1, ?)").run(now);
        const id = create(a, { createdAt: first, status: "offen", category: "Alarm", source: "monitoring", assignee: null, reporter: { name: "Dokumentation", email: null }, hidden: true });
        db.prepare(
          `INSERT INTO ticket_alerts (ticket_id, source, external_id, grouped, severity, title, ref_label, url, state, fire_count, first_at, last_at, active)
           VALUES (?, 'doku-rmm', ?, 0, 'warning', ?, ?, NULL, 'firing', ?, ?, ?, 1)`
        ).run(id, a.externalId, a.title, a.ref, a.firedDaysAgo.length, first, again[again.length - 1] || first);
        insertEvent.run(id, null, "alarm", JSON.stringify({ quelle: "doku-rmm", alarm: a.externalId, schwere: "warning" }), first);
        again.forEach((at, i) => {
          insertNote.run(id, "Alarm", `Alarm erneut ausgelöst (${i + 2}×): ${a.title} · ${a.ref}`, at);
          insertEvent.run(id, null, "alarm_erneut", JSON.stringify({ quelle: "doku-rmm", alarm: a.externalId, anzahl: i + 2 }), at);
        });
      }
    }
  })();
  if (!dryRun) summary.recurrencesCreated = RECUR.runAll(db, { now }).created;
}

// Zwei Musterbau-Tickets mit gespeichertem Beispiel-Vorschlag der KI-Einordnung (Karte „KI-Vorschlag"
// in der Ticketakte) — ohne jeden API-Aufruf, die Vorschläge sind von Hand geschrieben und in der
// Karte als „Beispiel" gekennzeichnet. Nur bei Tickets mit exakt der Demo-Beschreibung und nur, wenn
// noch kein Vorschlag existiert; ein zweiter Lauf legt nichts doppelt an.
const DEMO_AI_SUGGESTIONS = [
  {
    title: "VPN-Zugang für neuen Polier einrichten",
    suggestion: { summary: "Ein neuer Polier braucht einen VPN-Zugang für den Zugriff auf die Bauprojekte von unterwegs.", category: "Änderung", priority: "normal", team: "Ad-hoc", similar: [] },
  },
  {
    title: "Server: Backup-Job seit 3 Tagen fehlgeschlagen",
    suggestion: { summary: "Der nächtliche Backup-Job des Servers schlägt seit drei Tagen fehl; es gibt derzeit keine aktuelle Datensicherung.", category: "Störung", priority: "kritisch", team: "Werkstatt", similar: [] },
  },
];

// Demo-Tickets und Demo-Anrufe der Ansprechpartner-Verknuepfung nachziehen: `contacts` ist die
// Kontaktliste des Kundenstamms ({ id, customerId, name, email } wie in GET /api/internal/customers).
// Ein Demo-Ticket (Beschreibung = demoDescription) bekommt contact_central_id, wenn Kunde (central_id)
// und Melder-E-Mail zu genau einem Kontakt passen; ohne Verknuepfung haengt der 3CX-Ablauf "am letzten
// offenen Ticket des Kontakts vermerken" nie an einem Demo-Ticket. Idempotent: nur wo NULL.
// Gerät am Demo-Ticket (Paket rmm-im-ticket): die Karte „Gerät“ der Ticketakte braucht ein Gerät aus der
// IT-Dokumentation. FW-01 hat im Demo-RMM einen Agenten, PC-LAGER keinen — so zeigt die Karte beide
// Zustände. Die Geräteliste des Kunden holt der Aufruf vorab aus doku (fetchDemoDevices); ohne Liste,
// ohne zentrale Kundenkennung am Kunden oder bei Gerät eines anderen Kunden geschieht nichts. Ein schon
// zugeordnetes Gerät bleibt; ein zweiter Lauf ändert nichts.
const DEMO_DEVICE_TICKETS = [
  { customer: PORTAL_DEMO_CUSTOMER, title: "VPN-Zugang für neuen Polier einrichten", device: "FW-01" },
  { customer: PORTAL_DEMO_CUSTOMER, title: "Office-Lizenzen verlängern", device: "PC-LAGER" },
];
function linkDemoDevices(db, devices, dryRun, summary) {
  summary.deviceRefsSet = 0;
  if (!Array.isArray(devices) || devices.length === 0) return;
  const byName = new Map(devices.map((d) => [d.name, d]));
  const find = db.prepare(
    `SELECT t.id, c.central_id FROM tickets t JOIN customers c ON c.id = t.customer_id
      WHERE t.deleted_at IS NULL AND c.name = ? AND t.title = ? AND t.device_ref_json IS NULL AND c.central_id IS NOT NULL`
  );
  for (const spec of DEMO_DEVICE_TICKETS) {
    const row = find.get(spec.customer, spec.title);
    const d = byName.get(spec.device);
    if (!row || !d || d.customerCentralId !== row.central_id) continue;
    const v = dokuDevices.sanitizeRef({ deviceId: d.deviceId, customerCentralId: d.customerCentralId, name: d.name, key: d.key, source: d.source });
    if (v.error) continue;
    summary.deviceRefsSet++;
    if (dryRun) continue;
    db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ? AND device_ref_json IS NULL").run(JSON.stringify(v.value), row.id);
    db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, 'device', ?, ?)").run(row.id, JSON.stringify({ name: v.value.name, key: v.value.key, from: null }), Date.now());
  }
}

// Demo-Tickets mit einem Verweis auf den Demo-Eintrag der Wissensdatenbank (Chip „Verknüpft“ am Eintrag,
// „Wissensartikel öffnen“ an der Ticketakte). `entry` ist der Titel, unter dem der know-Seed
// (know/seed-demo.js) den Eintrag anlegt — die Kennung, über die der Aufruf ihn in know findet. Offene
// Tickets: die gelösten behalten die Karte „Wissen sichern?“ (shouldPromptKnow zeigt sie nur ohne Verweis).
const DEMO_KNOW_TICKETS = [
  { customer: PORTAL_DEMO_CUSTOMER, title: "Drucker im Bauleiterbüro druckt nicht", entry: "Drucker druckt nicht mehr (Druckaufträge stapeln sich)" },
];
// `entries`: Treffer aus know ([{ id, title, url }], vorab geholt von fetchDemoKnowEntries). Ohne Liste oder
// ohne den Eintrag mit genau diesem Titel geschieht nichts — nie ein Verweis auf etwas, das es nicht gibt.
// Nur das Demo-Ticket selbst (Kunde, Titel UND Demo-Beschreibung); ein Verweis auf einen anderen Eintrag
// (etwa ein früherer, inzwischen gelöschter) wird auf den vorhandenen Demo-Eintrag gesetzt. Kein Verlaufs-
// eintrag: „als Wissensartikel übernommen“ wäre hier falsch, der Eintrag stammt nicht aus dem Ticket.
function linkDemoKnowEntries(db, entries, dryRun, summary) {
  summary.knowLinksSet = 0;
  if (!Array.isArray(entries) || entries.length === 0) return;
  const byTitle = new Map();
  for (const e of entries) {
    if (e && e.id != null && typeof e.title === "string") byTitle.set(e.title.trim().toLowerCase(), e);
  }
  const find = db.prepare(
    `SELECT t.id, t.know_entry_id FROM tickets t JOIN customers c ON c.id = t.customer_id
      WHERE t.deleted_at IS NULL AND c.name = ? AND t.title = ? AND t.description = ?`
  );
  for (const spec of DEMO_KNOW_TICKETS) {
    const ticket = find.get(spec.customer, spec.title, demoDescription(spec.title));
    const entry = byTitle.get(spec.entry.trim().toLowerCase());
    const id = entry ? Number(entry.id) : NaN;
    if (!ticket || !Number.isInteger(id) || id <= 0 || ticket.know_entry_id === id) continue;
    summary.knowLinksSet++;
    if (dryRun) continue;
    const url = typeof entry.url === "string" && /^https?:\/\//.test(entry.url) ? entry.url.slice(0, 500) : null;
    db.prepare("UPDATE tickets SET know_entry_id = ?, know_entry_url = ? WHERE id = ?").run(id, url, ticket.id);
  }
}

function linkDemoContacts(db, contacts, dryRun, summary) {
  summary.contactLinksSet = 0;
  if (!Array.isArray(contacts) || !contacts.length) return;
  const byCustomer = new Map();
  for (const c of contacts) {
    if (!c || !c.id || c.deletedAt) continue;
    const list = byCustomer.get(c.customerId) || [];
    list.push(c);
    byCustomer.set(c.customerId, list);
  }
  const tickets = db.prepare(
    `SELECT t.id, t.title, t.description, t.reporter_email, c.central_id
       FROM tickets t JOIN customers c ON c.id = t.customer_id
      WHERE t.deleted_at IS NULL AND t.contact_central_id IS NULL AND c.central_id IS NOT NULL AND t.reporter_email IS NOT NULL`
  ).all();
  for (const t of tickets) {
    if (t.description !== demoDescription(t.title)) continue;
    const email = String(t.reporter_email).trim().toLowerCase();
    const matches = (byCustomer.get(t.central_id) || []).filter((c) => c.email && String(c.email).trim().toLowerCase() === email);
    if (matches.length !== 1) continue;
    summary.contactLinksSet++;
    if (!dryRun) db.prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ? AND contact_central_id IS NULL").run(String(matches[0].id), t.id);
  }
  // Demo-Anrufe: Kontakt ueber den gespeicherten Namen am Kunden des Anrufs.
  const calls = db.prepare(
    `SELECT p.id, p.contact_name, c.central_id FROM phone_calls p JOIN customers c ON c.id = p.customer_id
      WHERE p.contact_central_id IS NULL AND p.dedupe_key LIKE 'demo-3cx-%' AND c.central_id IS NOT NULL`
  ).all();
  for (const p of calls) {
    const matches = (byCustomer.get(p.central_id) || []).filter((c) => c.name === p.contact_name);
    if (matches.length !== 1) continue;
    summary.contactLinksSet++;
    if (!dryRun) db.prepare("UPDATE phone_calls SET contact_central_id = ? WHERE id = ? AND contact_central_id IS NULL").run(String(matches[0].id), p.id);
  }
}

const DEMO_UNIT_PRICING = {
  countDay: "monatsletzter", basis: "agenten_doku", userSource: "doku", manualUsers: null,
  lines: {
    server: { priceCents: 4900, minQty: 1, tiers: [], article: "MSP-SERVER" },
    arbeitsplatz: { priceCents: 1900, minQty: 10, tiers: [{ from: 25, priceCents: 1700 }], article: "MSP-ARBEITSPLATZ" },
    netzwerk: { priceCents: 900, minQty: 0, tiers: [], article: "MSP-NETZWERK" },
    benutzer: { priceCents: 450, minQty: 0, tiers: [], article: "MSP-BENUTZER" },
  },
};
function demoUnitList() {
  const list = [
    { name: "MB-DC01", cls: "server", source: "agent", kind: "domain-controller · Windows Server 2022" },
    { name: "MB-FILE01", cls: "server", source: "agent", kind: "windows-server · Windows Server 2022" },
    { name: "FW-Sophos", cls: "netzwerk", source: "doku", kind: "Firewall" },
    { name: "SW-Core", cls: "netzwerk", source: "doku", kind: "Switch" },
    { name: "AP-Buero", cls: "netzwerk", source: "doku", kind: "Access Point" },
    { name: "DR-Buero", cls: "sonstige", source: "doku", kind: "Drucker" },
  ];
  for (let i = 1; i <= 14; i += 1) list.push({ name: `MB-PC${String(i).padStart(2, "0")}`, cls: "arbeitsplatz", source: "agent", kind: "windows-workstation · Windows 11 Pro" });
  for (let i = 1; i <= 2; i += 1) list.push({ name: `MB-NB${String(i).padStart(2, "0")}`, cls: "arbeitsplatz", source: "agent", kind: "windows-notebook · Windows 11 Pro" });
  const order = ["server", "arbeitsplatz", "netzwerk", "sonstige"];
  return list.sort((a, b) => order.indexOf(a.cls) - order.indexOf(b.cls) || a.name.localeCompare(b.name, "de"));
}

function seedUnitPricing(db, link, today, now, dryRun, summary) {
  summary.unitPricingSet = 0;
  summary.unitCountsCreated = 0;
  if (!link || !link.contract) return;
  let contract = db.prepare("SELECT * FROM contracts WHERE id = ?").get(link.contract.id);
  if (!contract) return;
  if (!contract.unit_pricing) {
    summary.unitPricingSet++;
    if (dryRun) contract = { ...contract, unit_pricing: JSON.stringify(DEMO_UNIT_PRICING) };
    else {
      db.prepare("UPDATE contracts SET unit_pricing = ? WHERE id = ? AND unit_pricing IS NULL").run(JSON.stringify(DEMO_UNIT_PRICING), contract.id);
      contract = db.prepare("SELECT * FROM contracts WHERE id = ?").get(contract.id);
    }
  }
  const cfg = unitPricing.configOf(contract);
  if (!cfg) return;
  const list = demoUnitList();
  const classes = { server: 0, arbeitsplatz: 0, netzwerk: 0, sonstige: 0 };
  for (const d of list) classes[d.cls] += 1;
  const count = { classes, users: { documented: 18, m365Licensed: 17 }, list };
  const windows = unitPricing.unitWindows(contract, cfg, unitPricing.previousMonthStart(today), today);
  for (const w of windows) {
    if (unitPricing.openCount(db, contract.id, w.start)) continue;
    if (db.prepare("SELECT 1 FROM device_counts WHERE contract_id = ? AND period_start = ?").get(contract.id, w.start)) continue;
    summary.unitCountsCreated++;
    if (dryRun) continue;
    unitPricing.storeCount(db, { contract, window: w, count, provisional: today < w.countDay, demo: true, source: "demo", now, actor: "seed-demo" });
  }
}

function seedAiSuggestions(db, now, dryRun, summary) {
  summary.aiSuggestionsCreated = 0;
  const customer = db.prepare("SELECT id FROM customers WHERE name = ?").get(PORTAL_DEMO_CUSTOMER);
  for (const d of DEMO_AI_SUGGESTIONS) {
    const ticket = customer ? db.prepare("SELECT id FROM tickets /* mit Papierkorb: Demo-Seed legt gelöschte Demo-Tickets nicht neu an */ WHERE customer_id = ? AND title = ? AND description = ?").get(customer.id, d.title, demoDescription(d.title)) : null;
    if (!ticket) {
      // Trockenlauf ohne die Demo-Tickets: zählt, was der echte Lauf anlegen würde.
      if (dryRun && !customer) summary.aiSuggestionsCreated++;
      continue;
    }
    const existing = db.prepare("SELECT suggestion_json, applied_json, state, demo FROM ticket_ai_suggestions WHERE ticket_id = ?").get(ticket.id);
    if (existing) {
      // Nachziehen: ein noch unberuehrter Beispiel-Vorschlag bekommt die Kategorie der aktuellen
      // Vorlage (der aeltere Stand stimmte mit der Ticket-Kategorie ueberein, die Karte zeigte also
      // keine Zeile "Kategorie"). Angewandte/verworfene Vorschlaege bleiben, wie sie sind.
      if (!existing.demo || existing.state !== "offen" || existing.applied_json !== "[]") continue;
      let old = null;
      try { old = JSON.parse(existing.suggestion_json); } catch { old = null; }
      const wanted = db.prepare("SELECT name FROM categories WHERE name = ?").get(d.suggestion.category);
      if (!old || !wanted || old.category === wanted.name) continue;
      summary.aiSuggestionsUpdated = (summary.aiSuggestionsUpdated || 0) + 1;
      if (!dryRun) db.prepare("UPDATE ticket_ai_suggestions SET suggestion_json = ? WHERE ticket_id = ?").run(JSON.stringify({ ...old, category: wanted.name }), ticket.id);
      continue;
    }
    summary.aiSuggestionsCreated++;
    if (dryRun) continue;
    const team = d.suggestion.team ? db.prepare("SELECT id, name FROM teams WHERE name = ?").get(d.suggestion.team) : null;
    const category = db.prepare("SELECT name FROM categories WHERE name = ?").get(d.suggestion.category);
    const stored = { summary: d.suggestion.summary, category: category ? category.name : null, priority: d.suggestion.priority, teamId: team ? team.id : null, teamName: team ? team.name : null, customer: null, device: null, similar: d.suggestion.similar };
    db.prepare("INSERT INTO ticket_ai_suggestions (ticket_id, state, suggestion_json, applied_json, model, demo, created_at) VALUES (?, 'offen', ?, '[]', 'Beispiel', 1, ?)").run(ticket.id, JSON.stringify(stored), now);
    db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, 'ai_suggested', ?, ?)").run(ticket.id, JSON.stringify({ model: "Beispiel" }), now);
  }
}

// Zwei Demo-Postfächer (INAKTIV, Server example.invalid — es wird nie ein echter Server angefragt,
// und ein Demo-Postfach wird nie abgerufen) und zwei Routing-Regeln, damit die Verwaltung
// „E-Mail-Eingang" gefüllt aussieht. Erkannt über die Adresse bzw. den Regelnamen; ein zweiter Lauf
// legt nichts doppelt an. Keine Zugangsdaten.
const DEMO_MAILBOXES = [
  { name: "Support (Demo)", address: "support@beispiel-it.example", team: "Ad-hoc", category: "Störung", priority: "normal", signature: "Beispiel IT · Service Desk · 0731 000000" },
  { name: "Buchhaltung (Demo)", address: "rechnung@beispiel-it.example", team: "Werkstatt", category: "Anfrage", priority: "niedrig", signature: "Beispiel IT · Buchhaltung" },
];
const DEMO_MAIL_RULES = [
  { name: "Musterbau: Domain → Kunde (Demo)", kind: "sender_domain", value: "musterbau.example", customer: "Musterbau GmbH" },
  { name: "Rechnung im Betreff → Anfrage (Demo)", kind: "subject_contains", value: "Rechnung", category: "Anfrage", priority: "niedrig", mailbox: "rechnung@beispiel-it.example" },
];

function seedMailboxes(db, now, dryRun, summary) {
  summary.mailboxesCreated = 0;
  summary.mailRulesCreated = 0;
  const teamId = (name) => (db.prepare("SELECT id FROM teams WHERE name = ?").get(name) || {}).id || null;
  const category = (name) => (db.prepare("SELECT 1 FROM categories WHERE name = ?").get(name) ? name : null);
  DEMO_MAILBOXES.forEach((m, i) => {
    if (db.prepare("SELECT 1 FROM mailboxes WHERE lower(address) = ?").get(m.address)) return;
    summary.mailboxesCreated++;
    if (dryRun) return;
    db.prepare(
      `INSERT INTO mailboxes (name, address, kind, imap_host, imap_port, imap_secure, imap_user, imap_folder, team_id, default_category, default_priority, signature, active, demo, sort_order, created_at, updated_at)
       VALUES (?, ?, 'imap', 'example.invalid', 993, 1, ?, 'INBOX', ?, ?, ?, ?, 0, 1, ?, ?, ?)`
    ).run(m.name, m.address, m.address, teamId(m.team), category(m.category), m.priority, m.signature, (i + 1) * 10, now, now);
  });
  DEMO_MAIL_RULES.forEach((r, i) => {
    if (db.prepare("SELECT 1 FROM mail_rules WHERE name = ?").get(r.name)) return;
    summary.mailRulesCreated++;
    if (dryRun) return;
    const customer = r.customer ? db.prepare("SELECT id FROM customers WHERE name = ?").get(r.customer) : null;
    const box = r.mailbox ? db.prepare("SELECT id FROM mailboxes WHERE lower(address) = ?").get(r.mailbox) : null;
    db.prepare(
      `INSERT INTO mail_rules (sort_order, name, kind, match_value, mailbox_id, customer_id, team_id, category, priority, active, demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, 1, ?, ?)`
    ).run((i + 1) * 10, r.name, r.kind, r.value, box ? box.id : null, customer ? customer.id : null, r.category ? category(r.category) : null, r.priority || null, now, now);
  });
}

// 3CX-Anbindung: eine Demo-Anlage OHNE gültigen Schlüssel (der Hash stammt von Zufallsbytes, die nie
// ausgegeben werden — 3CX kann sich damit nicht anmelden) und zwei protokollierte Anrufe der
// Musterbau GmbH an deren erstem offenen Demo-Ticket, damit die Karte „Telefonate“ samt
// Tätigkeitsvorschlag und das Anrufprotokoll gefüllt aussehen. Die Rufnummern der Ansprechpartner
// (Petra Musterfrau 0731 1234561, Jonas Musterbauer 0731 1234562) stehen im Kundenstamm-Seed.
// Erkannt über den Anlagennamen bzw. den Dedupe-Schlüssel; ein zweiter Lauf legt nichts doppelt an.
const DEMO_3CX_SYSTEM = "3CX Demo-Anlage";
const DEMO_3CX_CALLS = [
  { key: "demo-3cx-1", type: "Inbound", direction: "eingehend", number: "+49 731 1234561", name: "Petra Musterfrau", seconds: 312, ext: "105", agent: "Anna Schmidt", hoursAgo: 26 },
  { key: "demo-3cx-2", type: "Outbound", direction: "ausgehend", number: "+49 731 1234562", name: "Jonas Musterbauer", seconds: 95, ext: "106", agent: "Ben Keller", hoursAgo: 3 },
];

function seedTelefonie(db, now, dryRun, summary) {
  summary.threecxSystemsCreated = 0;
  summary.callsCreated = 0;
  let system = db.prepare("SELECT id FROM threecx_systems WHERE name = ?").get(DEMO_3CX_SYSTEM);
  if (!system) {
    summary.threecxSystemsCreated++;
    if (!dryRun) {
      const hash = crypto.createHash("sha256").update(crypto.randomBytes(32)).digest("hex");
      const info = db
        .prepare(
          `INSERT INTO threecx_systems (name, key_hash, key_hint, journal_mode, journal_missed, journal_unknown, create_contacts, active, demo, created_by, created_at, updated_at)
           VALUES (?, ?, 'tcx_demo…000', 'append', 1, 'log', 0, 0, 1, 'demo', ?, ?)`
        )
        .run(DEMO_3CX_SYSTEM, hash, now, now);
      system = { id: Number(info.lastInsertRowid) };
    }
  }
  const customer = db.prepare("SELECT id FROM customers WHERE name = ?").get(DEMO_BILLING_CUSTOMER);
  const ticket = customer
    ? db.prepare("SELECT id FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND status NOT IN ('geloest','geschlossen') ORDER BY id LIMIT 1").get(customer.id)
    : null;
  if (!ticket) return;
  for (const c of DEMO_3CX_CALLS) {
    if (db.prepare("SELECT 1 FROM phone_calls WHERE dedupe_key = ?").get(c.key)) continue;
    summary.callsCreated++;
    if (dryRun || !system) continue;
    const started = now - c.hoursAgo * HOUR;
    const suggested = Math.max(1, Math.ceil(c.seconds / 60));
    const e164 = c.number.replace(/\s/g, "");
    db.prepare(
      `INSERT INTO phone_calls (system_id, dedupe_key, direction, call_type, number_raw, number_e164, contact_central_id, contact_name, customer_id, ticket_id,
         extension, agent_username, agent_name, duration_s, started_at, suggested_minutes, result, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'angehaengt', ?)`
    ).run(system.id, c.key, c.direction, c.type, c.number, e164, c.name, customer.id, ticket.id, c.ext, c.agent, c.seconds, started, suggested, started);
    db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, '3cx', 'call', ?, ?)").run(
      ticket.id, JSON.stringify({ richtung: c.direction, art: c.type, dauerSekunden: c.seconds, nummer: e164, nebenstelle: c.ext, vorschlagMinuten: suggested }), started
    );
  }
}

// API & Webhooks (Welle 4): ein Demo-Schlüssel OHNE gültigen Klartext (Hash aus nie ausgegebenen
// Zufallsbytes, mit Ablaufdatum — damit kann sich nie jemand anmelden) und ein ausgeschalteter
// Demo-Webhook auf example.com (auflösbar). Sein Signatur-Geheimnis wird mit dem Server-Schlüssel gesiegelt,
// fehlt der Schlüssel, bleibt ein Platzhalter („Geheimnis erneuern“ ersetzt ihn). Erkannt am Namen + demo = 1.
const DEMO_API_KEY = "Demo: n8n Ticket-Import";
const DEMO_API_KEY_RMM = "Demo: RMM-Überwachung (Alarme)";
const DEMO_WEBHOOK = "Demo: neue Tickets an n8n";

// Artikelstamm: fünf fiktive Beispielartikel (Hardware, Lizenz, Pauschalen). Idempotent über die
// Artikelnummer; ein vorhandener Artikel (auch ein später geänderter) bleibt unangetastet.
const DEMO_ARTICLES = [
  { articleNo: "HW-SW24P", name: "Switch 24 Port PoE+", description: "Managed Switch, 24x Gigabit PoE+, 4x SFP, lüfterlos.", unit: "Stk", unitPriceCents: 38900, taxRateBp: 1900 },
  { articleNo: "HW-PK6-2M", name: "Patchkabel Cat6 2 m", description: "", unit: "Stk", unitPriceCents: 495, taxRateBp: 1900 },
  { articleNo: "LIZ-M365-BP", name: "Microsoft 365 Business Premium, monatlich", description: "Lizenz je Benutzer und Monat, Abrechnung über den Vertrag.", unit: "Pausch.", unitPriceCents: 2290, taxRateBp: 1900 },
  { articleNo: "PA-EINRICHT", name: "Einrichtung Arbeitsplatz (Pauschale)", description: "Neuer PC oder Notebook: Grundinstallation, Updates, Domänenaufnahme, Übergabe.", unit: "Pausch.", unitPriceCents: 14900, taxRateBp: 1900 },
  { articleNo: "PA-ANFAHRT", name: "Anfahrtspauschale", description: "", unit: "Pausch.", unitPriceCents: null, taxRateBp: 1900 },
];

function seedArticles(db, now, dryRun, summary) {
  summary.articlesCreated = 0;
  const exists = db.prepare("SELECT 1 FROM articles WHERE article_no = ?");
  const insert = db.prepare("INSERT INTO articles (article_no, name, description, unit, unit_price_cents, tax_rate_bp, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)");
  for (const a of DEMO_ARTICLES) {
    if (exists.get(a.articleNo)) continue;
    summary.articlesCreated++;
    if (!dryRun) insert.run(a.articleNo, a.name, a.description, a.unit, a.unitPriceCents, a.taxRateBp, now, now);
  }
}

function seedApi(db, now, dryRun, summary) {
  summary.apiKeysCreated = 0;
  summary.webhooksCreated = 0;
  if (!db.prepare("SELECT 1 FROM api_keys WHERE name = ? AND demo = 1").get(DEMO_API_KEY)) {
    summary.apiKeysCreated++;
    if (!dryRun) {
      const publicId = crypto.randomBytes(6).toString("hex");
      const hash = crypto.createHash("sha256").update(crypto.randomBytes(32)).digest("hex");
      db.prepare(
        `INSERT INTO api_keys (public_id, key_hash, key_hint, name, owner, owner_name, scopes_json, ip_allowlist_json, expires_at, demo, created_by, created_at)
         VALUES (?, ?, ?, ?, 'a.schmidt', 'Anna Schmidt', ?, '[]', ?, 1, 'demo', ?)`
      ).run(publicId, hash, `sdk_${publicId}…demo`, DEMO_API_KEY, JSON.stringify(["tickets:read", "tickets:write", "customers:read"]), now + 365 * DAY, now);
    }
  }
  // Paket api-rmm: Demo-Schlüssel mit RMM-Bereichen (zeigt die neuen Bereiche in der Liste; ebenso ohne Klartext).
  if (!db.prepare("SELECT 1 FROM api_keys WHERE name = ? AND demo = 1").get(DEMO_API_KEY_RMM)) {
    summary.apiKeysCreated++;
    if (!dryRun) {
      const publicId = crypto.randomBytes(6).toString("hex");
      const hash = crypto.createHash("sha256").update(crypto.randomBytes(32)).digest("hex");
      db.prepare(
        `INSERT INTO api_keys (public_id, key_hash, key_hint, name, owner, owner_name, scopes_json, ip_allowlist_json, expires_at, demo, created_by, created_at)
         VALUES (?, ?, ?, ?, 'a.schmidt', 'Anna Schmidt', ?, '["203.0.113.0/24"]', ?, 1, 'demo', ?)`
      ).run(publicId, hash, `sdk_${publicId}…demo`, DEMO_API_KEY_RMM, JSON.stringify(["devices:read", "customers:read", "rmm:read", "rmm:alerts"]), now + 180 * DAY, now);
    }
  }
  // Demo-Webhook: Ziel auf example.com (löst auf, damit sich das Formular ohne Fehler speichern
  // lässt), Signatur-Geheimnis mit dem Server-Schlüssel gesiegelt und damit lesbar (Test senden,
  // Zustell-Log). Ist der Schlüssel nicht gesetzt (Test/Vorschau), bleibt der Platzhalter. Ein
  // älterer Demo-Webhook mit example.invalid und Platzhalter wird nachgezogen (idempotent).
  const hookUrl = "https://example.com/webhook/service-desk";
  const sealNow = (id) => {
    const secret = WEBHOOKS.newSecret();
    return { enc: WEBHOOKS.createSealer().seal(secret, `webhook:${id}`), hint: WEBHOOKS.secretHint(secret) };
  };
  const demoHook = db.prepare("SELECT id, url, secret_enc FROM webhooks WHERE name = ? AND demo = 1").get(DEMO_WEBHOOK);
  if (!demoHook) {
    summary.webhooksCreated++;
    if (!dryRun) {
      const id = Number(db.prepare(
        `INSERT INTO webhooks (name, url, events_json, secret_enc, secret_hint, include_internal, active, owner, owner_name, demo, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'demo:ungueltig', 'whsec_…demo', 0, 0, 'a.schmidt', 'Anna Schmidt', 1, 'demo', ?, ?)`
      ).run(DEMO_WEBHOOK, hookUrl, JSON.stringify(["ticket.created", "ticket.status_changed"]), now, now).lastInsertRowid);
      if (WEBHOOKS.keyReady()) {
        const s = sealNow(id);
        db.prepare("UPDATE webhooks SET secret_enc = ?, secret_hint = ? WHERE id = ?").run(s.enc, s.hint, id);
      }
    }
  } else if (!dryRun && (demoHook.url.includes("example.invalid") || (demoHook.secret_enc === "demo:ungueltig" && WEBHOOKS.keyReady()))) {
    if (demoHook.url.includes("example.invalid")) db.prepare("UPDATE webhooks SET url = ? WHERE id = ?").run(hookUrl, demoHook.id);
    if (demoHook.secret_enc === "demo:ungueltig" && WEBHOOKS.keyReady()) {
      const s = sealNow(demoHook.id);
      db.prepare("UPDATE webhooks SET secret_enc = ?, secret_hint = ? WHERE id = ?").run(s.enc, s.hint, demoHook.id);
    }
    summary.webhooksUpdated = (summary.webhooksUpdated || 0) + 1;
  }
}

// Projekte light (Welle 4, Migration 43): das Musterbau-Projekt „Serverumzug“ mit vier Aufgaben und
// zwei zugeordneten Demo-Tickets samt Zeiten (24 h von 40 h Budget = 60 %). Die Tickets tragen die
// Demo-Beschreibung (Demo-Marke), damit Abrechnung und Aufräumen sie als Demo erkennen; sie werden
// bewusst NACH dem Demo-Abrechnungslauf angelegt und bleiben offen. Idempotent über Kunde + Projektname
// bzw. Tickettitel; ein bereits vorhandenes Projekt wird nicht verändert.
const DEMO_PROJECT = {
  customer: "Musterbau GmbH",
  name: "Serverumzug",
  description: "Demo: Umzug des Dateiservers auf neue Hardware mit Datenmigration und Cutover am Wochenende.",
  owner: "a.schmidt",
  budgetMinutes: 40 * 60,
  tasks: [
    { title: "Bestandsaufnahme Server und Dienste", assignee: "a.schmidt", done: true },
    { title: "Migrationsplan mit Kunden abstimmen", assignee: "a.schmidt", done: true },
    { title: "Daten und Freigaben migrieren", assignee: "b.keller", done: false, dueInDays: 5 },
    { title: "Cutover und Abnahme durch den Kunden", assignee: "a.schmidt", done: false, dueInDays: 9 },
  ],
  tickets: ["Serverumzug: Bestandsaufnahme und Planung", "Serverumzug: Daten und Dienste migrieren"],
  appointment: { title: "Serverumzug: Daten und Dienste migrieren", dayOffset: 3, from: 8, to: 12, username: "b.keller", location: "vor_ort", note: "Demo: Cutover Dateiserver" },
};
function demoProjectTickets() {
  const reporter = { name: "Petra Musterfrau", email: "it@musterbau.example" };
  return [
    { customer: DEMO_PROJECT.customer, title: DEMO_PROJECT.tickets[0], priority: "niedrig", category: "Projekt", status: "geloest", assignee: "a.schmidt", ageHours: 150, responseAfterHours: 1, resolvedAfterHours: 40,
      reporter, source: "intern", comments: [{ author: "a.schmidt", internal: 1, body: "Bestand aufgenommen, Migrationsplan liegt beim Kunden.", afterHours: 40 }],
      time: [
        { author: "a.schmidt", minutes: 240, type: "AZ0", description: "Bestandsaufnahme Server, Freigaben und Dienste" },
        { author: "a.schmidt", minutes: 300, type: "AZ0", description: "Migrationsplan und Zeitfenster abgestimmt" },
      ] },
    { customer: DEMO_PROJECT.customer, title: DEMO_PROJECT.tickets[1], priority: "niedrig", category: "Projekt", status: "offen", assignee: "b.keller", ageHours: 6, responseAfterHours: 1,
      reporter, source: "intern", comments: [], time: [
        { author: "b.keller", minutes: 480, type: "AZ0", description: "Erste Datenmigration (Testlauf) auf den neuen Server" },
        { author: "b.keller", minutes: 240, type: "AZ0", description: "Berechtigungen und Freigaben übertragen" },
        { author: "a.schmidt", minutes: 180, type: "AZ0", description: "Abstimmung Zeitfenster, Rollback-Plan" },
      ] },
  ];
}
function seedProjects(db, { tx, summary, contractsByCustomer, today, now, dryRun }) {
  summary.projectsCreated = 0;
  summary.projectTicketsCreated = 0;
  const base = { created: summary.ticketsCreated, existing: summary.ticketsExisting };
  tx(demoProjectTickets());
  summary.projectTicketsCreated = summary.ticketsCreated - base.created;
  // Die Zähler der Musterbau-Tickets bleiben die der zehn Standard-Tickets.
  summary.ticketsCreated = base.created;
  summary.ticketsExisting = base.existing;
  const link = contractsByCustomer.get(DEMO_PROJECT.customer);
  const customer = link ? { id: link.customerId } : findCustomer(db, DEMO_PROJECT.customer);
  if (!customer) return;
  // Kundenportal-Vorführung wie bei den Standard-Tickets: die Projekt-Tickets des Demo-Kunden geben
  // sich frei (ein ausdrücklich verborgenes bleibt verborgen). Zählt in portalReleased mit.
  const where = "customer_id = ? AND title = ? AND description = ? AND portal_visible = 0 AND COALESCE(portal_hidden, 0) = 0";
  const pending = db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND ${where}`);
  const release = db.prepare(`UPDATE tickets SET portal_visible = 1 WHERE ${where}`);
  for (const title of DEMO_PROJECT.tickets) {
    const args = [customer.id, title, demoDescription(title)];
    summary.portalReleased = (summary.portalReleased || 0) + (dryRun ? pending.get(...args).n : release.run(...args).changes);
  }
  let project = db.prepare("SELECT * FROM projects WHERE customer_id = ? AND name = ?").get(customer.id, DEMO_PROJECT.name);
  if (!project) {
    summary.projectsCreated++;
    if (dryRun) return;
    const id = db
      .prepare(
        `INSERT INTO projects (customer_id, name, description, owner, status, start_date, end_date, budget_minutes, demo, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'aktiv', ?, ?, ?, 1, 'seed-demo', ?, ?)`
      )
      .run(customer.id, DEMO_PROJECT.name, DEMO_PROJECT.description, DEMO_PROJECT.owner, addDays(today, -7), addDays(today, 14), DEMO_PROJECT.budgetMinutes, now, now).lastInsertRowid;
    project = { id };
    const insertTask = db.prepare("INSERT INTO project_tasks (project_id, title, assignee, due_date, done, done_at, done_by, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    DEMO_PROJECT.tasks.forEach((t, i) => insertTask.run(id, t.title, t.assignee, t.dueInDays != null ? addDays(today, t.dueInDays) : null, t.done ? 1 : 0, t.done ? now - (4 - i) * DAY : null, t.done ? t.assignee : null, i + 1, now));
  }
  if (dryRun) return;
  // Zuordnung der Demo-Tickets (nur Zeilen mit Demo-Beschreibung und ohne Projekt).
  const assign = db.prepare("UPDATE tickets SET project_id = ? WHERE customer_id = ? AND title = ? AND description = ? AND project_id IS NULL");
  for (const title of DEMO_PROJECT.tickets) assign.run(project.id, customer.id, title, demoDescription(title));
  // Ein Termin am zweiten Ticket („Nächste Termine“ auf der Projektseite).
  const appt = DEMO_PROJECT.appointment;
  const ticket = db.prepare("SELECT id FROM tickets /* mit Papierkorb: Demo-Seed legt gelöschte Demo-Tickets nicht neu an */ WHERE customer_id = ? AND title = ? AND description = ?").get(customer.id, appt.title, demoDescription(appt.title));
  if (ticket && !db.prepare("SELECT 1 FROM ticket_appointments WHERE ticket_id = ? AND note = ?").get(ticket.id, appt.note)) {
    const day = zonedDayStart(addDays(today, appt.dayOffset));
    db.prepare(
      `INSERT INTO ticket_appointments (ticket_id, username, team_id, starts_at, ends_at, location, note, status, created_by, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, 'geplant', 'a.schmidt', ?, ?)`
    ).run(ticket.id, appt.username, day + Math.round(appt.from * HOUR), day + Math.round(appt.to * HOUR), appt.location, appt.note, now, now);
  }
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`tickets Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Verträge ${verb}: ${summary.contractsCreated} (bereits vorhanden: ${summary.contractsExisting}${summary.contractsUpdated ? `, auf Geschäftszeiten umgestellt: ${summary.contractsUpdated}` : ""}${summary.contractRenewalsSet ? `, Ablaufdatum auf „in 20 Tagen“ gesetzt: ${summary.contractRenewalsSet}` : ""})`);
  console.log(`  Tickets ${verb}: ${summary.ticketsCreated} (bereits vorhanden: ${summary.ticketsExisting})`);
  console.log(`  Verlaufs-Tickets des Vormonats (Kundenbericht) ${verb}: ${summary.historyTicketsCreated || 0} (${PORTAL_DEMO_CUSTOMER})`);
  console.log(`  Tags ${verb}: ${summary.tagsCreated} · Ticket-Vorlagen ${verb}: ${summary.templatesCreated} · Textbausteine ${verb}: ${summary.textTemplatesCreated}`);
  console.log(`  Wartungspläne ${verb}: ${summary.recurringCreated} (bereits vorhanden: ${summary.recurringExisting})`);
  console.log(`  Automatisierungsregeln ${verb}: ${summary.automationsCreated} (bereits vorhanden: ${summary.automationsExisting})`);
  console.log(`  Abrechnungsläufe ${verb}: ${summary.billingRunsCreated || 0}`);
  console.log(`  Pauschalen je Gerät/Benutzer ${verb}: ${summary.unitPricingSet || 0} Vertrag · ${summary.unitCountsCreated || 0} Demo-Zählung(en) (${DEMO_BILLING_CUSTOMER})`);
  console.log(`  Projekte ${verb}: ${summary.projectsCreated || 0} (Demo „${DEMO_PROJECT.name}“ mit ${DEMO_PROJECT.tasks.length} Aufgaben) · Projekt-Tickets ${verb}: ${summary.projectTicketsCreated || 0}`);
  console.log(`  Material-Positionen ${verb}: ${summary.materialsCreated || 0} · Termine ${verb}: ${summary.appointmentsCreated || 0} (Demo-Tickets der ${PORTAL_DEMO_CUSTOMER})`);
  console.log(`  E-Mail-Eingang ${verb}: ${summary.mailboxesCreated || 0} Demo-Postfächer (inaktiv, example.invalid) · ${summary.mailRulesCreated || 0} Routing-Regeln (aus)`);
  console.log(`  3CX ${verb}: ${summary.threecxSystemsCreated || 0} Demo-Anlage (ohne gültigen Schlüssel) · ${summary.callsCreated || 0} Anrufe`);
  console.log(`  API & Webhooks ${verb}: ${summary.apiKeysCreated || 0} Demo-Schlüssel (ohne gültigen Klartext) · ${summary.webhooksCreated || 0} Demo-Webhook (aus, example.com)`);
  console.log(`  Artikelstamm (Beispielartikel) ${verb}: ${summary.articlesCreated || 0} von ${DEMO_ARTICLES.length}`);
  console.log(`  KI-Vorschläge (Beispiel, ohne API-Aufruf) ${verb}: ${summary.aiSuggestionsCreated || 0} (${PORTAL_DEMO_CUSTOMER})`);
  console.log(`  Angebote (Demo: Entwurf, versendet, angenommen) ${verb}: ${summary.quotesCreated || 0} (${PORTAL_DEMO_CUSTOMER})`);
  console.log(`  Zufriedenheit (Demo-Bewertungen aus dem Kundenportal, eine davon schlecht) ${verb}: ${summary.csatRatingsCreated || 0}`);
  console.log(`  Ansprechpartner-Verknüpfung (Demo-Tickets/-Anrufe) ${dryRun ? "würde gesetzt" : "gesetzt"}: ${summary.contactLinksSet || 0}${summary.aiSuggestionsUpdated ? ` · KI-Beispielvorschläge nachgezogen: ${summary.aiSuggestionsUpdated}` : ""}`);
  console.log(`  Gerät an Demo-Tickets (Karte „Gerät“, FW-01 / PC-LAGER) ${dryRun ? "würde gesetzt" : "gesetzt"}: ${summary.deviceRefsSet || 0}`);
  console.log(`  Verweis auf Demo-Eintrag der Wissensdatenbank (Drucker-Ticket) ${dryRun ? "würde gesetzt" : "gesetzt"}: ${summary.knowLinksSet || 0}`);
  console.log(`  Im Kundenportal ${dryRun ? "würden freigegeben" : "freigegeben"}: ${summary.portalReleased || 0} Demo-Tickets (${PORTAL_DEMO_CUSTOMER})`);
  console.log(`  Wiederkehrende Störungen ${verb}: ${summary.recurrenceTicketsCreated || 0} Demo-Tickets (3 gleichartige + 1 Alarm 3×) · ${summary.recurrencesCreated || 0} Muster (${DEMO_RECURRENCE.customer})`);
  if (!dryRun && summary.customersCreated === 0 && summary.contractsCreated === 0 && !summary.contractRenewalsSet && summary.ticketsCreated === 0 && !summary.billingRunsCreated && !summary.portalReleased && !summary.materialsCreated && !summary.appointmentsCreated && !summary.mailboxesCreated && !summary.mailRulesCreated && !summary.threecxSystemsCreated && !summary.callsCreated && !summary.aiSuggestionsCreated && !summary.contactLinksSet && !summary.aiSuggestionsUpdated && !summary.unitPricingSet && !summary.unitCountsCreated && !summary.projectsCreated && !summary.projectTicketsCreated && !summary.historyTicketsCreated && !summary.apiKeysCreated && !summary.webhooksCreated && !summary.webhooksUpdated && !summary.quotesCreated && !summary.csatRatingsCreated && !summary.recurrenceTicketsCreated && !summary.recurrencesCreated && !summary.knowLinksSet && !summary.articlesCreated) {
    console.log("  Bereits vorhanden — nichts zu tun.");
  }
}

// Kontaktliste aus dem Kundenstamm (nur lesen). Ohne Secret oder bei Fehler: null -- der Seed laeuft
// dann ohne Kontakt-Verknuepfung weiter und meldet das.
async function fetchContacts() {
  if (!serviceAuth.canCall("customers")) return null;
  try {
    const base = String(process.env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, "");
    const res = await serviceFetch("customers", `${base}/api/internal/customers?since=0`, { iss: "tickets", headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data.contacts) ? data.contacts : null;
  } catch (err) {
    console.warn(`  Hinweis: Ansprechpartner nicht abrufbar (${err.message}) — Kontakt-Verknüpfung übersprungen.`);
    return null;
  }
}

// Geräteliste der Demo-Kundin aus der IT-Dokumentation (nur lesen). Ohne Secret, ohne zentrale Kennung am
// Kunden (der Kundenstamm hat noch nicht synchronisiert) oder bei Fehler: null — der Seed läuft dann ohne
// Geräte-Verknüpfung weiter und meldet das; ein späterer Lauf holt sie nach.
async function fetchDemoDevices() {
  const customer = getDb().prepare("SELECT central_id FROM customers WHERE name = ? AND central_id IS NOT NULL").get(PORTAL_DEMO_CUSTOMER);
  if (!serviceAuth.canCall("customers") || !customer) return null;
  const r = await dokuDevices.fetchDevices(customer.central_id, { baseUrl: process.env.DOKU_URL || "http://doku:3000" });
  if (!r.available) {
    console.warn(`  Hinweis: Geräte nicht abrufbar (${r.reason}) — Geräte-Verknüpfung der Demo-Tickets übersprungen.`);
    return null;
  }
  return r.devices;
}

// Die Demo-Einträge aus know (nur lesen): je Titel aus DEMO_KNOW_TICKETS eine Suche, wie die Karte „Wissen“
// der Ticketakte sie macht. Ohne Secret oder wenn know nicht antwortet: null — der Seed läuft dann ohne
// Verweis weiter und meldet das; ein späterer Lauf holt ihn nach.
async function fetchDemoKnowEntries() {
  if (!serviceAuth.canCall("customers")) return null;
  const found = [];
  for (const title of new Set(DEMO_KNOW_TICKETS.map((s) => s.entry))) {
    const r = await knowSearch.search(title, { baseUrl: process.env.KNOW_URL || "http://know:3000" });
    if (!r.available) {
      console.warn(`  Hinweis: Wissensdatenbank nicht abrufbar (${r.reason}) — Verweis auf Demo-Eintrag übersprungen.`);
      return null;
    }
    found.push(...r.items);
  }
  return found;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  Promise.all([fetchContacts(), fetchDemoDevices(), fetchDemoKnowEntries()])
    .then(([contacts, devices, knowEntries]) => printSummary(run({ dryRun, contacts, devices, knowEntries }), dryRun))
    .catch((err) => {
      console.error("Demo-Seed fehlgeschlagen:", err.message);
      process.exit(1);
    });
}

module.exports = {
  seedArticles, DEMO_ARTICLES, DEMO_KNOW_TICKETS, linkDemoKnowEntries, demoHistoryTickets, run, seedProjects, seedCsat, DEMO_CSAT, DEMO_RECURRENCE, DEMO_PROJECT, demoProjectTickets, linkDemoContacts, demoCustomers, demoTickets, DEMO_USERS, DEMO_TAGS, DEMO_TEMPLATE, DEMO_TEMPLATES, DEMO_TEXT_TEMPLATES, DEMO_RECURRING, DEMO_AUTOMATIONS, DEMO_MATERIALS, DEMO_APPOINTMENTS, DEMO_DISPO_APPOINTMENTS, DEMO_MAILBOXES, DEMO_MAIL_RULES };
