const { test } = require("node:test");
const assert = require("node:assert/strict");
const { toCsv, validateRange, CSV_HEADER, groupByActivity, csvCell } = require("../lib/report");

test("toCsv: BOM, CRLF, Semikolon-Trenner, Escaping, gruppiert nach Zeitart mit Summenzeilen", () => {
  const report = {
    tickets: [
      {
        number: 1001, title: 'Server; "Backup" steht',
        entries: [
          { workedOn: "2026-09-21", authorName: "Anna Schmidt", minutes: 30, billable: true, billedMinutes: 30, activityType: "AZ0", activityLabel: "AZ0 – Normale Arbeit", description: "Zeile 1\nZeile 2", location: "vor_ort", subjectName: "SRV-01" },
          { workedOn: "2026-09-21", authorName: "Ben; Keller", minutes: 15, billable: false, billedMinutes: 0, activityType: "AZOB", activityLabel: "AZ ohne Berechnung", description: null, location: "remote" },
        ],
      },
    ],
    totals: { minutes: 45, billableMinutes: 30, nonBillableMinutes: 15, billedMinutes: 30, entries: 2 },
  };
  const csv = toCsv(report);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.endsWith("\r\n"));
  // Der Zeilenumbruch in der Beschreibung steht in Anführungszeichen und bleibt ein einziger Datensatz.
  const rows = csv.slice(1).split(/\r\n(?=(?:[^"]*"[^"]*")*[^"]*$)/).filter(Boolean);
  assert.equal(rows[0], CSV_HEADER.join(";"));
  // Vorletzte Spalte „Kilometer" (leer ohne Reisezeit), letzte „Typ".
  assert.equal(rows[1], 'AZ0;AZ0 – Normale Arbeit;T-1001;"Server; ""Backup"" steht";2026-09-21;Anna Schmidt;SRV-01;Vor-Ort-Service;"Zeile 1\nZeile 2";30;30;abrechenbar;;taetigkeit');
  assert.equal(rows[2], "AZ0;Summe AZ0 – Normale Arbeit;;;;;;;;30;30;abrechenbar;;taetigkeit");
  // Nicht abrechenbar: keine abgerechneten Minuten, Wort „ohne Berechnung".
  assert.equal(rows[3], 'AZOB;AZ ohne Berechnung;T-1001;"Server; ""Backup"" steht";2026-09-21;"Ben; Keller";;Fernwartung;;15;;ohne Berechnung;;taetigkeit');
  assert.equal(rows[4], "AZOB;Summe AZ ohne Berechnung;;;;;;;;15;;ohne Berechnung;;taetigkeit");
  assert.equal(rows[5], "Summe;;;;;;;;;45;30;;;taetigkeit");
  assert.equal(rows[6], "Summe abrechenbar;;;;;;;;;30;30;abrechenbar;;taetigkeit");
  assert.equal(rows[7], "Summe ohne Berechnung;;;;;;;;;15;;ohne Berechnung;;taetigkeit");
  assert.equal(rows.length, 8);
});

test("groupByActivity: Altbestand ohne Zeitart wird zu AZ0 bzw. AZOB", () => {
  const groups = groupByActivity({
    tickets: [{ number: 1, title: "T", entries: [
      { workedOn: "2026-01-02", minutes: 10, billable: true },
      { workedOn: "2026-01-01", minutes: 20, billable: false },
      { workedOn: "2026-01-01", minutes: 5, billable: true },
    ] }],
  });
  assert.deepEqual(groups.map((g) => [g.code, g.minutes, g.billedMinutes]), [["AZ0", 15, 15], ["AZOB", 20, 0]]);
  // Innerhalb der Gruppe nach Datum sortiert.
  assert.deepEqual(groups[0].entries.map((e) => e.workedOn), ["2026-01-01", "2026-01-02"]);
});

test("csvCell: Formelanfänge werden mit ' entschärft, Zahlen bleiben Zahlen", () => {
  assert.equal(csvCell("=HYPERLINK(\"http://x\")"), '"\'=HYPERLINK(""http://x"")"');
  assert.equal(csvCell("+49 731 1234"), "'+49 731 1234");
  assert.equal(csvCell("-Rückruf"), "'-Rückruf");
  assert.equal(csvCell("@SUMME(A1)"), "'@SUMME(A1)");
  assert.equal(csvCell("\tTab"), "'\tTab");
  assert.equal(csvCell("\rCR"), "\"'\rCR\"");
  // Zahlen und zahlenförmige Texte (deutsche Beträge) unverändert.
  assert.equal(csvCell(-15), "-15");
  assert.equal(csvCell("-1,50"), "-1,50");
  assert.equal(csvCell(90), "90");
  assert.equal(csvCell("Fernwartung"), "Fernwartung");
  // Auch im fertigen Export: Beschreibung mit Formel wird entschärft.
  const csv = toCsv({ tickets: [{ number: 1, title: "=1+1", entries: [{ workedOn: "2026-01-01", authorName: "A", minutes: 5, billable: true, description: "=cmd|' /C calc'!A0" }] }], totals: { minutes: 5, billableMinutes: 5, nonBillableMinutes: 0, entries: 1 } });
  assert.ok(csv.includes(";'=1+1;"), csv);
  assert.ok(csv.includes(";'=cmd|' /C calc'!A0;"), csv);
});

test("validateRange: nur echte Tage, Ende nicht vor Anfang", () => {
  assert.equal(validateRange("2026-09-01", "2026-09-30"), null);
  assert.equal(validateRange("2026-09-01", "2026-09-01"), null);
  assert.match(validateRange("2026-09-31", "2026-10-01"), /JJJJ-MM-TT/);
  assert.match(validateRange("2026-09-02", "2026-09-01"), /vor dem Anfang/);
});

test("materialCents rechnet ganzzahlig (kein Gleitkomma-Rundungsfehler)", () => {
  const { materialCents } = require("../lib/report");
  assert.equal(materialCents(1.005, 100), 101);
  assert.equal(materialCents(2, 599), 1198);
  assert.equal(materialCents(0.333, 300), 100);
});
