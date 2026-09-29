// Zitate und Signaturen kürzen (lib/mail-quote.js). Die Muster sind anonymisierte Nachbildungen
// echter Mails aus Outlook (deutsch/englisch), Gmail, Apple Mail, Thunderbird und Handy-Clients.
// Grundsatz der Prüfung: visible + folded enthalten zusammen jede Zeile des Originals — es geht
// nichts verloren, und im Zweifel bleibt alles sichtbar.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { splitMail, splitHtml } = require("../lib/mail-quote");
const { htmlToText } = require("../lib/mail-inbound");

// Alle nichtleeren Zeilen des Originals müssen in sichtbar + abgetrennt wiederzufinden sein.
function assertNothingLost(original, r) {
  const rest = `${r.visible}\n${r.folded}`;
  for (const line of original.split(/\r?\n/)) {
    const t = line.trim();
    if (t) assert.ok(rest.includes(t), `Zeile verloren: "${t}"`);
  }
}

test("Outlook deutsch: Kopfblock Von/Gesendet/An/Betreff mit Trennlinie", () => {
  const mail = [
    "Guten Tag Herr Beispiel,",
    "",
    "der Drucker im Büro 2 druckt weiterhin nur graue Seiten. Können Sie morgen vorbeikommen?",
    "",
    "Mit freundlichen Grüßen",
    "Petra Musterfrau",
    "Musterbau GmbH | Bahnhofstraße 1 | 89073 Ulm",
    "Tel. 0731 000000",
    "",
    "________________________________",
    "Von: Support Beispiel IT <support@beispiel-it.example>",
    "Gesendet: Dienstag, 15. September 2026 14:02",
    "An: Petra Musterfrau <petra@musterbau.example>",
    "Betreff: AW: Drucker Büro 2 [T-1042]",
    "",
    "Hallo Frau Musterfrau, wir haben den Treiber neu installiert.",
  ].join("\r\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Guten Tag Herr Beispiel,\n\nder Drucker im Büro 2 druckt weiterhin nur graue Seiten. Können Sie morgen vorbeikommen?");
  assert.match(r.folded, /Mit freundlichen Grüßen/);
  assert.match(r.folded, /Von: Support Beispiel IT/);
  assert.match(r.folded, /Treiber neu installiert/);
  assertNothingLost(mail.replace(/\r/g, ""), r);
});

test("Outlook englisch: -----Original Message-----", () => {
  const mail = [
    "Thanks, that fixed it.",
    "",
    "Regards,",
    "Sam",
    "",
    "-----Original Message-----",
    "From: Helpdesk <help@example.org>",
    "Sent: Monday, September 14, 2026 9:12 AM",
    "To: Sam Sample",
    "Subject: RE: VPN not connecting",
    "",
    "Please try again after the reboot.",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Thanks, that fixed it.");
  assert.match(r.folded, /Original Message/);
  assertNothingLost(mail, r);
});

test("Outlook deutsch ohne Trennlinie: Kopfblock mit Sternchen (aus HTML umgewandelt)", () => {
  const mail = [
    "Das Problem besteht weiterhin.",
    "",
    "*Von:* Support <support@beispiel-it.example>",
    "*Gesendet:* Montag, 14. September 2026 10:00",
    "*An:* Kunde <kunde@firma.example>",
    "*Betreff:* Anfrage",
    "",
    "Alt-Text",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Das Problem besteht weiterhin.");
  assertNothingLost(mail, r);
});

test("Gmail deutsch: Ankündigung + >-Zeilen, Signatur mit -- ", () => {
  const mail = [
    "Hallo,",
    "",
    "danke, jetzt geht es wieder.",
    "",
    "-- ",
    "Max Muster",
    "Muster & Partner Steuerberater",
    "www.muster.example",
    "",
    "Am Di., 15. Sept. 2026 um 14:02 Uhr schrieb Support Beispiel IT <support@beispiel-it.example>:",
    "",
    "> Hallo Herr Muster,",
    "> wir haben den Zugang zurückgesetzt.",
    ">",
    "> Viele Grüße",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Hallo,\n\ndanke, jetzt geht es wieder.");
  assert.match(r.folded, /^-- \nMax Muster/);
  assert.match(r.folded, /schrieb Support Beispiel IT/);
  assert.match(r.folded, /zurückgesetzt/);
  assertNothingLost(mail, r);
});

test("Gmail englisch: „On … wrote:“ auf zwei Zeilen umbrochen", () => {
  const mail = [
    "Yes, Thursday works.",
    "",
    "On Tue, Sep 15, 2026 at 2:02 PM Support Beispiel IT",
    "<support@beispiel-it.example> wrote:",
    "",
    "> Can we visit on Thursday?",
    "> Regards",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Yes, Thursday works.");
  assert.match(r.folded, /wrote:/);
  assertNothingLost(mail, r);
});

test("Apple Mail deutsch: „Am 15.09.2026 um 14:02 schrieb …“, > und Handy-Fußzeile", () => {
  const mail = [
    "Ja, bitte am Donnerstag.",
    "",
    "Gesendet von meinem iPhone",
    "",
    "> Am 15.09.2026 um 14:02 schrieb Support Beispiel IT <support@beispiel-it.example>:",
    ">",
    "> Passt Donnerstag?",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Ja, bitte am Donnerstag.");
  assert.match(r.folded, /Gesendet von meinem iPhone/);
  assert.match(r.folded, /Passt Donnerstag/);
  assertNothingLost(mail, r);
});

test("Apple Mail englisch: „On Sep 15, 2026, at 2:02 PM, … wrote:“", () => {
  const mail = [
    "Sounds good.",
    "",
    "Sent from my iPhone",
    "",
    "On Sep 15, 2026, at 2:02 PM, Support Beispiel IT <support@beispiel-it.example> wrote:",
    "",
    "> Thursday?",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Sounds good.");
  assertNothingLost(mail, r);
});

test("Thunderbird: Ankündigung ohne Zeilenumbruch, Antwort steht unter dem Zitat (Bottom-Posting)", () => {
  const mail = [
    "Am 15.09.2026 um 14:02 schrieb Support Beispiel IT:",
    "> Welche Version ist installiert?",
    "",
    "Es ist Version 24.2.",
    "",
    "Viele Grüße",
    "Erika",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Es ist Version 24.2.");
  assert.match(r.folded, /Welche Version/);
  assert.match(r.folded, /Viele Grüße/);
  assertNothingLost(mail, r);
});

test("Handy-Fußzeile „Von meinem Samsung Galaxy Smartphone gesendet“ und Outlook-App-Fußzeile", () => {
  const a = splitMail("Kommt heute noch jemand?\n\nVon meinem Samsung Galaxy Smartphone gesendet");
  assert.equal(a.visible, "Kommt heute noch jemand?");
  const b = splitMail("Bin unterwegs, melde mich.\n\nGet Outlook for Android");
  assert.equal(b.visible, "Bin unterwegs, melde mich.");
});

test("Grußformel mit Signaturblock wird abgetrennt, aber nicht mitten im Text", () => {
  const sig = splitMail("Der Scanner meldet Fehler 12.\n\nBeste Grüße\nJulia Beispiel\nGeschäftsführung\nTel 0731 1234\nwww.example.org");
  assert.equal(sig.visible, "Der Scanner meldet Fehler 12.");
  assert.match(sig.folded, /Julia Beispiel/);
  // „Regards“ mitten im Text mit viel Text danach: nicht kürzen
  const mid = ["Erst Zeile 1", "Regards", "und dann geht der Text weiter", ...Array.from({ length: 16 }, (_, i) => `Zeile ${i + 2}`)].join("\n");
  const r = splitMail(mid);
  assert.equal(r.folded, "");
});

test("Inline-Antwort zwischen Zitatzeilen bleibt unverändert", () => {
  const mail = [
    "Am 15.09.2026 um 14:02 schrieb Support <support@beispiel-it.example>:",
    "> Frage 1: Welches Gerät?",
    "Das Notebook von Frau Lang.",
    "> Frage 2: Seit wann?",
    "Seit Montag.",
  ].join("\n");
  const r = splitMail(mail);
  assert.equal(r.folded, "");
  assert.equal(r.visible, mail);
});

test("nur Zitat oder nur Kopfblock: nichts wird gekürzt", () => {
  const onlyQuote = "> Alter Text\n> noch mehr alter Text";
  assert.equal(splitMail(onlyQuote).folded, "");
  const onlyHeader = "-----Original Message-----\nFrom: A <a@example.org>\nSent: Monday\nTo: B\nSubject: X\n\nText";
  const r = splitMail(onlyHeader);
  assert.equal(r.folded, "");
  assert.equal(r.visible, onlyHeader);
});

test("gewöhnlicher Satz mit „schrieb:“ ohne Datum/Adresse ist keine Ankündigung", () => {
  const mail = "Am Montag schrieb er:\nBitte melden Sie sich morgen.";
  const r = splitMail(mail);
  assert.equal(r.folded, "");
});

test("Nachricht ohne Zitat und Signatur bleibt unverändert", () => {
  const r = splitMail("Der Monitor flackert seit heute früh.\nBitte um Rückruf.");
  assert.equal(r.folded, "");
  assert.equal(r.visible, "Der Monitor flackert seit heute früh.\nBitte um Rückruf.");
});

test("leerer Text ist kein Fehler", () => {
  assert.deepEqual(splitMail(""), { visible: "", folded: "" });
  assert.deepEqual(splitMail(null), { visible: "", folded: "" });
});

test("mehrere >-Blöcke ohne eigenen Text dazwischen werden zusammen gefaltet", () => {
  const mail = ["Erledigt, danke.", "", "Am 15.09.2026 um 14:02 schrieb A <a@example.org>:", "> Punkt 1", "", "> Punkt 2", ">> Punkt 0"].join("\n");
  const r = splitMail(mail);
  assert.equal(r.visible, "Erledigt, danke.");
  assertNothingLost(mail, r);
});

test("splitHtml: Gmail-Zitatbehälter im HTML", () => {
  const html = '<div dir="ltr">Alles klar, Donnerstag passt.<br><br>Grüße<br>Tom</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">Am Di., 15. Sept. 2026 um 14:02 schrieb Support &lt;support@beispiel-it.example&gt;:<br></div><blockquote class="gmail_quote"><div>Passt Donnerstag?</div></blockquote></div>';
  const r = splitHtml(html, htmlToText);
  assert.match(r.visible, /Donnerstag passt/);
  assert.doesNotMatch(r.visible, /Passt Donnerstag\?/);
  assert.match(r.folded, /Passt Donnerstag\?/);
  assert.match(r.full, /Passt Donnerstag\?/);
});

test("splitHtml: Outlook-Antwortkopf (divRplyFwdMsg)", () => {
  const html = '<html><body><div>Bitte um Rückruf.</div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font><b>Von:</b> Support<br><b>Gesendet:</b> Montag<br><b>An:</b> Kunde<br><b>Betreff:</b> AW: X</font></div><div>Alter Text</div></body></html>';
  const r = splitHtml(html, htmlToText);
  assert.equal(r.visible, "Bitte um Rückruf.");
  assert.match(r.folded, /Alter Text/);
});

test("splitHtml: ohne Zitatbehälter unverändert", () => {
  const r = splitHtml("<p>Kein Zitat hier.</p>", htmlToText);
  assert.equal(r.visible, "Kein Zitat hier.");
  assert.equal(r.folded, "");
});
