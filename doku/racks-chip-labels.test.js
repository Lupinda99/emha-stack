// Kurzzeichen auf den Port-Kästchen (Befund 2026-12-20: „RS23“ an der USV, „F0“/„RJ11“ an der FRITZ!Box): Datenprüfung über
// alle Modelle der Bibliothek. Jede Buchse zeigt entweder ein verständliches Kurzzeichen oder gar keins — dann muss sie einen
// Namen für den Tooltip haben.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Lib = require("./public/racks-library");

// Alle Port-Einträge (mit Kurz- oder Langnamen) einer Vorlage, gleich wo sie im Modell stehen.
function portEntries(node, out = []) {
  if (Array.isArray(node)) node.forEach((x) => portEntries(x, out));
  else if (node && typeof node === "object") {
    if (typeof node.sh === "string" || (node.t === "p" && typeof node.n === "string")) out.push(node);
    for (const v of Object.values(node)) if (v && typeof v === "object") portEntries(v, out);
  }
  return out;
}

test("chipLabel: Buchstabe mit Nummer und gängige Wörter bleiben, Abkürzungen fallen weg", () => {
  for (const ok of ["L1", "U2", "S10", "P1", "WAN", "DSL", "USB", "DC", "AC", "HDMI", "LAN", "TAE", "A0", "A3", "1", "24", "52"]) assert.equal(Lib.chipLabel(ok), ok, ok);
  for (const bad of ["RS23", "F0", "F1", "RJ11", "NETZ", "CRIT", "NONC", "EPO", "BATT", "CONS", "ESAT", "EXPA", "RG6S", "NUR", ""]) {
    assert.equal(Lib.chipLabel(bad), "", bad);
  }
});

test("Datenprüfung: alle Modelle zeigen nur verständliche Kurzzeichen, sonst steht ein Name im Tooltip", () => {
  const models = Lib.MODELS;
  assert.ok(models.length > 100, "Bibliothek geladen");
  const shown = new Set();
  const bad = [];
  let entries = 0;
  for (const m of models) {
    for (const e of portEntries(m)) {
      entries++;
      const label = Lib.chipLabel(e.sh);
      if (label) shown.add(label.toUpperCase());
      else if (!String(e.n || "").trim()) bad.push(`${m.id}: Buchse „${e.sh || "?"}“ ohne Kurzzeichen und ohne Namen`);
    }
  }
  assert.ok(entries > 500, `Port-Einträge gefunden (${entries})`);
  assert.deepEqual(bad, []);
  for (const label of shown) assert.ok(/^(?:[ALUSP]\d{1,2}|\d{1,3})$/.test(label) || Lib.CHIP_WORDS.has(label), `unverständliches Kurzzeichen ${label}`);
  for (const gone of ["RS23", "F0", "F1", "RJ11", "NETZ", "CRIT", "NONC"]) assert.ok(!shown.has(gone), `${gone} darf nicht mehr erscheinen`);
});
