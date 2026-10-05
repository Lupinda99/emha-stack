// Automatik „Ereignis → Bedingung → Aktionen“ (Paket P5, Migration 075): der reine Teil aus
// lib/automation-rules.js — Auslöser-Katalog, Bedingungs-Auswertung, Prüfung aller Aktionsarten,
// Wörter und Vorlagen. Ohne Datenbank, ohne node_modules.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("./automation-rules");

const alarmCtx = (over = {}) => ({
  event: { type: "alarm.raised", data: { alarm: "Dienst Spooler läuft nicht", severity: "error", alarmId: 7 } },
  alert: { checkType: "service_running", severity: "error", title: "Dienst Spooler läuft nicht", kind: "", service: "Spooler" },
  device: { name: "PC-01", role: "windows-workstation", os: "Windows 11 Pro", tags: ["Kasse", "EG"], locationId: 4, locationName: "Zentrale" },
  customer: { id: 3, name: "Musterbau GmbH" },
  groupIds: new Set([11, 12]),
  ...over,
});
const rule = (conditions, event = "alarm.raised") => ({ trigger: { event }, conditions });

test("Auslöser-Katalog: feste Liste inkl. der P2-Namen, ohne help.requested", () => {
  assert.deepEqual(R.EVENT_TYPES, [
    "alarm.raised", "alarm.resolved", "device.offline", "device.online", "patch.failed", "av.threat", "backup.failed",
    "device.health_dropped", "software.installed", "software.removed", "device.rebooted", "hardware.changed",
  ]);
  assert.ok(!R.EVENT_TYPES.includes("help.requested"));
  for (const t of R.TRIGGERS) assert.ok(t.label && Array.isArray(t.fields), t.event);
});

test("Felder: Ereignisfelder je Auslöser plus immer die Gerätefelder", () => {
  const f = R.fieldsFor("alarm.raised");
  for (const k of ["alarm.check_type", "alarm.severity", "alarm.title", "device.role", "device.group", "device.tag", "device.location", "customer", "device.os"]) assert.ok(f.includes(k), k);
  assert.ok(!R.fieldsFor("device.offline").includes("alarm.title"));
  assert.deepEqual(R.fieldsFor("gibt.es.nicht"), []);
});

test("Operatoren: equals ohne Groß/Klein, not_equals, contains, in", () => {
  const c = alarmCtx();
  assert.equal(R.matches(rule([{ field: "alarm.check_type", op: "equals", value: "SERVICE_RUNNING" }]), c), true);
  assert.equal(R.matches(rule([{ field: "alarm.check_type", op: "not_equals", value: "disk_free_percent" }]), c), true);
  assert.equal(R.matches(rule([{ field: "alarm.title", op: "contains", value: "spooler" }]), c), true);
  assert.equal(R.matches(rule([{ field: "alarm.severity", op: "in", value: "critical, error" }]), c), true);
  assert.equal(R.matches(rule([{ field: "alarm.severity", op: "in", value: ["critical", "warning"] }]), c), false);
  assert.equal(R.matches(rule([{ field: "device.os", op: "contains", value: "windows 11" }]), c), true);
});

test("Zahlen: greater_than/less_than nur mit echten Zahlen", () => {
  const c = { event: { type: "device.health_dropped", data: { score: 42, previous: 71 } }, device: {}, customer: { id: 1, name: "x" } };
  const r = (cond) => R.matches(rule([cond], "device.health_dropped"), c);
  assert.equal(r({ field: "health.score", op: "less_than", value: "50" }), true);
  assert.equal(r({ field: "health.score", op: "greater_than", value: "50" }), false);
  assert.equal(r({ field: "health.previous", op: "greater_than", value: "70" }), true);
  assert.equal(r({ field: "health.score", op: "less_than", value: "abc" }), false);
  assert.equal(r({ field: "health.score", op: "equals", value: "42" }), true);
});

test("Listen (Tags, KBs) passen, wenn ein Eintrag passt; Gruppe über IDs; Standort/Kunde über ID oder Name", () => {
  const c = alarmCtx();
  assert.equal(R.matches(rule([{ field: "device.tag", op: "equals", value: "kasse" }]), c), true);
  assert.equal(R.matches(rule([{ field: "device.tag", op: "not_equals", value: "kasse" }]), c), false);
  assert.equal(R.matches(rule([{ field: "device.group", op: "equals", value: "12" }]), c), true);
  assert.equal(R.matches(rule([{ field: "device.group", op: "in", value: "99, 11" }]), c), true);
  assert.equal(R.matches(rule([{ field: "device.group", op: "equals", value: "13" }]), c), false);
  assert.equal(R.matches(rule([{ field: "device.location", op: "equals", value: "4" }]), c), true);
  assert.equal(R.matches(rule([{ field: "device.location", op: "equals", value: "zentrale" }]), c), true);
  assert.equal(R.matches(rule([{ field: "customer", op: "contains", value: "musterbau" }]), c), true);
  const p = { event: { type: "patch.failed", data: { count: 2, kbs: ["KB5031356", "KB5030219"] } } };
  assert.equal(R.matches(rule([{ field: "patch.kbs", op: "equals", value: "kb5030219" }], "patch.failed"), p), true);
  assert.equal(R.matches(rule([{ field: "patch.count", op: "greater_than", value: "1" }], "patch.failed"), p), true);
});

test("UND: alle Bedingungen müssen passen; keine Bedingung = passt immer (für diesen Auslöser)", () => {
  const c = alarmCtx();
  assert.equal(R.matches(rule([]), c), true);
  assert.equal(R.matches(rule([{ field: "alarm.check_type", op: "equals", value: "service_running" }, { field: "device.role", op: "equals", value: "windows-server" }]), c), false);
  // Anderer Auslöser als das Ereignis → nie.
  assert.equal(R.matches(rule([], "alarm.resolved"), c), false);
});

test("unbekanntes Feld, fremdes Feld oder unbekannter Operator → Regel passt nie", () => {
  const c = alarmCtx();
  assert.equal(R.matches(rule([{ field: "gibt.es.nicht", op: "equals", value: "x" }]), c), false);
  assert.equal(R.matches(rule([{ field: "patch.kbs", op: "contains", value: "KB" }]), c), false);
  assert.equal(R.matches(rule([{ field: "alarm.title", op: "regex", value: ".*" }]), c), false);
  assert.equal(R.matches(rule([{ field: "health.score", op: "contains", value: "1" }], "device.health_dropped"), { event: { type: "device.health_dropped", data: { score: 11 } } }), false);
  assert.equal(R.matches({ trigger: { event: "help.requested" }, conditions: [] }, { event: { type: "help.requested", data: {} } }), false);
});

test("fehlender Ist-Wert passt weder bei equals noch bei not_equals", () => {
  const c = alarmCtx({ device: null, groupIds: null });
  assert.equal(R.matches(rule([{ field: "device.role", op: "equals", value: "x" }]), c), false);
  assert.equal(R.matches(rule([{ field: "device.role", op: "not_equals", value: "x" }]), c), false);
  assert.equal(R.matches(rule([{ field: "device.group", op: "equals", value: "11" }]), c), false);
});

test("needsGroups und firstMiss", () => {
  assert.equal(R.needsGroups([{ field: "device.group", op: "equals", value: "1" }]), true);
  assert.equal(R.needsGroups([{ field: "device.role", op: "equals", value: "1" }]), false);
  const miss = R.firstMiss(rule([{ field: "alarm.check_type", op: "equals", value: "service_running" }, { field: "device.role", op: "equals", value: "domain-controller" }]), alarmCtx());
  assert.equal(miss.field, "device.role");
  assert.equal(R.firstMiss(rule([]), alarmCtx()), null);
});

// --- Prüfung -----------------------------------------------------------------------------------
let seq = 0;
const newKey = () => `key${String(++seq).padStart(6, "0")}`;
const base = (over = {}) => ({ name: "Regel", trigger: { event: "alarm.raised" }, conditions: [], actions: [{ kind: "create_ticket", params: {} }], ...over });
const v = (body, opts = {}) => R.validateRule(body, { newKey, ...opts });

test("validateRule: Pflichtfelder, Auslöser, Vorgaben für Deckel", () => {
  assert.match(v(base({ name: "" })).error, /Name/);
  assert.match(v(base({ trigger: { event: "help.requested" } })).error, /Auslöser/);
  assert.match(v(base({ actions: [] })).error, /Mindestens eine Aktion/);
  const ok = v(base()).value;
  assert.equal(ok.cooldownMinutes, 60);
  assert.equal(ok.maxPerHour, 20);
  assert.equal(ok.stopOnError, false);
  assert.equal(ok.runInMaintenance, false);
  assert.equal(ok.customerId, null);
  assert.equal(ok.enabled, true);
  assert.match(ok.actions[0].key, R.STEP_KEY);
});

test("validateRule: Deckel hart — Cooldown ≥ 5 min, höchstens 100 je Stunde", () => {
  assert.match(v(base({ cooldownMinutes: 4 })).error, /5 Minuten/);
  assert.match(v(base({ cooldownMinutes: 10081 })).error, /5 Minuten/);
  assert.match(v(base({ maxPerHour: 101 })).error, /1 bis 100/);
  assert.match(v(base({ maxPerHour: 0 })).error, /1 bis 100/);
  assert.equal(v(base({ cooldownMinutes: 5, maxPerHour: 100 })).value.maxPerHour, 100);
});

test("validateRule: Bedingungen ablehnend geprüft", () => {
  assert.match(v(base({ conditions: [{ field: "patch.kbs", op: "equals", value: "x" }] })).error, /Feld passt nicht/);
  assert.match(v(base({ conditions: [{ field: "alarm.title", op: "greater_than", value: "3" }] })).error, /Operator/);
  assert.match(v(base({ conditions: [{ field: "alarm.title", op: "equals", value: "  " }] })).error, /Wert fehlt/);
  assert.match(v(base({ trigger: { event: "device.health_dropped" }, conditions: [{ field: "health.score", op: "less_than", value: "viel" }] })).error, /Zahl/);
  assert.match(v(base({ conditions: [{ field: "device.group", op: "equals", value: "abc" }] })).error, /Gerätegruppe/);
  assert.match(v(base({ conditions: Array.from({ length: 13 }, () => ({ field: "alarm.title", op: "contains", value: "x" })) })).error, /Höchstens 12/);
  const ok = v(base({ conditions: [{ field: "alarm.severity", op: "in", value: ["error", "critical"] }] })).value;
  assert.deepEqual(ok.conditions, [{ field: "alarm.severity", op: "in", value: "error, critical" }]);
});

test("Aktionen: jede Art einzeln geprüft (ablehnend)", () => {
  const a = (action, event = "alarm.raised") => v(base({ trigger: { event }, actions: [action] }));
  assert.match(a({ kind: "gibt_es_nicht" }).error, /unbekannte Art/);
  // run_script: nur Bibliotheksversion
  assert.match(a({ kind: "run_script", params: { command: "Remove-Item C:\\" } }).error, /Skript aus der Bibliothek/);
  assert.equal(a({ kind: "run_script", params: { scriptVersionId: 9, args: { Apply: true } } }).value.actions[0].params.scriptVersionId, 9);
  // restart_service: leerer Dienst nur bei Alarm-Auslöser
  assert.equal(a({ kind: "restart_service", params: { service: "" } }).value.actions[0].params.mode, "start");
  assert.match(a({ kind: "restart_service", params: { service: "" } }, "device.offline").error, /Dienstname fehlt/);
  assert.match(a({ kind: "restart_service", params: { service: "x;rm -rf" } }).error, /ungültiger Dienstname/);
  // run_job
  assert.match(a({ kind: "run_job", params: {} }).error, /Job wählen/);
  // create_ticket
  assert.match(a({ kind: "create_ticket", params: { severity: "panik" } }).error, /Schwere/);
  // notify: Regel-ID oder Kanal
  assert.equal(a({ kind: "notify", params: { ruleId: 4 } }).value.actions[0].params.ruleId, 4);
  assert.match(a({ kind: "notify", params: {} }).error, /Benachrichtigungsregel oder Kanal/);
  assert.match(a({ kind: "notify", params: { channel: "email", recipients: "" } }).error, /Empfänger/);
  assert.equal(a({ kind: "notify", params: { channel: "email", recipients: "techniker; a@b.de" } }).value.actions[0].params.recipients, "techniker, a@b.de");
  assert.match(a({ kind: "notify", params: { channel: "teams" }, secrets: { url: "http://x.example/hook" } }).error, /https/);
  // webhook: https, keine Zugangsdaten
  assert.match(a({ kind: "webhook", secrets: { url: "https://u:p@x.example/hook" } }).error, /Zugangsdaten/);
  assert.match(a({ kind: "webhook", secrets: { url: "kaputt" } }).error, /ungültig/);
  // Tags, Wartung
  assert.match(a({ kind: "add_tag", params: { tag: "" } }).error, /Tag fehlt/);
  assert.match(a({ kind: "remove_tag", params: { tag: "a,b" } }).error, /Tag fehlt/);
  assert.match(a({ kind: "set_maintenance", params: { minutes: 2 } }).error, /5 Minuten/);
  assert.equal(a({ kind: "set_maintenance", params: { minutes: 60, reason: "Neustart" } }).value.actions[0].params.minutes, 60);
  assert.equal(a({ kind: "wake" }).value.actions[0].kind, "wake");
  // erste Aktion ohne Vorgänger-Bedingung
  assert.match(a({ kind: "create_ticket", onlyIf: "previous_failed" }).error, /keine vorige/);
});

test("Webhook-Adresse ist ein Geheimnis: nicht in params, nur der Host; SSRF-Vorprüfung für IP-Literale", () => {
  const out = v(base({ actions: [{ kind: "webhook", secrets: { url: "https://hooks.example.org/abc?token=geheim", token: "t0k" } }] })).value;
  assert.deepEqual(out.actions[0].params, { host: "hooks.example.org" });
  assert.deepEqual(out.secrets[out.actions[0].key], { url: "https://hooks.example.org/abc?token=geheim", token: "t0k" });
  assert.ok(!JSON.stringify(out.actions).includes("geheim"));
  const ssrf = { isBlockedHostname: (h) => h === "doku" || h.endsWith(".internal"), isBlockedIp: (ip) => ip.startsWith("10.") || ip === "127.0.0.1" };
  assert.match(v(base({ actions: [{ kind: "webhook", secrets: { url: "https://10.0.0.5/x" } }] }), { ssrf }).error, /Private/);
  assert.match(v(base({ actions: [{ kind: "webhook", secrets: { url: "https://doku/x" } }] }), { ssrf }).error, /Interne/);
});

test("gespeicherte Geheimnisse: leer lassen behält sie, nur bei bekanntem Schlüssel", () => {
  const existingSecrets = { abcdef123456: { url: "https://hooks.example.org/alt", token: "alt" } };
  const keep = v(base({ actions: [{ key: "abcdef123456", kind: "webhook", secrets: {} }] }), { existingSecrets, knownKeys: new Set(["abcdef123456"]) }).value;
  assert.equal(keep.actions[0].key, "abcdef123456");
  assert.deepEqual(keep.secrets.abcdef123456, existingSecrets.abcdef123456);
  // Fremder Schlüssel (nicht in knownKeys) bekommt nichts Gespeichertes untergeschoben.
  const foreign = v(base({ actions: [{ key: "abcdef123456", kind: "webhook", secrets: {} }] }), { existingSecrets, knownKeys: new Set() });
  assert.match(foreign.error, /ungültig/);
});

test("doppelte Schlüssel werden neu vergeben", () => {
  const out = v(base({ actions: [{ key: "abcdef123456", kind: "create_ticket" }, { key: "abcdef123456", kind: "create_ticket" }] }), { knownKeys: new Set(["abcdef123456"]) }).value;
  assert.equal(out.actions[0].key, "abcdef123456");
  assert.notEqual(out.actions[1].key, "abcdef123456");
});

test("Befehlstyp je Aktion (Recht und Notaus)", () => {
  assert.equal(R.commandTypeOf({ kind: "run_script" }), "RUN_SCRIPT");
  assert.equal(R.commandTypeOf({ kind: "restart_service", params: { mode: "start" } }), "SERVICE_START");
  assert.equal(R.commandTypeOf({ kind: "restart_service", params: { mode: "restart" } }), "RESTART_SERVICE");
  assert.equal(R.commandTypeOf({ kind: "wake" }), "WAKE_ON_LAN");
  assert.equal(R.commandTypeOf({ kind: "create_ticket" }), null);
});

test("Wörter: Auslöser, Aktionen in Reihenfolge mit Bedingung, Bedingung", () => {
  assert.equal(R.triggerLabel("alarm.raised"), "Alarm ausgelöst");
  assert.equal(R.describeActions([
    { kind: "restart_service", params: { service: "Spooler", mode: "start" }, onlyIf: "always" },
    { kind: "create_ticket", params: {}, onlyIf: "previous_failed" },
  ]), "Dienst starten (Spooler) → Ticket anlegen (bei Fehler)");
  assert.equal(R.describeCondition({ field: "alarm.check_type", op: "equals", value: "service_running" }), "Check-Art ist service_running");
});

test("Vorlagen: drei Beispiele, jede ist eine gültige Regel (Skript-Version eingesetzt)", () => {
  assert.equal(R.TEMPLATES.length, 3);
  for (const t of R.TEMPLATES) {
    const body = JSON.parse(JSON.stringify(t.rule));
    for (const a of body.actions) {
      if (a.kind === "run_script") a.params.scriptVersionId = 5;
      if (a.kind === "notify" && a.params.channel !== "email") a.secrets = { url: "https://example.org/teams" };
    }
    const out = v(body);
    assert.ok(out.value, `${t.id}: ${out.error}`);
  }
  assert.equal(R.TEMPLATES.find((t) => t.id === "disk-cleanup").requires.library, "temp-cleanup");
  // „nach 2. Fehlschlag Ticket": zweiter Start und Ticket nur bei Fehler.
  assert.deepEqual(R.TEMPLATES[0].rule.actions.map((a) => a.onlyIf), ["always", "previous_failed", "previous_failed"]);
});

test("publicMeta ohne Funktionen, Operatoren je Feldart", () => {
  const m = R.publicMeta();
  assert.doesNotThrow(() => JSON.stringify(m));
  assert.deepEqual(m.fields["health.score"].ops, ["equals", "not_equals", "greater_than", "less_than", "in"]);
  assert.equal(m.triggers.length, 12);
  assert.equal(m.limits.maxPerHourMax, 100);
});

test("P2-Ereignisdaten (fromDeviceEvents): Programmfelder und Hardware-Text aus field/from/to", () => {
  const sw = alarmCtx({ event: { type: "software.installed", data: { device: "PC-01", name: "7-Zip", version: "24.08", publisher: "Igor Pavlov" } } });
  assert.equal(R.matches(rule([{ field: "software.name", op: "contains", value: "zip" }], "software.installed"), sw), true);
  assert.equal(R.matches(rule([{ field: "software.publisher", op: "equals", value: "igor pavlov" }], "software.installed"), sw), true);
  const hw = alarmCtx({ event: { type: "hardware.changed", data: { device: "PC-01", field: "memory", from: "8 GB", to: "16 GB" } } });
  assert.equal(R.matches(rule([{ field: "hardware.summary", op: "contains", value: "16 GB" }], "hardware.changed"), hw), true);
  assert.equal(R.matches(rule([{ field: "hardware.summary", op: "contains", value: "memory" }], "hardware.changed"), hw), true);
});

// --- Paket rp-automatik -------------------------------------------------------------------------
test("Geräte-Aktion: Skript, Dienst, Job, Wecken, Tag, Wartung ja — Ticket, Benachrichtigung, Webhook nein; Tag/Wartung brauchen das Doku-Gerät", () => {
  for (const k of ["run_script", "restart_service", "run_job", "wake", "add_tag", "remove_tag", "set_maintenance"]) assert.equal(R.hasDeviceAction([{ kind: k }]), true, k);
  assert.equal(R.hasDeviceAction([{ kind: "create_ticket" }, { kind: "notify" }, { kind: "webhook" }]), false);
  assert.equal(R.hasDeviceAction([{ kind: "create_ticket" }, { kind: "wake" }]), true);
  assert.equal(R.hasDeviceAction(null), false);
  assert.deepEqual(Object.keys(R.ACTION_KINDS).filter((k) => R.ACTION_KINDS[k].dokuDevice).sort(), ["add_tag", "remove_tag", "set_maintenance"]);
});

test("Schleifenschutz: Neustart/offline/online mit Skript oder Job braucht ≥ 24 h Abstand je Gerät (ablehnend)", () => {
  const body = (event, actions, cooldownMinutes) => ({ name: "Nach Neustart", trigger: { event }, actions, ...(cooldownMinutes !== undefined ? { cooldownMinutes } : {}) });
  const script = { kind: "run_script", params: { scriptVersionId: 3 } };
  for (const event of ["device.rebooted", "device.online", "device.offline"]) {
    assert.match(R.validateRule(body(event, [script])).error, /Schleifenschutz.*1440 Minuten/, event);
    assert.match(R.validateRule(body(event, [{ kind: "run_job", params: { jobId: 2 } }], 600)).error, /Schleifenschutz/, event);
    assert.equal(R.validateRule(body(event, [script], 1440)).value.cooldownMinutes, 1440, event);
  }
  assert.ok(R.validateRule(body("device.rebooted", [{ kind: "restart_service", params: { service: "Spooler" } }])).value, "Dienst neu starten startet das Gerät nicht neu");
  assert.ok(R.validateRule(body("device.rebooted", [{ kind: "create_ticket" }])).value);
  assert.ok(R.validateRule(body("alarm.raised", [script])).value, "andere Auslöser wie bisher");
  assert.equal(R.loopRisk({ trigger: { event: "device.rebooted" }, actions: [script] }), true);
  assert.equal(R.loopRisk({ trigger: { event: "device.rebooted" }, actions: [{ kind: "wake" }] }), false);
  assert.deepEqual(R.publicMeta().loop, { triggers: ["device.rebooted", "device.online", "device.offline"], actions: ["run_script", "run_job"], cooldownMin: 1440 });
});
