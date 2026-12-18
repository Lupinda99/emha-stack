// Ereigniskatalog der Benachrichtigungen — die EINE Quelle. Oberfläche (Reiter „Mein Konto",
// Vorgaben im Reiter „E-Mail") und /api/internal/notify lesen diese Liste; ein Ereignis, das hier
// nicht steht, wird abgelehnt.
//
// Zwei Kanäle je Ereignis: `mail` (E-Mail über den Konnektor) und `inapp` (Posteingang der Glocke
// in der App-Shell, gespeichert im Kundenstamm — Heute-Runde 2026-09-26). Die Werte hier sind die
// Werkseinstellung; der Admin setzt Vorgaben, jeder Nutzer seine eigene Wahl, je Kanal getrennt.
// In-App ist für alles an, was eine Person direkt betrifft (Zuweisung, Kundenantwort, Kommentar/
// Erwähnung auf einem beobachteten Ticket, SLA, Alarm); Sammel- und Berichtsereignisse bleiben aus,
// damit die Glocke nicht zum zweiten Postfach wird. Ausnahme tickets.new_unassigned (Live-Test
// 2026-09-30): ein neues Ticket ohne Zuständigen betrifft die Bereitschaft direkt und muss auch in
// der Glocke erscheinen, nicht nur (wenn ueberhaupt) per Mail — jeder kann es in „Mein Konto" abwaehlen. `tickets.watch_update` seit Re-Audit R4/D1
// zusätzlich in-app (nicht mail — das bliebe sonst ein Postfach voller Kommentar-Mails): der
// Posteingang ist jetzt der einzige Weg, auf dem tickets Beobachter erreicht, die app-eigene
// zweite Glocke (#notif-btn) ist entfernt.
//
// `audience` beschreibt in Worten, wer es bekommt — die tatsächlichen Empfänger nennt die
// aufrufende App (recipients.users/groups), settings löst nur auf und filtert.
//
// tickets.appointment_changed/tickets.automation_matched (Regression-Fix nach D1): beide liefen
// vor D1 NUR in der jetzt entfernten zweiten Glocke — ohne eigenes Ereignis wären sie mit ihr
// spurlos verschwunden. Beide bewusst inapp-only (mail: false): ein Termin, der im Disponier-
// Alltag mehrfach am Tag verschoben wird, oder eine Automatisierungsregel, die regelmäßig greift,
// wäre als Mail-Flut zu viel — genau die Abwägung, die bei tickets.watch_update schon galt.
"use strict";

const EVENTS = [
  { event: "tickets.assigned", app: "tickets", label: "Ticket mir zugewiesen", audience: "Der neue Zuständige", mail: true, inapp: true },
  { event: "tickets.new_unassigned", app: "tickets", label: "Neues Ticket ohne Zuständigen", audience: "Alle mit Zugriff auf den Service Desk", mail: false, inapp: true },
  { event: "tickets.customer_reply", app: "tickets", label: "Kunde hat geantwortet", audience: "Zuständiger und Beobachter", mail: true, inapp: true },
  { event: "tickets.watch_update", app: "tickets", label: "Beobachtetes Ticket geändert", audience: "Beobachter (Status, Kommentar)", mail: false, inapp: true },
  { event: "tickets.appointment_changed", app: "tickets", label: "Termin geplant/verschoben/abgesagt", audience: "Zugeteilter Techniker (nicht bei eigener Änderung)", mail: false, inapp: true },
  { event: "tickets.automation_matched", app: "tickets", label: "Automatisierungsregel hat angeschlagen", audience: "Zuständiger, sonst Beobachter", mail: false, inapp: true },
  // Welle 4 (API & Webhooks): ein Webhook hat sich nach Dauerfehlern abgeschaltet — Integrationen
  // stehen still, bis jemand reagiert; deshalb Glocke UND Mail.
  { event: "tickets.webhook_disabled", app: "tickets", label: "Webhook nach Dauerfehlern abgeschaltet", audience: "Wer den Webhook angelegt hat", mail: true, inapp: true },
  { event: "tickets.sla_at_risk", app: "tickets", label: "SLA droht zu reißen", audience: "Zuständiger, sonst alle mit Zugriff auf den Service Desk", mail: true, inapp: true },
  { event: "tickets.sla_breached", app: "tickets", label: "SLA gerissen", audience: "Zuständiger und Administratoren (ohne Zuständigen: Ticket-Team)", mail: true, inapp: true },
  { event: "tickets.report_monthly", app: "tickets", label: "Monatsbericht (PDF)", audience: "Alle mit Zugriff auf den Service Desk", mail: false, inapp: false },
  // P16 csat: Zufriedenheitsabfrage an den Kontakt eines abgeschlossenen Tickets. `external`: der
  // Empfänger ist ein Kunde (Portal-Kontakt), kein Mitarbeiter -- deshalb kein persönlicher Schalter in
  // „Mein Konto“ (notify.listForUser blendet das Ereignis aus); der Admin schaltet die Mail hier global
  // ab oder an, je Kunde entscheidet der Schalter „Zufriedenheitsabfrage“ im Service Desk. Nur Mail,
  // nie Posteingang.
  { event: "tickets.csat_request", app: "tickets", label: "Zufriedenheitsabfrage an den Kunden (Mail nach dem Schließen)", audience: "Kontakt des Tickets mit Portalzugang (Kunde, nicht Mitarbeiter)", mail: true, inapp: false, external: true },
  { event: "status.outage", app: "status", label: "Monitor ausgefallen", audience: "Alle mit Zugriff auf das Monitoring", mail: true, inapp: true },
  { event: "status.recovered", app: "status", label: "Monitor wieder erreichbar", audience: "Alle mit Zugriff auf das Monitoring", mail: false, inapp: false },
  { event: "doku.deadlines_weekly", app: "doku", label: "Wöchentliche Fristen-Übersicht", audience: "Alle mit Zugriff auf die Dokumentation", mail: false, inapp: false },
  { event: "doku.rmm_alert", app: "doku", label: "RMM-Alarm", audience: "Gruppen aus der Alarmregel (RMM → Benachrichtigungen)", mail: true, inapp: true },
  { event: "doku.rmm_alert_resolved", app: "doku", label: "RMM-Alarm behoben", audience: "Gruppen aus der Alarmregel", mail: true, inapp: false },
  // Härtung Welle 3: riskante RMM-Aktion in der Bedenkzeit (lib/rmm-hold.js in doku) — Mail und
  // Posteingang an, damit jemand in den 10 Minuten abbrechen kann.
  // notifyActor: auch der Auslöser bekommt die Meldung. Im Ein-Personen-Betrieb ist er der einzige
  // Admin, und bei einer gestohlenen Sitzung ist genau diese Meldung das Signal zum Abbrechen.
  // Kundenkreis-Entscheidungen A3: ein Konto im Bereitschaftsplan hat inzwischen einen beschränkten Kundenkreis
  // (lib/oncall-scope.js in doku). Ohne Kundenkennung gesendet: settings nimmt nur Unbeschränkte.
  { event: "doku.oncall_restricted", app: "doku", label: "Bereitschaftsplan enthält ein beschränktes Konto (wird nicht alarmiert)", audience: "Administratoren und Dokumentations-Team (nur ohne Kundenbeschränkung)", mail: true, inapp: true },
  { event: "doku.rmm_hold", app: "doku", label: "RMM-Aktion in der Bedenkzeit (abbrechbar)", audience: "Administratoren und Dokumentations-Team", mail: true, inapp: true, notifyActor: true },
  // Ereignis-Rückgrat (2026-10-01, Wächter scripts/test/notify-catalog.test.js): zwei Ereignisse,
  // die doku und go schon schickten, fehlten hier — settings wies sie mit 400 ab. Vorgabe wie
  // gefordert Mail und Glocke an; jeder kann sie in „Mein Konto" abwählen.
  { event: "doku.deadline_reminder", app: "doku", label: "Frist erreicht eine Vorlaufstufe (Lizenz, Zugang, Asset, M365)", audience: "Zuständige laut Fristeinstellung (Dokumentation)", mail: true, inapp: true },
  { event: "doku.rmm_report_monthly", app: "doku", label: "RMM-Monatsbericht (PDF)", audience: "Alle mit Zugriff auf die Dokumentation", mail: false, inapp: false },
  { event: "share.activity", app: "share", label: "Aktivität an meiner Freigabe", audience: "Ersteller der Freigabe", mail: true, inapp: true },
  // Re-Audit S4: jeder Kunden-Upload zu einer Anfrage, auch ohne „Bei Upload benachrichtigen" —
  // Werkseinstellung nur Posteingang (mit Häkchen kommt weiter share.activity inkl. Mail).
  { event: "share.upload.received", app: "share", label: "Kunde hat Dateien hochgeladen", audience: "Ersteller der Datei-Anfrage", mail: false, inapp: true },
  { event: "runbooks.run_auto_started", app: "runbooks", label: "Durchlauf automatisch gestartet (Zeitplan oder neuer Kunde)", audience: "Zuständige Person/Gruppe des Zeitplans bzw. der Regel, sonst alle mit Zugriff auf Runbooks", mail: true, inapp: true },
  { event: "runbooks.run_due", app: "runbooks", label: "Durchlauf morgen fällig oder überfällig (je Frist einmal)", audience: "Zuständige Person oder Gruppe des Durchlaufs, sonst alle mit Zugriff auf Runbooks", mail: false, inapp: false },
  { event: "go.links_weekly", app: "go", label: "Wöchentlicher Link-Bericht (Klicks der letzten 7 Tage)", audience: "Alle mit Zugriff auf Kampagnen", mail: true, inapp: true },
  { event: "emergency.review_due", app: "emergency", label: "Notfallhandbücher fällig (monatlich: abgelaufen, läuft bald ab, Prüfung überfällig)", audience: "Alle mit Zugriff auf das Notfallhandbuch", mail: false, inapp: false },

  // --- Paket P17 fristen (eigener Block, damit parallele Katalogänderungen nicht kollidieren) ----------
  // Vertragsablauf im Service Desk: 60/30/7 Tage vor dem Ablaufdatum, je Stufe einmal (tickets,
  // lib/contract-reminders.js). Mail UND Glocke an — ein auslaufender Vertrag ist ein Geschäftstermin,
  // der nicht im Posteingang untergehen darf; jeder kann es in „Mein Konto" abwählen.
  { event: "tickets.contract_renewal_due", app: "tickets", label: "Vertrag läuft bald ab (60/30/7 Tage vorher)", audience: "Alle mit dem Recht „Abrechnung ansehen“ und Administratoren", mail: true, inapp: true },
];

// --- Chat-Kanäle (P14 chat-kanaele) ----------------------------------------------------------------
// Eigener Block, bewusst außerhalb der Liste oben (gut mergbar). settings meldet zwei Ereignisse:
// die Abschalt-Meldung (Administratoren, Mail + Glocke) und die Testnachricht eines Kanals
// (`chatOnly`: geht nur in den Chat-Kanal selbst, nie an Personen — deshalb weder in „Mein Konto"
// noch in den Vorgaben sichtbar, siehe lib/notify.js listForUser).
EVENTS.push(
  { event: "settings.chat_channel_disabled", app: "settings", label: "Chat-Kanal nach Fehlern abgeschaltet", audience: "Administratoren", mail: true, inapp: true },
  { event: "settings.chat_channel_test", app: "settings", label: "Testnachricht eines Chat-Kanals", audience: "Nur der Chat-Kanal selbst (Knopf „Testnachricht“)", mail: false, inapp: false, chatOnly: true },
);

const APP_LABELS = { tickets: "Service Desk", status: "Monitoring", doku: "Dokumentation", share: "Dateiversand", runbooks: "Runbooks", emergency: "Notfallhandbuch", go: "Kampagnen", settings: "Einstellungen" };

const BY_EVENT = new Map(EVENTS.map((e) => [e.event, e]));

function getEvent(name) {
  return BY_EVENT.get(String(name || "")) || null;
}

module.exports = { EVENTS, APP_LABELS, getEvent };
