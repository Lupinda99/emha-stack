"use strict";
// Tiefe-Audit T2, Befund 3: Gateway (sites/lib/inbox.js setMailStatus) und sites-admin (hier,
// markRead) lasen/änderten/ersetzten früher DIESELBE Datei ohne gemeinsame Sperre -- markierte
// jemand eine Nachricht in dem Moment als gelesen, in dem der Versandstatus geschrieben wurde,
// ging eines der beiden Felder verloren (klassisches Lost Update zwischen zwei Prozessen).
// Seither hat jede Seite ihre EIGENE Datei (`<id>.mail.json` vom Gateway, `<id>.read.json` von
// sites-admin) -- ein Lost Update ist damit unabhängig von der zeitlichen Reihenfolge
// ausgeschlossen, nicht nur unwahrscheinlich. Diese Tests simulieren den Gateway-Schreibvorgang
// direkt als Datei (sites/lib/inbox.js liegt in einem anderen App-Image, nicht in diesem Mount).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const inbox = require("../../lib/inbox");

function tmpInboxDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-inbox-race-test-"));
}

function writeBase(inboxDir, slug, id) {
  const dir = path.join(inboxDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, name: "Anna", message: "Hallo", receivedAt: new Date().toISOString() }));
}
// Simuliert sites/lib/inbox.js setMailStatus() -- schreibt NUR die eigene Statusdatei.
function gatewaySetMailStatus(inboxDir, slug, id, ok) {
  fs.writeFileSync(
    path.join(inboxDir, slug, `${id}.mail.json`),
    JSON.stringify({ mail: ok ? "gesendet" : "fehlgeschlagen", mailError: ok ? null : "Versand über den Mail-Konnektor fehlgeschlagen" })
  );
}

test("markRead zuerst, dann der Gateway-Versandstatus: beide Felder bleiben erhalten", () => {
  const inboxDir = tmpInboxDir();
  try {
    const id = "1700000000000-dddddddddddd";
    writeBase(inboxDir, "kunde", id);
    inbox.markRead(inboxDir, "kunde", id, "moritz");
    gatewaySetMailStatus(inboxDir, "kunde", id, false);
    const msg = inbox.readMessage(inboxDir, "kunde", id);
    assert.equal(msg.readBy, "moritz", "gelesen-Markierung nicht vom Versandstatus überschrieben");
    assert.ok(msg.readAt);
    assert.equal(msg.mail, "fehlgeschlagen", "Versandstatus nicht von der gelesen-Markierung überschrieben");
  } finally {
    fs.rmSync(inboxDir, { recursive: true, force: true });
  }
});

test("Gateway-Versandstatus zuerst, dann markRead: beide Felder bleiben erhalten (umgekehrte Reihenfolge)", () => {
  const inboxDir = tmpInboxDir();
  try {
    const id = "1700000000000-eeeeeeeeeeee";
    writeBase(inboxDir, "kunde", id);
    gatewaySetMailStatus(inboxDir, "kunde", id, true);
    inbox.markRead(inboxDir, "kunde", id, "moritz");
    const msg = inbox.readMessage(inboxDir, "kunde", id);
    assert.equal(msg.mail, "gesendet");
    assert.equal(msg.readBy, "moritz");
    assert.ok(msg.readAt);
  } finally {
    fs.rmSync(inboxDir, { recursive: true, force: true });
  }
});

test("Altformat (mail/readAt eingebettet in der Basisdatei) bleibt lesbar, bis eine Seite tatsächlich schreibt", () => {
  const inboxDir = tmpInboxDir();
  try {
    const id = "1700000000000-ffffffffffff";
    const dir = path.join(inboxDir, "kunde");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, name: "Bernd", message: "Hallo", mail: "gesendet", readAt: null }));
    let msg = inbox.readMessage(inboxDir, "kunde", id);
    assert.equal(msg.mail, "gesendet", "Rückfallebene auf die eingebetteten Altfelder");
    inbox.markRead(inboxDir, "kunde", id, "moritz");
    msg = inbox.readMessage(inboxDir, "kunde", id);
    assert.equal(msg.mail, "gesendet", "Altfeld bleibt, weil der Gateway nie eine .mail.json angelegt hat");
    assert.equal(msg.readBy, "moritz", "neue Markierung kommt aus der getrennten .read.json");
  } finally {
    fs.rmSync(inboxDir, { recursive: true, force: true });
  }
});
