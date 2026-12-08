// Verwaiste Alarm- und Automatik-Regeln (Kundenkreis-Entscheidungen A4). Verwaist = ein Verantwortlicher ist gesetzt
// (responsible_by/responsible_uid), das Konto gibt es im settings-Verzeichnis aber nicht mehr. Dann überspringt der
// Hintergrund die Regel (lib/owner-scope.js allowsRule) — die Liste sagt es mit Zeichen und Wort („verwaist, läuft
// nicht“) und bietet Unbeschränkten „Übernehmen“ an. Regeln ohne Verantwortlichen sind Firmenregeln und nie verwaist;
// ist settings nicht erreichbar, gibt es keine Aussage; bei SCOPE_ENFORCE=off und log läuft die Regel, also keine Marke.
"use strict";

const NOT_ORPHANED = "Diese Regel ist nicht verwaist: ihr Verantwortlicher ist noch im Verzeichnis, oder sie ist eine Firmenregel ohne Verantwortlichen.";
const UNKNOWN = "Ob der Verantwortliche noch existiert, ist gerade nicht prüfbar (Einstellungen nicht erreichbar). Bitte später noch einmal versuchen.";

// → Map(rule.id → 'gone' | 'ambiguous' | null)
async function orphansOf(rows, sess) {
  const out = new Map();
  for (const r of rows) out.set(r.id, sess ? await sess.orphanOf(r) : null);
  return out;
}

// Prüfschritt vor dem Übernehmen → null (frei) | { status, error }
async function adoptGate(sess, rule) {
  const st = sess ? await sess.orphanState(rule) : "none";
  if (st === "unknown") return { status: 503, error: UNKNOWN };
  if (st === "none") return { status: 409, error: NOT_ORPHANED };
  return null;
}

module.exports = { orphansOf, adoptGate, NOT_ORPHANED, UNKNOWN };
