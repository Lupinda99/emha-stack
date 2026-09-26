// Sonderalarme (rmm_alerts.kind, Re-Audit R1 N10/N11). Normale Alarme (kind '') gehören zu einem
// Check oder einer Hilfe-Anfrage und lassen sich in der Arbeitsliste von Hand auflösen — besteht das
// Problem weiter, öffnet die nächste Messung einen neuen. Sonderalarme spiegeln einen Zustand, den
// etwas anderes führt; sie schließen sich mit diesem Zustand:
//   incident   Vorfall-Modus (incident-routes.js)      → schließt mit dem Vorfall
//   patch-gate Gesundheits-Tor hält ein Update zurück  → schließt mit „Halt aufheben" (Patches)
//   site       Standort offline (rmm-monitor.js)       → schließt, sobald der Standort sich meldet
// Von Hand aufgelöst, liefen sie auseinander: der Vorfall blieb offen, der Halt stand, und ein
// Standort-Alarm öffnete beim nächsten Lauf neu — mit einem zweiten Ticket.
//
// Alle drei sind intern (unsere Werkzeuge, nicht der Zustand beim Kunden) und stehen deshalb nicht
// im Kunden-Monatsbericht (rmm-monthly-report-routes.js).
"use strict";

const SPECIAL = {
  incident: {
    label: "Vorfall",
    hint: "Schließt mit dem Vorfall — den Vorfall abschließen.",
  },
  "patch-gate": {
    label: "Gesundheits-Tor",
    hint: "Schließt mit dem Halt — unter Patches „Halt aufheben“.",
  },
  site: {
    label: "Standort offline",
    hint: "Schließt von selbst, sobald sich der Standort wieder meldet.",
  },
};
const SPECIAL_KINDS = Object.keys(SPECIAL);
// Nicht im Kunden-Monatsbericht.
const INTERNAL_KINDS = SPECIAL_KINDS;

function isSpecial(kind) {
  return Object.prototype.hasOwnProperty.call(SPECIAL, String(kind || ""));
}

// Grund, warum dieser Alarm nicht von Hand aufgelöst wird, oder null.
function resolveRefusal(alert) {
  if (!alert || !isSpecial(alert.kind)) return null;
  const s = SPECIAL[alert.kind];
  return `${s.label}: dieser Alarm wird nicht von Hand aufgelöst. ${s.hint}`;
}

module.exports = { SPECIAL, SPECIAL_KINDS, INTERNAL_KINDS, isSpecial, resolveRefusal };
