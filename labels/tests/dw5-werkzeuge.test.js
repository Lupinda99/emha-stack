// Design-Welle 5, Paket werkzeuge: Kundenfeld folgt dem Kundenchip (WZ-07), Vorlage lädt beim Auswählen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");

test("WZ-07: das Vorlagen-Kundenfeld folgt dem Kundenchip sofort und räumt nur Eigenes auf", () => {
  assert.match(js, /document\.addEventListener\("stack:customer", \(ev\) => followShellCustomer\(ev\.detail\)\)/);
  assert.match(js, /chipCustomerName && input\.value === chipCustomerName/);
  // Das Feld wird im Handler nachgeschlagen, nicht über die weiter unten deklarierte const (TDZ beim Start-Aufruf).
  const fn = js.slice(js.indexOf("function followShellCustomer"), js.indexOf('document.addEventListener("stack:customer"'));
  assert.match(fn, /document\.getElementById\("template-customer"\)/);
  assert.doesNotMatch(fn, /templateCustomerInput/);
});

const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

test("Vorlage lädt beim Auswählen, es gibt keinen eigenen Laden-Knopf mehr", () => {
  assert.doesNotMatch(html, /template-load-btn/);
  assert.doesNotMatch(js, /templateLoadBtn/);
  assert.match(js, /templateSelect\.addEventListener\("change", loadSelectedTemplate\)/);
});

test("Ungespeicherte Eingaben werden nie stillschweigend überschrieben: Rückfrage vor dem Laden, Auswahl springt bei „behalten“ zurück", () => {
  const fn = js.slice(js.indexOf("async function loadSelectedTemplate"), js.indexOf('templateSelect.addEventListener("change", loadSelectedTemplate)'));
  assert.ok(fn.indexOf("hasUnsavedLabelInput()") < fn.indexOf("stackDialog.confirm"), "erst prüfen, dann fragen");
  assert.ok(fn.indexOf("stackDialog.confirm") < fn.indexOf("labelsJson("), "erst fragen, dann laden");
  assert.match(fn, /cancelLabel: "Eingaben behalten"/);
  assert.match(fn, /templateSelect\.value = activeTemplateId \|\| ""/);
});

test("ID-R2: Gerätenamen in der doku-Auswahl stehen als Kennung (.ident)", () => {
  assert.match(js, /<span class="ident">\$\{escapeHtml\(d\.name\)\}<\/span>/);
});
