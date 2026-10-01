// P14 chat-kanaele: seed-demo legt einen abgeschalteten Demo-Chat-Kanal an (verschlüsselte Fantasie-Adresse),
// idempotent, mit --dry-run, und fasst vorhandene Kanäle nie an.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const path = require("path");
const H = require("./helper");

const dir = H.setup("settings-seed-chat-");
const run = (args = [], env = {}) =>
  execFileSync(process.execPath, [path.join(__dirname, "..", "seed-demo.js"), ...args], { env: { ...process.env, SETTINGS_DATA_DIR: dir, ...env }, encoding: "utf8" });
const { getDb } = require("../lib/db");
const secrets = require("../lib/secrets");
const C = require("../lib/chat");
const rows = () => getDb().prepare("SELECT * FROM chat_channels").all();

test("seed-demo: --help nennt den Chat-Kanal, --dry-run schreibt keinen Kanal", () => {
  assert.match(run(["--help"]), /Chat-Kanal/);
  assert.match(run(["--dry-run"]), /\[dry-run\] würde einen Demo-Chat-Kanal/);
  assert.equal(rows().length, 0);
});

test("seed-demo: legt genau einen abgeschalteten Demo-Kanal an, Adresse verschlüsselt und nur eine Fantasie-Adresse; zweiter Lauf tut nichts", () => {
  assert.match(run(), /Demo-Chat-Kanal angelegt/);
  const all = rows();
  assert.equal(all.length, 1);
  const r = all[0];
  assert.equal(r.active, 0, "Demo-Kanal ist abgeschaltet — es geht nie etwas hinaus");
  assert.match(r.name, /^Demo:/);
  assert.match(r.url_enc, /^v2:/);
  assert.equal(secrets.open(r.url_enc, C.aadOf(r.id)).startsWith("https://"), true);
  assert.doesNotMatch(JSON.stringify(all), /https:\/\//, "keine Klartext-Adresse in der Datenbank");
  assert.deepEqual(JSON.parse(r.events_json).sort(), ["doku.rmm_alert", "status.outage", "tickets.sla_breached"]);
  assert.match(run(), /Chat-Kanäle vorhanden — nichts zu tun/);
  assert.equal(rows().length, 1);
});

test("seed-demo: ist schon ein (echter) Kanal da, kommt kein Demo-Kanal dazu", () => {
  getDb().prepare("DELETE FROM chat_channels").run();
  const chat = C.createChat({ db: getDb() });
  chat.create(C.validateChannel({ name: "Echter Kanal", kind: "slack", url: "https://hooks.slack.test/services/X", events: ["status.outage"], customers: [] }).value, "a.schmidt");
  assert.match(run(), /Chat-Kanäle vorhanden — nichts zu tun/);
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].name, "Echter Kanal");
});

test("seed-demo: ohne SETTINGS_ENCRYPTION_KEY wird der Chat-Teil übersprungen (kein Absturz, nichts geschrieben)", () => {
  getDb().prepare("DELETE FROM chat_channels").run();
  const out = run([], { SETTINGS_ENCRYPTION_KEY: "" });
  assert.match(out, /SETTINGS_ENCRYPTION_KEY fehlt/);
  assert.equal(rows().length, 0);
});
