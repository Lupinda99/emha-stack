// Garantie als Fristart (Paket P17 fristen): Vorgabestufen 90/30, Fristart-Schlüssel, Stufenlogik,
// Mailtext und die Abfrage der Geräte mit Garantieende. Reine Logik und ein Pool-Double — das
// echte SQL gegen Postgres prüft warranty-db.test.js (CI, TEST_DB=1).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const R = require("./deadline-reminder");
const W = require("./warranty");

test("Fristart-Schlüssel: warranty heißt 'warranty', ein Asset 'asset:<typ>'", () => {
  assert.equal(R.fristartKey("warranty"), "warranty");
  assert.equal(R.fristartKey("license"), "license");
  assert.equal(R.fristartKey("asset", 7), "asset:7");
});

test("Vorgabestufen je Fristart: Garantie 90/30, alles andere 60/30/7", () => {
  assert.deepEqual(R.defaultStagesFor("warranty"), [90, 30]);
  assert.deepEqual(R.defaultStagesFor("license"), [60, 30, 7]);
  assert.deepEqual(R.defaultStagesFor("asset:3"), [60, 30, 7]);
  assert.deepEqual(R.DEFAULT_STAGES, [60, 30, 7], "die bestehende Konstante bleibt unverändert");
});

test("effectiveStages: ohne Zeile gelten die Vorgaben der Fristart, mit Zeile die gespeicherten, abgeschaltet nichts", () => {
  const none = new Map();
  assert.deepEqual(R.effectiveStages({ fristart: "warranty", override: null, settingsByFristart: none }), [90, 30]);
  assert.deepEqual(R.effectiveStages({ fristart: "license", override: null, settingsByFristart: none }), [60, 30, 7]);
  const row = new Map([["warranty", { fristart: "warranty", stages_json: [120, 14], enabled: true }]]);
  assert.deepEqual(R.effectiveStages({ fristart: "warranty", override: null, settingsByFristart: row }), [120, 14]);
  const off = new Map([["warranty", { fristart: "warranty", stages_json: [90, 30], enabled: false }]]);
  assert.deepEqual(R.effectiveStages({ fristart: "warranty", override: null, settingsByFristart: off }), []);
  const ov = { stages_json: [45] };
  assert.deepEqual(R.effectiveStages({ fristart: "warranty", override: ov, settingsByFristart: row }), [45]);
});

test("Stufen der Garantie: bei 85 Tagen Rest ist 90 erreicht, bei 25 auch 30; Protokoll hält fest", () => {
  const stages = R.defaultStagesFor("warranty");
  assert.deepEqual(R.dueStages(stages, 95, new Set()), []);
  assert.deepEqual(R.dueStages(stages, 85, new Set()), [90]);
  assert.deepEqual(R.dueStages(stages, 25, new Set()), [90, 30]);
  assert.deepEqual(R.dueStages(stages, 25, new Set([90])), [30]);
  assert.deepEqual(R.dueStages(stages, 25, new Set([90, 30])), []);
  assert.equal(R.nextStageInfo(stages, 120).next, 90);
  assert.equal(R.nextStageInfo(stages, 40).next, 30);
  assert.equal(R.nextStageInfo(stages, 10).next, null);
});

test("reminderInfoFor: Garantie läuft unter ihrer eigenen Fristart und zeigt 90 als nächste Stufe", () => {
  const info = R.reminderInfoFor(
    { kind: "warranty", id: 5, fieldKey: "warranty_until", typeId: null, daysLeft: 120 },
    { settingsByFristart: new Map(), overrideByKey: new Map() }
  );
  assert.equal(info.fristart, "warranty");
  assert.deepEqual(info.stages, [90, 30]);
  assert.equal(info.next, 90);
  assert.equal(info.enabled, true);
});

test("Mailtext: Garantie heißt „Garantie“, nicht Asset, mit Stufe und Datum", () => {
  const mail = R.buildReminderMail([
    { kind: "warranty", id: 5, fieldKey: "warranty_until", stage: 30,
      item: { customerId: 1, customer: "Musterbau GmbH", title: "Notebook Vertrieb 3", field: "Garantie bis", date: "2026-10-16", daysLeft: 15, typeName: "Garantie" } },
  ], { baseUrl: "https://doku.example.test" });
  assert.match(mail.text, /Garantie „Notebook Vertrieb 3“: Garantie bis/);
  assert.match(mail.text, /Vorlauf 30 Tage/);
  assert.match(mail.text, /16\.10\.2026/);
  assert.match(mail.text, /in 15 Tagen/);
});

// --- Abfrage ------------------------------------------------------------------------------------

function poolDouble(rows = []) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); return { rows }; } };
}

test("expiringWarranties: Fenster nach vorn und 30 Tage zurück, nur gültige Datumswerte, Papierkorb ausgeschlossen", async () => {
  const pool = poolDouble([]);
  await W.expiringWarranties(pool, { days: 90 });
  const { sql, params } = pool.calls[0];
  assert.deepEqual(params, [90, W.BACK_DAYS]);
  assert.equal(W.BACK_DAYS, 30);
  assert.match(sql, /general_devices/);
  assert.match(sql, /pg_input_is_valid\(gd\.warranty_until, 'date'\)/, "Freitext-Altwerte werden nicht gecastet");
  assert.match(sql, /c\.deleted_at IS NULL/);
  assert.doesNotMatch(sql, /c\.active/);
});

test("expiringWarranties: Kundenfilter und activeOnly werden als Bedingung angehängt", async () => {
  const pool = poolDouble([]);
  await W.expiringWarranties(pool, { days: 30, customerId: 42, activeOnly: true });
  const { sql, params } = pool.calls[0];
  assert.deepEqual(params, [30, 30, 42]);
  assert.match(sql, /gd\.customer_id = \$3/);
  assert.match(sql, /c\.active/);
});

test("expiringWarranties liefert die Zeilen unverändert zurück", async () => {
  const rows = [{ id: 1, name: "NB 1", customer_id: 3, customer_name: "K", warranty_until: "2026-10-16" }];
  assert.deepEqual(await W.expiringWarranties(poolDouble(rows), { days: 90 }), rows);
});

test("Fristen-Zeile eines Geräts: Art 'warranty', Feld 'warranty_until', Link auf die Geräteseite, Wort statt nur Zahl", () => {
  const item = W.toAblaufItem({ id: 9, name: "Notebook Vertrieb 3", customer_id: 4, customer_name: "Musterbau GmbH", warranty_until: "2026-10-16" }, "2026-10-01");
  assert.equal(item.kind, "warranty");
  assert.equal(item.id, 9);
  assert.equal(item.fieldKey, "warranty_until");
  assert.equal(item.typeId, null);
  assert.equal(item.typeName, "Garantie");
  assert.equal(item.field, "Garantie bis");
  assert.equal(item.title, "Notebook Vertrieb 3");
  assert.equal(item.date, "2026-10-16");
  assert.equal(item.daysLeft, 15);
  assert.equal(item.url, "/kunden/4/geraete/9");
  assert.equal(typeof item.word, "string");
  assert.ok(item.word.length > 0);
  const unnamed = W.toAblaufItem({ id: 10, name: "", customer_id: 4, customer_name: "K", warranty_until: "2026-10-02" }, "2026-10-01");
  assert.equal(unnamed.title, "(ohne Name)");
});
