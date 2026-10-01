// Text der Zufriedenheitsabfrage an einen Portal-Kontakt (P16 csat). Nach dem Muster von
// lib/portal-reply-mail.js: NUR settings baut Betreff/Text -- der enge Endpunkt
// POST /api/internal/portal/csat-request (server.js) nimmt von tickets ausschließlich
// {to, link, number, subject} entgegen. Vom Ticket stehen in der Mail Nummer und Betreff, sonst nichts
// (keine Beschreibung, keine Antworttexte, keine Namen). Sie-Form, weil der Empfänger ein Kunde ist.
"use strict";

// Ticketnummer wie tickets sie anzeigt (T-1001); alles andere wird abgelehnt, damit über dieses Feld
// nichts anderes als eine Nummer in die Mail kommt.
const NUMBER_RE = /^T-\d{1,9}$/;
const SUBJECT_MAX = 120;

function validNumber(number) {
  return typeof number === "string" && NUMBER_RE.test(number);
}

// Betreff des Tickets für den Fließtext: einzeilig, ohne Steuerzeichen, gekürzt. \s fängt auch
// Zeilen-/Absatztrenner ab; übrig bleibende Steuerzeichen werden zu Leerzeichen.
function cleanSubject(subject) {
  const flat = String(subject == null ? "" : subject).replace(/\s+/g, " ");
  const printable = Array.from(flat, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127 ? " " : ch;
  }).join("");
  const s = printable.replace(/\s+/g, " ").trim();
  return s.length > SUBJECT_MAX ? `${s.slice(0, SUBJECT_MAX - 1)}…` : s;
}

function validSubject(subject) {
  return typeof subject === "string" && subject.length <= 1000 && cleanSubject(subject).length > 0;
}

function csatMail({ brandName, link, number, subject }) {
  const text = [
    "Guten Tag,",
    "",
    `Ihr Vorgang ${number} „${cleanSubject(subject)}“ ist abgeschlossen. Wir würden gern wissen, wie zufrieden Sie mit der Bearbeitung waren. Die Bewertung dauert nur einen Moment:`,
    "",
    link,
    "",
    "Bitte melden Sie sich dafür wie gewohnt im Kundenportal an. Ihre Bewertung lesen nur wir; sie hilft uns, besser zu werden.",
    "",
    "Vielen Dank für Ihre Rückmeldung!",
  ].join("\n");
  return { subject: `Wie zufrieden waren Sie? (${brandName})`, text };
}

module.exports = { csatMail, cleanSubject, validNumber, validSubject, NUMBER_RE, SUBJECT_MAX };
