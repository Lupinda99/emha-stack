// Tests für attachments-routes.js, die ohne Datenbank auskommen (node --test läuft damit auch im
// nackten node:20-alpine ohne Postgres durch — Muster wie jede andere *.test.js-Datei hier ohne
// TEST_DB-Gate). Zwei Gruppen:
//
//  1. unlinkAttachmentFile(): reine Dateisystem-Logik, direkt gegen ein Temp-Verzeichnis geprüft.
//  2. Statische Prüfung der server.js-Aufrufstellen (Review Runde 1, Important 2): server.js selbst
//     lässt sich nicht laden (verbindet beim Import zur echten Datenbank und startet einen
//     Listener, siehe die Kommentare in documents.test.js/assets-db.test.js) — ein Tippfehler an
//     einer registerRecordType()-Aufrufstelle (z. B. "access-credential" statt
//     "access-credentials") oder am generischen registerAttachmentRoutes()-Aufruf INNERHALB von
//     registerRecordType würde dann von KEINEM Test bemerkt. Diese Gruppe liest server.js als Text
//     und prüft die fünf Aufrufstellen sowie den generischen Aufruf gegen feste Erwartungswerte —
//     kein Ersatz für einen echten HTTP-Test (den liefern assets-db.test.js/documents.test.js
//     gegen TEST_DB, mit der echten registerAttachmentRoutes-Funktion aus diesem Modul), aber der
//     einzige Weg, eine falsche Zeichenkette an einer dieser Stellen überhaupt scheitern zu lassen.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const attachmentsRoutes = require("./attachments-routes");

// --- unlinkAttachmentFile ------------------------------------------------------------------------

test("unlinkAttachmentFile entfernt eine vorhandene Datei", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-attach-unit-"));
  const file = path.join(dir, "x.txt");
  fs.writeFileSync(file, "Inhalt");
  attachmentsRoutes.unlinkAttachmentFile(dir, "x.txt");
  assert.ok(!fs.existsSync(file));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("unlinkAttachmentFile ist stumm, wenn die Datei schon fehlt (ENOENT)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-attach-unit-"));
  assert.doesNotThrow(() => attachmentsRoutes.unlinkAttachmentFile(dir, "gibt-es-nicht.txt"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("unlinkAttachmentFile ist stumm bei leerem/fehlendem Dateinamen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-attach-unit-"));
  assert.doesNotThrow(() => attachmentsRoutes.unlinkAttachmentFile(dir, ""));
  assert.doesNotThrow(() => attachmentsRoutes.unlinkAttachmentFile(dir, undefined));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("unlinkAttachmentFile nimmt nur den Basisnamen — ein '../'-Anteil führt nie aus uploadDir hinaus", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "doku-attach-unit-parent-"));
  const dir = fs.mkdtempSync(path.join(parent, "child-"));
  const outsideFile = path.join(parent, "geheim.txt");
  fs.writeFileSync(outsideFile, "darf nicht weg");
  attachmentsRoutes.unlinkAttachmentFile(dir, "../geheim.txt");
  assert.ok(fs.existsSync(outsideFile), "path.basename() muss den Traversal-Anteil abschneiden");
  fs.rmSync(parent, { recursive: true, force: true });
});

// --- Statische Prüfung der server.js-Aufrufstellen -----------------------------------------------

// Seit Welle 3 (M7) stehen die Routen in routes/ und rmm/: der gesamte Server-Quelltext in
// Registrierreihenfolge (test/server-source.js).
const serverSource = require("./test/server-source").serverSource();

function registerRecordTypeBlock(source, table) {
  const re = new RegExp(`registerRecordType\\(app,\\s*\\{[^}]*table:\\s*"${table}"[^}]*\\}\\s*\\);`, "s");
  const m = source.match(re);
  return m ? m[0] : null;
}
function stringField(block, key) {
  const m = new RegExp(`${key}:\\s*"([^"]*)"`).exec(block || "");
  return m ? m[1] : null;
}

// Die fünf registerRecordType()-Typen aus server.js (Spezifikation Runde 3 §4.2) — jede Zeile hier
// ist ein fester Erwartungswert, kein aus server.js abgeleiteter: eine falsche Zeichenkette in
// server.js muss GEGEN diese Werte scheitern, nicht MIT server.js mitlaufen.
const EXPECTED_RECORD_TYPES = [
  { table: "vlans", urlSegment: "vlans", entityType: "vlan", entityLabel: "VLAN", nameField: "vlan_id" },
  { table: "general_devices", urlSegment: "general-devices", entityType: "general_device", entityLabel: "Gerät", nameField: "name" },
  { table: "it_users", urlSegment: "users", entityType: "user", entityLabel: "Benutzer", nameField: "benutzer" },
  { table: "access_credentials", urlSegment: "access-credentials", entityType: "access_credential", entityLabel: "Zugang", nameField: "anwendung" },
  { table: "licenses", urlSegment: "licenses", entityType: "license", entityLabel: "Lizenz", nameField: "produkt" },
];

for (const expected of EXPECTED_RECORD_TYPES) {
  test(`registerRecordType(${expected.table}): urlSegment/entityType/entityLabel/nameField stimmen`, () => {
    const block = registerRecordTypeBlock(serverSource, expected.table);
    assert.ok(block, `registerRecordType(app, { table: "${expected.table}", … }) nicht in server.js gefunden`);
    assert.equal(stringField(block, "urlSegment"), expected.urlSegment);
    assert.equal(stringField(block, "entityType"), expected.entityType);
    assert.equal(stringField(block, "entityLabel"), expected.entityLabel);
    assert.equal(stringField(block, "nameField"), expected.nameField);
  });
}

test("registerRecordType() ruft registerAttachmentRoutes generisch mit urlSegment/entityType/nameField/entityLabel auf", () => {
  // Bindet nicht an eine feste Einrückung, aber an die Struktur: die Parameter-NAMEN
  // urlSegment/entityType (nicht irgendeine Zeichenkette), der ownerLookup baut die Abfrage aus
  // nameField/table zusammen, entityLabel ist der vierte, abschließende Parameter — genau das
  // macht diese eine Aufrufstelle für ALLE fünf Datensatztypen zugleich richtig oder falsch.
  // Fünfter Parameter seit 2026-09-25: Anhänge von Zugängen nur mit dem Recht, Passwörter zu sehen.
  assert.match(
    serverSource,
    /registerAttachmentRoutes\(\s*urlSegment,\s*entityType,\s*\(id\)\s*=>\s*pool\.query\(\s*`SELECT customer_id,\s*\$\{nameField\}\s*AS name FROM\s*\$\{table\}\s*WHERE id = \$1`,\s*\[id\]\s*\)\.then\(\(r\)\s*=>\s*r\.rows\[0\]\s*\|\|\s*null\),\s*entityLabel,\s*\{\s*secretsOnly:\s*table === "access_credentials"\s*\}\s*\);/,
    "registerRecordType() muss registerAttachmentRoutes(urlSegment, entityType, ownerLookup-über-nameField/table, entityLabel) aufrufen"
  );
});

test("purgeDeletedCustomers() räumt Anhänge über RECORD_TYPE_REGISTRY, Dokumente, Assets und Papierkorb-Payloads weg", () => {
  // Kein HTTP-Test möglich (server.js lässt sich nicht laden) — diese Prüfung stellt wenigstens
  // sicher, dass die vier neuen Aufräum-Schleifen (Review Runde 1, Important 1) nicht wieder
  // verschwinden, falls jemand die Funktion anfasst.
  const start = serverSource.indexOf("async function purgeDeletedCustomers()");
  assert.ok(start !== -1, "purgeDeletedCustomers() nicht gefunden");
  const body = serverSource.slice(start, start + 3000);
  assert.match(body, /for \(const rt of (deps\.)?RECORD_TYPE_REGISTRY\)/, "die fünf registerRecordType()-Typen fehlen im Aufräumen");
  assert.match(body, /FROM documents WHERE customer_id = \$1/, "Dokument-Anhänge fehlen im Aufräumen");
  assert.match(body, /FROM assets WHERE customer_id = \$1/, "Asset-Anhänge fehlen im Aufräumen");
  assert.match(body, /FROM record_trash WHERE customer_id = \$1/, "Papierkorb-Payload-Anhänge fehlen im Aufräumen");
  // Seit dem Tiefen-Audit A1 auch die Anhänge der Rack-Geräte eines gelöschten Schranks
  // (payload.children) — deshalb über trash.payloadAttachmentFiles statt payload.attachments.
  assert.match(body, /trash\.payloadAttachmentFiles\(tr\.payload\)/, "die Papierkorb-Dateien (samt Kind-Payloads) fehlen");
  assert.match(body, /attachmentsRoutes\.unlinkAttachmentFile\(UPLOAD_DIR, filename\)/, "die Papierkorb-Dateien werden nicht entfernt");
});
