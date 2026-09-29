// Excel-Import (2026-09-29): Überschrift nicht in Zeile 1, Vorlagezeilen mit laufender Nummer,
// mehrere Blätter auf einmal, Netzwerkangaben aus dem Kopfblock des Geräteblatts.
// Braucht exceljs: läuft in scripts/ci.sh im doku-Image (npm ci); im reinen node:24-Lauf ohne
// node_modules wird die Datei übersprungen.
const test = require("node:test");
const assert = require("node:assert/strict");

let ExcelJS = null;
try { ExcelJS = require("exceljs"); } catch { /* ohne node_modules */ }
const needsDeps = { skip: ExcelJS ? false : "exceljs fehlt — läuft im doku-Image" };
const { parseBulkImport, parseWorkbook, _test } = ExcelJS ? require("./bulk-import") : {};

const DEVICE_FIELDS = ["name", "ip_adresse", "geraetetyp", "standort", "mac_adresse", "username", "passwort", "os", "bemerkungen"];
const USER_FIELDS = ["benutzer", "passwort", "email", "geraet", "sonstiges"];
const ACCESS_FIELDS = ["anwendung", "portal", "benutzer", "passwort", "bemerkung", "kundennummer"];
const PROVIDER_FIELDS = ACCESS_FIELDS;
const LICENSE_FIELDS = ["produkt", "lizenz", "ablaufdatum", "sonstiges", "installiert_auf", "bemerkung_user_passwort"];
const TARGETS = {
  "general-devices": DEVICE_FIELDS,
  users: USER_FIELDS,
  providers: PROVIDER_FIELDS,
  "access-credentials": ACCESS_FIELDS,
  licenses: LICENSE_FIELDS,
};

// Nachbau der Kundenvorlage: Geräteblatt mit Netzwerkblock oben, Überschrift in Zeile 12,
// nummerierte Leerzeilen; die übrigen Blätter mit Überschrift in Zeile 2.
async function templateBuffer({ filled = true } = {}) {
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet("Geräte");
  g.getRow(2).values = ["Telefonanlage", "3CX", null, "Domänen", "firma.local", null, null, "SSID", "Passwort"];
  g.getRow(3).values = ["Mailsystem", null, null, "Domänen Admin", "administrator"];
  g.getRow(4).values = ["Azur Connect", null, null, "Passwort Domänen Admin", "geheim"];
  g.getRow(6).values = ["IP Adressbereich", "192.168.10.0/24", null, "Backup", "Veeam"];
  g.getRow(9).values = ["Gateway", "192.168.10.1"];
  g.getRow(12).values = ["IP-Adresse", "Gerätename", "Gerätetyp", "Standort / Host", "Username", "Passwort", "OS", "MAC-Adresse", "Bemerkungen"];
  for (let i = 1; i <= 5; i++) g.getRow(12 + i).values = [String(i)];
  g.getRow(18).values = ["6", "IPMI", "Server", "Serverschrank", "ADMIN", "ADMIN", null, "90:5A:08:00:00:01", "vom hyperv"];
  g.getRow(19).values = [null, null, "Drucker"]; // nur Beispieltyp, kein Gerät
  if (filled) g.getRow(20).values = ["192.168.10.20", "DRUCKER-EG", "Drucker"];
  const u = wb.addWorksheet("Benutzer");
  u.getRow(2).values = ["Benutzer", "Passwort", "E-Mail", "Gerät", "Sonstiges"];
  if (filled) u.getRow(3).values = ["m.muster", "pw1", "m@firma.de", "PC-01", ""];
  const p = wb.addWorksheet("Provider");
  p.getRow(2).values = ["Anbieter", "Benutzername", "Passwort", "Kundennummer", "Sonstiges"];
  const z = wb.addWorksheet("Zugangsdaten");
  z.getRow(2).values = ["Anwendung", "Portal", "Benutzer ", "Passwort", "Bemerkung"];
  if (filled) z.getRow(3).values = ["Microsoft 365", { text: "admin.microsoft.com", hyperlink: "https://admin.microsoft.com" }, "admin@firma.de", "pw2", "-"];
  const l = wb.addWorksheet("Lizenzen");
  l.getRow(2).values = ["Produkt", "Lizenz", "Sontiges", "Installiert auf", "Bemerkung User/ Passwort"];
  if (filled) l.getRow(3).values = ["Office 2021", "XXXXX-1", { richText: [{ text: "Volumen" }, { text: "lizenz" }] }, "PC-01", ""];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test("Einzel-Import Zugänge liest das Blatt „Zugangsdaten“, nicht das erste Blatt", needsDeps, async () => {
  const r = await parseBulkImport(await templateBuffer(), ACCESS_FIELDS, "access-credentials");
  assert.equal(r.sheet, "Zugangsdaten");
  assert.equal(r.headerRow, 2);
  assert.equal(r.rowCount, 1);
  assert.equal(r.rows[0].anwendung, "Microsoft 365");
  assert.equal(r.rows[0].portal, "admin.microsoft.com");
  assert.equal(r.rows[0].bemerkung, "", "„-“ ist ein Platzhalter");
});

test("Einzel-Import Geräte: Überschrift in Zeile 12, nummerierte Vorlagezeilen fallen heraus", needsDeps, async () => {
  const r = await parseBulkImport(await templateBuffer(), DEVICE_FIELDS, "general-devices");
  assert.equal(r.sheet, "Geräte");
  assert.equal(r.headerRow, 12);
  assert.deepEqual(r.rows.map((x) => x.name), ["IPMI", "DRUCKER-EG"]);
  assert.equal(r.rows[0].ip_adresse, "", "laufende Nummer ist keine IP");
  assert.equal(r.rows[0].standort, "Serverschrank");
  assert.equal(r.skipped, 6);
});

test("Gesamt-Import ordnet jedes Blatt zu und liest die Netzwerkangaben", needsDeps, async () => {
  const r = await parseWorkbook(await templateBuffer(), TARGETS);
  assert.deepEqual(r.sections.map((s) => [s.key, s.rows.length]), [
    ["general-devices", 2],
    ["users", 1],
    ["access-credentials", 1],
    ["licenses", 1],
  ]);
  assert.deepEqual(r.skippedSheets, [{ sheet: "Provider", key: "providers", reason: "Keine Einträge" }]);
  assert.equal(r.sections[3].rows[0].sonstiges, "Volumenlizenz");
  assert.deepEqual(r.sections[0].rowNumbers, [18, 20]);
  assert.deepEqual(r.overview, {
    telefonanlage: "3CX",
    domaene: "firma.local",
    domaenen_admin: "administrator",
    domaenen_admin_passwort: "geheim",
    ip_adressbereich: "192.168.10.0/24",
    backup: "Veeam",
    gateway: "192.168.10.1",
  });
});

test("Gesamt-Import einer leeren Vorlage: keine Einträge, jedes Blatt mit Grund", needsDeps, async () => {
  const r = await parseWorkbook(await templateBuffer({ filled: false }), TARGETS);
  assert.deepEqual(r.sections.map((s) => [s.key, s.rows.length]), [["general-devices", 1]]);
  assert.equal(r.skippedSheets.length, 4);
});

test("Zellwerte: Formel, Fehlerwert, Rich-Text, Datum", needsDeps, () => {
  assert.equal(_test.cellText({ formula: "A1", result: 5 }), "5");
  assert.equal(_test.cellText({ error: "#N/A" }), "");
  assert.equal(_test.cellText({ richText: [{ text: "a" }, { text: "b" }] }), "ab");
  assert.equal(_test.cellText(new Date("2026-01-02T00:00:00Z")), "2026-01-02");
  assert.equal(_test.isPlaceholder("12"), true);
  assert.equal(_test.isPlaceholder("PC-12"), false);
});
