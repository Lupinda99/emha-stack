// Text der Einladungsmail fürs Kundenportal (Kundenportal Schritt 4: "je Kontakt 'Einladung
// senden'"). Dieselbe Adresse und derselbe Linktyp wie die normale Anmeldemail (ein Magic-Link,
// von lib/portal-login-mail.js unabhängig geprüft) -- nur der Text erklärt, dass der Zugang neu
// eingerichtet wurde, statt "Sie haben eine Anmeldung angefordert" zu unterstellen.
"use strict";
const { validLoginLink } = require("./portal-login-mail");

function inviteMail({ brandName, link }) {
  const text = [
    "Guten Tag,",
    "",
    `Sie haben ab jetzt Zugang zum Kundenportal von ${brandName}. Mit diesem Link melden Sie sich an:`,
    "",
    link,
    "",
    "Der Link ist 15 Minuten gültig und funktioniert nur einmal — beim nächsten Mal fordern Sie im",
    "Kundenportal einfach erneut einen Anmeldelink an.",
    "",
    "Bitte geben Sie diesen Link niemals weiter — wir fragen nie danach, auch nicht am Telefon.",
  ].join("\n");
  return { subject: `Zugang zum Kundenportal (${brandName})`, text };
}

// Derselbe strenge Aufbau wie die Anmeldemail (portal.<domain>/anmelden#t=<Token>) -- der
// Einladungslink IST ein Anmeldelink, nur mit anderem Anlass.
module.exports = { inviteMail, validInviteLink: validLoginLink };
