const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildEntries, buildTextEntries, buildCableEntries, MAX_ENTRIES, displayValue } = require("../lib/labelEntries");

test("text type requires a title, subtitle optional", () => {
  const out = buildEntries("text", [{ title: "Switch-01", subtitle: "Serverraum" }, { title: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, "Switch-01");
  assert.equal(out[0].qrContent, "Switch-01 - Serverraum");
});

test("url type skips non-http(s) urls", () => {
  const out = buildEntries("url", [{ url: "https://emha.app" }, { url: "javascript:alert(1)" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].qrContent, "https://emha.app");
});

test("wifi type builds a WIFI: qr payload", () => {
  const out = buildEntries("wifi", [{ ssid: "Office", password: "secret", encryption: "WPA" }]);
  assert.equal(out.length, 1);
  assert.match(out[0].qrContent, /^WIFI:T:WPA;S:Office;P:secret;;$/);
});

test("vcard type requires a name", () => {
  const out = buildEntries("vcard", [{ name: "" }, { name: "Max" }]);
  assert.equal(out.length, 1);
  assert.match(out[0].qrContent, /FN:Max/);
});

test("caps at MAX_ENTRIES rows", () => {
  const rows = Array.from({ length: MAX_ENTRIES + 50 }, (_, i) => ({ title: `T${i}` }));
  const out = buildEntries("text", rows);
  assert.equal(out.length, MAX_ENTRIES);
});

// A7-Audit ("ehrliche Mengenmeldung"): der Cap und das Überspringen ungültiger Zeilen dürfen nicht
// mehr lautlos sein. Die Metadaten hängen als Eigenschaften am zurückgegebenen Array (kein Bruch
// bestehender .length/[i]-Aufrufer).
test("meldet totalRows und truncated=true, wenn mehr als MAX_ENTRIES Zeilen gesendet wurden", () => {
  const rows = Array.from({ length: MAX_ENTRIES + 50 }, (_, i) => ({ title: `T${i}` }));
  const out = buildEntries("text", rows);
  assert.equal(out.totalRows, MAX_ENTRIES + 50);
  assert.equal(out.truncated, true);
});

test("truncated=false und totalRows=length, wenn alle Zeilen innerhalb des Limits liegen", () => {
  const out = buildEntries("text", [{ title: "A" }, { title: "B" }]);
  assert.equal(out.totalRows, 2);
  assert.equal(out.truncated, false);
  assert.equal(out.skipped, 0);
});

test("zählt übersprungene (ungültige) Zeilen in .skipped, ohne sie stillschweigend zu verlieren", () => {
  const out = buildEntries("vcard", [{ name: "Max" }, { name: "" }, { name: "" }, { name: "Anna" }]);
  assert.equal(out.length, 2);
  assert.equal(out.skipped, 2);
  assert.equal(out.totalRows, 4);
});

test("unknown type falls back to text behavior", () => {
  const out = buildEntries("bogus", [{ title: "X" }]);
  assert.equal(out.length, 1);
});

test("asset type requires inventarnummer, folds bezeichnung+eigentuemer into title/subtitle", () => {
  const out = buildEntries("asset", [
    { inventarnummer: "INV-042", bezeichnung: "Laptop Dell", eigentuemer: "M. Muster" },
    { inventarnummer: "" },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, "Laptop Dell");
  assert.equal(out[0].subtitle, "Inv.-Nr. INV-042 · Eigentum: M. Muster");
  assert.equal(out[0].qrContent, "INV-042");
});

test("asset type falls back to inventarnummer as title when bezeichnung is empty", () => {
  const out = buildEntries("asset", [{ inventarnummer: "INV-1" }]);
  assert.equal(out[0].title, "INV-1");
  assert.equal(out[0].subtitle, "");
});

test("serial type requires seriennummer", () => {
  const out = buildEntries("serial", [{ seriennummer: "SN123", geraet: "Switch" }, { seriennummer: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, "Switch");
  assert.equal(out[0].subtitle, "S/N: SN123");
  assert.equal(out[0].qrContent, "SN123");
});

// "Aus doku übernehmen" (Paket C, 2026-09-24) füllt neben inventarnummer/seriennummer optional
// einen Deep-Link auf das Gerät in doku — der Code soll auf den Datensatz zeigen, nicht bloß den
// Text der Nummer tragen. Titel/Zusatz bleiben unverändert (die sichtbare Beschriftung), nur der
// QR-Inhalt wird überschrieben.
test("asset type: qrContent überschreibt die Inventarnummer im Code, wenn gesetzt (Deep-Link)", () => {
  const out = buildEntries("asset", [
    { inventarnummer: "INV-042", bezeichnung: "Laptop Dell", qrContent: "https://doku.example.test/?customer=c-1&device=2#/geraet" },
  ]);
  assert.equal(out[0].title, "Laptop Dell");
  assert.equal(out[0].subtitle, "Inv.-Nr. INV-042");
  assert.equal(out[0].qrContent, "https://doku.example.test/?customer=c-1&device=2#/geraet");
});

test("asset type: ohne qrContent bleibt es wie bisher bei der Inventarnummer im Code", () => {
  const out = buildEntries("asset", [{ inventarnummer: "INV-1", qrContent: "" }]);
  assert.equal(out[0].qrContent, "INV-1");
});

test("serial type: qrContent überschreibt die Seriennummer im Code, wenn gesetzt (Deep-Link)", () => {
  const out = buildEntries("serial", [
    { seriennummer: "SN123", geraet: "Switch", qrContent: "https://doku.example.test/?customer=c-1#/geraete" },
  ]);
  assert.equal(out[0].subtitle, "S/N: SN123");
  assert.equal(out[0].qrContent, "https://doku.example.test/?customer=c-1#/geraete");
});

test("buildTextEntries: device needs hostname, ip optional", () => {
  const out = buildTextEntries("device", [{ hostname: "srv-01", ip: "10.0.0.5" }, { hostname: "" }]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].lines, ["srv-01", "10.0.0.5"]);
});

test("buildTextEntries: socket needs doseNr, patchport/raum optional", () => {
  const out = buildTextEntries("socket", [{ doseNr: "D-12", patchport: "3", raum: "2.14" }]);
  assert.deepEqual(out[0].lines, ["D-12", "Patchfeld: 3", "Raum: 2.14"]);
});

test("buildTextEntries: shelf needs code", () => {
  const out = buildTextEntries("shelf", [{ code: "R3-B2", beschreibung: "Netzwerkkabel" }, { code: "" }]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].lines, ["R3-B2", "Netzwerkkabel"]);
});

test("buildCableEntries requires von and/or nach, defaults to wrap layout", () => {
  const out = buildCableEntries([{ von: "SW1/P1", nach: "Dose 12" }, { von: "", nach: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].label, "SW1/P1 -> Dose 12");
  assert.equal(out[0].layout, "wrap");
});

test("buildCableEntries accepts a single side and the flag layout", () => {
  const out = buildCableEntries([{ von: "SW1/P1", layout: "flag" }]);
  assert.equal(out[0].label, "SW1/P1");
  assert.equal(out[0].layout, "flag");
});

test("buildTextEntries meldet totalRows/skipped genauso wie buildEntries", () => {
  const out = buildTextEntries("device", [{ hostname: "srv-01" }, { hostname: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out.totalRows, 2);
  assert.equal(out.skipped, 1);
  assert.equal(out.truncated, false);
});

test("buildCableEntries meldet totalRows/skipped genauso wie buildEntries", () => {
  const out = buildCableEntries([{ von: "SW1/P1" }, { von: "", nach: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out.totalRows, 2);
  assert.equal(out.skipped, 1);
});

// Druckprotokoll (lib/printLog.js, S4/A7 "Druckprotokoll je Kunde"): displayValue liest die
// Kurzkennung anhand der FORM des aufgelösten Eintrags, nicht anhand eines Typnamens.
test("displayValue: QR-Typen liefern title, Text-Typen die erste Zeile, Kabel das label", () => {
  const [qr] = buildEntries("asset", [{ inventarnummer: "INV-1", bezeichnung: "Laptop" }]);
  assert.equal(displayValue(qr), "Laptop");
  const [text] = buildTextEntries("device", [{ hostname: "srv-01", ip: "10.0.0.1" }]);
  assert.equal(displayValue(text), "srv-01");
  const [cable] = buildCableEntries([{ von: "SW1/P1", nach: "Dose 12" }]);
  assert.equal(displayValue(cable), "SW1/P1 -> Dose 12");
});

test("displayValue: leerer/unbekannter Eintrag liefert einen leeren String, nie einen Fehler", () => {
  assert.equal(displayValue(null), "");
  assert.equal(displayValue(undefined), "");
  assert.equal(displayValue({}), "");
});
