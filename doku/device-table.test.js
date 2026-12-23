"use strict";
// Gerätetabelle (Ninja-Umbau Welle 1, 2026-09-30): reiner Teil von public/device-table-ui.js —
// Spaltenwahl, Segmente, Sortierung nach Dringlichkeit, CSV.
const { test } = require("node:test");
const assert = require("node:assert/strict");
globalThis.stackIcon = require("./test/stack-icon-stub.js"); // der Zeichensatz ist im Browser global
const T = require("./public/device-table-ui.js");

const row = (o) => ({ name: "X", health: { st: "st-ok", sign: "✓", word: "In Ordnung" }, agentId: 1, ...o });

test("Spalten: Vorgabe je Modus, Kunde nur global, Tags/Tickets nur beim Kunden", () => {
  // Typ ist nicht in der Vorgabe (das Symbol am Namen zeigt ihn, Entscheidung Review B), bleibt wählbar.
  assert.deepEqual(T.defaultColumns("customer"), ["zustand", "verbindung", "os", "standort", "ip", "updates"]);
  // Global steht die Spalte Kunde dabei — dafür nicht der Standort (Filter bleibt), damit die Tabelle bei 1366 px mit
  // offener Seitenleiste ohne waagerechtes Scrollen passt (Paket C). Über „Spalten wählen" bleibt er zuschaltbar.
  // Auch die IP fehlt global in der Vorgabe (die Suche findet sie weiter).
  assert.deepEqual(T.defaultColumns("global"), ["zustand", "verbindung", "kunde", "os", "updates"]);
  assert.ok(T.columnsFor("global").some((c) => c.key === "standort" || c.key === "ip"));
  assert.ok(T.columnsFor("customer").some((c) => c.key === "typ"));
  assert.ok(T.columnsFor("customer").some((c) => c.key === "tags"));
  assert.ok(!T.columnsFor("global").some((c) => c.key === "tags" || c.key === "tickets"));
});

test("normalizeColumns: gespeicherte Wahl je Modus, feste Reihenfolge, Unbekanntes fällt weg", () => {
  assert.deepEqual(T.normalizeColumns(null, "customer"), T.defaultColumns("customer"));
  assert.deepEqual(T.normalizeColumns({ customer: ["ip", "zustand", "quatsch", "kunde"] }, "customer"), ["zustand", "ip"]);
  assert.deepEqual(T.normalizeColumns({ customer: ["ip"] }, "global"), T.defaultColumns("global"), "andere Wahl gilt nicht für diesen Modus");
  assert.deepEqual(T.normalizeColumns(["garantie", "kunde"], "global"), ["kunde", "garantie"]);
  assert.deepEqual(T.normalizeColumns({ global: [] }, "global"), [], "leere Wahl bleibt leer (Name steht immer da)");
});

test("Segmente: Mit Agent, Ohne Agent, Probleme = offline, kritisch, Warnung", () => {
  const rows = [
    row({ key: "a", agentId: 1, health: { st: "st-crit" } }),
    row({ key: "b", agentId: 2, health: { st: "st-ok" } }),
    row({ key: "c", agentId: null, health: { st: "st-none" } }),
    row({ key: "d", agentId: 3, health: { st: "st-off" } }),
    row({ key: "e", agentId: 4, health: { st: "st-warn" } }),
  ];
  assert.equal(T.filterSegment(rows, "").length, 5);
  assert.deepEqual(T.filterSegment(rows, "agent").map((r) => r.key), ["a", "b", "d", "e"]);
  assert.deepEqual(T.filterSegment(rows, "ohne").map((r) => r.key), ["c"]);
  assert.deepEqual(T.filterSegment(rows, "probleme").map((r) => r.key), ["a", "d", "e"]);
});

test("Filter der Gerätegesundheit: Zustandsstufen, Merker aus dem Lagebild, Freigabe, Agent ohne Gerät", () => {
  const rows = [
    row({ key: "a", health: { st: "st-crit" }, flags: ["kritisch", "av-fehlt", "updates"] }),
    row({ key: "b", health: { st: "st-ok" }, flags: ["gesund", "online"] }),
    row({ key: "c", agentId: 5, rowKind: "agent", health: { st: "st-warn" }, pendingApproval: true, flags: [] }),
    row({ key: "d", health: { st: "st-off" }, flags: ["offline", "server-offline"], quarantined: true }),
    row({ key: "e", agentId: null, health: { st: "st-none" } }),
  ];
  const keys = (k) => T.filterProblem(rows, k).map((r) => r.key);
  assert.deepEqual(keys(""), ["a", "b", "c", "d", "e"], "ohne Filter alle");
  assert.deepEqual(keys("kritisch"), ["a"]);
  assert.deepEqual(keys("gesund"), ["b"]);
  assert.deepEqual(keys("aufmerksamkeit"), [], "Zustandsstufen zählen nach den Merkern des Lagebilds, nicht nach der Ampel der Zeile");
  assert.deepEqual(keys("offline"), ["d"]);
  assert.deepEqual(keys("av-fehlt"), ["a"]);
  assert.deepEqual(keys("updates"), ["a"]);
  assert.deepEqual(keys("server-offline"), ["d"]);
  assert.deepEqual(keys("online"), ["b"]);
  assert.deepEqual(keys("freigabe"), ["c"]);
  assert.deepEqual(keys("quarantaene"), ["d"]);
  assert.deepEqual(keys("ohne-geraet"), ["c"]);
  assert.deepEqual(keys("backup"), [], "Zeilen ohne Merker fehlen, kein Fehler");
});

test("Filter der Gerätegesundheit (Review M1): Zahl = Zeilenzahl, auch mit Freigabe-wartend und Agent ohne Gerät", () => {
  const rows = [
    // Neuer Agent wartet auf Freigabe und ist offline: die Ampel der Zeile sagt „Aufmerksamkeit", das Lagebild „offline".
    row({ key: "n", health: { st: "st-warn" }, pendingApproval: true, flags: ["offline", "freigabe"] }),
    // Agent ohne Gerät, online: keine Lagebild-Zeile, also in keinem Eimer — die Ampel sagt trotzdem „In Ordnung".
    row({ key: "u", agentId: 9, rowKind: "agent", health: { st: "st-ok" }, flags: [] }),
    row({ key: "g", health: { st: "st-ok" }, flags: ["gesund", "online"] }),
  ];
  const keys = (k) => T.filterProblem(rows, k).map((r) => r.key);
  assert.deepEqual(keys("offline"), ["n"], "wie Offline 1 in Legende und Kundenliste");
  assert.deepEqual(keys("aufmerksamkeit"), []);
  assert.deepEqual(keys("gesund"), ["g"], "der Agent ohne Gerät zählt in keinem Eimer");
  assert.deepEqual(keys("freigabe"), ["n"]);
  assert.deepEqual(keys("ohne-geraet"), ["u"]);
});

test("Sortierung in der Adresse: ?sort=ip / ?sort=-ip, Unbekanntes und die Vorgabe stehen nicht drin (B2)", () => {
  assert.deepEqual(T.parseSort("ip"), { key: "ip", dir: "asc" });
  assert.deepEqual(T.parseSort("-updates"), { key: "updates", dir: "desc" });
  assert.deepEqual(T.parseSort("name"), { key: "name", dir: "asc" });
  for (const bad of ["", null, "quatsch", "-quatsch", "tags", "-"]) assert.deepEqual(T.parseSort(bad), { key: "zustand", dir: "asc" }, String(bad));
  assert.equal(T.sortParam({ key: "zustand", dir: "asc" }), "");
  assert.equal(T.sortParam({ key: "zustand", dir: "desc" }), "-zustand");
  assert.equal(T.sortParam({ key: "os", dir: "asc" }), "os");
  assert.equal(T.sortParam({ key: "os", dir: "desc" }), "-os");
  for (const s of [{ key: "ip", dir: "desc" }, { key: "name", dir: "asc" }]) assert.deepEqual(T.parseSort(T.sortParam(s)), s, "hin und zurück");
});

test("Sortierung: Dringlichkeit (kritisch, Warnung, offline, gut, ohne Agent), dann Name", () => {
  const rows = [
    row({ name: "PC-B", health: { st: "st-ok" } }),
    row({ name: "PC-A", health: { st: "st-none" } }),
    row({ name: "SRV", health: { st: "st-warn" } }),
    row({ name: "NB-2", health: { st: "st-off" } }),
    row({ name: "HV", health: { st: "st-crit" } }),
    row({ name: "PC-A2", health: { st: "st-ok" } }),
  ];
  // Ein Online-Gerät mit Hinweis (SRV) steht vor dem Offline-Gerät (NB-2) — Abnahme Welle 2, H7.
  assert.deepEqual(T.sortRows(rows).map((r) => r.name), ["HV", "SRV", "NB-2", "PC-A2", "PC-B", "PC-A"]);
  assert.deepEqual(T.sortRows(rows, "name").map((r) => r.name), ["HV", "NB-2", "PC-A", "PC-A2", "PC-B", "SRV"]);
  assert.deepEqual(T.sortRows(rows, "name", "desc").map((r) => r.name)[0], "SRV");
});

test("Sortierung: IP numerisch, leere Werte hinten, Zahlen als Zahl", () => {
  const rows = [row({ name: "a", ip: "10.0.0.10" }), row({ name: "b", ip: "" }), row({ name: "c", ip: "10.0.0.9" })];
  assert.deepEqual(T.sortRows(rows, "ip").map((r) => r.name), ["c", "a", "b"]);
  assert.deepEqual(T.sortRows(rows, "ip", "desc").map((r) => r.name), ["a", "c", "b"], "leer auch absteigend hinten");
  const up = [row({ name: "a", updates: 2 }), row({ name: "b", updates: null }), row({ name: "c", updates: 17 })];
  assert.deepEqual(T.sortRows(up, "updates", "desc").map((r) => r.name), ["c", "a", "b"]);
});

test("Alarme ohne Doku-Gerät: „–“ statt einer geratenen 0, hinten sortiert, leer in der CSV (Review B, L4)", () => {
  const rows = [row({ name: "agent", alerts: null }), row({ name: "none", alerts: 0 }), row({ name: "two", alerts: 2 })];
  assert.deepEqual(T.sortRows(rows, "alarme", "desc").map((r) => r.name), ["two", "none", "agent"]);
  assert.deepEqual(T.sortRows(rows, "alarme", "asc").map((r) => r.name), ["none", "two", "agent"]);
  assert.equal(T.cellText(rows[0], "alarme"), "");
  assert.equal(T.cellText(rows[1], "alarme"), "0");
});

test("CSV: Semikolon, Kopf mit Beschriftung, Zustand mit Zeichen, Formeln entschärft", () => {
  const rows = [row({ name: "SRV-DC01", ip: "10.10.0.10", os: "Windows Server 2022", updates: 1, health: { st: "st-warn", sign: "!", word: "1 Update offen" } }),
    row({ name: "=CMD()", ip: "", os: 'Linu"x;', updates: null })];
  const csv = T.toCsv(rows, ["zustand", "os", "ip", "updates"]);
  const lines = csv.split("\r\n");
  assert.equal(lines[0], "Name;Zustand;Betriebssystem;IP;Updates offen");
  assert.equal(lines[1], "SRV-DC01;! 1 Update offen;Windows Server 2022;10.10.0.10;1");
  assert.equal(lines[2], "'=CMD();✓ In Ordnung;\"Linu\"\"x;\";;");
});

// Abnahme Welle 2: Karte Dokumentation im Kunden-Überblick — „Erkannte Änderungen 3" führt auf die Geräte mit offenen Vorschlägen.
test("Filter Erkannte Änderungen: nur Geräte mit offenen Vorschlägen, auch ohne Merker aus dem Lagebild", () => {
  assert.deepEqual(Object.keys(T.EXTRA_FILTERS), ["vorschlaege", "fernsteuerung"]);
  const rows = [
    row({ key: "a", suggestions: 2, flags: [] }),
    row({ key: "b", suggestions: 0, flags: ["gesund"] }),
    row({ key: "c", suggestions: 1, flags: ["offline"], rowKind: "device" }),
    row({ key: "d", agentId: 4, rowKind: "agent" }),
  ];
  assert.deepEqual(T.filterProblem(rows, "vorschlaege").map((r) => r.key), ["a", "c"]);
});

// Nachbesserung Welle G (Befund 8): Attention „n Geräte nicht abgleichbar (Fernsteuerung)“ führt auf die Geräteliste, die
// NUR die betroffenen Geräte zeigt (?filter=fernsteuerung) — vorher die ungefilterte Liste ohne Markierung.
test("Filter Fernsteuerung nicht abgleichbar: nur Geräte mit einem Recht, das MeshCentral nicht bestätigen kann", () => {
  assert.equal(T.EXTRA_FILTERS.fernsteuerung, "Fernsteuerung nicht abgleichbar");
  const rows = [
    row({ key: "a", meshUnsynced: true, flags: [] }),
    row({ key: "b", meshUnsynced: false, flags: ["gesund"] }),
    row({ key: "c", flags: ["offline"] }),
    row({ key: "d", meshUnsynced: true, flags: ["offline"], rowKind: "device" }),
  ];
  assert.deepEqual(T.filterProblem(rows, "fernsteuerung").map((r) => r.key), ["a", "d"]);
  assert.equal(T.matchesProblem(row({ meshUnsynced: 0 }), "fernsteuerung"), false);
  assert.deepEqual(T.filterProblem(rows, "").map((r) => r.key), ["a", "b", "c", "d"], "ohne Filter alle");
});

test("Gleicher Zustand: erst, was den Betrieb trägt, Patchfelder zuletzt; danach der Name", () => {
  const none = { st: "st-none" };
  const rows = [
    { name: "A", type: "patchpanel", kind: "device", health: none }, { name: "Drucker", type: "Drucker", kind: "printer", health: none },
    { name: "PC-2", type: "PC", kind: "pc", health: none }, { name: "SRV", type: "Server", kind: "server", health: none },
    { name: "Aruba", type: "switch", kind: "network", health: none }, { name: "Boden", type: "Fachboden", kind: "device", health: none },
    { name: "Kritischer PC", type: "PC", kind: "pc", health: { st: "st-crit" } },
  ];
  assert.deepEqual(T.sortRows(rows).map((r) => r.name), ["Kritischer PC", "SRV", "Aruba", "PC-2", "Drucker", "A", "Boden"]);
  assert.deepEqual(T.sortRows(rows, "name").map((r) => r.name)[0], "A", "nach Name sortiert zählt nur der Name");
});

test("Kunde ohne Agent: eigener Umschalter und Spalten ohne RMM; eine eigene Wahl gilt weiter", () => {
  assert.deepEqual(T.segmentsFor(true).map(([k]) => k), ["", "agent", "ohne", "probleme"]);
  assert.deepEqual(T.segmentsFor(false).map(([, l]) => l), ["Alle", "Dokumentiert", "Nur im Schrank"]);
  const rows = [{ deviceId: 1, rackDeviceId: null }, { deviceId: null, rackDeviceId: 7 }];
  assert.deepEqual(T.filterSegment(rows, "dokumentiert"), [rows[0]]);
  assert.deepEqual(T.filterSegment(rows, "schrank"), [rows[1]]);
  assert.deepEqual(T.docuColumns(T.defaultColumns("customer"), false), ["typ", "ip", "os", "standort"]);
  // Nur „Alle Geräte“ angepasst: das ist keine Wahl für die Kundenansicht.
  assert.equal(T.chosenColumns({ global: ["ip"] }, "customer"), null);
  assert.deepEqual(T.chosenColumns({ customer: [] }, "customer"), []);
  assert.deepEqual(T.chosenColumns(["ip"], "customer"), ["ip"], "ältere Einstellung: eine Liste für beide");
  assert.deepEqual(T.docuColumns(["zustand", "ip", "garantie"], true), ["ip", "garantie"]);
  assert.deepEqual(T.docuColumns(["zustand", "verbindung"], true), ["typ", "ip", "os", "standort"], "nur RMM-Spalten gewählt: Vorgabe statt einer leeren Tabelle");
});
