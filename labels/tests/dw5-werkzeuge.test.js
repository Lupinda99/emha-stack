// Design-Welle 5, Paket werkzeuge: Kundenfeld folgt dem Kundenchip (WZ-07), Vorlage lädt beim Auswählen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");

test("WZ-07: das Vorlagen-Kundenfeld folgt dem Kundenchip sofort und räumt nur Eigenes auf", () => {
  assert.match(js, /document\.addEventListener\("stack:customer", \(ev\) => followShellCustomer\(ev\.detail\)\)/);
  assert.match(js, /chipCustomerName && templateCustomerInput\.value === chipCustomerName/);
});
