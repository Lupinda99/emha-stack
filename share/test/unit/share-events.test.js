// Ereignisse aus share (Ereignis-Rückgrat, 2026-10-01): share.created/share.downloaded landen in
// der Datei-Outbox — mit Kunden-uuid, ref emha:share:share:<uuid>, ohne Token/Passwort/Nachricht.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("share"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const lib = require("@emha/stack-core/stack-events");
const shareEvents = require("../../lib/share-events");

const quiet = { log() {}, warn() {}, error() {} };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-events-"));
  const file = path.join(dir, "events", "outbox.json");
  const adapter = lib.fileOutbox(file);
  adapter.init();
  const emitter = lib.createEventEmitter({ app: "share", adapter, log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Netz"); } });
  shareEvents.useForTests({ emitter, base: "https://share.example.test" });
  return { dir, read: () => JSON.parse(fs.readFileSync(file, "utf8")).map((r) => JSON.parse(r.payload_json)) };
}

const entry = {
  id: "0b6f3c1e-1111-4222-8333-444455556666",
  kind: "send",
  token: "GEHEIMES-LINK-TOKEN",
  title: "Angebot.pdf",
  message: "Hallo, hier das Angebot",
  // Kein Hex-Fragment wie „abc": das käme in der zufälligen Ereignis-UUID vor und ließe die
  // Geheimnis-Prüfung unten zufällig rot werden (CI-Flake 2026-10-02).
  passwordHash: "GEHEIMER-PASSWORT-HASH",
  createdByUsername: "a.schmidt",
  customerCentralId: "c-9",
  ticketNumber: "T-2026-0001",
  downloadCount: 2,
};

test("share.created: Akteur, Kunde, ref und Verweis aufs Ticket — kein Token, kein Passwort", () => {
  const { dir, read } = setup();
  assert.ok(shareEvents.created(entry));
  const [e] = read();
  assert.equal(e.type, "share.created");
  assert.equal(e.customer_id, "c-9");
  assert.equal(e.subject.ref, `emha:share:share:${entry.id}`);
  assert.equal(e.subject.url, "https://share.example.test/?customer=c-9");
  assert.deepEqual(e.actor, { kind: "user", name: "a.schmidt" });
  assert.deepEqual(e.data, { kind: "send", ticket: "T-2026-0001" });
  const raw = JSON.stringify(e);
  for (const bad of ["GEHEIMES-LINK-TOKEN", "GEHEIMER-PASSWORT-HASH", "Hallo"]) assert.ok(!raw.includes(bad), bad);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("share.downloaded: anonymer Empfänger, Dateizahl und Download-Zähler", () => {
  const { dir, read } = setup();
  shareEvents.downloaded(entry, 3);
  const [e] = read();
  assert.equal(e.type, "share.downloaded");
  assert.deepEqual(e.actor, { kind: "system", name: "Empfänger" });
  assert.deepEqual(e.data, { kind: "send", files: 3, downloads: 2 });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Ohne Emitter (kein Dienst-Schlüssel): No-op, kein Wurf; start ohne Schlüssel liefert null", async () => {
  shareEvents.useForTests({ emitter: null });
  assert.equal(shareEvents.created(entry), null);
  assert.equal(await require("@emha/stack-core/service-auth-testkit").without("share", async () => shareEvents.start({ dataDir: os.tmpdir(), log: quiet })), null);
  assert.equal(typeof shareEvents.outboxHandlers().retry, "function");
});
