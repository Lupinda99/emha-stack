// Alarmregeln wählen Kanäle aus Einstellungen › Kanäle (Welle 3b der Vereinfachung): Regelprüfung,
// Zustellung über settings, einmalige Übernahme alter Regel-Ziele (idempotent, Token bleibt stehen).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const central = require("./lib/central-channels");
const notifier = require("./lib/alert-notifier");
const routes = require("./rmm/notification-routes");

const base = { name: "x", minSeverity: "error" };
const okResponse = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test("Regel mit settings-Kanal: gespeichert als webhook + settings_channel_id, ohne Adresse", () => {
  const c = routes.cleanRule({ ...base, channel: "settings", settingsChannelId: "ch-1" });
  assert.equal(c.value.channel, "webhook");
  assert.equal(c.value.settingsChannelId, "ch-1");
  assert.equal(c.value.recipients, "");
  assert.equal(c.secret, null);
  assert.match(routes.cleanRule({ ...base, channel: "settings" }).error, /Kanal/);
  assert.match(routes.cleanRule({ ...base, channel: "settings", settingsChannelId: "a b/c" }).error, /Kanal/);
});

test("Teams/ntfy/Webhook mit eigener Adresse: neu nur noch über settings", () => {
  for (const channel of ["teams", "ntfy", "webhook"]) {
    assert.match(routes.cleanRule({ ...base, channel, url: "https://x.example.test/h" }).error, /Einstellungen/);
  }
  const mail = routes.cleanRule({ ...base, channel: "email", recipients: "a@b.de" }).value;
  assert.equal(mail.settingsChannelId, null, "E-Mail-Regel ohne settings-Kanal");
});

test("settingsChannelOf: nur aus der Spalte settings_channel_id, nie E-Mail/SMS, kein Präfix mehr", () => {
  assert.equal(central.settingsChannelOf({ channel: "webhook", recipients: "", settings_channel_id: "ch-1" }), "ch-1");
  assert.equal(central.settingsChannelOf({ channel: "teams", recipients: "", settings_channel_id: "ch-1" }), "ch-1", "übernommene Regel");
  assert.equal(central.settingsChannelOf({ channel: "email", recipients: "a@b.de", settings_channel_id: "ch-1" }), null);
  assert.equal(central.settingsChannelOf({ channel: "sms", recipients: "+49170", settings_channel_id: "ch-1" }), null);
  assert.equal(central.settingsChannelOf({ channel: "webhook", settings_channel_id: "a/b" }), null);
  assert.equal(central.settingsChannelOf({ channel: "webhook", recipients: "", settings_channel_id: null }), null);
  assert.equal(central.settingsChannelOf({ channel: "webhook", recipients: "settings:ch-1", settings_channel_id: null }), null, "altes Präfix zählt nicht mehr");
});

test("publicRule: Kanalname aus settings, keine Adresse", () => {
  const r = { id: 1, name: "n", enabled: true, channel: "webhook", recipients: "", settings_channel_id: "ch-1", target_secret: "", min_severity: "error" };
  const pub = routes.publicRule(r, [{ id: "ch-1", name: "Teams IT" }]);
  assert.equal(pub.channel, "settings");
  assert.equal(pub.settings_channel_name, "Teams IT");
  assert.equal(pub.recipients, "");
  assert.equal(routes.publicRule(r, []).settings_channel_name, "Kanal nicht mehr vorhanden");
});

test("sendTo über settings: Titel, Schwere, Ereignis, Kunde; Fehler werden zu Fehlern", async () => {
  const calls = [];
  const centralFetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return okResponse({ ok: true }); };
  const rule = { channel: "webhook", recipients: "", settings_channel_id: "ch-1" };
  const msg = { title: "T", text: "Z", url: "https://doku.example.test/#/rmm", severity: "error", kind: "opened", alert: { customer: "Kunde A" } };
  const detail = await notifier.sendTo(rule, {}, msg, { centralFetch });
  assert.match(detail, /Kanäle/);
  assert.match(calls[0].url, /\/api\/internal\/channels\/ch-1\/send$/);
  assert.deepEqual(calls[0].body, { title: "T", text: "Z", severity: "critical", event: "doku.rmm_alert_opened", url: msg.url, customerName: "Kunde A" });
  await notifier.sendTo(rule, {}, { ...msg, kind: "resolved" }, { centralFetch });
  assert.equal(calls[1].body.severity, "info");
  await assert.rejects(notifier.sendTo(rule, {}, msg, { centralFetch: async () => okResponse({ error: "Kanal ist abgeschaltet" }, 409) }), /abgeschaltet/);
  await assert.rejects(notifier.sendTo(rule, {}, msg, { centralFetch: async () => { throw new Error("down"); } }), /nicht erreichbar/);
  const r = await notifier.attempt(null, rule, () => ({}), msg, { centralFetch: async () => okResponse({}, 502) });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, false);
});

// Minimaler pool: nur die zwei Abfragen von importLegacy.
function fakePool(rules) {
  return {
    async query(sql, params) {
      if (/^\s*SELECT/i.test(sql)) {
        assert.match(sql, /settings_channel_id IS NULL/);
        return { rows: rules.filter((r) => ["teams", "ntfy", "webhook"].includes(r.channel) && !r.settings_channel_id) };
      }
      assert.match(sql, /SET settings_channel_id = \$2/);
      const rule = rules.find((r) => r.id === params[0]);
      if (rule && !rule.settings_channel_id) rule.settings_channel_id = params[1];
      return { rows: [] };
    },
  };
}

test("importLegacy: idempotent, Token-Regeln bleiben, Adresse bleibt in der Zeile", async () => {
  central._resetCache();
  const rules = [
    { id: 1, name: "Teams IT", channel: "teams", recipients: "", url: "https://t.example.test/h" },
    { id: 2, name: "Push", channel: "ntfy", recipients: "", url: "https://ntfy.sh/geheim", token: "tok" },
    { id: 3, name: "Hook", channel: "webhook", recipients: "", url: "https://h.example.test/x" },
    { id: 4, name: "Leer", channel: "webhook", recipients: "", url: "" },
  ];
  const imports = new Map();
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    if (!imports.has(body.key)) imports.set(body.key, `imp-${imports.size + 1}`);
    return okResponse({ id: imports.get(body.key), created: true }, 201);
  };
  const openSecret = (r) => ({ url: r.url, ...(r.token ? { token: r.token } : {}) });
  const pool = fakePool(rules);
  assert.deepEqual(await central.importLegacy(pool, openSecret, { fetchImpl }), { imported: 2, failed: 1, blocked: 1 });
  assert.deepEqual([...imports.keys()], ["doku:rule1", "doku:rule3"]);
  assert.equal(rules[0].settings_channel_id, "imp-1");
  assert.equal(rules[2].settings_channel_id, "imp-2");
  assert.equal(rules[0].url, "https://t.example.test/h", "Adresse nicht verworfen");
  assert.equal(rules[1].settings_channel_id, undefined, "Token-Regel unverändert");
  // zweiter Lauf: nichts mehr zu übernehmen außer den beiden offenen
  assert.deepEqual(await central.importLegacy(pool, openSecret, { fetchImpl }), { imported: 0, failed: 1, blocked: 1 });
  assert.equal(imports.size, 2);
});

test("importLegacy: settings nicht erreichbar → Regel unverändert, zählt als offen", async () => {
  const rules = [{ id: 1, name: "Teams IT", channel: "teams", recipients: "", url: "https://t.example.test/h" }];
  const out = await central.importLegacy(fakePool(rules), (r) => ({ url: r.url }), { fetchImpl: async () => { throw new Error("down"); } });
  assert.deepEqual(out, { imported: 0, failed: 1, blocked: 0 });
  assert.equal(rules[0].settings_channel_id, undefined);
});
