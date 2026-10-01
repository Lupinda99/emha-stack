// Inventar-Abgleich (Paket P6): der reine Teil von lib/rmm-reconcile.js ohne Datenbank —
// Gerätetyp, Geräteschlüssel, Vorschläge, Abdeckung, Typ aus der Geräterolle, Wochenschlüssel.
// Die Abfragen prüft rmm-reconcile-db.test.js (TEST_DB=1). Läuft ohne node_modules.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("./rmm-reconcile");

test("isAgentCapable: Arbeitsplatz, Notebook, Server laut Typkatalog — NAS und Netzwerk nicht", () => {
  for (const t of ["PC", "Arbeitsplatz", "Notebook", "Laptop", "Server", "Hyper-V-Host", "Domänencontroller", "Workstation"]) {
    assert.equal(R.isAgentCapable(t, ""), true, t);
  }
  for (const t of ["NAS", "Storage", "Drucker", "Switch", "Firewall", "Access Point", "USV", "Telefon", "Kamera"]) {
    assert.equal(R.isAgentCapable(t, ""), false, t);
  }
  // Ohne Typ entscheidet das Betriebssystem (derselbe Katalog wie die Geräteseite).
  assert.equal(R.isAgentCapable("", "Windows 11 Pro"), true);
  assert.equal(R.isAgentCapable("", "Windows Server 2022"), true);
  assert.equal(R.isAgentCapable("", ""), false);
  assert.equal(R.kindWord("Notebook", ""), "Notebook");
  assert.equal(R.kindWord("PC", ""), "Arbeitsplatz");
  assert.equal(R.kindWord("", "Windows Server 2019"), "Server");
});

test("parseDeviceKey: g<id> oder Zahl; Schrankgeräte und Unsinn mit deutscher Meldung", () => {
  assert.deepEqual(R.parseDeviceKey("g12"), { id: 12 });
  assert.deepEqual(R.parseDeviceKey("12"), { id: 12 });
  assert.deepEqual(R.parseDeviceKey(12), { id: 12 });
  assert.match(R.parseDeviceKey("r5").error, /Schrankger/);
  for (const bad of ["", null, undefined, "g0", "g-1", "x", "g1.5", "g99999999999", "12; DROP"]) {
    assert.ok(R.parseDeviceKey(bad).error, String(bad));
  }
});

test("suggestionsFor: Seriennummer hoch, Hostname und MAC mittel — nur derselbe Kunde, Wort statt Farbe", () => {
  const agent = { id: 1, customer_id: 7, hostname: "PC-Weber.musterbau.local", serial: "SN-123", mac_address: "aa-bb-cc-dd-ee-01" };
  const devices = [
    { id: 10, customer_id: 7, name: "PC-WEBER", serial: "", mac_adresse: "" },
    { id: 11, customer_id: 7, name: "Lager", serial: "sn-123", mac_adresse: "" },
    { id: 12, customer_id: 7, name: "Drucker", serial: "", mac_adresse: "AA:BB:CC:DD:EE:01" },
    // Fremder Kunde mit allem, was passt — taucht nie auf.
    { id: 13, customer_id: 8, name: "PC-WEBER", serial: "SN-123", mac_adresse: "AA:BB:CC:DD:EE:01" },
    { id: 14, customer_id: 7, name: "Ohne Treffer", serial: "anders", mac_adresse: "11:22:33:44:55:66" },
  ];
  const out = R.suggestionsFor(agent, devices, { takenBy: new Map([[12, { id: 99, hostname: "ALT" }]]) });
  assert.deepEqual(out.map((s) => s.deviceId), [11, 10, 12]);
  assert.equal(out[0].strength, "hoch");
  assert.deepEqual(out[0].reasons.map((r) => r.word), ["Seriennummer stimmt"]);
  assert.equal(out[1].strength, "mittel");
  assert.deepEqual(out[1].reasons.map((r) => r.word), ["Hostname stimmt"]);
  assert.deepEqual(out[2].reasons.map((r) => r.word), ["MAC-Adresse stimmt"]);
  assert.deepEqual(out[2].takenBy, { id: 99, hostname: "ALT" });
  assert.equal(out[0].deviceKey, "g11");
  assert.ok(!out.some((s) => s.deviceId === 13), "fremder Kunde");
});

test("suggestionsFor: Platzhalter-Seriennummern und leere Werte erzeugen keinen Vorschlag", () => {
  const agent = { id: 1, customer_id: 7, hostname: "", serial: "To be filled by O.E.M.", mac_address: "00:00:00:00:00:00" };
  const devices = [{ id: 10, customer_id: 7, name: "", serial: "To be filled by O.E.M.", mac_adresse: "00:00:00:00:00:00" }];
  assert.deepEqual(R.suggestionsFor(agent, devices), []);
});

test("suggestionsFor: mehrere Gründe zusammen, Seriennummer zuerst; höchstens fünf Vorschläge", () => {
  const agent = { id: 1, customer_id: 7, hostname: "NB-1", serial: "S1", mac_address: "AA:BB:CC:DD:EE:02, AA:BB:CC:DD:EE:03" };
  const both = R.suggestionsFor(agent, [{ id: 5, customer_id: 7, name: "NB-1", serial: "S1", mac_adresse: "aa:bb:cc:dd:ee:03" }]);
  assert.deepEqual(both[0].reasons.map((r) => r.field), ["serial", "hostname", "mac"]);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: 20 + i, customer_id: 7, name: "NB-1", serial: "", mac_adresse: "" }));
  assert.equal(R.suggestionsFor(agent, many).length, 5);
});

test("coverageOf: mit Agent, bewusst ohne, verwaist — nur agentenfähige Geräte zählen", () => {
  const rows = [
    { geraetetyp: "PC", os: "", rmm_exempt: false, has_agent: true },
    { geraetetyp: "Server", os: "", rmm_exempt: false, has_agent: true },
    { geraetetyp: "Notebook", os: "", rmm_exempt: false, has_agent: false },
    { geraetetyp: "PC", os: "", rmm_exempt: true, has_agent: false },
    // Ausnahme mit Agent: der Agent gewinnt (zählt als abgedeckt, nicht als „bewusst ohne").
    { geraetetyp: "PC", os: "", rmm_exempt: true, has_agent: true },
    { geraetetyp: "Drucker", os: "", rmm_exempt: false, has_agent: false },
    { geraetetyp: "NAS", os: "", rmm_exempt: false, has_agent: false },
  ];
  assert.deepEqual(R.coverageOf(rows), { withAgent: 3, total: 5, exempt: 1, orphaned: 1 });
  assert.deepEqual(R.coverageOf([]), { withAgent: 0, total: 0, exempt: 0, orphaned: 0 });
});

test("coverageText: Zahl und Wort", () => {
  assert.equal(R.coverageText({ withAgent: 12, total: 15, exempt: 1, orphaned: 2 }), "12/15 Geräte · 2 ohne Agent · 1 bewusst ohne");
  assert.equal(R.coverageText({ withAgent: 12, total: 12, exempt: 0, orphaned: 0 }), "12/12 Geräte · vollständig");
  assert.equal(R.coverageText({ withAgent: 0, total: 1, exempt: 0, orphaned: 1 }), "0/1 Gerät · 1 ohne Agent");
  assert.equal(R.coverageText({ withAgent: 3, total: 4, exempt: 1, orphaned: 0 }), "3/4 Geräte · 1 bewusst ohne");
});

test("typeFromAgent: Typ aus der erkannten Rolle, sonst Gerätetyp und Betriebssystem", () => {
  assert.equal(R.typeFromAgent({ detected_role: "windows-notebook" }), "Notebook");
  assert.equal(R.typeFromAgent({ detected_role: "windows-workstation" }), "PC");
  for (const r of ["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]) assert.equal(R.typeFromAgent({ detected_role: r }), "Server", r);
  assert.equal(R.typeFromAgent({ role: "domain-controller", detected_role: "windows-workstation" }), "Server", "ausdrückliche Rolle gewinnt");
  assert.equal(R.typeFromAgent({ detected_role: "", device_type: "notebook" }), "Notebook");
  assert.equal(R.typeFromAgent({ detected_role: "", device_type: "", os: "Windows Server 2022 Standard" }), "Server");
  assert.equal(R.typeFromAgent({ detected_role: "", device_type: "desktop" }), "PC");
  assert.equal(R.typeFromAgent({ detected_role: "", device_type: "", os: "" }), "");
});

test("weekKey: ISO-Woche (Europe/Berlin) für den Wochenanteil des dedupeKey", () => {
  assert.equal(R.weekKey(new Date("2026-10-01T10:00:00Z")), "2026-W40");
  assert.equal(R.weekKey(new Date("2026-01-01T10:00:00Z")), "2026-W01");
});

test("orphanAttention: erst ab mehr als drei verwaisten Geräten, Wochenschlüssel in der id", () => {
  const counts = new Map([[1, 4], [2, 3], [3, 9]]);
  const items = R.orphanAttention(counts, { now: new Date("2026-10-01T10:00:00Z"), link: (id) => `https://x.test/${id}`, customer: (id) => ({ id: `c-${id}`, name: `K${id}` }) });
  assert.deepEqual(items.map((i) => i.id), ["doku:rmm-orphaned:1:2026-W40", "doku:rmm-orphaned:3:2026-W40"]);
  const a = items[0];
  assert.equal(a.severity, "info");
  assert.equal(a.problem, "4 Geräte ohne Agent");
  assert.equal(a.dedupeKey, "rmm-orphaned:1:2026-W40");
  assert.equal(a.kind, "abgleich");
  assert.equal(a.action.url, "https://x.test/1");
  assert.deepEqual(a.customer, { id: "c-1", name: "K1" });
});
