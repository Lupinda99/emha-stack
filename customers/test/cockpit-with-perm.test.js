// Nachbesserung Welle J (Befund 2): eine freie Kachel des Cockpits kann eine VOLLE Fassung für Aufrufer mit einem Recht
// tragen (`withPerm: { perm, value, severity }`) – doku „Geräte … davon n mit Problemen“ zählte offene RMM-Alarme mit und
// zeigte die Zahl auch Konten ohne rmm.view. Einheitentests der beiden Stellen: das misstrauische Lesen der Modulantwort
// (lib/console/fanout.js sanitizeSummaryItems) und das Ausliefern je Aufrufer (lib/cockpit.js withoutGatedItems). Die Route
// samt Rechteauskunft prüft cockpit-rmm-filter.test.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeSummaryItems } = require("../lib/console/fanout");
const { sanitizeItems, withoutGatedItems } = require("../lib/cockpit");

const FREE = { kind: "count", label: "Geräte", value: 12, url: "https://doku.example/#/geraet" };
const FULL = { perm: "rmm.view", value: "12, davon 3 mit Problemen", severity: "warning" };

// --- Lesen der Modulantwort -----------------------------------------------------------------------------------------------

test("sanitizeSummaryItems: withPerm bleibt als { perm, value, severity } erhalten, Werte werden wie die der Kachel bereinigt", () => {
  const [item] = sanitizeSummaryItems({ items: [{ ...FREE, withPerm: { ...FULL, value: "  12,\n davon   3 mit Problemen " } }] });
  assert.deepEqual(item.withPerm, FULL);
  assert.equal(item.value, 12, "der freie Wert bleibt, wie er war");
  assert.equal(item.severity, undefined);
  // Zahl bleibt Zahl, zu langer Text wird auf 80 Zeichen gekappt, fehlender Wert ist „—“.
  assert.equal(sanitizeSummaryItems({ items: [{ ...FREE, withPerm: { perm: "rmm.view", value: 7 } }] })[0].withPerm.value, 7);
  assert.equal(sanitizeSummaryItems({ items: [{ ...FREE, withPerm: { perm: "rmm.view", value: "x".repeat(200) } }] })[0].withPerm.value.length, 80);
  assert.equal(sanitizeSummaryItems({ items: [{ ...FREE, withPerm: { perm: "rmm.view" } }] })[0].withPerm.value, "—");
});

test("sanitizeSummaryItems: eine unbrauchbare zweite Fassung gibt es nicht – nie eine, die jemand ohne Recht sähe", () => {
  for (const bad of ["rmm.view", 5, true, [], [FULL], {}, { value: "12, davon 3 mit Problemen" }, { perm: "", value: 1 }, { perm: null, value: 1 }]) {
    const [item] = sanitizeSummaryItems({ items: [{ ...FREE, withPerm: bad }] });
    assert.equal("withPerm" in item, false, JSON.stringify(bad));
    assert.equal(item.value, 12);
  }
});

test("sanitizeSummaryItems: ein unlesbares Recht wird zum Schloss „?“ (nur Admins), eine unbekannte Schwere fällt weg", () => {
  const [item] = sanitizeSummaryItems({ items: [{ ...FREE, withPerm: { perm: "   ", value: "x", severity: "dunkelrot" } }] });
  assert.deepEqual(item.withPerm, { perm: "?", value: "x" });
});

test("sanitizeItems (Cockpit): withPerm übersteht die Kappung und die Sortierung der Kachelzeilen", () => {
  const items = sanitizeItems({ items: [{ ...FREE, withPerm: FULL }, { kind: "count", label: "Standorte", value: 2 }] });
  assert.deepEqual(items[0].withPerm, FULL);
  assert.equal(items.length, 2);
});

// --- Ausliefern je Aufrufer -----------------------------------------------------------------------------------------------

const app = (items) => [{ slug: "doku", label: "Dokumentation", ok: true, known: true, items }];
const canOnly = (...keys) => (key) => keys.includes(key);

test("withoutGatedItems: ohne das Recht bleibt der freie Wert, die zweite Fassung verschwindet", () => {
  const [out] = withoutGatedItems(app([{ ...FREE, withPerm: FULL }]), canOnly());
  assert.deepEqual(out.items, [FREE]);
  assert.ok(!JSON.stringify(out).includes("Problemen"));
});

test("withoutGatedItems: mit dem Recht gilt die volle Fassung (Wert und Schwere), withPerm und perm bleiben nicht zurück", () => {
  const [out] = withoutGatedItems(app([{ ...FREE, withPerm: FULL }]), canOnly("rmm.view"));
  assert.deepEqual(out.items, [{ ...FREE, value: "12, davon 3 mit Problemen", severity: "warning" }]);
  assert.ok(!JSON.stringify(out).includes("withPerm"));
});

test("withoutGatedItems: hat die freie Fassung schon eine Schwere und die volle keine, bleibt die der Kachel", () => {
  const [out] = withoutGatedItems(app([{ ...FREE, severity: "warning", withPerm: { perm: "rmm.view", value: "x" } }]), canOnly("rmm.view"));
  assert.deepEqual(out.items, [{ ...FREE, severity: "warning", value: "x" }]);
});

test("withoutGatedItems: ein Schloss „?“ öffnet nur, wer alles darf (Admin) – nie ein Tippfehler im Recht", () => {
  const items = [{ ...FREE, withPerm: { perm: "?", value: "geheim" } }];
  assert.equal(withoutGatedItems(app(items), canOnly("rmm.view"))[0].items[0].value, 12);
  assert.equal(withoutGatedItems(app(items), () => true)[0].items[0].value, "geheim");
});

test("withoutGatedItems: verändert die Eingabe nicht – der Zwischenspeicher gilt für den nächsten Aufrufer unverändert", () => {
  const input = app([{ ...FREE, withPerm: { ...FULL } }, { kind: "alarm", label: "Offene Alarme", value: 2, perm: "rmm.view" }]);
  const snapshot = JSON.parse(JSON.stringify(input));
  withoutGatedItems(input, canOnly("rmm.view"));
  withoutGatedItems(input, canOnly());
  assert.deepEqual(input, snapshot);
});

test("withoutGatedItems: Kacheln mit perm fallen ohne Recht weiterhin ganz weg; hat eine Kachel beides, entscheidet perm zuerst", () => {
  const items = [
    { ...FREE, withPerm: FULL },
    { kind: "alarm", label: "Offene Alarme", value: 2, perm: "rmm.view" },
    { kind: "count", label: "Beides", value: 1, perm: "rmm.view", withPerm: { perm: "andere.sicht", value: 2 } },
  ];
  const ohne = withoutGatedItems(app(items), canOnly())[0].items;
  assert.deepEqual(ohne.map((i) => i.label), ["Geräte"]);
  const mitRmm = withoutGatedItems(app(items), canOnly("rmm.view"))[0].items;
  assert.deepEqual(mitRmm.map((i) => i.label), ["Geräte", "Offene Alarme", "Beides"]);
  assert.equal(mitRmm[2].value, 1, "das zweite Recht fehlt: freie Fassung");
  const beide = withoutGatedItems(app(items), canOnly("rmm.view", "andere.sicht"))[0].items;
  assert.equal(beide[2].value, 2);
});

test("withoutGatedItems: Module ohne gekennzeichnete Kacheln und Fehlerzustände kommen unverändert zurück", () => {
  const plain = { slug: "tickets", label: "Tickets", ok: true, items: [{ kind: "ticket", label: "Offene Tickets", value: 3 }] };
  const down = { slug: "status", label: "Monitoring", ok: false, items: [], error: "nicht erreichbar" };
  const out = withoutGatedItems([plain, down], canOnly());
  assert.equal(out[0], plain);
  assert.equal(out[1], down);
  assert.deepEqual(withoutGatedItems(null, canOnly()), []);
});
