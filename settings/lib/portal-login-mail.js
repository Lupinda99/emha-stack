// Text der Anmeldemail fürs Kundenportal (Review 2026-09-24, Befund 3: aus portal/lib/mail-
// content.js hierher verschoben). NUR settings baut Betreff/Text -- der enge Endpunkt
// POST /api/internal/portal/login-mail (server.js) nimmt vom Portal ausschließlich {to, link}
// entgegen, nie einen eigenen Betreff oder Text. Reiner Text, kein HTML -- ein Link in einer
// HTML-Mail lässt sich leichter tarnen als Klartext (Spec §5 "Phishing mit echten Magic-Links").
"use strict";

// `code` (Nahtstellen R3): 6 Ziffern für den Fall „Link auf einem anderen Gerät geöffnet" — der
// Link gilt nur im Browser, in dem die Anmeldung angefordert wurde; dort lässt sich stattdessen
// der Code eingeben. Ohne gültigen Code bleibt der Text wie bisher.
const CODE_RE = /^\d{6}$/;
function loginMail({ brandName, link, code = null }) {
  const withCode = typeof code === "string" && CODE_RE.test(code);
  const text = [
    "Guten Tag,",
    "",
    `mit diesem Link melden Sie sich im Kundenportal von ${brandName} an:`,
    "",
    link,
    "",
    "Der Link ist 15 Minuten gültig und funktioniert nur einmal.",
    "",
    ...(withCode ? [
      "Der Link funktioniert nur in dem Browser, in dem Sie ihn angefordert haben. Lesen Sie diese",
      "E-Mail auf einem anderen Gerät, geben Sie dort stattdessen diesen Code ein:",
      "",
      `    ${code.slice(0, 3)} ${code.slice(3)}`,
      "",
    ] : []),
    withCode
      ? "Bitte geben Sie diesen Link und diesen Code niemals weiter -- wir fragen nie danach, auch nicht am Telefon."
      : "Bitte geben Sie diesen Link niemals weiter -- wir fragen nie danach, auch nicht am Telefon.",
    "",
    "Wenn Sie diese Anmeldung nicht angefordert haben, können Sie diese E-Mail einfach ignorieren.",
    "Es wurde noch nichts freigeschaltet.",
  ].join("\n");
  return { subject: `Ihr Anmeldelink für das Kundenportal (${brandName})`, text };
}

// Streng geprüft (Review, Befund 3): die URL muss GENAU "https://portal.<domain>/anmelden" sein,
// gefolgt von GENAU einem Fragment "#t=<Token>" -- Token ist der Anmeldelink aus portal/lib/
// tokens.js (`crypto.randomBytes(32).toString("base64url")`, immer 43 Zeichen aus [A-Za-z0-9_-]).
// Alles andere (ein anderer Pfad, eine Suchzeichenfolge, ein zweites Fragment, ein fremder Host) —
// egal wie harmlos es aussähe — wird abgelehnt: ein kompromittiertes Portal könnte sonst über
// dieses `link`-Feld jede beliebige URL im Namen des Betriebs verschicken lassen.
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function validLoginLink(link, domain) {
  if (typeof link !== "string" || link.length > 300) return false;
  const prefix = `https://portal.${domain}/anmelden#t=`;
  if (!link.startsWith(prefix)) return false;
  const token = link.slice(prefix.length);
  return TOKEN_RE.test(token);
}

module.exports = { loginMail, validLoginLink, TOKEN_RE, CODE_RE };
