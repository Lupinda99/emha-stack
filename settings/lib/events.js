// Ereigniskatalog der Benachrichtigungen — die EINE Quelle. Oberfläche (Reiter „Mein Konto",
// Vorgaben im Reiter „E-Mail") und /api/internal/notify lesen diese Liste; ein Ereignis, das hier
// nicht steht, wird abgelehnt.
//
// `audience` beschreibt in Worten, wer es bekommt — die tatsächlichen Empfänger nennt die
// aufrufende App (recipients.users/groups), settings löst nur auf und filtert.
"use strict";

const EVENTS = [
  { event: "tickets.assigned", app: "tickets", label: "Ticket mir zugewiesen", audience: "Der neue Zuständige", mail: true },
  { event: "tickets.new_unassigned", app: "tickets", label: "Neues Ticket ohne Zuständigen", audience: "Alle mit Zugriff auf den Service Desk", mail: false },
  { event: "tickets.customer_reply", app: "tickets", label: "Kunde hat geantwortet", audience: "Zuständiger und Beobachter", mail: true },
  { event: "tickets.watch_update", app: "tickets", label: "Beobachtetes Ticket geändert", audience: "Beobachter (Status, Kommentar)", mail: false },
  { event: "tickets.sla_at_risk", app: "tickets", label: "SLA droht zu reißen", audience: "Zuständiger, sonst alle mit Zugriff auf den Service Desk", mail: true },
  { event: "tickets.sla_breached", app: "tickets", label: "SLA gerissen", audience: "Zuständiger und Administratoren", mail: true },
  { event: "tickets.report_monthly", app: "tickets", label: "Monatsbericht (PDF)", audience: "Alle mit Zugriff auf den Service Desk", mail: false },
  { event: "status.outage", app: "status", label: "Monitor ausgefallen", audience: "Alle mit Zugriff auf das Monitoring", mail: true },
  { event: "status.recovered", app: "status", label: "Monitor wieder erreichbar", audience: "Alle mit Zugriff auf das Monitoring", mail: false },
  { event: "doku.deadlines_weekly", app: "doku", label: "Wöchentliche Fristen-Übersicht", audience: "Alle mit Zugriff auf die Dokumentation", mail: false },
  { event: "doku.rmm_alert", app: "doku", label: "RMM-Alarm", audience: "Gruppen aus der Alarmregel (RMM → Benachrichtigungen)", mail: true },
  { event: "doku.rmm_alert_resolved", app: "doku", label: "RMM-Alarm behoben", audience: "Gruppen aus der Alarmregel", mail: true },
  { event: "doku.rmm_report_monthly", app: "doku", label: "RMM-Monatsbericht (PDF)", audience: "Alle mit Zugriff auf die Dokumentation", mail: false },
  { event: "share.activity", app: "share", label: "Aktivität an meiner Freigabe", audience: "Ersteller der Freigabe", mail: true },
  { event: "runbooks.run_auto_started", app: "runbooks", label: "Durchlauf automatisch gestartet (Zeitplan)", audience: "Zuständige Person/Gruppe des Zeitplans, sonst alle mit Zugriff auf Runbooks", mail: true },
  { event: "emergency.review_due", app: "emergency", label: "Notfallhandbücher fällig (monatlich: abgelaufen, läuft bald ab, Prüfung überfällig)", audience: "Alle mit Zugriff auf das Notfallhandbuch", mail: false },
];

const APP_LABELS = { tickets: "Service Desk", status: "Monitoring", doku: "Dokumentation", share: "Dateiversand", runbooks: "Runbooks", emergency: "Notfallhandbuch" };

const BY_EVENT = new Map(EVENTS.map((e) => [e.event, e]));

function getEvent(name) {
  return BY_EVENT.get(String(name || "")) || null;
}

module.exports = { EVENTS, APP_LABELS, getEvent };
