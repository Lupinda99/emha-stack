"use strict";
// Strg+K-Palette (Paket rl-suche-bericht): die Antwort von GET /api/internal/search trägt für
// Zusatztreffer der Gerätesuche „Kunde · Treffer: <Grund>“ in `sub`; Zugangsdaten und Hardware-
// Kennungen bleiben draußen. Die Datenbankseite (jede Trefferart, Rechte) prüft device-search-db.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { redactConsoleSearch } = require("./central-customers");

const index = new Map([[7, { id: "11111111-2222-4333-8444-555555555555" }]]);
const hit = (over) => ({ type: "Gerät", entityType: "general_device", label: "NB-VERTRIEB", customerId: 7, customerName: "Musterbau GmbH", link: "/kunden/7/geraete/42", ...over });

test("Palette: Zeile zeigt Kunde · Gerät · Treffergrund", () => {
  const { results } = redactConsoleSearch([hit({ matchReason: "MAC" })], "example.test", 20, index);
  assert.equal(results.length, 1);
  assert.equal(results[0].label, "NB-VERTRIEB");
  assert.equal(results[0].sub, "Musterbau GmbH · Treffer: MAC");
  assert.equal(results[0].type, "Gerät");
  assert.equal(results[0].url, "https://doku.example.test/?customer=11111111-2222-4333-8444-555555555555#/kunden/7/geraete/42");
});

test("Palette: jeder bekannte Grund, ein unbekannter oder fehlender bleibt ohne Zusatz", () => {
  for (const why of ["Seriennummer", "MAC", "Hostname", "Benutzer", "Tag"]) {
    const { results } = redactConsoleSearch([hit({ matchReason: why })], "example.test", 20, index);
    assert.equal(results[0].sub, `Musterbau GmbH · Treffer: ${why}`);
  }
  for (const why of [undefined, null, "", "Etwas anderes", "<b>"]) {
    const { results } = redactConsoleSearch([hit({ matchReason: why })], "example.test", 20, index);
    assert.equal(results[0].sub, "Musterbau GmbH", String(why));
  }
});

test("Palette: der Grund ist die einzige Neuerung, Zugangsdaten bleiben gesperrt", () => {
  const { results } = redactConsoleSearch([
    hit({ type: "Zugang", entityType: "access_credential", matchReason: "Tag" }),
    hit({ label: "mit serial", serial: "SN-1", matchReason: "Seriennummer" }),
  ], "example.test", 20, index);
  assert.deepEqual(results, []);
});

test("globalSearch ruft die Zusatzsuche mit dem Recht des Aufrufers (rmm.view) für Benutzer und Seriennummer", () => {
  const src = fs.readFileSync(path.join(__dirname, "routes", "search.js"), "utf8");
  assert.match(src, /extraDeviceHits\(pool, q, \{ rmm: includeAgents, serial: includeAgents \}\)/);
  // Die Kundenliste fragt das Recht je Aufruf, nie fest.
  assert.match(fs.readFileSync(path.join(__dirname, "routes", "devices-overview.js"), "utf8"), /devicesOverview\(pool, req\.params\.id, \{ q, limit, offset, rmm: hasPermission\(req, "rmm\.view"\) \}\)/);
});
