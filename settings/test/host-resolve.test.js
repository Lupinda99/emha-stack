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

// Folgeauftrag 2026-09-26: früher ging ein nicht auflösbarer Name ungeprüft und ungepinnt an die
// Bibliothek weiter (Rebinding: erste Antwort scheitern lassen, zweite zeigt nach innen).
test("nicht auflösbarer Name wird abgelehnt statt ungepinnt durchgereicht", async () => {
  await assert.rejects(assertHostAllowed("gibt-es-nicht.example", lookup), /lässt sich nicht auflösen/);
  await assert.rejects(assertHostAllowed("leer.example", async () => []), /lässt sich nicht auflösen/);
});

test("IP-Literale brauchen kein DNS und werden geprüft", async () => {
  const noDns = async () => { throw new Error("kein DNS erwartet"); };
  assert.equal(await assertHostAllowed("203.0.113.9", noDns), "203.0.113.9");
  await assert.rejects(assertHostAllowed("[::1]", noDns), /nicht erlaubt/);
});

// --- Härtung 2026-09-26 (haert-secrets): gemappte IPv6, eigene Docker-Netze, Pinning ------------
const { createSmtp, createImap, embeddedIpv4, inSubnet } = require("../lib/smtp");

const IFACES = {
  lo: [{ address: "127.0.0.1", cidr: "127.0.0.1/8", internal: true }],
  eth0: [
    { address: "172.30.0.5", cidr: "172.30.0.5/16", internal: false },
    { address: "fd00:dead::5", cidr: "fd00:dead::5/64", internal: false },
  ],
};
const DNS2 = {
  "mapped-hex.example": [{ address: "::ffff:7f00:1", family: 6 }],
  "mapped-dotted.example": [{ address: "::ffff:169.254.169.254", family: 6 }],
  "compat.example": [{ address: "::127.0.0.1", family: 6 }],
  "gateway.example": [{ address: "172.30.0.1", family: 4 }],
  "docker6.example": [{ address: "fd00:dead::1", family: 6 }],
  "mixed.example": [{ address: "203.0.113.20", family: 4 }, { address: "::1", family: 6 }],
  "v6ok.example": [{ address: "2001:db8::25", family: 6 }],
  "mail.kunde.de": [{ address: "203.0.113.10", family: 4 }],
};
async function lookup2(name) {
  if (!DNS2[name]) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  return DNS2[name];
}
const opts = { interfaces: IFACES };

test("embeddedIpv4 erkennt gemappte/kompatible IPv6 in jeder Schreibweise", () => {
  assert.equal(embeddedIpv4("::ffff:7f00:1"), "127.0.0.1");
  assert.equal(embeddedIpv4("::FFFF:127.0.0.1"), "127.0.0.1");
  assert.equal(embeddedIpv4("0:0:0:0:0:ffff:a9fe:a9fe"), "169.254.169.254");
  assert.equal(embeddedIpv4("::127.0.0.1"), "127.0.0.1");
  assert.equal(embeddedIpv4("::1"), null);
  assert.equal(embeddedIpv4("2001:db8::1"), null);
  assert.equal(embeddedIpv4("10.0.0.1"), null);
});

test("inSubnet für IPv4 und IPv6", () => {
  assert.equal(inSubnet("172.30.9.9", "172.30.0.5/16"), true);
  assert.equal(inSubnet("172.31.0.1", "172.30.0.5/16"), false);
  assert.equal(inSubnet("fd00:dead::99", "fd00:dead::5/64"), true);
  assert.equal(inSubnet("fd00:beef::1", "fd00:dead::5/64"), false);
  assert.equal(inSubnet("172.30.0.1", "fd00:dead::5/64"), false);
});

test("gemappte IPv6 auf Loopback/Link-Local wird abgelehnt", async () => {
  await assert.rejects(assertHostAllowed("mapped-hex.example", lookup2, opts), /::ffff:7f00:1/);
  await assert.rejects(assertHostAllowed("mapped-dotted.example", lookup2, opts), /nicht erlaubt/);
  await assert.rejects(assertHostAllowed("compat.example", lookup2, opts), /nicht erlaubt/);
});

test("Adressen in den eigenen Docker-Netzen (auch Gateway, auch IPv6) werden abgelehnt", async () => {
  await assert.rejects(assertHostAllowed("gateway.example", lookup2, opts), /172\.30\.0\.1/);
  await assert.rejects(assertHostAllowed("docker6.example", lookup2, opts), /fd00:dead::1/);
});

test("ALLE Adressen werden geprüft, nicht nur die erste", async () => {
  await assert.rejects(assertHostAllowed("mixed.example", lookup2, opts), /::1/);
});

test("erlaubte Adresse wird zurückgegeben (zum Festnageln)", async () => {
  assert.equal(await assertHostAllowed("v6ok.example", lookup2, opts), "2001:db8::25");
  await assert.rejects(assertHostAllowed("gibt-es-nicht.example", lookup2, opts), /nicht auflösen/);
});

test("Pinning: SMTP verbindet zur geprüften IP, Zertifikat gegen den Namen; Rebinding ändert nichts", async () => {
  const created = [];
  const nodemailer = { createTransport: (o) => { created.push(o); return { verify: async () => true, sendMail: async () => ({ messageId: "<x>" }) }; } };
  let calls = 0;
  // Erste Auflösung (Prüfung) öffentlich; eine zweite hätte auf Loopback gezeigt — es gibt keine zweite.
  const rebinding = async () => (++calls === 1 ? [{ address: "203.0.113.10", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]);
  const lookupOnce = async (name, o) => (name === "mail.kunde.de" ? rebinding(name, o) : []);
  await createSmtp({ host: "mail.kunde.de", port: 587, security: "starttls" }, "pw", { nodemailer, lookup: lookupOnce, interfaces: IFACES }).verify();
  assert.equal(created[0].host, "203.0.113.10");
  assert.equal(created[0].tls.servername, "mail.kunde.de");
  assert.equal(calls, 1);
});

test("Pinning: IMAP verbindet zur geprüften IP mit servername; Ablehnung vor jedem Verbindungsaufbau", async () => {
  let opts2 = null;
  class ImapFlow {
    constructor(o) { opts2 = o; }
    async connect() {}
    async logout() {}
    async status() { return { messages: 0, unseen: 0 }; }
  }
  await createImap({ host: "mail.kunde.de", port: 993, security: "tls", user: "u" }, "pw", { imapflow: { ImapFlow }, lookup: lookup2, interfaces: IFACES }).verify();
  assert.equal(opts2.host, "203.0.113.10");
  assert.equal(opts2.servername, "mail.kunde.de");
  opts2 = null;
  await assert.rejects(createImap({ host: "gateway.example", port: 993, security: "tls", user: "u" }, "pw", { imapflow: { ImapFlow }, lookup: lookup2, interfaces: IFACES }).verify(), /nicht erlaubt/);
  assert.equal(opts2, null);
});

test("VPS selbst: öffentliche Adresse der Basisdomain (Hairpin) und docker0-Gateway gesperrt", async () => {
  const { resetStackAddresses } = require("../lib/smtp");
  const old = process.env.DOMAIN;
  process.env.DOMAIN = "stack.example";
  resetStackAddresses();
  try {
    const dns3 = { "stack.example": "198.51.100.77", "hairpin.example": "198.51.100.77", "bridge.example": "172.17.0.1", "ok.example": "198.51.100.78" };
    const lookup3 = async (name) => { if (!dns3[name]) throw new Error("ENOTFOUND"); return [{ address: dns3[name], family: 4 }]; };
    await assert.rejects(assertHostAllowed("hairpin.example", lookup3, opts), /198.51.100.77/);
    await assert.rejects(assertHostAllowed("bridge.example", lookup3, opts), /172.17.0.1/);
    assert.equal(await assertHostAllowed("ok.example", lookup3, opts), "198.51.100.78");
  } finally {
    if (old === undefined) delete process.env.DOMAIN; else process.env.DOMAIN = old;
    resetStackAddresses();
  }
});
