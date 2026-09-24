// Text der Antwort-Benachrichtigung fürs Kundenportal (Kundenportal Schritt 3). Nach dem Muster
// von lib/portal-login-mail.js: NUR settings baut Betreff/Text -- der enge Endpunkt
// POST /api/internal/portal/reply-notify (server.js) nimmt von tickets ausschließlich {to, link}
// entgegen, nie einen eigenen Betreff oder Text. Fester Text OHNE Inhalt der Antwort (Spec: "Mail-
// Benachrichtigungen an den Kontakt bei Techniker-Antwort ohne Inhalt") -- eine Ticketantwort kann
// vertrauliches enthalten, das gehört nicht unverschlüsselt in ein Postfach.
"use strict";

function replyMail({ brandName, link }) {
  const text = [
    "Guten Tag,",
    "",
    `es gibt eine neue Antwort zu Ihrem Vorgang bei ${brandName} — im Kundenportal ansehen:`,
    "",
    link,
    "",
    "Bitte melden Sie sich dafür wie gewohnt im Kundenportal an.",
  ].join("\n");
  return { subject: `Neue Antwort zu Ihrem Vorgang (${brandName})`, text };
}

// Streng geprüft, analog validLoginLink() in lib/portal-login-mail.js: GENAU
// "https://portal.<domain>/ticket.html?ref=<UUID>" -- die Ticket-Referenz ist ein UUIDv4
// (crypto.randomUUID(), tickets/lib/db.js Migration 14). Alles andere wird abgelehnt: ein
// kompromittiertes tickets könnte sonst über dieses `link`-Feld jede beliebige URL im Namen des
// Betriebs verschicken lassen.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validReplyLink(link, domain) {
  if (typeof link !== "string" || link.length > 300) return false;
  const prefix = `https://portal.${domain}/ticket.html?ref=`;
  if (!link.startsWith(prefix)) return false;
  const ref = link.slice(prefix.length);
  return UUID_RE.test(ref);
}

module.exports = { replyMail, validReplyLink, UUID_RE };
