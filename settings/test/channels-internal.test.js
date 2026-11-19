// Kanäle zentral (Welle 2 der Vereinfachung 2026-11-18): status und doku wählen nur Kanäle aus
// Einstellungen › Kanäle. Interne Pfade: Liste ohne Adressen, Übernahme alter Kanäle (idempotent je
// Herkunft), Zustellung an einen Kanal — Webhook, ntfy (Thema aus der Adresse) und E-Mail.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-channels-internal-");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");

const SECRET = "GEHEIMERWEBHOOKTEIL";
const nm = H.fakeNodemailer();
const sent = [];
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const v = V.validateMailConfig({ kind: "smtp", smtp: { host: "smtp.firma.de", security: "tls", from: "it@firma.de" } });
  connector.saveConfig(getDb(), v.value, "test");
  const app = createApp({
    directory: H.fakeDirectory({ users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } }, groups: { admins: ["a.schmidt"] } }),
    deps: { lookup: H.fakeLookup, nodemailer: nm },
    chatSender: async (url, body) => {
      sent.push({ url, body: JSON.parse(body) });
      return { ok: true, status: 200, host: new URL(url).host };
    },
    chatSchedule: () => {},
  });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

// Absender passend zur Herkunft des Kanals (status:… bzw. doku:…), sonst der zugelassene Standard.
const internal = (method, url, body) => call(method, url, { headers: body && /^doku:/.test(String(body.key || "")) ? require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") : H.INTERNAL, body });

test("Migration 4: chat_channels.source_key mit eindeutigem Index, schema_version vermerkt", () => {
  const cols = getDb().prepare("PRAGMA table_info(chat_channels)").all().map((c) => c.name);
  assert.ok(cols.includes("source_key"));
  assert.ok(getDb().prepare("SELECT 1 FROM schema_version WHERE version = 4").get());
});

test("Übernahme aus status: idempotent je Herkunft, Adresse nie in der Liste, Herkunft sichtbar", async () => {
  const body = { key: "status:7", name: "Teams Bereitschaft", kind: "teams", url: `https://flow.beispiel.test/hook/${SECRET}` };
  const first = await internal("POST", "/api/internal/channels/import", body);
  assert.equal(first.status, 201, JSON.stringify(first.data));
  const again = await internal("POST", "/api/internal/channels/import", { ...body, name: "anders" });
  assert.equal(again.status, 200);
  assert.equal(again.data.id, first.data.id);
  assert.equal(again.data.created, false);
  const bad = await internal("POST", "/api/internal/channels/import", { ...body, key: "fremd:1" });
  assert.equal(bad.status, 400);
  const list = await internal("GET", "/api/internal/channels");
  assert.equal(list.status, 200);
  assert.equal(list.data.channels.length, 1);
  assert.doesNotMatch(JSON.stringify(list.data), new RegExp(SECRET));
  const ui = await call("GET", "/api/chat");
  assert.equal(ui.data.channels[0].source, "status");
  assert.deepEqual(ui.data.channels[0].events, [], "übernommene Kanäle abonnieren keine Ereignisse");
});

test("Zustellung an einen Kanal: Webhook, ntfy mit Thema, E-Mail über den Konnektor; Fehler sauber", async () => {
  const teams = (await internal("GET", "/api/internal/channels")).data.channels[0];
  sent.length = 0;
  const r = await internal("POST", `/api/internal/channels/${teams.id}/send`, { title: "GESTÖRT: Musterbau — Website", text: "HTTP 503", severity: "critical", event: "status.alarm", url: "https://status.example.test/#/monitor/1" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].body), /GESTÖRT: Musterbau/);

  const ntfy = await internal("POST", "/api/internal/channels/import", { key: "status:8", name: "Handy", kind: "ntfy", url: "https://ntfy.beispiel.test/bereitschaft-xyz" });
  sent.length = 0;
  assert.equal((await internal("POST", `/api/internal/channels/${ntfy.data.id}/send`, { title: "Test", severity: "warning" })).status, 200);
  assert.equal(sent[0].url, "https://ntfy.beispiel.test/");
  assert.equal(sent[0].body.topic, "bereitschaft-xyz");
  assert.equal(sent[0].body.priority, 4);

  const mail = await internal("POST", "/api/internal/channels/import", { key: "doku:3", name: "Verteiler", kind: "email", url: "a@firma.test, b@firma.test" });
  assert.equal(mail.status, 201, JSON.stringify(mail.data));
  const before = nm.sent.length;
  assert.equal((await internal("POST", `/api/internal/channels/${mail.data.id}/send`, { title: "RMM: Festplatte voll", text: "C: 98 %" })).status, 200);
  assert.equal(nm.sent.length, before + 1);
  const msg = nm.sent[nm.sent.length - 1];
  assert.deepEqual(msg.to, ["a@firma.test", "b@firma.test"]);
  assert.equal(msg.subject, "RMM: Festplatte voll");

  assert.equal((await internal("POST", `/api/internal/channels/${teams.id}/send`, { text: "ohne Titel" })).status, 400);
  assert.equal((await internal("POST", "/api/internal/channels/gibt-es-nicht/send", { title: "x" })).status, 404);
  // Ohne internes Geheimnis kein Zugang
  assert.equal((await call("POST", `/api/internal/channels/${teams.id}/send`, { body: { title: "x" } })).status, 403);
});
