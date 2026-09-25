// Hinweismail an die BISHERIGE Adresse eines Kontakts mit Zugang zum Kundenportal, nachdem sie in
// der Kundenakte geändert wurde (Tiefe-Audit A4, customers Befund 2). Fester Text ohne Link und
// ohne die neue Adresse: Wer die Änderung nicht selbst veranlasst hat, soll sich melden können,
// ohne dass die Mail selbst etwas verrät oder zum Klicken verleitet.
"use strict";

function addressChangedMail({ brandName }) {
  const text = [
    "Guten Tag,",
    "",
    `die E-Mail-Adresse Ihres Zugangs zum Kundenportal von ${brandName} wurde geändert. Anmeldelinks`,
    "gehen ab jetzt an die neue Adresse, alle bisherigen Anmeldungen wurden beendet.",
    "",
    "Wenn Sie diese Änderung nicht veranlasst haben, melden Sie sich bitte direkt bei uns.",
  ].join("\n");
  return { subject: `Zugang zum Kundenportal geändert (${brandName})`, text };
}

module.exports = { addressChangedMail };
