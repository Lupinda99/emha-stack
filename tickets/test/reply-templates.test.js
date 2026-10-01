// Textbausteine (D3): Variablen werden serverseitig als reiner Text aufgelöst
// (lib/reply-templates.js). Bekannte Variablen werden ersetzt, unbekannte oder fehlende bleiben
// sichtbar als [?name] stehen, Werte werden nie ein zweites Mal ausgewertet.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("../lib/reply-templates");

const NOW = Date.UTC(2026, 9, 31, 10, 0, 0); // 31.10.2026, 11:00 Uhr in Berlin (MEZ)
const FULL = R.contextFrom({
  ticket: { number: 1042, title: "Drucker im Bauleiterbüro druckt nicht", sla_resolve_due_at: Date.UTC(2026, 10, 2, 13, 30, 0), due_at: null },
  customerName: "Musterbau GmbH",
  contactName: "Anna Schmidt",
  reporterName: "Rezeption",
  actorName: "Ben Keller",
  companyName: "IT-Service Beispiel",
  now: NOW,
});

test("Alle Variablen des Katalogs werden aufgelöst", () => {
  const body = R.VARIABLES.map((v) => `${v.key}=[{{${v.key}}}]`).join("\n");
  const r = R.resolve(body, FULL);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(r.missing, []);
  assert.doesNotMatch(r.text, /\[\?/);
  assert.match(r.text, /kunde=\[Musterbau GmbH\]/);
  assert.match(r.text, /ansprechpartner\.vorname=\[Anna\]/);
  assert.match(r.text, /ansprechpartner\.name=\[Anna Schmidt\]/);
  assert.match(r.text, /ansprechpartner\.anrede=\[Guten Tag Anna Schmidt\]/);
  assert.match(r.text, /ticket\.nummer=\[T-1042\]/);
  assert.match(r.text, /ticket\.betreff=\[Drucker im Bauleiterbüro druckt nicht\]/);
  assert.match(r.text, /techniker\.name=\[Ben Keller\]/);
  assert.match(r.text, /techniker\.vorname=\[Ben\]/);
  assert.match(r.text, /firma=\[IT-Service Beispiel\]/);
  assert.match(r.text, /heute=\[31\.10\.2026\]/);
  assert.match(r.text, /frist=\[02\.11\.2026, 14:30 Uhr\]/, "Frist in deutscher Zeit (MEZ)");
});

test("Katalog: jede Variable hat Schlüssel und Beschriftung, keine Zugangsdaten", () => {
  assert.ok(R.VARIABLES.length >= 10);
  for (const v of R.VARIABLES) {
    assert.match(v.key, /^[a-z]+(\.[a-z]+)?$/);
    assert.ok(v.label && v.label.length > 3, `${v.key}: Beschriftung fehlt`);
    assert.doesNotMatch(v.key, /pass|secret|token|zugang|kennwort|pin|key/i, `${v.key} sähe nach Zugangsdaten aus`);
  }
  for (const k of ["kunde", "ansprechpartner.vorname", "ansprechpartner.anrede", "ticket.nummer", "ticket.betreff", "techniker.name", "techniker.vorname", "firma", "heute", "frist"]) {
    assert.ok(R.VARIABLES.some((v) => v.key === k), `${k} fehlt im Katalog`);
  }
});

test("Unbekannte Variablen bleiben sichtbar als [?name]", () => {
  const r = R.resolve("Hallo {{ansprechpartner.spitzname}}, Ihr {{Kunde}} und {{ passwort }}!", FULL);
  assert.equal(r.text, "Hallo [?ansprechpartner.spitzname], Ihr Musterbau GmbH und [?passwort]!");
  assert.deepEqual(r.unknown.sort(), ["ansprechpartner.spitzname", "passwort"]);
  assert.deepEqual(r.missing, []);
});

test("Fehlende Werte (kein Ansprechpartner, keine Frist) werden markiert, die Anrede fällt neutral zurück", () => {
  const ctx = R.contextFrom({ ticket: { number: 7, title: "x", sla_resolve_due_at: null, due_at: null }, customerName: "A", contactName: "", reporterName: "", actorName: "Ben Keller", now: NOW });
  const r = R.resolve("{{ansprechpartner.anrede}} / {{ansprechpartner.vorname}} / {{frist}}", ctx);
  assert.equal(r.text, "Guten Tag / [?ansprechpartner.vorname] / [?frist]");
  assert.deepEqual(r.missing.sort(), ["ansprechpartner.vorname", "frist"]);
  assert.deepEqual(r.unknown, []);
});

test("Ohne Ticket: nur Datum, Techniker und Firma sind bekannt", () => {
  const ctx = R.contextFrom({ actorName: "Ben Keller", companyName: "", brandName: "emha", now: NOW });
  const r = R.resolve("{{heute}} {{techniker.vorname}} {{firma}} {{kunde}} {{ticket.nummer}}", ctx);
  assert.equal(r.text, "31.10.2026 Ben emha [?kunde] [?ticket.nummer]");
});

test("Nummer ohne Ticket: ticketLabel (Angebot) füllt {{ticket.nummer}}, ein echtes Ticket geht vor", () => {
  assert.equal(R.resolve("{{ticket.nummer}}", R.contextFrom({ ticketLabel: "A-2026-007", now: NOW })).text, "A-2026-007");
  assert.equal(R.resolve("{{ticket.nummer}}", R.contextFrom({ ticket: { number: 5 }, ticketLabel: "A-1", now: NOW })).text, "T-5");
});

test("Automatik: nicht Auflösbares verschwindet statt [?name] in einer Kundenmail zu stehen", () => {
  const r = R.resolve("Hallo {{ansprechpartner.vorname}}{{quatsch}}!", R.contextFrom({ customerName: "A", now: NOW }), { markMissing: false });
  assert.equal(r.text, "Hallo !");
  assert.deepEqual(r.unknown, ["quatsch"]);
});

test("Werte werden nicht ein zweites Mal ausgewertet und als reiner Text eingesetzt", () => {
  const ctx = R.contextFrom({
    ticket: { number: 1, title: "{{kunde}} <script>alert(1)</script>\r\nzweite Zeile\u0007", sla_resolve_due_at: null },
    customerName: "A & B <b>GmbH</b>", actorName: "Ben", now: NOW,
  });
  const r = R.resolve("{{ticket.betreff}} | {{kunde}}", ctx);
  assert.equal(r.text, "{{kunde}} <script>alert(1)</script> zweite Zeile | A & B <b>GmbH</b>", "Steuerzeichen und Zeilenumbrüche raus, keine zweite Auflösung, kein HTML-Umbau");
  assert.doesNotMatch(r.text, /[\u0000-\u001f]/);
});

test("Sehr lange Werte werden gekürzt", () => {
  const ctx = R.contextFrom({ ticket: { number: 1, title: "x".repeat(900) }, now: NOW });
  assert.ok(R.resolve("{{ticket.betreff}}", ctx).text.length <= 200);
});

test("Alte Platzhalter {kunde}, {ticket}, {melder}, {ich} gelten weiter", () => {
  const r = R.resolve("Hallo {melder}, {ticket} bei {kunde}. Gruß {ich}", FULL);
  assert.equal(r.text, "Hallo Anna Schmidt, T-1042 bei Musterbau GmbH. Gruß Ben Keller");
  assert.deepEqual(r.unknown, []);
  // Eine ganz normale geschweifte Klammer bleibt unberührt.
  assert.equal(R.resolve("JSON {a: 1} und {{ }}", FULL).text, "JSON {a: 1} und {{ }}");
});

test("Namen werden in Vor- und Nachnamen zerlegt (auch „Nachname, Vorname“ und Titel)", () => {
  assert.deepEqual(R.splitName("Anna Schmidt"), { first: "Anna", last: "Schmidt" });
  assert.deepEqual(R.splitName("Schmidt, Anna"), { first: "Anna", last: "Schmidt" });
  assert.deepEqual(R.splitName("Dr. Anna Maria Schmidt"), { first: "Anna", last: "Maria Schmidt" });
  assert.deepEqual(R.splitName("Rezeption"), { first: "Rezeption", last: "" });
  assert.deepEqual(R.splitName(""), { first: "", last: "" });
});

test("Ansprechpartner: ohne Kontakt gilt der Melder des Tickets", () => {
  const ctx = R.contextFrom({ ticket: { number: 2, title: "t" }, contactName: "", reporterName: "Carla Wolf", now: NOW });
  assert.equal(R.resolve("{{ansprechpartner.vorname}}", ctx).text, "Carla");
});

test("Kürzel: Format und Normalisierung", () => {
  assert.equal(R.normalizeShortcut("/Rueckruf "), "rueckruf");
  assert.equal(R.normalizeShortcut("  Gruß-1 "), "gruß-1");
  assert.equal(R.normalizeShortcut(""), "");
  assert.equal(R.normalizeShortcut(null), "");
  assert.equal(R.validShortcut("eingang"), true);
  assert.equal(R.validShortcut("a"), true);
  for (const bad of ["", "mit leer", "zu-lang-zu-lang-zu-lang", "-start", "a/b", "a{b}", "<x>"]) assert.equal(R.validShortcut(bad), false, bad);
});

test("Kürzel-Suche: genaue Treffer zuerst, dann Anfang, dann Titel", () => {
  const list = [
    { id: 1, scope: "team", shortcut: "gruss", title: "Gruß lang", active: 1 },
    { id: 2, scope: "team", shortcut: "grussformel", title: "Formel", active: 1 },
    { id: 3, scope: "personal", shortcut: "gruss", title: "Mein Gruß", active: 1 },
    { id: 4, scope: "team", shortcut: "rueckruf", title: "Rückruf vereinbart", active: 1 },
    { id: 5, scope: "team", shortcut: "alt", title: "Gruß alt", active: 0 },
  ];
  assert.deepEqual(R.findByShortcut(list, "gruss").map((t) => t.id), [3, 1], "persönliche vor Team, genau gleiche Kürzel");
  assert.deepEqual(R.searchTemplates(list, "gru").map((t) => t.id), [3, 2, 1], "Kürzel-Anfang: persönliche zuerst, dann nach Titel; inaktive nie");
  assert.deepEqual(R.searchTemplates(list, "ruck").map((t) => t.id), [4], "Titel enthält (Umlaute egal)");
  assert.deepEqual(R.searchTemplates(list, "").map((t) => t.id), [3, 2, 1, 4], "ohne Suche: alle aktiven, persönliche zuerst, dann nach Titel");
});

test("Kürzel im Textfeld erkennen: /kurz vor dem Cursor", () => {
  assert.deepEqual(R.shortcutAt("Hallo /rueckruf", 15), { shortcut: "rueckruf", start: 6, end: 15 });
  assert.deepEqual(R.shortcutAt("/gruss", 6), { shortcut: "gruss", start: 0, end: 6 });
  assert.deepEqual(R.shortcutAt("Zeile eins\n/gruss", 17), { shortcut: "gruss", start: 11, end: 17 });
  assert.equal(R.shortcutAt("http://example.test/pfad", 24), null, "Schrägstrich mitten im Wort ist kein Kürzel");
  assert.equal(R.shortcutAt("Hallo /", 7), null);
  assert.equal(R.shortcutAt("Hallo", 5), null);
  assert.equal(R.shortcutAt("a /b c", 6), null, "Cursor steht nicht hinter dem Kürzel");
});
