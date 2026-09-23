const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, USER } = require("./helper");

setup("customers-csv-");
const { createApp } = require("../server");
const { parseCustomerCsv, customersToCsv } = require("../lib/csv");

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const CSV_SEMI = `Nummer;Name;Kurzname;Status;Branche;Website;E-Mail;Telefon;Straße;PLZ;Ort;Land;USt-ID;Tags;Notizen
;Musterbau GmbH;Musterbau;aktiv;Handwerk;musterbau.example;it@musterbau.example;0731 1234560;Industriestraße 4;89073;Ulm;DE;DE123456789;"Bau, Wartungsvertrag";Bauunternehmen
;Zahnarztpraxis Dr. Beispiel;;interessent;Gesundheitswesen;;praxis@dr-beispiel.example;;Bahnhofstraße 12;86150;Augsburg;DE;;Gesundheitswesen;
`;

test("Parser erkennt Semikolon, Komma und Tabulator", () => {
  assert.equal(parseCustomerCsv(CSV_SEMI).value.delimiter, ";");
  assert.equal(parseCustomerCsv("Name,Ort\nMusterbau GmbH,Ulm\n").value.delimiter, ",");
  assert.equal(parseCustomerCsv("Name\tOrt\nMusterbau GmbH\tUlm\n").value.delimiter, "\t");
});

test("Parser verträgt BOM, leere Zeilen und Anführungszeichen", () => {
  const parsed = parseCustomerCsv("﻿Name;Notizen\nMusterbau GmbH;\"Zeile 1\nZeile 2\"\n\n");
  assert.equal(parsed.value.rows.length, 1);
  assert.equal(parsed.value.rows[0].name, "Musterbau GmbH");
  assert.equal(parsed.value.rows[0].notes, "Zeile 1\nZeile 2");
});

test("Ohne Spalte Name wird die Datei abgelehnt", () => {
  assert.match(parseCustomerCsv("Ort;PLZ\nUlm;89073\n").error, /Name/);
  assert.match(parseCustomerCsv("   ").error, /leer/);
});

test("Import ist nur für Administratoren", async () => {
  const r = await call("POST", "/api/import", { body: CSV_SEMI, headers: USER });
  assert.equal(r.status, 403);
  assert.equal((await call("GET", "/api/customers")).data.total, 0);
});

test("dryRun zeigt an, was passieren würde, und schreibt nichts", async () => {
  const r = await call("POST", "/api/import?dryRun=1", { body: CSV_SEMI });
  assert.equal(r.status, 200);
  assert.equal(r.data.dryRun, true);
  assert.equal(r.data.created, 2);
  assert.equal(r.data.skipped, 0);
  assert.equal(r.data.failed, 0);
  assert.equal(r.data.messages.length, 2);
  assert.match(r.data.messages[0].text, /Würde angelegt/);
  assert.equal((await call("GET", "/api/customers")).data.total, 0);
});

test("Import legt an, übernimmt Tags und normalisiert die Website", async () => {
  const r = await call("POST", "/api/import", { body: CSV_SEMI });
  assert.equal(r.data.created, 2);
  const list = await call("GET", "/api/customers");
  assert.equal(list.data.total, 2);
  const musterbau = list.data.customers.find((c) => c.name === "Musterbau GmbH");
  assert.deepEqual(musterbau.tags, ["Bau", "Wartungsvertrag"]);
  assert.equal(musterbau.website, "https://musterbau.example");
  assert.equal(musterbau.city, "Ulm");
  assert.equal(musterbau.vatId, "DE123456789");
  assert.match(musterbau.number, /^K-\d+$/);
  assert.equal(list.data.customers.find((c) => c.name === "Zahnarztpraxis Dr. Beispiel").status, "interessent");
  assert.ok((await call("GET", "/api/tags")).data.tags.some((t) => t.name === "Wartungsvertrag"));
});

test("Dubletten werden per normalisiertem Namen übersprungen, mit Meldung", async () => {
  const csv = "Name;Ort\n  MUSTERBAU   GmbH ;Ulm\nNeue Firma GmbH;Neu-Ulm\nneue firma gmbh;Ulm\n";
  const r = await call("POST", "/api/import", { body: csv });
  assert.equal(r.data.created, 1);
  assert.equal(r.data.skipped, 2);
  assert.match(r.data.messages[0].text, /Gibt es schon als K-/);
  assert.match(r.data.messages[2].text, /Doppelt in der Datei .*Zeile 3/);
  assert.equal((await call("GET", "/api/customers")).data.total, 3);
});

test("Ungültige Zeilen zählen als Fehler, der Rest läuft durch", async () => {
  const csv = "Name;E-Mail\nGute Firma GmbH;gut@example.org\nKaputte Firma GmbH;keine-adresse\n;\n";
  const r = await call("POST", "/api/import", { body: csv });
  assert.equal(r.data.created, 1);
  assert.equal(r.data.failed, 1);
  assert.match(r.data.messages[1].text, /gültige Adresse/);
  assert.equal((await call("POST", "/api/import", { body: "   " })).status, 400);
  assert.equal((await call("POST", "/api/import", { body: "Ort;PLZ\nUlm;89073\n" })).status, 400);
});

test("Export: BOM, Semikolon, alle Spalten, Dateiname im Header", async () => {
  const res = await call("GET", "/api/export.csv", { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/csv/);
  assert.match(res.headers.get("content-disposition"), /kunden\.csv/);
  // res.text() der fetch-API entfernt das BOM nach Spezifikation — deshalb hier die rohen Bytes.
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM fehlt, Excel läse Latin-1");
  const text = bytes.toString("utf8");
  const header = text.slice(1).split("\r\n")[0];
  assert.equal(header, "Nummer;Name;Kurzname;Status;Branche;Website;E-Mail;Telefon;Straße;PLZ;Ort;Land;USt-ID;Tags;Notizen");
  assert.match(text, /Musterbau GmbH/);
});

test("Export respektiert den Filter und maskiert Semikolon in Feldern", async () => {
  const filtered = await call("GET", "/api/export.csv?q=Augsburg", { raw: true });
  const text = await filtered.text();
  assert.match(text, /Zahnarztpraxis/);
  assert.ok(!/Musterbau/.test(text));
  const csv = customersToCsv([{ name: 'Fies; "GmbH"', tags: ["a", "b"] }]);
  assert.match(csv, /"Fies; ""GmbH"""/);
  assert.match(csv, /a, b/);
  // Formelinjektion: führendes = + - @ wird entschärft, Telefonnummern bleiben, wie sie sind.
  const evil = customersToCsv([{ name: '=HYPERLINK("http://x.example","klick")', phone: "+49 731 123-45", notes: "@SUM(A1)", tags: [] }]);
  assert.match(evil, /'=HYPERLINK/);
  assert.match(evil, /;\+49 731 123-45;/);
  assert.match(evil, /'@SUM\(A1\)/);
});

test("Vorlage zum Herunterladen hat dieselbe Kopfzeile", async () => {
  const res = await call("GET", "/api/import/template.csv", { raw: true });
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(bytes.toString("utf8").slice(1).split("\r\n")[0], /^Nummer;Name;/);
  assert.match(res.headers.get("content-disposition"), /kunden-vorlage\.csv/);
});
