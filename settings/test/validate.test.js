"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const V = require("../lib/validate");
const { getEvent } = require("../lib/events");

const GUID = "11111111-2222-3333-4444-555555555555";

test("Unternehmen: Name Pflicht, Adresse/USt-ID/Website geprüft", () => {
  assert.ok(V.validateCompany({}).errors.name);
  const bad = V.validateCompany({ name: "X", email: "kein", vatId: "123", website: "nix" });
  assert.ok(bad.errors.email && bad.errors.vatId && bad.errors.website);
  const ok = V.validateCompany({ name: " Muster GmbH ", email: "Info@Muster.de", vatId: "de 123456789", website: "www.muster.de" });
  assert.equal(ok.value.name, "Muster GmbH");
  assert.equal(ok.value.email, "info@muster.de");
  assert.equal(ok.value.vatId, "DE123456789");
  assert.equal(ok.value.website, "https://www.muster.de");
  assert.equal(ok.value.timezone, "Europe/Berlin");
  assert.equal(ok.value.hours.sat.closed, true);
});

// Bugfix 2026-09-24: Datenschutzerklaerung-URL (Fuss des Kundenportals) wird wie Website
// geprueft -- optional, aber wenn gesetzt muss sie eine gueltige Adresse sein.
test("Unternehmen: Datenschutzerklaerung-URL optional, aber wie Website geprueft", () => {
  assert.equal(V.validateCompany({ name: "X" }).value.privacyUrl, "", "leer bleibt gueltig -- kein Link im Fuss");
  const bad = V.validateCompany({ name: "X", privacyUrl: "nix" });
  assert.ok(bad.errors.privacyUrl);
  const ok = V.validateCompany({ name: "X", privacyUrl: "www.muster.de/datenschutz" });
  assert.equal(ok.value.privacyUrl, "https://www.muster.de/datenschutz");
});

// Audit TK-02: Impressum-URL für den Fuß des Kundenportals, gleiche Prüfung wie Datenschutz.
test("Unternehmen: Impressum-URL optional, nur http/https, sonst abgelehnt", () => {
  assert.equal(V.validateCompany({ name: "X" }).value.imprintUrl, "", "leer bleibt gültig -- kein Link im Fuß");
  for (const bad of ["nix", "javascript:alert(1)", "ftp://muster.de/impressum", "data:text/html,x"]) {
    const r = V.validateCompany({ name: "X", imprintUrl: bad });
    assert.ok(r.errors && r.errors.imprintUrl, `${bad} muss abgelehnt werden`);
  }
  assert.equal(V.validateCompany({ name: "X", imprintUrl: "www.muster.de/impressum" }).value.imprintUrl, "https://www.muster.de/impressum");
  assert.equal(V.validateCompany({ name: "X", imprintUrl: "http://muster.de/impressum" }).value.imprintUrl, "http://muster.de/impressum");
});

// Review S3: zu lange Adressen werden abgelehnt statt still auf 300 Zeichen gekürzt.
test("Unternehmen: Datenschutz-/Impressum-URL über 300 Zeichen abgelehnt, nicht gekürzt", () => {
  for (const key of ["privacyUrl", "imprintUrl"]) {
    const long = "https://www.muster.de/" + "a".repeat(300);
    const r = V.validateCompany({ name: "X", [key]: long });
    assert.ok(r.errors && r.errors[key], `${key}: zu lang muss abgelehnt werden`);
    // Ohne Schema: der Rohwert passt (295 Zeichen), mit ergänztem https:// aber nicht mehr.
    const r2 = V.validateCompany({ name: "X", [key]: "www.muster.de/" + "a".repeat(281) });
    assert.ok(r2.errors && r2.errors[key], `${key}: nach Ergänzen von https:// zu lang`);
    const exact = "https://www.muster.de/" + "a".repeat(300 - 22);
    const ok = V.validateCompany({ name: "X", [key]: exact });
    assert.ok(!ok.errors || !ok.errors[key], `${key}: genau 300 Zeichen bleiben gültig`);
    assert.equal(ok.value[key], exact);
  }
});

test("Unternehmen: Geschäftszeiten von < bis, Format HH:MM", () => {
  const hours = V.defaultHours();
  hours.mon = { closed: false, from: "18:00", to: "08:00" };
  hours.tue = { closed: false, from: "8", to: "17:00" };
  const r = V.validateCompany({ name: "X", hours });
  assert.ok(r.errors["hours.mon"]);
  assert.ok(r.errors["hours.tue"]);
});

test("Konnektor SMTP: ohne Verschlüsselung nur mit ausdrücklichem Häkchen", () => {
  const base = { kind: "smtp", smtp: { host: "relay.intern", port: 25, security: "none", from: "it@firma.de" } };
  assert.ok(V.validateMailConfig(base).errors["smtp.allowPlain"]);
  const ok = V.validateMailConfig({ ...base, smtp: { ...base.smtp, allowPlain: true } });
  assert.equal(ok.value.smtp.security, "none");
});

test("Konnektor SMTP: leeres Passwort = unverändert, clearPassword löscht", () => {
  const existing = { smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it", passwordEnc: "v1:x" } };
  const input = { kind: "smtp", smtp: { host: "smtp.firma.de", security: "starttls", user: "it", password: "", from: "it@firma.de" } };
  const keep = V.validateMailConfig(input, existing);
  assert.equal(keep.errors, undefined);
  assert.deepEqual(keep.value.secrets, {});
  assert.equal(keep.value.smtp.port, 587);
  const clear = V.validateMailConfig({ ...input, smtp: { ...input.smtp, clearPassword: true } }, existing);
  assert.ok(clear.errors["smtp.password"], "mit Benutzer, ohne Passwort → Fehler");
  const neu = V.validateMailConfig({ ...input, smtp: { ...input.smtp, password: "neu" } }, {});
  assert.equal(neu.value.secrets["smtp.password"], "neu");
});

test("Konnektor SMTP: Host, Port, Absender werden abgelehnt, wenn ungültig", () => {
  const r = V.validateMailConfig({ kind: "smtp", smtp: { host: "a b", port: 70000, security: "tls", from: "x" } });
  assert.ok(r.errors["smtp.host"] && r.errors["smtp.port"] && r.errors["smtp.from"]);
});

test("Konnektor M365: GUIDs, Postfach, Secret Pflicht beim ersten Mal", () => {
  const r = V.validateMailConfig({ kind: "m365", m365: { tenantId: "x", clientId: "y", mailbox: "z" } });
  assert.ok(r.errors["m365.tenantId"] && r.errors["m365.clientId"] && r.errors["m365.mailbox"] && r.errors["m365.clientSecret"]);
  const ok = V.validateMailConfig({ kind: "m365", m365: { tenantId: "firma.onmicrosoft.com", clientId: GUID, mailbox: "Service@Firma.de", clientSecret: "s3cr3t" } });
  assert.equal(ok.value.m365.mailbox, "service@firma.de");
  assert.equal(ok.value.secrets["m365.clientSecret"], "s3cr3t");
  const again = V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: GUID, mailbox: "a@b.de" } }, { m365: { tenantId: GUID, clientId: GUID, clientSecretEnc: "v1:x" } });
  assert.equal(again.errors, undefined);
  // Postfach wechseln bindet das Secret nicht (Token geht immer an Microsoft).
  const mb = V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: GUID, mailbox: "neu@b.de" } }, { m365: { tenantId: GUID, clientId: GUID, mailbox: "a@b.de", clientSecretEnc: "v1:x" } });
  assert.equal(mb.errors, undefined);
});

test("Sicherheitsreview 1: Server/Port/Benutzer/Sicherheit geändert → gespeichertes Passwort verworfen", () => {
  const prev = { smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it", passwordEnc: "v1:x" } };
  const base = { host: "smtp.firma.de", port: 587, security: "starttls", user: "it", from: "it@firma.de", password: "" };
  for (const change of [{ host: "boese.example.com" }, { port: 2525 }, { user: "anderer" }, { security: "tls" }]) {
    const r = V.validateMailConfig({ kind: "smtp", smtp: { ...base, ...change } }, prev);
    assert.match(r.errors["smtp.password"], /neu eingeben/, JSON.stringify(change));
  }
  // Mit neuem Passwort ist der Wechsel in Ordnung (das neue ersetzt das alte).
  const ok = V.validateMailConfig({ kind: "smtp", smtp: { ...base, host: "neu.firma.de", password: "neu" } }, prev);
  assert.equal(ok.value.secrets["smtp.password"], "neu");
  // Ohne Benutzer: kein Fehler, aber das alte Passwort wird trotzdem gelöscht.
  const noUser = V.validateMailConfig({ kind: "smtp", smtp: { ...base, user: "", host: "relay.firma.de" } }, prev);
  assert.equal(noUser.value.secrets["smtp.password"], null);
  // IMAP ebenso
  const prevI = { smtp: prev.smtp, imap: { enabled: true, host: "imap.firma.de", port: 993, tls: true, user: "it", passwordEnc: "v1:y" } };
  const r = V.validateMailConfig({ kind: "smtp", smtp: base, imap: { enabled: true, host: "boese.example.com", port: 993, tls: true, user: "it" } }, prevI);
  assert.match(r.errors["imap.password"], /neu eingeben/);
  const same = V.validateMailConfig({ kind: "smtp", smtp: base, imap: { enabled: true, host: "imap.firma.de", port: 993, tls: true, user: "it" } }, prevI);
  assert.equal(same.errors, undefined);
  // M365: Tenant oder Client-ID
  const prevM = { m365: { tenantId: GUID, clientId: GUID, mailbox: "a@b.de", clientSecretEnc: "v1:z" } };
  const other = "22222222-2222-3333-4444-555555555555";
  assert.match(V.validateMailConfig({ kind: "m365", m365: { tenantId: other, clientId: GUID, mailbox: "a@b.de" } }, prevM).errors["m365.clientSecret"], /neu eingeben/);
  assert.match(V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: other, mailbox: "a@b.de" } }, prevM).errors["m365.clientSecret"], /neu eingeben/);
});

test("Server: Docker-Dienste, localhost, Loopback, Link-Local gesperrt; LAN erlaubt", () => {
  for (const h of ["tickets", "authentik-server", "stack-tickets-1", "staging-settings-1", "localhost", "a.localhost", "127.0.0.1", "127.8.9.1", "169.254.169.254", "0.0.0.0", "::1", "[::1]", "fe80::1"]) {
    assert.equal(V.forbiddenHost(h), true, h);
    const r = V.validateMailConfig({ kind: "smtp", smtp: { host: h, security: "tls", from: "a@b.de" } });
    assert.ok(r.errors && r.errors["smtp.host"], h);
  }
  // Numerische Kurzschreibweisen, die getaddrinfo als 127.0.0.1 auflöst.
  for (const h of ["127.1", "2130706433", "0x7f.1", "0x7f000001", "0177.0.0.1", "127.0.0.01", "10.0.0.256"]) {
    assert.equal(V.forbiddenHost(h), true, h);
  }
  for (const h of ["10.0.0.5", "192.168.1.20", "172.16.0.9", "mailrelay", "smtp.office365.com", "0.de", "mx1.example.com"]) {
    assert.equal(V.forbiddenHost(h), false, h);
  }
});

test("IMAP ohne Verschlüsselung nur mit Pflicht-Häkchen", () => {
  const smtp = { host: "smtp.firma.de", security: "tls", from: "a@b.de" };
  const imap = { enabled: true, host: "imap.firma.de", port: 143, security: "none", user: "u", password: "p" };
  assert.ok(V.validateMailConfig({ kind: "smtp", smtp, imap }).errors["imap.allowPlain"]);
  assert.equal(V.validateMailConfig({ kind: "smtp", smtp, imap: { ...imap, allowPlain: true } }).errors, undefined);
  // STARTTLS ist verschlüsselt und braucht kein Häkchen; Standardport 143.
  const st = V.validateMailConfig({ kind: "smtp", smtp, imap: { ...imap, security: "starttls", port: "" } });
  assert.equal(st.errors, undefined);
  assert.equal(st.value.imap.port, 143);
  assert.equal(st.value.imap.security, "starttls");
  assert.ok(V.validateMailConfig({ kind: "smtp", smtp, imap: { ...imap, security: "ssl3" } }).errors["imap.security"]);
});

test("IMAP: alter Stand mit tls-Häkchen behält das Passwort, Wechsel auf STARTTLS verwirft es", () => {
  const smtp = { host: "smtp.firma.de", security: "tls", from: "a@b.de" };
  const prev = { smtp: { ...smtp, port: 465 }, imap: { enabled: true, host: "imap.firma.de", port: 993, tls: true, user: "it", passwordEnc: "v1:y" } };
  const same = V.validateMailConfig({ kind: "smtp", smtp, imap: { enabled: true, host: "imap.firma.de", port: 993, security: "tls", user: "it" } }, prev);
  assert.equal(same.errors, undefined);
  assert.equal(same.value.imap.passwordSet, true);
  const changed = V.validateMailConfig({ kind: "smtp", smtp, imap: { enabled: true, host: "imap.firma.de", port: 993, security: "starttls", user: "it" } }, prev);
  assert.ok(changed.errors["imap.password"]);
  assert.equal(V.imapSecurity({ tls: false }), "none");
  assert.equal(V.imapSecurity({}), null);
});

test("Versand: höchstens 20 Empfänger (An + Cc)", () => {
  const to = Array.from({ length: 15 }, (_, i) => `a${i}@b.de`);
  const cc = Array.from({ length: 6 }, (_, i) => `c${i}@b.de`);
  assert.ok(V.validateSend({ app: "tickets", to, cc, subject: "x", text: "y" }).errors.to);
  assert.equal(V.validateSend({ app: "tickets", to, cc: cc.slice(0, 5), subject: "x", text: "y" }).errors, undefined);
});

test("Konnektor: Tickets-Eingang nur mit eingeschaltetem Eingang", () => {
  const r = V.validateMailConfig({ kind: "smtp", inboundToTickets: true, smtp: { host: "h.de", security: "tls", from: "a@b.de" } });
  assert.ok(r.errors.inboundToTickets);
});

test("Versand: Empfänger, Betreff, Anhanggrenze 10 MB", () => {
  assert.ok(V.validateSend({ app: "tickets", to: [], subject: "x", text: "y" }).errors.to);
  assert.ok(V.validateSend({ app: "tickets", to: ["kein"], subject: "x", text: "y" }).errors.to);
  const big = Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64");
  assert.ok(V.validateSend({ app: "tickets", to: ["a@b.de"], subject: "x", text: "y", attachments: [{ filename: "a.bin", contentBase64: big }] }).errors.attachments);
  const ok = V.validateSend({ app: "tickets", to: "A@B.de", subject: "Betreff\nZeile", text: "y", inReplyTo: "<m1@x>", references: ["<m0@x>", "kaputt"] });
  assert.deepEqual(ok.value.to, ["a@b.de"]);
  assert.equal(ok.value.subject, "Betreff Zeile", "kein Zeilenumbruch im Header");
  assert.deepEqual(ok.value.references, ["<m0@x>"]);
});

test("notify: Ereignis aus dem Katalog, Empfänger Pflicht, url nur http(s)", () => {
  assert.ok(V.validateNotify({ app: "tickets", event: "gibtsnicht", recipients: { users: ["a"] }, subject: "s", text: "t" }, getEvent).errors.event);
  assert.ok(V.validateNotify({ app: "tickets", event: "tickets.assigned", recipients: {}, subject: "s", text: "t" }, getEvent).errors.recipients);
  assert.ok(V.validateNotify({ app: "tickets", event: "tickets.assigned", recipients: { users: ["a"] }, subject: "s", text: "t", url: "javascript:alert(1)" }, getEvent).errors.url);
});

// doku's RMM-Monatsbericht hängt sein PDF an notify() (Vertrag 5.3) statt an sendMail — dieselbe
// Prüfung wie beim direkten Versand (parseAttachments), hier optional.
test("notify: optionaler Anhang, dieselbe Prüfung wie beim direkten Versand", () => {
  const withoutAttachment = V.validateNotify(
    { app: "doku", event: "doku.rmm_report_monthly", recipients: { groups: ["tool-doku"] }, subject: "s", text: "t" }, getEvent
  );
  assert.equal(withoutAttachment.errors, undefined);
  assert.deepEqual(withoutAttachment.value.attachments, []);

  const pdf = Buffer.from("%PDF-1.4 fake").toString("base64");
  const withAttachment = V.validateNotify({
    app: "doku", event: "doku.rmm_report_monthly", recipients: { groups: ["tool-doku"] }, subject: "s", text: "t",
    attachments: [{ filename: "Bericht.pdf", contentType: "application/pdf", contentBase64: pdf }],
  }, getEvent);
  assert.equal(withAttachment.errors, undefined);
  assert.equal(withAttachment.value.attachments.length, 1);
  assert.equal(withAttachment.value.attachments[0].filename, "Bericht.pdf");
  assert.equal(withAttachment.value.attachments[0].contentType, "application/pdf");
  assert.ok(Buffer.isBuffer(withAttachment.value.attachments[0].content));

  const big = Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64");
  const tooBig = V.validateNotify({
    app: "doku", event: "doku.rmm_report_monthly", recipients: { groups: ["tool-doku"] }, subject: "s", text: "t",
    attachments: [{ filename: "a.bin", contentBase64: big }],
  }, getEvent);
  assert.ok(tooBig.errors.attachments);
});

test("Ereigniskatalog: doku.rmm_report_monthly ist registriert, Vorgabe aus", () => {
  const e = getEvent("doku.rmm_report_monthly");
  assert.ok(e);
  assert.equal(e.app, "doku");
  assert.equal(e.mail, false);
});
