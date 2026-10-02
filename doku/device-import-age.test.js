"use strict";
// Anschaffungsdatum in den Importen (Paket rl-suche-bericht, Migration 073): Excel-Spalte,
// Windows-Export, RMM-CSV und das Zusammenführen mehrerer Quellen. Nur beim Neuanlegen — der
// Abgleich eines vorhandenen Geräts ändert das Datum nicht (Entscheidung im Bericht).
const { test } = require("node:test");
const assert = require("node:assert/strict");

let ExcelJS = null;
try { ExcelJS = require("exceljs"); } catch { /* ohne node_modules */ }
let csvParse = null;
try { csvParse = require("csv-parse/sync"); } catch { /* ohne node_modules */ }
const needsDeps = { skip: ExcelJS ? false : "exceljs fehlt — läuft im doku-Image" };
const needsCsv = { skip: csvParse ? false : "csv-parse fehlt — läuft im doku-Image" };

const { parseWindowsExport, mergeDeviceSources } = require("./windows-import");
const { importDate } = require("./lib/import-date");

const DEVICE_FIELDS = ["name", "ip_adresse", "geraetetyp", "standort", "mac_adresse", "username", "passwort", "os", "bemerkungen", "warranty_until", "anschaffungsdatum"];

test("Excel-Import: Spalte „Anschaffungsdatum“ und „Kaufdatum“ landen im Feld", needsDeps, async () => {
  const { parseBulkImport } = require("./bulk-import");
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet("Geräte");
  g.getRow(1).values = ["IP-Adresse", "Gerätename", "Gerätetyp", "Anschaffungsdatum"];
  g.getRow(2).values = ["10.0.0.5", "PC-01", "Notebook", "03.05.2021"];
  g.getRow(3).values = ["10.0.0.6", "PC-02", "Notebook", new Date(Date.UTC(2019, 0, 15))];
  const r = await parseBulkImport(Buffer.from(await wb.xlsx.writeBuffer()), DEVICE_FIELDS, "general-devices");
  assert.deepEqual(r.rows.map((x) => [x.name, x.anschaffungsdatum]), [["PC-01", "03.05.2021"], ["PC-02", "2019-01-15"]]);
  const kauf = new ExcelJS.Workbook();
  const k = kauf.addWorksheet("Geräte");
  k.getRow(1).values = ["Gerätename", "IP-Adresse", "Kaufdatum"];
  k.getRow(2).values = ["PC-03", "10.0.0.7", "2020-02-02"];
  const r2 = await parseBulkImport(Buffer.from(await kauf.xlsx.writeBuffer()), DEVICE_FIELDS, "general-devices");
  assert.equal(r2.rows[0].anschaffungsdatum, "2020-02-02");
});

test("importDate: gültige Daten als ISO, alles andere leer (ein Import bricht nicht an einem Datum ab)", () => {
  assert.equal(importDate("03.05.2021"), "2021-05-03");
  assert.equal(importDate("2021-05-03"), "2021-05-03");
  assert.equal(importDate("2021-02-30"), "");
  assert.equal(importDate("bald"), "");
  assert.equal(importDate(undefined), "");
});

function windowsExport(server) {
  return Buffer.from(JSON.stringify({ scriptVersion: 3, server: { hostname: "DC01", os: "Windows Server 2022", ipAddresses: ["10.0.1.10"], macAddresses: [], ...server }, users: [], computers: [], vms: [], printers: [], dhcpReservations: [], dnsRecords: [] }));
}

test("Windows-Export: purchaseDate des Collectors wird zum Anschaffungsdatum, Ungültiges bleibt leer", () => {
  assert.equal(parseWindowsExport(windowsExport({ purchaseDate: "2022-03-01" })).server.anschaffungsdatum, "2022-03-01");
  assert.equal(parseWindowsExport(windowsExport({ purchaseDate: "01.03.2022" })).server.anschaffungsdatum, "2022-03-01");
  assert.equal(parseWindowsExport(windowsExport({ purchaseDate: "2022-13-01" })).server.anschaffungsdatum, "");
  assert.equal(parseWindowsExport(windowsExport({})).server.anschaffungsdatum, "");
});

test("RMM-CSV: Spalte Kaufdatum/Anschaffungsdatum wird gelesen", needsCsv, () => {
  const { parseRmmExport } = require("./rmm-import");
  const csv = "Anzeigename;IPv4-Adressen;Mac-Adressen;Kaufdatum\nPC-01;10.0.0.5;AA:BB:CC:DD:EE:01;2020-06-30\nPC-02;10.0.0.6;AA:BB:CC:DD:EE:02;kaputt\nPC-03;10.0.0.7;AA:BB:CC:DD:EE:03;\n";
  const r = parseRmmExport(Buffer.from(csv));
  const list = r.devices || r;
  assert.deepEqual(list.map((d) => [d.name, d.anschaffungsdatum]), [["PC-01", "2020-06-30"], ["PC-02", ""], ["PC-03", ""]]);
});

test("Quellen zusammenführen: das Anschaffungsdatum bleibt, die erste Quelle mit Datum gewinnt", () => {
  const rows = mergeDeviceSources([
    { label: "Server", items: [{ name: "DC01", ip_adresse: "10.0.1.10", mac_adresse: "", os: "", geraetetyp: "Server", bemerkungen: "", anschaffungsdatum: "" }] },
    { label: "RMM", items: [{ name: "dc01", ip_adresse: "", mac_adresse: "", macList: [], os: "", geraetetyp: "", standort: "", bemerkungen: "", anschaffungsdatum: "2021-01-01" }] },
  ]);
  const dc = rows.find((x) => x.name === "DC01");
  assert.ok(dc, "Zeile vorhanden");
  assert.equal(dc.anschaffungsdatum, "2021-01-01");
});
