"use strict";
// Kunde › Überblick, Karte Dokumentation und Statuszeile der Geräteliste (Abnahme Welle 2, N3/H7): jede Zahl führt auf eine Liste mit
// genau so vielen Einträgen oder nennt ihre Einheit. public/customer-overview-ui.js ist ein Browserskript ohne Exporte —
// hier läuft es in einem vm-Kontext mit dem einen Helfer, den es braucht (escapeHtml).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ctx = vm.createContext({ escapeHtml: esc });
vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8"), ctx, { filename: "customer-overview-ui.js" });
const { coDocuCardHtml, coDeviceStatusHtml } = vm.runInContext("({ coDocuCardHtml, coDeviceStatusHtml })", ctx);

const counts = {
  devices: 27, devices_without_location: 2, rack_devices: 6, pending_suggestions: 3, users: 12, linked_users: 10,
  m365_members: 12, m365_mfa: 6, m365_mfa_unknown: 3, licenses: 7, racks: 1,
};
const expiring = { days: 90, total: 3, overdue: 0, licensesSoon: 0, items: [] };
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const rows = (kinds) => kinds.flatMap(([rowKind, n]) => Array.from({ length: n }, () => ({ rowKind })));

test("Abläufe: Zahl aller Fristen, Überfälliges mit Zeichen und Wort; bald ablaufende Lizenzen stehen an der Lizenzzeile", () => {
  assert.match(text(coDocuCardHtml({ customerId: 33, counts, expiring })), /Abläufe in 90 Tagen 3 ! nichts überfällig/);
  const t = text(coDocuCardHtml({ customerId: 33, counts, expiring: { ...expiring, overdue: 2, licensesSoon: 1 } }));
  assert.match(t, /Abläufe in 90 Tagen 3 ✕ 2 davon abgelaufen/);
  assert.match(t, /Lizenzen 7 ! 1 laufen bald ab/);
});

test("Geräte: die Zahl ist die Länge der Liste (dokumentiert + nur Schrank + nur Agent), nicht nur der dokumentierte Bestand", () => {
  const html = coDocuCardHtml({ customerId: 33, counts, expiring, deviceRows: rows([["device", 27], ["rack", 5], ["agent", 1]]), suggestionDevices: 2 });
  assert.match(html, /<dt>Geräte<\/dt><dd><a href="#\/kunden\/33\/geraete">33<\/a>/);
  const t = text(html);
  assert.match(t, /33 · 27 dokumentiert · 5 nur im Schrank · 1 nur Agent · 2 ohne Standort/);
  assert.doesNotMatch(t, /davon im Schrank/, "das alte „27 · 6 davon im Schrank“ wirkte, als wären die Schrankgeräte schon mitgezählt");
  // Schränke stehen seit 2026-12-23 einzeln in der Karte „Standorte & Schränke“ (customer-facts-ui.js), hier nicht noch einmal als Zahl.
  assert.doesNotMatch(t, /eingebaute Geräte/);
});

test("Kunde ohne Agent: keine Zeile „Erkannte Änderungen“, solange es keine Vorschläge gibt", () => {
  const none = { ...counts, pending_suggestions: 0 };
  assert.doesNotMatch(text(coDocuCardHtml({ customerId: 33, counts: none, expiring, agents: false })), /Erkannte Änderungen/);
  assert.match(text(coDocuCardHtml({ customerId: 33, counts, expiring, agents: false })), /Erkannte Änderungen 3/, "offene Vorschläge verschwinden nie");
});

test("Geräte: ohne Zeilen der Liste (nicht geladen) bleibt die Zahl des Servers, ohne erfundene Aufteilung", () => {
  const t = text(coDocuCardHtml({ customerId: 33, counts, expiring }));
  assert.match(t, /Geräte 27 · 2 ohne Standort · 6 im Schrank/);
  assert.doesNotMatch(t, /dokumentiert/);
});

test("Erkannte Änderungen: Zahl der Vorschläge, Link auf die gefilterte Geräteliste, Zusatz nennt die Geräte", () => {
  const html = coDocuCardHtml({ customerId: 33, counts, expiring, deviceRows: rows([["device", 27]]), suggestionDevices: 2 });
  assert.match(html, /<a href="#\/kunden\/33\/geraete\?filter=vorschlaege">3<\/a>/);
  assert.match(text(html), /3 · Vorschläge des Agenten auf 2 Geräten prüfen/);
  const one = coDocuCardHtml({ customerId: 33, counts: { ...counts, pending_suggestions: 1 }, expiring, deviceRows: rows([["device", 1]]), suggestionDevices: 1 });
  assert.match(text(one), /1 · Vorschläge des Agenten auf 1 Gerät prüfen/);
  // Kein Gerät hinter den Vorschlägen: keine leere gefilterte Liste, sondern die ganze Liste.
  const none = coDocuCardHtml({ customerId: 33, counts, expiring, deviceRows: rows([["device", 27]]), suggestionDevices: 0 });
  assert.match(none, /<a href="#\/kunden\/33\/geraete">3<\/a>/);
  assert.match(text(coDocuCardHtml({ customerId: 33, counts: { ...counts, pending_suggestions: 0 }, expiring })), /Erkannte Änderungen keine/);
});

test("MFA: Konten mit MFA von den aktiven Konten; „ohne MFA“ öffnet genau diese Konten; mit + ohne + unbekannt = alle", () => {
  const html = coDocuCardHtml({ customerId: 33, counts, expiring });
  assert.match(html, /<a href="#\/kunden\/33\/it-doku\?tab=m365">6 von 12 aktiven Konten<\/a>/);
  assert.match(html, /<a href="#\/kunden\/33\/it-doku\?tab=m365&amp;filter=ohne-mfa">3 ohne MFA<\/a>/);
  assert.match(text(html), /6 von 12 aktiven Konten ✕ 3 ohne MFA · \? 3 unbekannt/);
  const all = text(coDocuCardHtml({ customerId: 33, counts: { ...counts, m365_mfa: 12, m365_mfa_unknown: 0 }, expiring }));
  assert.match(all, /12 von 12 aktiven Konten ✓ alle mit MFA/);
  const unknown = text(coDocuCardHtml({ customerId: 33, counts: { ...counts, m365_mfa: 0, m365_mfa_unknown: 12 }, expiring }));
  assert.match(unknown, /Status unbekannt \(ohne Entra ID P1\)/);
  assert.doesNotMatch(unknown, /ohne MFA/);
  assert.doesNotMatch(text(coDocuCardHtml({ customerId: 33, counts: { ...counts, m365_members: 0 }, expiring })), /MFA/, "ohne verbundenen Tenant keine Zeile");
});

test("Statuszeile der Geräteliste: der erste Befund steht nicht doppelt (Wort und Zusatz), danach die Verbindung", () => {
  const warn = { health: { st: "st-warn", sign: "!", word: "1 offener Alarm (Info)" }, issue: "1 offener Alarm (Info)", connection: { dot: "st-ok", label: "Online" } };
  const t = text(coDeviceStatusHtml(warn));
  assert.equal((t.match(/1 offener Alarm/g) || []).length, 1);
  assert.match(t, /! 1 offener Alarm \(Info\) · Online/);
  assert.match(coDeviceStatusHtml(warn), /class="dot st-ok"/, "die Verbindung bekommt wieder ihren Punkt (online)");
  // Anderer Befund als das Wort: bleibt als Zusatz, ohne Punkt.
  const other = { health: { st: "st-warn", sign: "!", word: "Warnung" }, issue: "Platte C: zu 91 % voll", connection: { dot: "st-ok", label: "Online" } };
  assert.match(text(coDeviceStatusHtml(other)), /! Warnung · Platte C: zu 91 % voll/);
  // Offline: die Verbindung sagt es („Offline seit 4 Tagen“), kein zweites Wort.
  const off = { health: { st: "st-off", sign: "○", word: "Offline" }, issue: "", connection: { dot: "is-never", label: "Offline seit 4 Tagen" } };
  assert.equal(text(coDeviceStatusHtml(off)).trim(), "○ Offline seit 4 Tagen");
});

// Review Welle I (niedrig): ohne rmm.view zeigte die Geräteliste (Kunde › Überblick und Kunde › Geräte) „ohne Agent“ für jedes Gerät,
// in der Verbindung den letzten Lauf des Collectors und die offenen RMM-Alarme. Der Server liefert sie nicht mehr
// (lib/device-search-queries.js); die Liste zeigt ohne das Recht auch dann nichts davon, wenn ein älterer Server sie noch schickt.
test("Geräteliste ohne rmm.view: Zustand „nur mit RMM-Recht“, keine Collector-Verbindung, keine Alarme; mit Recht wie bisher", () => {
  const seen = [];
  const rowsCtx = vm.createContext({
    escapeHtml: esc,
    window: { dokuDeviceListMerge: require("./public/device-list-merge.js"), dokuDevicePage: require("./public/device-page-ui.js") },
    toMergeAgent: (a) => a,
    dtContactOf: () => "online",
    agentContact: () => ({ dot: "st-ok", label: "Online" }),
    deviceStatus: (d) => { seen.push(d.id); return { dot: "is-stale", label: "Zuletzt vor 3 Tagen" }; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8"), rowsCtx, { filename: "customer-overview-ui.js" });
  const build = vm.runInContext("coDeviceRows", rowsCtx);
  const devices = [{ id: 5, name: "PC-KASSE", geraetetyp: "PC", location_name: "Laden", last_seen_at: "2026-10-01T08:00:00Z", last_source: "Collector", open_alerts: 2 }];
  const withRmm = build({ devices, agents: [], fileItems: [], fleetItems: [], customerId: "33", rmm: true })[0];
  assert.equal(withRmm.health.word, "ohne Agent");
  assert.equal(withRmm.connection.label, "Zuletzt vor 3 Tagen");
  assert.equal(withRmm.alerts, 2);
  seen.length = 0;
  const without = build({ devices, agents: [], fileItems: [], fleetItems: [], customerId: "33", rmm: false })[0];
  assert.deepEqual({ ...without.health }, { st: "st-none", sign: "–", word: "nur mit RMM-Recht" });
  assert.equal(without.connection.label, "");
  assert.equal(without.alerts, 0);
  assert.deepEqual(seen, [], "ohne Recht wird der Collector-Zeitstempel gar nicht ausgewertet");
  assert.equal(without.name, "PC-KASSE");
  // Die Seite reicht das Recht durch.
  assert.ok(fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8").includes("fleetItems: fleetRes ? fleetRes.items : [], customerId, rmm,"));
});

test("Verdrahtung Kunde › Geräte: dieselbe Regel in dtCustomerRows (Zustand, Verbindung, Sortierzeit, Alarme)", () => {
  const src = fs.readFileSync(path.join(__dirname, "public", "device-table-ui.js"), "utf8");
  const body = src.slice(src.indexOf("function dtCustomerRows("), src.indexOf("function dtGlobalRows("));
  for (const part of [
    'const rmm = can("rmm.view");',
    "P.healthOf({ rmm, hasAgent:",
    'const conn = !rmm ? { dot: "is-never", label: "" }',
    "seenMs: rmm ? dtSeenMs(a, d) : null",
    "alerts: d && rmm ? d.open_alerts || 0 : null",
  ]) assert.ok(body.includes(part), part);
});

test("TX-05: die Zeile eines Schrankgeräts nennt den Typnamen („Patchfeld“), nicht den Schlüssel „patchpanel“", () => {
  const TYPE_LABELS = { patchpanel: "Patchfeld", switch: "Switch" };
  const c = vm.createContext({
    escapeHtml: esc,
    typeLabel: (k) => TYPE_LABELS[String(k || "").toLowerCase()] || String(k || ""), toMergeAgent: (a) => a, dpIcon: () => "",
    window: {
      dokuDeviceListMerge: { mergeDeviceRows: (_d, _a, racks) => racks.map((r) => ({ key: `r${r.id}`, name: r.name, type: r.kind, rackDeviceId: r.id, deviceId: null, agentId: null })) },
      dokuDevicePage: { kindOf: (t) => t, healthOf: () => ({}) },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8"), c, { filename: "customer-overview-ui.js" });
  const rows = vm.runInContext("coDeviceRows", c)({ devices: [], agents: [], fileItems: [{ source: "rack", key: "r7", name: "Patchfeld 24", kind: "patchpanel", location: "", rackName: "" }], fleetItems: [], customerId: 3, rmm: false });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, "Patchfeld");
  assert.equal(rows[0].kind, "patchpanel", "das Symbol bleibt am Schlüssel");
  assert.match(vm.runInContext("coDeviceRowHtml", c)(rows[0]), /<span class="stripe-row-sub">Patchfeld<\/span>/);
});

test("Geräteliste ohne Agent (plain): Schrank und IP statt des immer gleichen Zustands, die Suche kennt beide", () => {
  const c = vm.createContext({ escapeHtml: esc, dpIcon: (k) => `[${k}]` });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8"), c, { filename: "customer-overview-ui.js" });
  const row = { name: "Aruba 1960", type: "Switch", os: "", kind: "network", rowKind: "rack", ip: "192.0.2.5", place: "Verteiler 1", dev: "r7", customerId: 3, alerts: 0,
    health: { st: "st-none", sign: "–", word: "nur Schrank" }, connection: { dot: "is-never", label: "" }, issue: "" };
  const plain = vm.runInContext("coDeviceRowHtml", c)(row, { plain: true });
  assert.match(text(plain), /Aruba 1960 Switch · Verteiler 1 192\.0\.2\.5/);
  assert.doesNotMatch(plain, /nur Schrank/);
  assert.match(plain, /data-q="aruba 1960 switch  192\.0\.2\.5 verteiler 1"/);
  assert.match(plain, /\[network\]/, "das Symbol sagt, was es ist, nicht nur „Schrankgerät“");
  assert.match(vm.runInContext("coDeviceRowHtml", c)(row), /nur Schrank/, "mit Agenten beim Kunden bleibt der Zustand");
});
