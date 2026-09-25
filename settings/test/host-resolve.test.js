"use strict";
// Mailserver-Namen werden vor jeder Verbindung aufgelöst (Audit 2026-09-23): ein Name, der auf
// Loopback, Link-Local oder einen Container dieses Stacks zeigt, ist nicht erlaubt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assertHostAllowed } = require("../lib/smtp");

const DNS = {
  "mail.kunde.de": ["203.0.113.10"],
  "evil.example": ["127.0.0.1"],
  "rebind.example": ["172.20.0.7"],
  "linklocal.example": ["169.254.169.254"],
  "relay.lan": ["192.168.1.20"],
  doku: ["172.20.0.7"],
};
async function lookup(name) {
  if (!DNS[name]) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  return DNS[name].map((address) => ({ address, family: 4 }));
}

test("öffentliche Server und Relays im LAN sind erlaubt", async () => {
  await assertHostAllowed("mail.kunde.de", lookup);
  await assertHostAllowed("relay.lan", lookup);
});

test("Name auf Loopback, Link-Local oder einen Stack-Container wird abgelehnt", async () => {
  await assert.rejects(assertHostAllowed("evil.example", lookup), /nicht erlaubt/);
  await assert.rejects(assertHostAllowed("linklocal.example", lookup), /nicht erlaubt/);
  await assert.rejects(assertHostAllowed("rebind.example", lookup), /172\.20\.0\.7/);
});

test("nicht auflösbarer Name: keine Vorab-Ablehnung, die Verbindung meldet den Fehler selbst", async () => {
  await assertHostAllowed("gibt-es-nicht.example", lookup);
});
