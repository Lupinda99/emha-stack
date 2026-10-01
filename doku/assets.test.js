// Reine Logik der flexiblen Assets — ohne Datenbank, ohne Express, ohne node_modules. Genau das
// läuft in der CI (`node --test` im nackten node:20-alpine). Die Routen dazu stehen in
// assets-db.test.js und brauchen TEST_DB=1.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const assets = require("./assets");

// Ein Typ, der jeden Feldtyp genau einmal enthält — Grundlage der Wertprüfung weiter unten.
const ALLE_FELDER = assets.parseFields([
  { label: "Modell", type: "text", required: true },
  { label: "Beschreibung", type: "textarea" },
  { label: "Plätze", type: "number" },
  { label: "Läuft ab am", type: "date", expires: true },
  { label: "MFA erzwungen", type: "checkbox" },
  { label: "Verfahren", type: "select", options: ["Voll", "Inkrementell"] },
  { label: "Weboberfläche", type: "url" },
  { label: "Ansprechpartner", type: "email" },
  { label: "Gerät", type: "device_ref" },
  { label: "Konzept", type: "document_ref" },
]);

// --- Felddefinitionen ---------------------------------------------------------------------------

test("parseFields nimmt eine vollständige Definition an und leitet Schlüssel aus Umlauten ab", () => {
  assert.equal(ALLE_FELDER.ok, true);
  const keys = ALLE_FELDER.fields.map((f) => f.key);
  assert.deepEqual(keys, [
    "modell", "beschreibung", "plaetze", "laeuft_ab_am", "mfa_erzwungen",
    "verfahren", "weboberflaeche", "ansprechpartner", "geraet", "konzept",
  ]);
  // Jedes Feld trägt die drei Schalter, auch wenn sie nicht mitgeschickt wurden.
  for (const f of ALLE_FELDER.fields) {
    assert.equal(typeof f.required, "boolean");
    assert.equal(typeof f.show_in_list, "boolean");
    assert.equal(typeof f.expires, "boolean");
  }
});

test("parseFields lehnt ab, was der Feld-Editor nicht schicken darf", () => {
  const faelle = [
    [[{ label: "" }], /Beschriftung/],
    [[{ label: "A", type: "zauberei" }], /Unbekannter Feldtyp/],
    [[{ label: "Wahl", type: "select" }], /mindestens eine Option/],
    [[{ label: "Wahl", type: "select", options: [] }], /mindestens eine Option/],
    [[{ label: "Anzahl", type: "number", expires: true }], /Nur Datumsfelder/],
    [[{ label: "Modell" }, { label: "Modell" }], /zweimal/],
    [[{ key: "modell", label: "Hersteller" }, { label: "Modell" }], /zweimal/],
    [{ label: "keine Liste" }, /muss eine Liste sein/],
    [["kein Objekt"], /muss ein Objekt sein/],
    [new Array(41).fill({ label: "X", type: "text" }), /Höchstens 40 Felder/],
  ];
  for (const [input, muster] of faelle) {
    const res = assets.parseFields(input);
    assert.equal(res.ok, false, `hätte abgelehnt werden müssen: ${JSON.stringify(input).slice(0, 60)}`);
    assert.match(res.error, muster);
  }
});

test("parseFields räumt Optionen auf: leer und doppelt fallen weg, die Reihenfolge bleibt", () => {
  const res = assets.parseFields([{ label: "Wahl", type: "select", options: ["  B ", "A", "", "A", "C"] }]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.fields[0].options, ["B", "A", "C"]);
});

test("normalizeFieldKey macht aus jeder Beschriftung einen brauchbaren Schlüssel", () => {
  assert.equal(assets.normalizeFieldKey("Läuft ab am"), "laeuft_ab_am");
  assert.equal(assets.normalizeFieldKey("IP-Adresse"), "ip_adresse");
  assert.equal(assets.normalizeFieldKey("  Größe / Gewicht  "), "groesse_gewicht");
  // Ein Schlüssel, der mit einer Ziffer beginnt, bekommt ein Präfix — sonst wäre er in einer
  // Formular-ID und in einem Selektor lästig.
  assert.equal(assets.normalizeFieldKey("2. Anschluss"), "f_2_anschluss");
  assert.equal(assets.normalizeFieldKey("///"), "");
});

// --- Wertprüfung (der ablehnende Schritt vor dem Speichern) ---------------------------------------

const F = ALLE_FELDER.fields;

test("validateValues nimmt gültige Werte an und gibt sie typrein zurück", () => {
  const res = assets.validateValues(F, {
    modell: "  XGS   2100 ",
    beschreibung: "Zeile 1\r\nZeile 2",
    plaetze: "32",
    laeuft_ab_am: "2026-12-31",
    mfa_erzwungen: "ja",
    verfahren: "Inkrementell",
    weboberflaeche: "https://fw.example",
    ansprechpartner: "it@example.org",
    geraet: "general_device:12",
    konzept: "7",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.values, {
    modell: "XGS 2100",
    beschreibung: "Zeile 1\nZeile 2",
    plaetze: 32,
    laeuft_ab_am: "2026-12-31",
    mfa_erzwungen: true,
    verfahren: "Inkrementell",
    weboberflaeche: "https://fw.example",
    ansprechpartner: "it@example.org",
    geraet: "general_device:12",
    konzept: 7,
  });
  // Die Verweise kommen getrennt zurück, damit die Route ihre Besitzprüfung machen kann.
  assert.deepEqual(res.refs.map((r) => `${r.kind}:${r.id}`), ["general_device:12", "document:7"]);
});

test("validateValues lehnt ab — fünfzehn Fälle, je einer je Regel", () => {
  const faelle = [
    ["Pflichtfeld fehlt ganz", {}, /Pflichtfeld/],
    ["Pflichtfeld ist nur Leerraum", { modell: "   " }, /Pflichtfeld/],
    ["Zahl ist Text", { modell: "X", plaetze: "viele" }, /muss eine Zahl sein/],
    ["Zahl mit angehängtem Text", { modell: "X", plaetze: "32 Stück" }, /muss eine Zahl sein/],
    ["Datum im deutschen Format", { modell: "X", laeuft_ab_am: "31.12.2026" }, /JJJJ-MM-TT/],
    ["Datum, das es nicht gibt", { modell: "X", laeuft_ab_am: "2026-02-30" }, /JJJJ-MM-TT/],
    ["Monat außerhalb", { modell: "X", laeuft_ab_am: "2026-13-01" }, /JJJJ-MM-TT/],
    ["Haken mit unbekanntem Wort", { modell: "X", mfa_erzwungen: "vielleicht" }, /ja oder nein/],
    ["Auswahl außerhalb der Optionen", { modell: "X", verfahren: "Spiegelung" }, /keine Auswahl/],
    ["Adresse ohne Protokoll", { modell: "X", weboberflaeche: "fw.example" }, /http/],
    ["Adresse mit javascript:", { modell: "X", weboberflaeche: "javascript:alert(1)" }, /http/],
    ["E-Mail ohne @", { modell: "X", ansprechpartner: "it.example.org" }, /E-Mail/],
    ["E-Mail ohne Punkt in der Domäne", { modell: "X", ansprechpartner: "it@example" }, /E-Mail/],
    ["Geräteverweis ohne Art", { modell: "X", geraet: "12" }, /auf ein Gerät/],
    ["Geräteverweis auf eine fremde Art", { modell: "X", geraet: "customer:12" }, /auf ein Gerät/],
    ["Dokumentverweis als Text", { modell: "X", konzept: "Backup-Konzept" }, /auf ein Dokument/],
    ["Werte gar kein Objekt", "nein", /ein Objekt/],
  ];
  assert.ok(faelle.length >= 15, "die Aufgabe verlangt mindestens 15 Fälle");
  for (const [name, input, muster] of faelle) {
    const res = assets.validateValues(F, input);
    assert.equal(res.ok, false, `nicht abgelehnt: ${name}`);
    assert.match(res.error, muster, name);
  }
});

test("leere, nicht verlangte Felder stehen gar nicht erst in values_json", () => {
  const res = assets.validateValues(F, { modell: "X", plaetze: "", laeuft_ab_am: "", verfahren: "" });
  assert.equal(res.ok, true);
  assert.deepEqual(Object.keys(res.values), ["modell"]);
});

test("ein Haken auf „nein\" ist ein ausgefüllter Wert und bleibt stehen", () => {
  const res = assets.validateValues(F, { modell: "X", mfa_erzwungen: false });
  assert.equal(res.ok, true);
  assert.equal(res.values.mfa_erzwungen, false);
});

test("Zahl mit Komma wird als Dezimalzahl gelesen (deutscher Ziffernblock)", () => {
  const res = assets.validateValues(F, { modell: "X", plaetze: "2,5" });
  assert.equal(res.ok, true);
  assert.equal(res.values.plaetze, 2.5);
});

test("PATCH: ein nicht mitgeschicktes Pflichtfeld bleibt bestehen, ein geleertes wird abgelehnt", () => {
  const bestand = { modell: "XGS 2100", plaetze: 32 };
  const behalten = assets.validateValues(F, { plaetze: "48" }, { partial: true, existing: bestand });
  assert.equal(behalten.ok, true);
  assert.equal(behalten.values.modell, "XGS 2100");
  assert.equal(behalten.values.plaetze, 48);

  const geleert = assets.validateValues(F, { modell: "" }, { partial: true, existing: bestand });
  assert.equal(geleert.ok, false);
  assert.match(geleert.error, /Pflichtfeld/);
});

test("PATCH: der Wert eines inzwischen entfernten Feldes wird nicht stillschweigend weggeworfen", () => {
  const bestand = { modell: "XGS 2100", altes_feld: "wichtiger Wert" };
  const res = assets.validateValues(F, { modell: "XGS 2100" }, { partial: true, existing: bestand });
  assert.equal(res.ok, true);
  assert.equal(res.values.altes_feld, "wichtiger Wert");
});

test("unbekannte Schlüssel eines Neuanlegens fallen weg", () => {
  const res = assets.validateValues(F, { modell: "X", geschmuggelt: "weg damit" });
  assert.equal(res.ok, true);
  assert.equal(res.values.geschmuggelt, undefined);
});

// --- Ablauf ---------------------------------------------------------------------------------------

const HEUTE = new Date("2026-09-21T21:30:00Z"); // 23:30 Berlin, späte Uhrzeit: die Rechnung darf davon nicht abhängen

test("daysUntil zählt ganze Tage, unabhängig von der Uhrzeit", () => {
  assert.equal(assets.daysUntil("2026-09-21", HEUTE), 0);
  assert.equal(assets.daysUntil("2026-09-22", HEUTE), 1);
  assert.equal(assets.daysUntil("2026-10-31", HEUTE), 40);
  assert.equal(assets.daysUntil("2026-09-14", HEUTE), -7);
  // Über die Sommerzeitumstellung hinweg (letzter Sonntag im Oktober) muss es dieselbe Zahl sein.
  assert.equal(assets.daysUntil("2026-11-21", HEUTE), 61);
  assert.equal(assets.daysUntil("kein Datum", HEUTE), null);
  assert.equal(assets.daysUntil("", HEUTE), null);
});

test("daysUntil zählt ab dem Berliner Kalendertag, nicht ab dem UTC-Tag (wie die Fristen-Route)", () => {
  // 22:30 UTC ist in Berlin schon der nächste Tag (Sommerzeit), 03:00 UTC derselbe Tag wie in UTC.
  assert.equal(assets.daysUntil("2026-10-17", new Date("2026-10-01T21:59:00Z")), 16);
  assert.equal(assets.daysUntil("2026-10-17", new Date("2026-10-01T22:30:00Z")), 15);
  assert.equal(assets.daysUntil("2026-10-17", new Date("2026-10-02T03:00:00Z")), 15);
  assert.equal(assets.daysUntil("2026-10-17", Date.parse("2026-10-02T03:00:00Z")), 15);
  // Winterzeit: erst ab 23:00 UTC ist in Berlin der nächste Tag; über den Jahreswechsel.
  assert.equal(assets.daysUntil("2027-01-01", new Date("2026-12-31T22:59:00Z")), 1);
  assert.equal(assets.daysUntil("2027-01-01", new Date("2026-12-31T23:30:00Z")), 0);
  // Ein reines Datum als „heute“ (UTC-Mitternacht) ist in Berlin derselbe Tag.
  assert.equal(assets.daysUntil("2026-10-16", "2026-10-01"), 15);
  // Unmögliches Datum: keine Rechnung.
  assert.equal(assets.daysUntil("2026-02-30", HEUTE), null);
});

test("expiryWord sagt den Zustand immer als Wort (nie nur als Farbe)", () => {
  assert.equal(assets.expiryWord(40), "läuft ab in 40 Tagen");
  assert.equal(assets.expiryWord(1), "läuft morgen ab");
  assert.equal(assets.expiryWord(0), "läuft heute ab");
  assert.equal(assets.expiryWord(-1), "abgelaufen seit 1 Tag");
  assert.equal(assets.expiryWord(-9), "abgelaufen seit 9 Tagen");
  assert.equal(assets.expiryWord(null), "");
});

test("expiryLevel stuft wie die übrige Doku (14/30 Tage)", () => {
  assert.equal(assets.expiryLevel(-1), "abgelaufen");
  assert.equal(assets.expiryLevel(0), "kritisch");
  assert.equal(assets.expiryLevel(14), "kritisch");
  assert.equal(assets.expiryLevel(15), "bald");
  assert.equal(assets.expiryLevel(30), "bald");
  assert.equal(assets.expiryLevel(31), "offen");
});

test("expiryEntries sammelt nur Felder mit expires und nur gesetzte Datumswerte", () => {
  const felder = assets.parseFields([
    { label: "Gültig bis", type: "date", expires: true },
    { label: "Wartung bis", type: "date", expires: true },
    { label: "Angelegt am", type: "date" },
    { label: "Modell", type: "text" },
  ]).fields;
  const eintraege = assets.expiryEntries(
    felder,
    { values_json: { gueltig_bis: "2026-10-31", wartung_bis: "2026-09-25", angelegt_am: "2020-01-01", modell: "X" } },
    HEUTE
  );
  assert.deepEqual(eintraege.map((e) => e.label), ["Wartung bis", "Gültig bis"]); // nach Datum sortiert
  assert.equal(eintraege[0].daysLeft, 4);
  assert.equal(eintraege[0].word, "läuft ab in 4 Tagen");
  assert.equal(eintraege[0].level, "kritisch");
  assert.deepEqual(assets.expiryEntries(felder, { values_json: {} }, HEUTE), []);
  assert.deepEqual(assets.expiryEntries(null, { values_json: {} }, HEUTE), []);
});

// --- Paar-Normalisierung --------------------------------------------------------------------------

test("normalizePair legt dasselbe Paar immer gleich herum ab", () => {
  const hin = assets.normalizePair("license", 7, "asset", 3);
  const zurueck = assets.normalizePair("asset", 3, "license", 7);
  assert.deepEqual(hin, zurueck);
  assert.deepEqual(hin, { a_type: "asset", a_id: 3, b_type: "license", b_id: 7 });
});

test("normalizePair sortiert bei gleichem Typ nach der ZAHL, nicht als Zeichenkette", () => {
  const p = assets.normalizePair("asset", 10, "asset", 9);
  assert.deepEqual(p, { a_type: "asset", a_id: 9, b_type: "asset", b_id: 10 });
  assert.deepEqual(assets.normalizePair("asset", 9, "asset", 10), p);
});

test("normalizePair wandelt Zeichenketten-IDs in Zahlen um", () => {
  assert.deepEqual(assets.normalizePair("asset", "3", "asset", "12"), {
    a_type: "asset", a_id: 3, b_type: "asset", b_id: 12,
  });
});

test("relationHref kennt jedes Ziel und fällt sonst auf leer zurück", () => {
  assert.equal(assets.relationHref("asset", 5, 2), "#/kunden/2/assets/5");
  assert.equal(assets.relationHref("document", 5, 2), "#/kunden/2/dokumente/5");
  assert.equal(assets.relationHref("general_device", 5, 2), "#/kunden/2/geraete/5");
  assert.equal(assets.relationHref("device", 5, 2, 9), "#/schrank/9");
  assert.equal(assets.relationHref("device", 5, 2, null), ""); // Rack-Gerät ohne Schrank: kein Ziel
  assert.equal(assets.relationHref("location", 5, 2), "#/kunden/2/it-doku?tab=network-overview&location=5");
  assert.equal(assets.relationHref("it_user", 5, 2), "#/kunden/2/it-doku?tab=users");
  assert.equal(assets.relationHref("unbekannt", 5, 2), "");
  // Jede Art aus RELATION_TYPES muss ein Ziel haben, sonst wäre eine Verknüpfung nicht anklickbar.
  for (const type of assets.RELATION_TYPES) {
    assert.notEqual(assets.relationHref(type, 1, 1, 1), "", `kein Sprungziel für ${type}`);
    assert.ok(assets.RELATION_TARGETS[type], `keine Auflösung für ${type}`);
  }
});

// --- Typkopf und Liste -----------------------------------------------------------------------------

test("normalizeIcon lässt nur den festen Satz durch", () => {
  assert.equal(assets.normalizeIcon("printer"), "printer");
  assert.equal(assets.normalizeIcon("https://fremd.example/icon.svg"), "box");
  assert.equal(assets.normalizeIcon("🖨"), "box");
  assert.equal(assets.normalizeIcon(undefined), "box");
  assert.equal(assets.ASSET_ICONS.length, 12);
});

test("normalizeSortOrder bleibt im Rahmen und fällt auf den Bestand zurück", () => {
  assert.equal(assets.normalizeSortOrder("20", 100), 20);
  assert.equal(assets.normalizeSortOrder("keine Zahl", 70), 70);
  assert.equal(assets.normalizeSortOrder(-5, 100), 0);
  assert.equal(assets.normalizeSortOrder(99999, 100), 9999);
});

test("listFields zeigt die Listenfelder, sonst ersatzweise die ersten drei", () => {
  const mit = assets.parseFields([
    { label: "A", type: "text", show_in_list: true },
    { label: "B", type: "text" },
    { label: "C", type: "text", show_in_list: true },
  ]).fields;
  assert.deepEqual(assets.listFields(mit).map((f) => f.key), ["a", "c"]);

  const ohne = assets.parseFields([
    { label: "A", type: "text" }, { label: "B", type: "text" },
    { label: "C", type: "text" }, { label: "D", type: "text" },
  ]).fields;
  assert.deepEqual(assets.listFields(ohne).map((f) => f.key), ["a", "b", "c"]);
  assert.deepEqual(assets.listFields([]), []);
});

// --- CSV --------------------------------------------------------------------------------------------

test("toCsv schreibt Kopfzeile, Semikolon, BOM und löst Verweise auf", () => {
  const felder = assets.parseFields([
    { label: "Modell", type: "text" },
    { label: "Aktiv", type: "checkbox" },
    { label: "Gerät", type: "device_ref" },
  ]).fields;
  const csv = assets.toCsv(
    felder,
    [{ name: "Drucker 1", values_json: { modell: "MP C3004", aktiv: true, geraet: "general_device:4" }, tags_json: ["Büro"], notes: "", updated_at: "2026-09-21T10:00:00Z" }],
    new Map([["general_device:4", "DRU-BUERO-01"]])
  );
  assert.ok(csv.startsWith("﻿"), "ohne BOM öffnet Excel die Datei als eine einzige Spalte");
  const [kopf, zeile] = csv.replace("﻿", "").trim().split("\r\n");
  assert.equal(kopf, `"Name";"Modell";"Aktiv";"Gerät";"Schlagworte";"Bemerkung";"Zuletzt geändert"`);
  assert.equal(zeile, `"Drucker 1";"MP C3004";"ja";"DRU-BUERO-01";"Büro";"";"2026-09-21"`);
});

test("toCsv entschärft Formeln und verdoppelt Anführungszeichen", () => {
  const felder = assets.parseFields([{ label: "Notiz", type: "text" }]).fields;
  const csv = assets.toCsv(felder, [
    { name: '=SUM(A1:A9)', values_json: { notiz: 'er sagte "hallo"' }, tags_json: [], notes: "", updated_at: null },
  ], new Map());
  const zeile = csv.replace("﻿", "").trim().split("\r\n")[1];
  assert.equal(zeile, `"'=SUM(A1:A9)";"er sagte ""hallo""";"";"";""`);
});

test("csvFilename baut einen brauchbaren Dateinamen und kann nie leer werden", () => {
  assert.equal(assets.csvFilename("Musterbau GmbH", "Drucker/MFP"), "Musterbau GmbH - DruckerMFP.csv");
  assert.equal(assets.csvFilename("", ""), "Assets.csv");
  // Kein Pfadwechsel und keine versteckte Datei aus einem Typnamen.
  assert.equal(assets.csvFilename("..", "../etc"), "etc.csv");
});
