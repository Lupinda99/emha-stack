// Geheimnis-Scrubber (P8 "wissen-aus-ticket"): was vor der Übergabe eines Tickets an know entfernt
// wird -- und, genauso wichtig, was NICHT (normale Sätze, Hostnamen, IPs, Ticketnummern, Adressen,
// UUIDs, Dateinamen). Reine Funktion, kein Netz, keine Datenbank.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scrub, scrubTicketPayload, REDACTED } = require("../lib/secret-scrub");

const PEM = [
  "-----BEGIN RSA PRIVATE KEY-----",
  "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
  "VTLw7onLRnrq0/IzW7yWR7QkrmBL7jTKEn5u+qKhbwKfBstIs+bMY2Zkp18gnTxK",
  "-----END RSA PRIVATE KEY-----",
].join("\n");

// Jeder Fall: Eingabe, erwarteter Text danach, der Wert, der nirgends mehr auftauchen darf.
const POSITIVE = [
  ["Passwort mit Doppelpunkt", "Passwort: Geheim123!", `Passwort: ${REDACTED}`, "Geheim123"],
  ["password mit Gleichheitszeichen", "password=abc123XYZ", `password=${REDACTED}`, "abc123XYZ"],
  ["Kennwort ohne Sonderzeichen", "Kennwort: Sommer2024", `Kennwort: ${REDACTED}`, "Sommer2024"],
  ["PW abgekürzt", "PW: xY7#kLm", `PW: ${REDACTED}`, "xY7#kLm"],
  ["PIN mit Leerzeichen", "Die PIN 4711 wurde am Gerät gesetzt.", `Die PIN ${REDACTED} wurde am Gerät gesetzt.`, "4711"],
  ["PIN lautet, Satzpunkt bleibt", "Die PIN lautet 4711.", `Die PIN lautet ${REDACTED}.`, "4711"],
  ["Passwort ist, mit Sonderzeichen", "Das Passwort ist Wint3r!Zeit", `Das Passwort ist ${REDACTED}`, "Wint3r"],
  ["secret", "Secret: s3cr3t-wert-99", `Secret: ${REDACTED}`, "s3cr3t"],
  ["token mit Gleichheitszeichen", "token=qwerty12", `token=${REDACTED}`, "qwerty12"],
  ["API-Key", "API-Key: live_4f8a9c2e", `API-Key: ${REDACTED}`, "live_4f8a9c2e"],
  ["api_key", "api_key=Zz9Yy8", `api_key=${REDACTED}`, "Zz9Yy8"],
  ["api key mit Leerzeichen", "api key = Qq1Ww2Ee3", `api key = ${REDACTED}`, "Qq1Ww2Ee3"],
  ["Umgebungsvariable mit Präfix", "SMTP_PASSWORD=Mailer#2026", `SMTP_PASSWORD=${REDACTED}`, "Mailer#2026"],
  ["JSON-Wert in Anführungszeichen", '{"password": "hunter 2 mit leerzeichen"}', `{"password": "${REDACTED}"}`, "hunter"],
  ["Wert in Anführungszeichen mit Leerzeichen", 'Passwort: "mein geheimes wort"', `Passwort: "${REDACTED}"`, "geheimes"],
  ["Komma nach dem Wert bleibt", "Benutzer admin, Passwort: Abc123, danach neu gestartet.", `Benutzer admin, Passwort: ${REDACTED}, danach neu gestartet.`, "Abc123"],
  ["URL mit Zugangsdaten", "Repo: https://deploy:Pa55w0rd@git.example.test/team/app.git", `Repo: https://${REDACTED}@git.example.test/team/app.git`, "Pa55w0rd"],
  ["ftp-URL mit Zugangsdaten und IP", "ftp://svc:t0pS3cret@10.0.0.5/backup", `ftp://${REDACTED}@10.0.0.5/backup`, "t0pS3cret"],
  ["Lizenzschlüssel 5x5", "Windows-Key: ABCDE-12345-FGHIJ-67890-KLMNO", `Windows-Key: ${REDACTED}`, "ABCDE-12345"],
  ["Base64, 40 Zeichen", "Schlüssel liegt bei dGhpc2lzYXNlY3JldGtleTEyMzQ1Njc4OTBhYmM und gilt bis Montag.", `Schlüssel liegt bei ${REDACTED} und gilt bis Montag.`, "dGhpc2lzYXNl"],
  ["Base64 mit Auffüllung", "Dump: c2VjcmV0LXZhbHVlLWRpZXNlcy10aWNrZXRz==", `Dump: ${REDACTED}`, "c2VjcmV0"],
  ["Hex, 32 Zeichen", "API-Antwort 5f4dcc3b5aa765d61d8327deb882cf99 kam zurück.", `API-Antwort ${REDACTED} kam zurück.`, "5f4dcc3b5aa7"],
  ["Hex, 64 Zeichen (SHA-256)", "hash e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 notiert", `hash ${REDACTED} notiert`, "e3b0c44298fc"],
  ["GitHub-Token", "Zugriff über ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6 eingerichtet", `Zugriff über ${REDACTED} eingerichtet`, "ghp_aB3dE6"],
  ["JWT", "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", `Bearer ${REDACTED}`, "eyJhbGci"],
  ["Anthropic-artiger Schlüssel", "sk-ant-api03-Zk4Pq9Lm2Xv7Rt1Ws6Yh3Bn8Cd5Fg0Jq-AAAA", `${REDACTED}`, "Zk4Pq9Lm2Xv7"],
  ["AWS-Zugriffsschlüssel", "AWS-Key AKIAIOSFODNN7EXAMPLE hinterlegt", `AWS-Key ${REDACTED} hinterlegt`, "AKIAIOSFODNN7EXAMPLE"],
  ["Base64 mit Schrägstrichen", "secret key wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKEYab", `secret key ${REDACTED}`, "wJalrXUtnFEMI"],
  // Review Welle C: Füllwort zwischen Stichwort und Doppelpunkt.
  ["Füllwort lautet + Doppelpunkt", "Das neue Kennwort lautet: Herbst-2026", `Das neue Kennwort lautet: ${REDACTED}`, "Herbst-2026"],
  ["Füllwort neu + Doppelpunkt", "Kennwort neu: Hallo123", `Kennwort neu: ${REDACTED}`, "Hallo123"],
];

for (const [name, input, expected, secret] of POSITIVE) {
  test(`entfernt: ${name}`, () => {
    const r = scrub(input);
    assert.equal(r.text, expected);
    assert.ok(r.redactions.length >= 1, "mindestens eine Stelle gemeldet");
    assert.ok(!r.text.includes(secret), "Wert steht nicht mehr im Text");
    for (const red of r.redactions) {
      assert.ok(red.kind && typeof red.kind === "string");
      assert.ok(!red.preview.includes(secret), `Vorschau enthält den Wert: ${red.preview}`);
    }
  });
}

test("entfernt: PEM-Block über mehrere Zeilen, Text davor und danach bleibt", () => {
  const r = scrub(`Zertifikat ersetzt.\n${PEM}\nDanach Dienst neu gestartet.`);
  assert.equal(r.text, `Zertifikat ersetzt.\n${REDACTED}\nDanach Dienst neu gestartet.`);
  assert.equal(r.redactions.length, 1);
  assert.equal(r.redactions[0].kind, "pem");
  assert.match(r.redactions[0].preview, /PEM/);
  assert.ok(!r.redactions[0].preview.includes("MIIEow"));
});

test("entfernt: abgeschnittener PEM-Block ohne Ende bis zum Textende", () => {
  const r = scrub("Key:\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC");
  assert.ok(!r.text.includes("MIIEvQ"));
  assert.equal(r.redactions[0].kind, "pem");
});

test("mehrzeilig: nur der Wert verschwindet, Benutzer und Folgezeilen bleiben", () => {
  const r = scrub("Zugang:\nBenutzer: admin\nPasswort: Xy7!kLm9\nTicket ist erledigt.");
  assert.equal(r.text, `Zugang:\nBenutzer: admin\nPasswort: ${REDACTED}\nTicket ist erledigt.`);
  assert.equal(r.redactions.length, 1);
});

test("Doppelpunkt am Zeilenende frisst nicht die nächste Zeile", () => {
  const r = scrub("Passwort:\nTicket wurde gelöst");
  assert.equal(r.text, "Passwort:\nTicket wurde gelöst");
  assert.equal(r.redactions.length, 0);
});

test("mehrere Fundstellen werden einzeln gezählt, Art und Vorschau je Stelle", () => {
  const r = scrub(`Passwort: Abc123x\nhttps://u:pw1234@host.example.test/\n${PEM}`);
  assert.equal(r.redactions.length, 3);
  assert.deepEqual(r.redactions.map((x) => x.kind).sort(), ["pem", "url-zugang", "zugangsdaten"]);
  assert.ok(r.redactions.find((x) => x.kind === "url-zugang").preview.includes("host.example.test"));
});

test("zweiter Durchlauf findet nichts mehr (idempotent)", () => {
  const first = scrub("Passwort: Abc123x und PIN 4711 und https://a:b12@h.example.test/");
  const again = scrub(first.text);
  assert.equal(again.text, first.text);
  assert.equal(again.redactions.length, 0);
});

test("Platzhalter und bereits maskierte Werte zählen nicht", () => {
  for (const s of ["Passwort: ****", "Passwort: [MASKIERT]", `Passwort: ${REDACTED}`, "PIN: ----", "token: <leer>"]) {
    const r = scrub(s);
    assert.equal(r.text, s, s);
    assert.equal(r.redactions.length, 0, s);
  }
});

// --- Negativfälle: darf NICHT angefasst werden ---------------------------------------------------
const NEGATIVE = [
  ["Satz mit Passwort ohne Wert", "Das Passwort wurde zurückgesetzt und der Benutzer informiert."],
  ["Passwort ändern", "Bitte das Passwort ändern und neu anmelden."],
  ["Passwort vergessen", "Der Kunde hat sein Passwort vergessen."],
  ["Passwort vergessen mit Fragezeichen", "Hat der Kunde sein Passwort vergessen?"],
  ["Passwortrichtlinie (Kompositum)", "Passwortrichtlinie: mindestens 12 Zeichen, Wechsel alle 90 Tage."],
  ["Bindestrich nach dem Stichwort", "Die PIN-Eingabe am Drucker funktioniert nicht mehr."],
  ["Token wurde erneuert", "Token wurde erneuert, Dienst läuft wieder."],
  ["PIN 1 am Stecker", "Den Draht bitte auf Pin 1 setzen und Pin 2 prüfen."],
  ["Datum nach dem Stichwort", "Kennwort 30.09.2026 geändert, siehe Protokoll."],
  ["Ticketnummern und Datum", "Ticket T-1042 wurde am 2026-09-30 geschlossen, Folgeticket T-1043 offen."],
  ["Hostname, IPv4, Port", "Server srv-dc01.firma-mustermann.example.de unter 192.168.10.5:3389 und 10.0.0.1 erreichbar."],
  ["IPv6 und MAC", "Adresse 2001:0db8:85a3:0000:0000:8a2e:0370:7334, MAC 00:1A:2B:3C:4D:5E:6F."],
  ["E-Mail-Adresse", "Rückfrage an max.mustermann.lange-adresse@beispiel-firma-gmbh.example.de gestellt."],
  ["UUID", "Gerät 3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b im RMM angelegt."],
  ["Dateiname mit Unterstrichen", "Datei Backup_Server01_Kunde_Mustermann_2026_09_30_full.zip liegt im Share."],
  ["Langes deutsches Wort", "Die Kundenzufriedenheitsumfrageergebnisse liegen vor."],
  ["Langer Bezeichner in camelCase", "Funktion getCustomerAccountInformationFromDatabase liefert null."],
  ["Bezeichner mit Jahreszahl", "Ordner Rechnung2026Mustermann_Archiv_final wurde verschoben."],
  ["Lange URL ohne Zugangsdaten", "Anleitung: https://hilfe.example.test/anleitungen/drucker/netzwerk-konfiguration-schritt-fuer-schritt/index"],
  ["ssh-URL nur mit Benutzer", "Klonen über ssh://git@github.example.test/team/app.git möglich."],
  ["Dateipfad", "Pfad /var/lib/docker/volumes/stack_postgres_data/_data prüfen, dann C:\\Program Files\\Beispiel\\Dienst\\bin."],
  ["Lange Ziffernfolge", "Rechnungsnummer 20260930123456789012345 ist im ERP hinterlegt."],
  ["Zu kurzer Lizenzschlüssel", "Teilschlüssel ABCDE-12345-FGHIJ nicht ausreichend."],
  ["Telefonnummer, Fehlercode, Commit", "Rückruf unter +49 731 1234567-89, Fehler 0x80070005, Commit a1b2c3d."],
  ["Kurzer Hex-Wert", "Kennung 5f4dcc3b5aa7 ist öffentlich."],
  ["Gewöhnlicher Text mit Bindestrichen", "Die Windows-Server-Sicherung-Wiederherstellung-nach-Ausfall wurde dokumentiert."],
  ["Füllwort + Doppelpunkt ohne Wert", "Das Passwort ist: abgelaufen, bitte neu setzen."],
];

for (const [name, input] of NEGATIVE) {
  test(`bleibt unverändert: ${name}`, () => {
    const r = scrub(input);
    assert.equal(r.text, input);
    assert.deepEqual(r.redactions, []);
  });
}

test("leere und fehlende Eingaben", () => {
  assert.deepEqual(scrub(""), { text: "", redactions: [] });
  assert.deepEqual(scrub(null), { text: "", redactions: [] });
  assert.deepEqual(scrub(undefined), { text: "", redactions: [] });
  assert.deepEqual(scrub(42), { text: "", redactions: [] });
});

// --- Ticket-Nutzlast ------------------------------------------------------------------------------
test("scrubTicketPayload: Titel, Beschreibung und alle Kommentare, Summe der Stellen", () => {
  const payload = {
    title: "Mailserver – Zugang Passwort: Titel123x",
    description: "Anmeldung mit PIN 4711 fehlgeschlagen.",
    comments: [
      { author: "Anna", body: "Passwort: Neu456y gesetzt.", internal: true },
      { author: "Ben", body: "Alles wieder in Ordnung.", internal: false },
    ],
    customer: { centralId: "c-1", name: "Musterbau GmbH" },
    ticket: { number: 1042, url: "https://tickets.example.test/#/tickets/5" },
    existingEntryId: null,
  };
  const r = scrubTicketPayload(payload);
  assert.equal(r.payload.title, `Mailserver – Zugang Passwort: ${REDACTED}`);
  assert.equal(r.payload.description, `Anmeldung mit PIN ${REDACTED} fehlgeschlagen.`);
  assert.equal(r.payload.comments[0].body, `Passwort: ${REDACTED} gesetzt.`);
  assert.equal(r.payload.comments[1].body, "Alles wieder in Ordnung.");
  assert.equal(r.payload.comments[0].author, "Anna");
  assert.equal(r.payload.comments[0].internal, true);
  assert.deepEqual(r.payload.customer, payload.customer);
  assert.deepEqual(r.payload.ticket, payload.ticket);
  assert.equal(r.redactions.length, 3);
  assert.equal(payload.comments[0].body, "Passwort: Neu456y gesetzt.", "Eingabe bleibt unverändert");
});

test("scrubTicketPayload: ohne Funde unveränderte Werte, leere Liste", () => {
  const r = scrubTicketPayload({ title: "Drucker", description: "Papierstau im OG", comments: [{ author: "A", body: "Behoben.", internal: false }] });
  assert.equal(r.payload.title, "Drucker");
  assert.deepEqual(r.redactions, []);
});
