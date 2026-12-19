// Design-Welle 5, Paket werkzeuge: Kundenfelder folgen dem Kundenchip (WZ-07).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");

test("WZ-07: speak hört auf stack:customer und löst die zentrale Kennung in die eigene Kunden-ID auf", () => {
  assert.match(js, /document\.addEventListener\("stack:customer"/);
  assert.match(js, /resolveCustomerId\(String\(c\.id\)\)/);
  for (const id of ["lib-customer", "lib-filter-customer", "hol-customer", "bs-customer"]) assert.ok(js.includes(`id: "${id}"`), `${id} folgt dem Chip`);
});

test("WZ-07: Felder mit change-Zuhörer bekommen das Ereignis (Musikbetten, Neuaufbau), das Speichern-Formular wird vorbelegt", () => {
  assert.match(js, /el\.dispatchEvent\(new Event\("change", \{ bubbles: true \}\)\)/);
  assert.match(js, /c\.id === chipLocalId \? " selected" : ""/);
});
