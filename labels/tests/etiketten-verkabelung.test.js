"use strict";
// Etiketten aus der Verkabelung (2026-12-25): Kabel mit Nummer, zwei Stück je Kabel, nur die Nummer,
// Kabel/Dosen bis 1000 Zeilen, Patchfeld mit eigenen Aufdrucken, CSV-Spalte Nummer, Adresse aus doku.
// Alle Namen und Nummern erfunden.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const PDFDocument = require("pdfkit");
const { buildCableEntries, buildTextEntries, buildEntries, displayValue, MAX_ENTRIES, MAX_ENTRIES_LONG, maxEntriesFor } = require("../lib/labelEntries");
const { buildPatchPorts, MAX_PORTS, MAX_LABEL_LEN } = require("../lib/patchStrip");
const { measureCableLengthMm, measureTapeLengthMm, measureTextLengthMm, renderQrCell, renderCable, renderTapePdf, renderTextCell, fitPatchLabels, renderPatchStripPdf } = require("../lib/pdfRender");
const { getFormat } = require("../lib/formats");
const { parseCsvRows } = require("../lib/csvImport");
const { buildZplDocument } = require("../lib/zpl");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// --- buildCableEntries -------------------------------------------------------
test("Kabel mit Nummer: nr und Text, Zeilen ohne Nummer behalten die alte Form", () => {
  const out = buildCableEntries([{ nr: "107", von: "PF1/7", nach: "SW1/7" }, { von: "A", nach: "B" }]);
  assert.deepEqual([...out], [{ nr: "107", label: "PF1/7 -> SW1/7", layout: "wrap" }, { label: "A -> B", layout: "wrap" }]);
});

test("Kabel: eine Zeile mit nur einer Nummer ist gültig, eine ganz leere nicht", () => {
  const out = buildCableEntries([{ nr: "9" }, { nr: "", von: "", nach: "" }]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { nr: "9", label: "", layout: "wrap" });
  assert.equal(out.skipped, 1);
});

test("Kabel: die Nummer wird auf 20 Zeichen begrenzt und getrimmt", () => {
  const [e] = buildCableEntries([{ nr: `  ${"7".repeat(30)}  `, von: "A" }]);
  assert.equal(e.nr, "7".repeat(20));
});

test("Kabel: zwei Stück je Kabel — das zweite nennt die andere Richtung", () => {
  const out = buildCableEntries([{ nr: "107", von: "PF1/7", nach: "SW1/7", layout: "flag" }], { copies: 2 });
  assert.deepEqual([...out].map((e) => e.label), ["PF1/7 -> SW1/7", "SW1/7 -> PF1/7"]);
  assert.ok(out.every((e) => e.nr === "107" && e.layout === "flag"));
  assert.equal(out.totalRows, 1, "gezählt werden Zeilen, nicht Etiketten");
});

test("Kabel: zwei Stück bei nur einem Ende — derselbe Text zweimal; ohne copies bleibt es bei einem", () => {
  assert.deepEqual([...buildCableEntries([{ von: "PC Empfang" }], { copies: 2 })].map((e) => e.label), ["PC Empfang", "PC Empfang"]);
  assert.equal(buildCableEntries([{ von: "A", nach: "B" }], { copies: 1 }).length, 1);
  assert.equal(buildCableEntries([{ von: "A", nach: "B" }], { copies: "zwei" }).length, 1);
  assert.equal(buildCableEntries([{ von: "A", nach: "B" }]).length, 1);
});

test("Kabel: nur die Nummer drucken lässt den Text weg, Zeilen ohne Nummer bleiben wie bisher", () => {
  const out = buildCableEntries([{ nr: "12", von: "A", nach: "B" }, { von: "C", nach: "D" }], { onlyNumber: true });
  assert.deepEqual([...out], [{ nr: "12", label: "", layout: "wrap" }, { label: "C -> D", layout: "wrap" }]);
  assert.equal(out.skipped, 0);
});

test("Kabel und Dosen: bis 1000 Zeilen, alles andere bei 200; die Meldung nennt die Zahlen", () => {
  assert.equal(MAX_ENTRIES, 200);
  assert.equal(MAX_ENTRIES_LONG, 1000);
  assert.equal(maxEntriesFor("cable"), 1000);
  assert.equal(maxEntriesFor("socket"), 1000);
  assert.equal(maxEntriesFor("device"), 200);
  const rows = Array.from({ length: 1100 }, (_, i) => ({ von: `K${i}` }));
  const cables = buildCableEntries(rows);
  assert.equal(cables.length, 1000);
  assert.equal(cables.totalRows, 1100);
  assert.equal(cables.truncated, true);
  const sockets = buildTextEntries("socket", Array.from({ length: 1000 }, (_, i) => ({ doseNr: `D${i}` })));
  assert.equal(sockets.length, 1000);
  assert.equal(sockets.truncated, false);
  const devices = buildTextEntries("device", Array.from({ length: 300 }, (_, i) => ({ hostname: `H${i}` })));
  assert.equal(devices.length, 200);
  assert.equal(devices.truncated, true);
  assert.equal(buildEntries("text", Array.from({ length: 300 }, (_, i) => ({ title: `T${i}` }))).length, 200);
});

test("Druckprotokoll: Kabel mit Nummer meldet nur die Nummer, nie die Enden", () => {
  const [withNr] = buildCableEntries([{ nr: "107", von: "PF1/7", nach: "SW1/7" }]);
  assert.equal(displayValue(withNr), "Nr. 107");
  const [plain] = buildCableEntries([{ von: "PF1/7", nach: "SW1/7" }]);
  assert.equal(displayValue(plain), "PF1/7 -> SW1/7");
});

// --- Darstellung ---------------------------------------------------------------
// Seitenzahl aus dem fertigen PDF (die Bänder zählen ihre Seiten nicht selbst).
function pageCount(doc) {
  return new Promise((resolve) => {
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve((Buffer.concat(chunks).toString("latin1").match(/\/Type \/Page\b/g) || []).length));
    doc.end();
  });
}

test("Kabel-Etikett mit Nummer: jede Bandbreite und beide Bauformen erzeugen genau eine Seite je Etikett", async () => {
  for (const w of [3.5, 6, 9, 12, 18, 24, 36, 62]) {
    const format = getFormat(`ptouch-${String(w).replace(".", "_")}`) || { kind: "tape", tapeWidth: w };
    const items = [
      { nr: "107", label: "PF1/7 -> SW1/7", layout: "wrap" },
      { nr: "107", label: "", layout: "wrap" },
      { nr: "12345678901234567890", label: "SW10/48 -> Büro Empfang Drucker", layout: "flag" },
      { label: "PF1/7 -> SW1/7", layout: "wrap" },
      { label: "PF1/7 -> SW1/7", layout: "flag" },
    ];
    const measure = new PDFDocument();
    const doc = renderTapePdf(format, items, (it) => measureCableLengthMm(measure, it, format.tapeWidth), (d, x, y, ww, hh, it) => renderCable(d, x, y, ww, hh, it));
    assert.equal(await pageCount(doc), items.length, `Band ${w} mm: eine Seite je Etikett, kein Überlauf auf eine Folgeseite`);
  }
});

test("Dose, Gerät, Lagerplatz: ein bis drei Zeilen bleiben auf jedem Band und jedem Einzeletikett auf ihrer einen Seite und im Rand", async () => {
  const cases = [["1.04"], ["srv-01", "10.10.0.3"], ["1.04", "Patchfeld: Patchfeld Büro 1. OG/7", "Raum: Büro 1. OG"]];
  const boxes = [3.5, 6, 9, 12, 18, 24, 36, 62].map((w) => ({ kind: "tape", tapeWidth: w }));
  for (const format of boxes) {
    const measure = new PDFDocument();
    const drawn = [];
    const doc = renderTapePdf(format, cases, (it) => measureTextLengthMm(measure, it, format.tapeWidth), (d, x, y, ww, hh, it) => {
      const text = d.text;
      d.text = function (str, tx, ty, o) {
        // Oberkante der Großbuchstaben und Unterlänge in der Zeile (Helvetica: beide im Verhältnis zur Schriftgröße).
        drawn.push({ str, right: tx + this.widthOfString(str), top: ty, bottom: ty + this._fontSize * 0.92, w: ww, h: hh, size: this._fontSize });
        return text.call(this, str, tx, ty, o);
      };
      renderTextCell(d, x, y, ww, hh, it);
      d.text = text;
    });
    assert.equal(await pageCount(doc), cases.length, `Band ${format.tapeWidth} mm: eine Seite je Etikett`);
    assert.equal(drawn.length, 6, "jede Zeile steht drauf");
    for (const t of drawn) {
      assert.ok(t.top >= -0.1 && t.bottom <= t.h + 0.1, `Band ${format.tapeWidth} mm: „${t.str}“ ragt nicht heraus (${JSON.stringify(t)})`);
      assert.ok(t.right <= t.w + 1, `Band ${format.tapeWidth} mm: „${t.str}“ ist nicht zu breit (${JSON.stringify(t)})`);
      assert.ok(t.size >= 4.9, `Band ${format.tapeWidth} mm: „${t.str}“ bleibt lesbar`);
    }
  }
});

test("Code-Etikett mit Titel und Zusatz: auch auf schmalem Band genau eine Seite je Etikett", async () => {
  for (const tapeWidth of [3.5, 6, 9, 12, 24]) {
    const measure = new PDFDocument();
    const items = [{ title: "NB-MUSTER", subtitle: "INV-000123" }, { title: "NB-MUSTER" }];
    const doc = renderTapePdf({ kind: "tape", tapeWidth }, items, (it) => measureTapeLengthMm(measure, it, tapeWidth), (d, x, y, w, h, it) => renderQrCell(d, x, y, w, h, it));
    assert.equal(await pageCount(doc), items.length, `Band ${tapeWidth} mm`);
  }
});

test("Kabel-Etikett mit Nummer ist nicht kürzer als der Text; alte Zeilen messen wie zuvor", () => {
  const doc = new PDFDocument();
  const withNr = measureCableLengthMm(doc, { nr: "107", label: "PF1/7 -> SW1/7", layout: "wrap" }, 12);
  const plain = measureCableLengthMm(doc, { label: "PF1/7 -> SW1/7", layout: "wrap" }, 12);
  assert.ok(withNr >= 12 * 4 && plain >= 12 * 4);
  const onlyNr = measureCableLengthMm(doc, { nr: "107", label: "", layout: "wrap" }, 12);
  assert.ok(onlyNr <= withNr, "nur die Nummer braucht nicht mehr Länge als Nummer plus Text");
  const flag = measureCableLengthMm(doc, { nr: "107", label: "PF1/7 -> SW1/7", layout: "flag" }, 12);
  assert.ok(flag > 0);
});

// --- Patchfeld ----------------------------------------------------------------------
test("Patchfeld: eigene Aufdrucke ersetzen Präfix und Zählung, leere Zeilen bleiben als freier Platz", () => {
  const r = buildPatchPorts({ prefix: "X", portStart: 5, portCount: 50, spacingMm: 12.5, labels: ["1.04", "  Kamera ", "", 7] });
  assert.deepEqual(r.ports, ["1.04", "Kamera", "", "7"]);
  assert.equal(r.custom, true);
  assert.equal(r.spacingMm, 12.5);
});

test("Patchfeld: höchstens 96 Aufdrucke je 20 Zeichen, Zeilenumbrüche werden Leerzeichen", () => {
  const r = buildPatchPorts({ labels: Array.from({ length: 120 }, (_, i) => `P${i}`) });
  assert.equal(r.ports.length, MAX_PORTS);
  assert.equal(r.truncated, true);
  const long = buildPatchPorts({ labels: ["a".repeat(40), "ein\nUmbruch"] });
  assert.equal(long.ports[0].length, MAX_LABEL_LEN);
  assert.equal(long.ports[1], "ein Umbruch");
});

test("Patchfeld: ohne labels (oder eine leere Liste) bleibt es bei Präfix und laufender Nummer", () => {
  assert.deepEqual(buildPatchPorts({ prefix: "P", portStart: 1, portCount: 3, spacingMm: 12.5 }).ports, ["P1", "P2", "P3"]);
  assert.equal(buildPatchPorts({ portCount: 2, labels: [] }).custom, false);
  assert.equal(buildPatchPorts({ portCount: 2, labels: "kein array" }).custom, false);
});

test("Patchfeld: eine Schriftgröße für alle, nie unter 6 pt — sonst sagt fitPatchLabels den nötigen Portabstand", () => {
  const format = { kind: "tape", tapeWidth: 12 };
  const ok = fitPatchLabels(format, ["1.04", "Kamera 2"], 12.5);
  assert.equal(ok.fits, true);
  assert.ok(ok.fontSize >= 6);
  const tight = fitPatchLabels(format, ["Empfang Drucker XL"], 12.5);
  assert.equal(tight.fits, false);
  assert.equal(tight.longest, "Empfang Drucker XL");
  assert.ok(tight.neededSpacingMm > 12.5, "nötiger Abstand ist größer als der gewählte");
  const again = fitPatchLabels(format, ["Empfang Drucker XL"], tight.neededSpacingMm);
  assert.equal(again.fits, true, "mit dem genannten Abstand passt es");
});

test("Patchfeld mit eigenen Aufdrucken: eine Seite, so breit wie Ports mal Abstand", async () => {
  const format = { kind: "tape", tapeWidth: 12 };
  const ports = ["1.01", "1.02", "", "Kamera"];
  const doc = renderPatchStripPdf(format, ports, 12.5, { fontSize: fitPatchLabels(format, ports, 12.5).fontSize });
  assert.equal(await pageCount(doc), 1);
});

// --- CSV ---------------------------------------------------------------------------------
test("CSV: „Nummer“, „Kabelnummer“ und „Nr.“ gelten als Kopfzeile", () => {
  for (const head of ["Nummer", "Kabelnummer", "Nr.", "Nr"]) {
    const { headers, rows } = parseCsvRows(`${head},Von,Nach\n107,PF1/7,SW1/7`);
    assert.deepEqual(headers, [head, "Von", "Nach"], head);
    assert.deepEqual(rows, [["107", "PF1/7", "SW1/7"]]);
  }
});

test("CSV: bis 1000 Datenzeilen kommen an, die Zahl dahinter wird gemeldet", () => {
  const csv = "Nummer\n" + Array.from({ length: 1005 }, (_, i) => String(i)).join("\n");
  const r = parseCsvRows(csv);
  assert.equal(r.rows.length, 1000);
  assert.equal(r.totalRows, 1005);
  assert.equal(r.truncated, true);
});

// --- ZPL: Kabel gibt es nur auf Endlosband, ZPL nur auf Einzeletiketten -------------------
test("Kabel-Etikett und ZPL schließen sich aus: Server lehnt beide Wege ab", () => {
  const src = read("server.js");
  // Sehr viele PNG sprengten das Zeitlimit; die Dateinamen (page-%03d) sortieren zudem nur bis 999 richtig.
  const most = Number(/MAX_PNG_LABELS = (\d+)/.exec(src)[1]);
  assert.ok(most >= 2 * MAX_ENTRIES && most < 1000);
  assert.match(src, /Kabel-Etiketten benötigen ein Endlosband-Format/);
  assert.match(src, /outputFormat === "zpl" && format\.kind !== "single"/);
  // und ZPL-Text selbst bleibt für Text-Etiketten (Dose) unberührt
  const zpl = buildZplDocument({ label: { width: 54, height: 25 } }, [{ lines: ["1.04", "Patchfeld: PF1/7"] }], "text");
  assert.match(zpl, /1\.04/);
});

// --- Adresse aus doku (Oberfläche) ----------------------------------------------------------------
const appJs = read("public/app.js");
function urlParser(search) {
  const start = appJs.indexOf("const DOKU_CABLING_TYPES");
  const mid = appJs.indexOf("function dokuParamsFromUrl");
  const end = appJs.indexOf("// Nach dem Übernehmen der Adresse");
  assert.ok(start > 0 && mid > start && end > mid, "Quellstellen gefunden");
  const consts = appJs.slice(start, appJs.indexOf("let dokuLoadedDevices")); // DOKU_CABLING_TYPES, DOKU_ART_TO_TYPE …
  const fn = appJs.slice(mid, end);
  return new Function("location", `${consts}\n${fn}\nreturn dokuParamsFromUrl();`)({ search });
}

test("Adresse: art und schrank werden gelesen, alles andere ist ein Hinweis", () => {
  const ok = urlParser("?doku=c-1&art=kabel&schrank=3,7");
  assert.deepEqual([ok.centralId, ok.type, ok.rackIds, ok.hints], ["c-1", "cable", [3, 7], []]);
  assert.equal(urlParser("?doku=c-1&art=dosen").type, "socket");
  assert.equal(urlParser("?doku=c-1&art=PATCHFELD").type, "patch");
  assert.equal(urlParser("?doku=c-1&art=kabel").rackIds, null, "leer = alle Schränke");
  const bad = urlParser("?doku=c-1&art=blub&schrank=3");
  assert.equal(bad.type, null);
  assert.equal(bad.rackIds, null);
  assert.match(bad.hints[0], /gibt es nicht/);
  const badRack = urlParser("?doku=c-1&art=kabel&schrank=x,3,-1,2.5,3");
  assert.deepEqual(badRack.rackIds, [3]);
  assert.match(badRack.hints[0], /ungültig/);
  assert.equal(urlParser("?doku=c-1&art=kabel&schrank=abc").rackIds, null);
  assert.equal(urlParser("?art=kabel"), null, "ohne Kunden nichts");
  // Aus der Planliste: nur die geplanten Kabel.
  assert.equal(ok.planned, false);
  assert.equal(urlParser("?doku=c-1&art=kabel&schrank=&geplant=1").planned, true);
  assert.equal(urlParser("?doku=c-1&art=dosen&geplant=1").planned, false);
  const old = urlParser("?doku=c-1&devices=g1,r2");
  assert.deepEqual([old.type, old.deviceIds], [null, ["g1", "r2"]]);
});

test("Adresse: nach dem Übernehmen verschwinden doku, devices, art, schrank und geplant — customer bleibt", () => {
  const start = appJs.indexOf("function consumeDokuUrlParams");
  const fn = appJs.slice(start, appJs.indexOf("function populateDokuCustomerSelect"));
  let replaced = null;
  new Function("location", "history", `${fn}\nconsumeDokuUrlParams();`)(
    { search: "?doku=c-1&art=kabel&schrank=3&geplant=1&customer=c-1&x=1", pathname: "/", hash: "#a" },
    { replaceState: (_s, _t, url) => (replaced = url) }
  );
  assert.equal(replaced, "/?customer=c-1&x=1#a");
});

test("Oberfläche: Zeilen der Auswahl maskieren alles aus fremden Daten", () => {
  const start = appJs.indexOf("function dokuRestHtml");
  const end = appJs.indexOf("function dokuOutletText");
  const escapeHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const { dokuCableHtml, dokuRestHtml } = new Function("escapeHtml", `${appJs.slice(start, end)}\nreturn { dokuCableHtml, dokuRestHtml };`)(escapeHtml);
  const evil = '<img src=x onerror=alert(1)>';
  const html = dokuCableHtml({ no: evil, from: evil, to: evil, type: evil, length: evil, color: evil, planned: true }) + dokuRestHtml([evil, evil]);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<strong>geplant<\/strong>/, "geplant steht als Wort da");
});

test("Oberfläche: Übernehmen aus doku — Schrank, Suche, Alle/Keine, nur mit Nummer, nur geplante, Patchfeld genau eines", () => {
  const html = read("public/index.html");
  for (const id of ["doku-rack-select", "doku-search", "doku-none-btn", "doku-only-numbered", "doku-only-planned", "cable-copies", "cable-only-number", "patch-custom", "patch-labels"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  // Das Fenster steht außerhalb der Zeilenliste, sonst wäre es beim Patchfeld-Streifen unsichtbar.
  assert.ok(html.indexOf('id="doku-import-panel"') < html.indexOf('id="rows-wrap"'));
  assert.match(appJs, /type="radio" name="doku-panel"/);
  assert.match(appJs, /cableCopiesSelect\.value = "2"/);
  // Vorgabe für Kabel und Patchfeld ist ein Band, das es gibt.
  const tape = /const DEFAULT_TAPE = "([^"]+)"/.exec(appJs)[1];
  assert.equal(getFormat(tape).kind, "tape");
});

test("Dose: „Patchfeld“ steht nur einmal da, wenn das Patchfeld schon so heißt", () => {
  const out = buildTextEntries("socket", [{ doseNr: "1.04", patchport: "Patchfeld Büro/7", raum: "Büro" }, { doseNr: "1.05", patchport: "PF1/8" }]);
  assert.deepEqual(out.map((e) => e.lines), [["1.04", "Patchfeld Büro/7", "Raum: Büro"], ["1.05", "Patchfeld: PF1/8"]]);
});
