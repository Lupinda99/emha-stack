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
  const existing = { smtp: { passwordEnc: "v1:x" } };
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
  const again = V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: GUID, mailbox: "a@b.de" } }, { m365: { clientSecretEnc: "v1:x" } });
  assert.equal(again.errors, undefined);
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
