// settings — Fehlertexte des Mail-Konnektors in Anwendersprache (W1-S, Audit 2026-11-13).
// Der Server speichert die rohe Meldung von nodemailer/imapflow (englisch, mit Codes). Die Status-
// karte zeigt zuerst den deutschen Satz und die Originalmeldung nur als Detail. Reine Funktion, läuft
// auch in node (test/mail-errors.test.js).
(function (root) {
  "use strict";

  const RULES = [
    [/recipient address rejected|user unknown|no such user|mailbox unavailable|\b550\b.*(5\.1\.1|5\.1\.2|rejected)|domain.*(not found|no mx)|no mx|ENOTFOUND.*mx/i, "Der Empfänger wurde abgelehnt: die Adresse existiert nicht oder die Domain hat keinen Mailserver."],
    [/relay(ing)? (access )?denied|not permitted to relay|5\.7\.1/i, "Der Mailserver verweigert die Weiterleitung. Meist fehlt die Anmeldung oder der Absender ist für diesen Server nicht erlaubt."],
    [/EAUTH|\b535\b|invalid login|authentication (failed|unsuccessful)|auth.*(fail|invalid)|AUTHENTICATIONFAILED|invalid credentials/i, "Die Anmeldung am Mailserver wurde abgelehnt. Benutzer oder Passwort stimmen nicht."],
    [/ENOTFOUND|getaddrinfo|EAI_AGAIN/i, "Der Mailserver wurde nicht gefunden. Servername prüfen."],
    [/ECONNREFUSED/i, "Der Mailserver nimmt unter diesem Port keine Verbindung an. Port und Verschlüsselung prüfen."],
    [/ETIMEDOUT|ESOCKET.*timeout|timed? ?out|Greeting never received|connection timeout/i, "Der Mailserver hat nicht rechtzeitig geantwortet. Erreichbarkeit und Port prüfen."],
    [/certificate|self[- ]signed|CERT_|SSL|TLS|wrong version number/i, "Die verschlüsselte Verbindung kam nicht zustande (Zertifikat oder Verschlüsselungsart). Einstellung „Verschlüsselung“ prüfen."],
    [/quota|mailbox full|over quota|452|insufficient storage/i, "Das Postfach des Empfängers oder der Server ist voll."],
    [/spam|blocked|blacklist|reputation|policy|554/i, "Der Mailserver hat die Mail als unerwünscht abgewiesen (Absenderreputation oder Richtlinie)."],
    [/throttl|rate limit|too many|429|4\.7\./i, "Der Server begrenzt den Versand gerade. Später erneut versuchen."],
    [/Mail\.Send|Graph|AADSTS|insufficient privileges|access.?denied|forbidden|403/i, "Microsoft 365 hat den Zugriff verweigert. App-Berechtigung und Administratorzustimmung prüfen."],
  ];

  // → { text: deutscher Satz, raw: Originalmeldung } (text leer, wenn nichts erkannt wurde)
  function friendlyMailError(raw) {
    const msg = String(raw == null ? "" : raw).trim();
    if (!msg) return { text: "", raw: "" };
    const hit = RULES.find(([re]) => re.test(msg));
    return { text: hit ? hit[1] : "", raw: msg };
  }

  const api = { friendlyMailError };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.settingsMailErrors = api;
})(typeof window !== "undefined" ? window : globalThis);
