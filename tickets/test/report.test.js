const { test } = require("node:test");
const assert = require("node:assert/strict");
const { toCsv, validateRange, CSV_HEADER } = require("../lib/report");

test("toCsv: BOM, CRLF, Semikolon-Trenner, Escaping von ; \" und Zeilenumbrüchen", () => {
  const report = {
    tickets: [
      {
        number: 1001, title: 'Server; "Backup" steht',
        entries: [
          { workedOn: "2026-09-21", authorName: "Anna Schmidt", minutes: 30, billable: true, description: "Zeile 1\nZeile 2" },
          { workedOn: "2026-09-21", authorName: "Ben; Keller", minutes: 15, billable: false, description: null },
        ],
      },
    ],
    totals: { minutes: 45, billableMinutes: 30, nonBillableMinutes: 15, entries: 2 },
  };
  const csv = toCsv(report);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.endsWith("\r\n"));
  // Der Zeilenumbruch in der Beschreibung steht in Anführungszeichen und bleibt ein einziger Datensatz.
  const rows = csv.slice(1).split(/\r\n(?=(?:[^"]*"[^"]*")*[^"]*$)/).filter(Boolean);
  assert.equal(rows[0], CSV_HEADER.join(";"));
  assert.equal(rows[1], 'T-1001;"Server; ""Backup"" steht";2026-09-21;Anna Schmidt;"Zeile 1\nZeile 2";30;ja');
  assert.equal(rows[2], 'T-1001;"Server; ""Backup"" steht";2026-09-21;"Ben; Keller";;15;nein');
  assert.equal(rows[3], "Summe;;;;;45;");
  assert.equal(rows[4], "Summe abrechenbar;;;;;30;ja");
  assert.equal(rows[5], "Summe nicht abrechenbar;;;;;15;nein");
  assert.equal(rows.length, 6);
});

test("validateRange: nur echte Tage, Ende nicht vor Anfang", () => {
  assert.equal(validateRange("2026-09-01", "2026-09-30"), null);
  assert.equal(validateRange("2026-09-01", "2026-09-01"), null);
  assert.match(validateRange("2026-09-31", "2026-10-01"), /JJJJ-MM-TT/);
  assert.match(validateRange("2026-09-02", "2026-09-01"), /vor dem Anfang/);
});
