// Ablauf-Erinnerungen je Frist mit Vorlauf (doku.deadline_reminder): Stufenberechnung,
// Protokoll/Idempotenz, Neubeginn bei geändertem Ablaufdatum, Fristart-Vorgabe vs. Überschreibung.
// Ohne echte Datenbank — pool.connect() liefert ein Attrappen-Client, der nur die vier Abfragen
// (Sperre, Einstellungen, Überschreibungen, Protokoll lesen/schreiben) versteht, die
// createReminderJob tatsächlich stellt; central-customers.test.js' fakePool ist das Vorbild.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const R = require("./deadline-reminder");

// Montag, 28.09.2026, 08:00 Berlin (MESZ = UTC+2) → 06:00 UTC — nach dem 06:00-Fenster. Bei einem
// Ablaufdatum 2026-10-05 sind das genau 7 Tage Rest (siehe die drei Zeitpunkte unten).
const DAY1_MORNING = Date.UTC(2026, 8, 28, 6, 0);
const DAY1_NIGHT = Date.UTC(2026, 8, 28, 3, 0); // 05:00 Berlin, noch vor dem Fenster
const DAY2_MORNING = Date.UTC(2026, 8, 29, 6, 0);
// Dieselben drei Zeitpunkte relativ zum Ablaufdatum 2026-10-05: genau 60/30/7 Tage Rest, je
// 08:00 Berlin. Damit lässt sich ein Durchlauf über mehrere Tage simulieren, in dem jede Stufe
// für sich, an dem Tag, an dem sie erreicht wird, genau einmal auslöst (statt aller auf einmal,
// wie es eine noch nie gesehene, schon überfällige Frist täte — das prüft ein eigener Test).
const AT_60_DAYS = Date.UTC(2026, 7, 6, 6, 0);
const AT_30_DAYS = Date.UTC(2026, 8, 5, 6, 0);
const AT_7_DAYS = Date.UTC(2026, 8, 28, 6, 0);

function fakePool(state) {
  const log = state.log || (state.log = []);
  return {
    async connect() {
      return {
        async query(sql, params) {
          if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ ok: state.lockOk !== false }] };
          if (/pg_advisory_unlock/.test(sql)) return { rows: [] };
          if (/FROM doku_reminder_settings/.test(sql)) return { rows: state.settings || [] };
          if (/FROM doku_reminder_overrides/.test(sql)) return { rows: state.overrides || [] };
          // Demo-Kunden (lib/demo-customers.js) — hier keine, ausser der Test setzt state.demo.
          if (/FROM audit_log/.test(sql)) return { rows: (state.demo || []).map((customer_id) => ({ customer_id })) };
          if (/FROM doku_reminder_log/.test(sql)) {
            const keys = params[0];
            return { rows: log.filter((r) => keys.includes(`${r.kind}:${r.record_id}:${r.field_key}`)) };
          }
          if (/INSERT INTO doku_reminder_log/.test(sql)) {
            const [kind, record_id, field_key, stage_days, due_date] = params;
            const dup = log.some(
              (r) => r.kind === kind && r.record_id === record_id && r.field_key === field_key &&
                     r.stage_days === stage_days && r.due_date === due_date
            );
            if (!dup) log.push({ kind, record_id, field_key, stage_days, due_date });
            return { rows: [] };
          }
          throw new Error(`Kein Fixture für Abfrage: ${sql}`);
        },
        release() {},
      };
    },
  };
}

function item(overrides) {
  return {
    kind: "asset", id: 1, fieldKey: "gueltig_bis", typeId: 6,
    customerId: 2, customer: "Bäckerei Muster", typeName: "SSL-Zertifikat",
    title: "shop.example.de", field: "Gültig bis", date: "2026-10-05",
    ...overrides,
  };
}

let secret;
beforeEach(() => {
  secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").install("doku");
});
afterEach(() => {
  if (secret === undefined) require("@emha/stack-core/service-auth-testkit").uninstall("doku");
  else require("@emha/stack-core/service-auth-testkit").install("doku");
});

function job({ items, state = {}, replies } = {}) {
  const calls = [];
  const pool = fakePool(state);
  const notify = async (payload) => {
    calls.push(payload);
    return replies ? replies.shift() : { ok: true, sent: 1, skipped: [] };
  };
  const collect = async ({ days }) => (items || []).filter((i) => true && days >= 0);
  const j = R.createReminderJob({
    pool, collectDeps: { collect }, notify,
    baseUrl: "https://doku.example", brandName: "Beispiel IT", log: { error: () => {} },
  });
  return { j, calls, state };
}

// --- Zeitfenster -----------------------------------------------------------------------------

test("Zeitfenster: erst ab 06:00 Berlin, davor 'ausserhalb-fenster'", async () => {
  const { j } = job({ items: [item({ date: "2026-09-25" })] }); // 3 Tage Rest
  const r = await j.runOnce({ now: DAY1_NIGHT });
  assert.equal(r.skipped, "ausserhalb-fenster");
});

// --- Stufenberechnung --------------------------------------------------------------------------

test("Stufenberechnung: Standardstufen 60/30/7, jede Stufe löst für sich aus, wenn sie erreicht wird", async () => {
  const state = {};
  const at = (now) => job({ items: [item({ date: "2026-10-05" })], state }).j.runOnce({ now });

  const r60 = await at(AT_60_DAYS);
  assert.equal(r60.sent, true);
  assert.equal(r60.total, 1);
  assert.equal(state.log.length, 1);
  assert.equal(state.log[0].stage_days, 60);

  const r30 = await at(AT_30_DAYS);
  assert.equal(r30.total, 1);
  assert.equal(state.log.length, 2);
  assert.equal(state.log[1].stage_days, 30);

  const r7 = await at(AT_7_DAYS);
  assert.equal(r7.total, 1);
  assert.equal(state.log.length, 3);
  assert.equal(state.log[2].stage_days, 7);
});

test("Stufenberechnung: mehrere gleichzeitig erreichte Stufen (Nachholen) sind eine Zeile in einer Mail, gemerkt werden alle", async () => {
  // Resttage -5 (überfällig) erreicht alle drei Standardstufen auf einmal.
  const { j, calls } = job({ items: [item({ date: "2026-09-23" })] });
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.total, 3);
  assert.equal(calls[0].text.match(/Vorlauf \d/g).length, 1, "dieselbe Frist steht nicht dreimal da");
  assert.match(calls[0].text, /Vorlauf 7 Tage/);
  assert.match(calls[0].subject, /: 1 Frist erreicht /);
});

test("Stufenberechnung: Resttage 45 erreicht nur Stufe 60, nicht 30/7", async () => {
  const { j, calls } = job({ items: [item({ date: "2026-11-12" })] }); // 45 Tage
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.total, 1);
  assert.match(calls[0].text, /Vorlauf 60 Tage/);
});

test("Stufenberechnung: eigene Fristart-Stufen statt der Vorgabe", async () => {
  const { j, calls } = job({
    items: [item({ date: "2026-10-12" })], // 14 Tage
    state: { settings: [{ fristart: "asset:6", stages_json: [14], enabled: true }] },
  });
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.total, 1);
  assert.match(calls[0].text, /Vorlauf 14 Tage/);
});

test("Stufenberechnung: abgeschaltete Fristart meldet nichts", async () => {
  const { j } = job({
    items: [item({ date: "2026-09-23" })],
    state: { settings: [{ fristart: "asset:6", stages_json: [60, 30, 7], enabled: false }] },
  });
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.skipped, "keine-faelligen-stufen");
});

// --- Idempotenz / Protokoll ----------------------------------------------------------------------

test("Idempotenz: dieselbe Stufe/dasselbe Datum wird nur einmal gemeldet", async () => {
  const state = {};
  const first = job({ items: [item({ date: "2026-10-05" })], state });
  const r1 = await first.j.runOnce({ now: AT_60_DAYS }); // nur Stufe 60 ist erreicht
  assert.equal(r1.sent, true);
  assert.equal(state.log.length, 1);

  // Neuer Lauf (z. B. Neustart), noch derselbe Tag, dieselbe Frist/Stufe: Protokoll verhindert.
  const second = job({ items: [item({ date: "2026-10-05" })], state });
  const r2 = await second.j.runOnce({ now: AT_60_DAYS, force: true });
  assert.equal(r2.skipped, "keine-faelligen-stufen");
  assert.equal(second.calls.length, 0);
  assert.equal(state.log.length, 1);
});

test("Idempotenz: Tagesmerker verhindert einen zweiten Lauf am selben Tag ohne force", async () => {
  const { j, calls } = job({ items: [item({ date: "2026-10-05" })] });
  await j.runOnce({ now: DAY1_MORNING });
  assert.equal(calls.length, 1);
  const r = await j.runOnce({ now: DAY1_MORNING + 10 * 60000 });
  assert.equal(r.skipped, "schon-gelaufen");
  assert.equal(calls.length, 1);
});

test("Idempotenz: fehlgeschlagener Versand protokolliert nichts, nächster Lauf holt nach", async () => {
  const state = {};
  const fail = job({ items: [item({ date: "2026-10-05" })], state, replies: [{ ok: false, reason: "nicht-erreichbar" }] });
  const r1 = await fail.j.runOnce({ now: AT_60_DAYS, force: true });
  assert.equal(r1.error, true);
  assert.equal((state.log || []).length, 0);

  const retry = job({ items: [item({ date: "2026-10-05" })], state });
  const r2 = await retry.j.runOnce({ now: AT_60_DAYS, force: true });
  assert.equal(r2.sent, true);
  assert.equal(state.log.length, 1);
});

test("Neubeginn bei geändertem Ablaufdatum: ein für das alte Datum längst vollständiges Protokoll blockt das neue Datum nicht", async () => {
  // Alle drei Stufen gelten für 2026-10-05 bereits als gemeldet (z. B. weil die Frist damals
  // durchlief) — direkt vorbelegt, ohne den Dreitage-Durchlauf noch einmal nachzustellen.
  const state = {
    log: [
      { kind: "asset", record_id: 1, field_key: "gueltig_bis", stage_days: 60, due_date: "2026-10-05" },
      { kind: "asset", record_id: 1, field_key: "gueltig_bis", stage_days: 30, due_date: "2026-10-05" },
      { kind: "asset", record_id: 1, field_key: "gueltig_bis", stage_days: 7, due_date: "2026-10-05" },
    ],
  };
  // Ohne Änderung wäre hier nichts mehr fällig: dieselbe Frist, dasselbe Datum, alle Stufen schon
  // protokolliert.
  const unchanged = job({ items: [item({ date: "2026-10-05" })], state: { log: [...state.log] } });
  const rUnchanged = await unchanged.j.runOnce({ now: AT_7_DAYS });
  assert.equal(rUnchanged.skipped, "keine-faelligen-stufen");

  // Die Frist wird auf ein neues Datum verlängert: dieselbe Kombination (kind, id, fieldKey), aber
  // ein anderes due_date — das alte Protokoll gilt dafür nicht, alle drei Stufen sind wieder offen.
  const changed = job({ items: [item({ date: "2026-10-06" })], state });
  const rChanged = await changed.j.runOnce({ now: DAY2_MORNING }); // 7 Tage Rest bis 2026-10-06
  assert.equal(rChanged.sent, true);
  assert.equal(rChanged.total, 3);
  assert.equal(state.log.length, 6);
  assert.ok(state.log.filter((l) => l.due_date === "2026-10-06").length === 3);
});

// --- Trash/inaktiv: Ausschluss passiert beim Einsammeln (collectDeps.collect), nicht hier — siehe
// assets-routes.test.js für den `activeOnly`-Parameter. Hier nur: eine leere Sammlung meldet nichts.
test("Ausschluss Papierkorb/inaktiv: keine Kandidaten -> keine Mail", async () => {
  const { j, calls } = job({ items: [] });
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.skipped, "keine-faelligen-stufen");
  assert.equal(calls.length, 0);
});

// --- Override / aus -----------------------------------------------------------------------------

test("Override: eigene Stufen einer einzelnen Frist statt der Fristart-Vorgabe", async () => {
  const { j, calls } = job({
    items: [item({ date: "2026-10-12" })], // 14 Tage
    state: { overrides: [{ kind: "asset", record_id: 1, field_key: "gueltig_bis", stages_json: [14] }] },
  });
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.total, 1);
  assert.match(calls[0].text, /Vorlauf 14 Tage/);
});

test("Override: leere Stufen = 'nicht erinnern' für genau diese Frist, andere Fristen unberührt", async () => {
  const { j, calls } = job({
    items: [
      item({ id: 1, date: "2026-09-23" }), // überfällig, würde alle Stufen auslösen
      item({ id: 2, fieldKey: "wartung_bis", title: "andere-firma.de", date: "2026-09-23" }),
    ],
    state: { overrides: [{ kind: "asset", record_id: 1, field_key: "gueltig_bis", stages_json: [] }] },
  });
  const r = await j.runOnce({ now: DAY1_MORNING });
  assert.equal(r.total, 3); // nur die drei Stufen von id 2
  assert.doesNotMatch(calls[0].text, /shop\.example\.de/);
  assert.match(calls[0].text, /andere-firma\.de/);
});

// --- reine Funktionen (ohne Job/DB) -------------------------------------------------------------

test("normalizeStages: validiert, dedupliziert, sortiert absteigend", () => {
  assert.deepEqual(R.normalizeStages([7, 30, 7, 60]), [60, 30, 7]);
  assert.deepEqual(R.normalizeStages([]), []);
  assert.throws(() => R.normalizeStages([0]));
  assert.throws(() => R.normalizeStages([366]));
  assert.throws(() => R.normalizeStages([1, 2, 3, 4, 5, 6, 7]));
  assert.throws(() => R.normalizeStages("60,30,7"));
});

test("fristartKey: license/credential konstant, asset je Typ", () => {
  assert.equal(R.fristartKey("license", null), "license");
  assert.equal(R.fristartKey("credential", null), "credential");
  assert.equal(R.fristartKey("asset", 6), "asset:6");
});

test("nextStageInfo: nächste noch nicht erreichte Stufe, oder null wenn alle erreicht/keine Stufen", () => {
  assert.equal(R.nextStageInfo([60, 30, 7], 45).next, 30);
  assert.equal(R.nextStageInfo([60, 30, 7], 5).next, null);
  assert.equal(R.nextStageInfo([60, 30, 7], -3).next, null);
  assert.equal(R.nextStageInfo([], 45).next, null);
  assert.equal(R.nextStageInfo([60, 30, 7], null).next, null);
});

test("dueStages: erreicht und noch nicht protokolliert", () => {
  assert.deepEqual(R.dueStages([60, 30, 7], 30, new Set()), [60, 30]);
  assert.deepEqual(R.dueStages([60, 30, 7], 30, new Set([60])), [30]);
  assert.deepEqual(R.dueStages([60, 30, 7], null, new Set()), []);
});

test("effectiveStages: Override > Fristart-Vorgabe > DEFAULT_STAGES", () => {
  const settingsByFristart = new Map([["license", { enabled: true, stages_json: [14, 3] }]]);
  assert.deepEqual(R.effectiveStages({ fristart: "license", override: null, settingsByFristart }), [14, 3]);
  assert.deepEqual(R.effectiveStages({ fristart: "credential", override: null, settingsByFristart }), R.DEFAULT_STAGES);
  assert.deepEqual(
    R.effectiveStages({ fristart: "license", override: { stages_json: [] }, settingsByFristart }),
    []
  );
  const disabled = new Map([["license", { enabled: false, stages_json: [14, 3] }]]);
  assert.deepEqual(R.effectiveStages({ fristart: "license", override: null, settingsByFristart: disabled }), []);
});

// --- Garantie als Fristart (Paket P17 fristen) -----------------------------------------------

function warrantyItem(overrides) {
  return item({ kind: "warranty", id: 9, fieldKey: "warranty_until", typeId: null, typeName: "Garantie", title: "Notebook Vertrieb 3", field: "Garantie bis", ...overrides });
}

test("Garantie: 85 Tage vor Ende löst Stufe 90 aus, 25 Tage vor Ende Stufe 30 — je einmal, eigener Mailtext", async () => {
  const state = {};
  const base = Date.UTC(2026, 8, 28, 6, 0); // 28.09.2026 08:00 Berlin
  const at = (offsetDays, date) => job({ items: [warrantyItem({ date })], state });
  // Ablauf 2026-12-22 → am 28.09. noch 85 Tage Rest
  const a = at(0, "2026-12-22");
  const r1 = await a.j.runOnce({ now: base });
  assert.equal(r1.sent, true);
  assert.deepEqual(state.log.map((l) => [l.kind, l.stage_days]), [["warranty", 90]]);
  assert.match(a.calls[0].text, /Garantie „Notebook Vertrieb 3“: Garantie bis/);
  assert.match(a.calls[0].text, /Vorlauf 90 Tage/);

  // derselbe Tag noch einmal (neuer Prozess): nichts
  const again = at(0, "2026-12-22");
  assert.equal((await again.j.runOnce({ now: base, force: true })).skipped, "keine-faelligen-stufen");
  assert.equal(again.calls.length, 0);

  // 56 Tage später: noch 29 Tage Rest → Stufe 30
  const later = at(56, "2026-12-22");
  const r2 = await later.j.runOnce({ now: base + 56 * 86400000 });
  assert.equal(r2.sent, true);
  assert.deepEqual(state.log.map((l) => l.stage_days).sort((x, y) => y - x), [90, 30]);
});

test("Garantie: mehr als 90 Tage Rest meldet nichts; der Abfragezeitraum reicht bis 90 Tage ohne Einstellungszeile", async () => {
  const wide = job({ items: [warrantyItem({ date: "2027-01-31" })] }); // 125 Tage Rest
  assert.equal((await wide.j.runOnce({ now: DAY1_MORNING })).skipped, "keine-faelligen-stufen");
  // Der Takt fragt `collect` mit days >= 90, auch wenn doku_reminder_settings leer ist (nach „Zurücksetzen“).
  let asked = 0;
  const pool = fakePool({});
  const j = R.createReminderJob({
    pool, collectDeps: { collect: async ({ days }) => { asked = days; return []; } },
    notify: async () => ({ ok: true }), baseUrl: "", log: { error() {} },
  });
  await j.runOnce({ now: DAY1_MORNING });
  assert.ok(asked >= 90, `Fenster ${asked} Tage`);
});

test("Garantie: abgeschaltete Fristart oder leere Überschreibung meldet nichts", async () => {
  const off = job({ items: [warrantyItem({ date: "2026-12-22" })], state: { settings: [{ fristart: "warranty", stages_json: [90, 30], enabled: false }] } });
  assert.equal((await off.j.runOnce({ now: DAY1_MORNING })).skipped, "keine-faelligen-stufen");
  const ov = job({ items: [warrantyItem({ date: "2026-12-22" })], state: { overrides: [{ kind: "warranty", record_id: 9, field_key: "warranty_until", stages_json: [] }] } });
  assert.equal((await ov.j.runOnce({ now: DAY1_MORNING })).skipped, "keine-faelligen-stufen");
});
