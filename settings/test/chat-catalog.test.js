// P14 chat-kanaele: Ereigniskatalog (zwei neue Einträge), Tabellen im Schema, Vorgaben je Ereignis.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-chat-catalog-");
const { EVENTS, APP_LABELS, getEvent } = require("../lib/events");
const notify = require("../lib/notify");
const { getDb } = require("../lib/db");

test("Katalog: settings.chat_channel_disabled — Administratoren, Mail und Glocke an", () => {
  const e = getEvent("settings.chat_channel_disabled");
  assert.ok(e, "Eintrag fehlt");
  assert.equal(e.app, "settings");
  assert.equal(e.mail, true);
  assert.equal(e.inapp, true);
  assert.match(e.audience, /Administrator/);
  assert.equal(APP_LABELS.settings, "Einstellungen");
});

test("Katalog: settings.chat_channel_test existiert, ist aber nur für Chat und nirgends als persönliche Wahl sichtbar", () => {
  const e = getEvent("settings.chat_channel_test");
  assert.ok(e, "Eintrag fehlt");
  assert.equal(e.chatOnly, true);
  assert.equal(e.mail, false);
  assert.equal(e.inapp, false);
  const mine = notify.listForUser(getDb(), "anna").map((x) => x.event);
  assert.ok(!mine.includes("settings.chat_channel_test"), "Mein Konto zeigt das Testereignis nicht");
  assert.ok(mine.includes("settings.chat_channel_disabled"), "Mein Konto zeigt die Abschalt-Meldung");
});

test("Katalog: jeder Eintrag hat die Pflichtfelder (Wächter-Form)", () => {
  for (const e of EVENTS) {
    assert.match(e.event, /^[a-z]+\.[a-z_.]+$/, e.event);
    assert.ok(APP_LABELS[e.app], `${e.event}: App ${e.app} ohne Anzeigenamen`);
    assert.ok(e.label && e.audience, `${e.event}: Beschriftung/Zielgruppe`);
    assert.equal(typeof e.mail, "boolean");
    assert.equal(typeof e.inapp, "boolean");
  }
  assert.equal(new Set(EVENTS.map((e) => e.event)).size, EVENTS.length, "doppelte Ereignisse");
});

test("Schema: chat_channels und notification_chat_defaults mit den Spalten der Spec", () => {
  const db = getDb();
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const c of ["id", "name", "kind", "url_enc", "url_hint", "events_json", "customer_filter_json", "active", "fail_count", "last_error", "last_ok_at", "created_by", "created_at"]) {
    assert.ok(cols("chat_channels").includes(c), `chat_channels.${c}`);
  }
  for (const c of ["event", "enabled"]) assert.ok(cols("notification_chat_defaults").includes(c), `notification_chat_defaults.${c}`);
});
