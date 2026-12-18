// Design-Welle 5, Nachzug: ein Abruflink, der der Form nach nie eine Kennung war, ist wie jeder unbekannte Pfad „nicht
// gefunden“ (404), eine wohlgeformte unbekannte Kennung wird weiter genauso beantwortet wie eine verbrauchte.
// Quelltext-Prüfung, weil server.js beim Laden startet.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

test("/s/<fehlgeformt> antwortet 404 mit der Seite „nicht gefunden“, noch vor der Abfrage der Datenbank", () => {
  assert.match(server, /sendNotFoundPage\b[^;]*require\("@emha\/stack-core\/http"\)|\{[^}]*sendNotFoundPage[^}]*\} = require\("@emha\/stack-core\/http"\)/);
  const handler = server.slice(server.indexOf('app.get("/s/:id"'));
  const guard = handler.indexOf("OPAQUE_ID_RE.test(req.params.id)");
  assert.ok(guard > 0 && guard < handler.indexOf("secrets.preview("), "die Formprüfung steht vor der Abfrage");
  assert.match(handler.slice(guard, guard + 200), /return sendNotFoundPage\(res, \{ customer: true/);
});

test("die Formprüfung nimmt jede Kennung an, die pass selbst vergibt (24 Byte base64url), und lehnt Leerzeichen und Umlaute ab", () => {
  const m = /const OPAQUE_ID_RE = (\/.+\/);/.exec(server);
  assert.ok(m, "OPAQUE_ID_RE steht in server.js");
  const re = new RegExp(m[1].slice(1, -1));
  const issued = require("node:crypto").randomBytes(24).toString("base64url");
  assert.ok(re.test(issued));
  assert.ok(re.test("abc_DEF-123"));
  for (const bad of ["kein token", "kein%20token", "Ärger", "a".repeat(129), "a/b", ""]) assert.ok(!re.test(bad), bad);
});

test("eine wohlgeformte unbekannte Kennung bleibt bei der Antwort „Link nicht mehr gültig“ (keine Auskunft über Bestand)", () => {
  const handler = server.slice(server.indexOf('app.get("/s/:id"'), server.indexOf('app.post("/s/:id/reveal"'));
  assert.match(handler, /landingPage\(\{ invalid: true, exitHtml \}\)/);
});
