// Automatik-Engine (Paket P5, lib/automation-engine.js): die reinen Teile — Ereigniskennung
// (Idempotenz), Endstand eines Laufs, „nur wenn …", Schleifenschutz vor jeder Datenbankabfrage und
// die Geheimnis-Versiegelung. Ohne Datenbank, ohne node_modules. Der Rest gegen Postgres:
// automation-db.test.js.
"use strict";

const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const engine = require("./automation-engine");

afterEach(() => engine.reset());

test("eventRefOf: Alarme über ihre ID (doppelt gemeldet = ein Lauf), sonst die Ereignis-ID", () => {
  assert.equal(engine.eventRefOf({ type: "alarm.raised", eventId: "u1", data: { alarmId: 17 } }), "alarm.raised:alarm:17");
  assert.equal(engine.eventRefOf({ type: "alarm.raised", eventId: "u2", data: { alarmId: 17 } }), "alarm.raised:alarm:17");
  assert.equal(engine.eventRefOf({ type: "alarm.resolved", eventId: "u3", data: { alarmId: 17 } }), "alarm.resolved:alarm:17", "Auflösen ist ein eigenes Ereignis");
  assert.equal(engine.eventRefOf({ type: "backup.failed", eventId: "u4", data: { alarmId: 3 } }), "backup.failed:alarm:3");
  assert.equal(engine.eventRefOf({ type: "device.offline", eventId: "abc", data: {} }), "device.offline:abc");
  assert.equal(engine.eventRefOf({ type: "patch.failed", eventId: "x", data: { alarmId: 5 } }), "patch.failed:x");
});

test("runOutcome: Fehler macht den Lauf failed, außer ein gelungener zweiter Versuch derselben Art", () => {
  const s = (kind, status, onlyIf = "always") => ({ kind, status, onlyIf, label: kind });
  assert.equal(engine.runOutcome([s("create_ticket", "success")]).status, "success");
  assert.equal(engine.runOutcome([s("run_script", "failed"), s("create_ticket", "success")]).status, "failed");
  assert.equal(engine.runOutcome([s("restart_service", "failed"), s("restart_service", "success", "previous_failed"), s("create_ticket", "skipped", "previous_failed")]).status, "success");
  const both = engine.runOutcome([s("restart_service", "failed"), s("restart_service", "failed", "previous_failed"), s("create_ticket", "success", "previous_failed")]);
  assert.equal(both.status, "failed", "Ticket ist Eskalation, keine Behebung");
  assert.match(both.reason, /restart_service/);
  assert.equal(engine.runOutcome([s("webhook", "skipped")]).status, "success");
  assert.equal(engine.runOutcome([]).status, "success");
});

test("onlyIfRefusal: „nur wenn die vorige fehlschlug / gelang“", () => {
  const after = (prev, onlyIf) => engine.onlyIfRefusal([{ status: prev }, { onlyIf }], 1);
  assert.match(after("success", "previous_failed"), /nicht fehlgeschlagen/);
  assert.equal(after("failed", "previous_failed"), null);
  assert.equal(after("success", "previous_success"), null);
  assert.match(after("failed", "previous_success"), /nicht erfolgreich/);
  assert.equal(after("failed", "always"), null);
  assert.equal(after("failed", undefined), null);
  // Übersprungene Vorgängerin zählt weder als Fehler noch als Erfolg.
  assert.match(after("skipped", "previous_failed"), /nicht fehlgeschlagen/);
  assert.match(after("skipped", "previous_success"), /nicht erfolgreich/);
});

test("Schleifenschutz und fremde Arten: kein Zugriff auf die Datenbank", async () => {
  const pool = { query: async () => { throw new Error("darf nicht gefragt werden"); }, connect: async () => { throw new Error("nein"); } };
  engine.configure({ pool });
  assert.deepEqual(await engine.handleEvent({ type: "alarm.raised", source: "automation", data: {} }), { ignored: "automation" });
  assert.deepEqual(await engine.handleEvent({ type: "credential.viewed", source: "", data: {} }), { ignored: "type" });
  assert.deepEqual(await engine.handleEvent({ type: "customer.updated", source: "", data: {} }), { ignored: "type" });
  engine.reset();
  assert.deepEqual(await engine.handleEvent({ type: "alarm.raised", data: {} }), { ignored: "aus" }, "ohne Pool aus");
});

test("Geheimnisse: versiegelt mit AAD des Kunden, leere Einträge fallen weg, fremder Kunde liest nichts", () => {
  const store = new Map();
  const fake = {
    fieldAad: (t, f, c) => `${t}|${f}|${c}`,
    encryptField: (plain, aad) => { const id = `v1:${store.size}`; store.set(id, { plain, aad }); return id; },
    decryptField: (blob, aad) => { const e = store.get(blob); if (!e || e.aad !== aad) throw new Error("AAD"); return e.plain; },
  };
  engine.configure({ crypto: fake });
  assert.equal(engine.sealSecrets(3, {}), "");
  assert.equal(engine.sealSecrets(3, { abc: {} }), "");
  const blob = engine.sealSecrets(3, { k1: { url: "https://x.example/h" }, k2: {} });
  assert.equal(store.get(blob).aad, "rmm_automation_rules|secret_args|3");
  assert.deepEqual(engine.openSecrets({ customer_id: 3, secret_args: blob }), { k1: { url: "https://x.example/h" } });
  assert.deepEqual(engine.openSecrets({ customer_id: 4, secret_args: blob }), {}, "anderer Kunde → nichts");
  assert.deepEqual(engine.openSecrets({ customer_id: null, secret_args: "" }), {});
});
