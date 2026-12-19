// Design-Welle 5, Paket werkzeuge: Kundenfeld folgt dem Kundenchip (WZ-07).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "../../public/views-carriers.js"), "utf8");

test("WZ-07: das Kundenfeld im Anlegen-Formular hört auf stack:customer und wird beim Öffnen vorbelegt", () => {
  assert.match(js, /document\.addEventListener\("stack:customer", \(ev\) => followShellCustomer\(ev\.detail\)\)/);
  assert.match(js, /window\.stackShell && window\.stackShell\.customer\) followShellCustomer\(window\.stackShell\.customer\)/);
  // Das Etikett ist dasselbe wie in der Auswahlliste (Nummer – Name), damit customerFields() den Kunden wiederfindet.
  assert.match(js, /customerLabel\(\{ number: c\.number \|\| "", name: c\.name \|\| "" \}\)/);
});

test("WZ-07: ein von Hand getippter anderer Name bleibt stehen, wenn der Chip geleert wird", () => {
  assert.match(js, /else if \(chipLabel && field\.value === chipLabel\) field\.value = ""/);
});
