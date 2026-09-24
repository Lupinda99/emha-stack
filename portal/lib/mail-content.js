// Text der Anmeldemail (Spec §2.1, §5 "Phishing mit echten Magic-Links"). Ein Link je Firma in
// EINER Mail, falls dieselbe Adresse bei mehreren Kunden hinterlegt ist. Reiner Text, kein HTML --
// ein Link in einer HTML-Mail lässt sich leichter tarnen als Klartext.
"use strict";

function loginMail({ brandName, publicBaseUrl, links }) {
  // links: [{customerName, token}]
  const lines = links.map((l) => `${l.customerName}: ${publicBaseUrl}/anmelden#t=${l.token}`);
  const multi = links.length > 1;
  const text = [
    "Guten Tag,",
    "",
    multi
      ? `mit ${links.length === 2 ? "diesen beiden Links" : "diesen Links"} melden Sie sich im Kundenportal von ${brandName} an -- pro Firma ein eigener Link:`
      : `mit diesem Link melden Sie sich im Kundenportal von ${brandName} an:`,
    "",
    ...lines,
    "",
    "Der Link ist 15 Minuten gültig und funktioniert nur einmal.",
    "",
    "Bitte geben Sie diesen Link niemals weiter -- wir fragen nie danach, auch nicht am Telefon.",
    "",
    "Wenn Sie diese Anmeldung nicht angefordert haben, können Sie diese E-Mail einfach ignorieren.",
    "Es wurde noch nichts freigeschaltet.",
  ].join("\n");
  return { subject: `Ihr Anmeldelink für das Kundenportal (${brandName})`, text };
}

module.exports = { loginMail };
