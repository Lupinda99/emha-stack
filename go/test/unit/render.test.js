const test = require("node:test");
const assert = require("node:assert/strict");
const { renderMailing, parseRecipientsCsv } = require("../../lib/render");

const ctx = {
  baseUrl: "https://go.emha.app",
  pixelToken: "px123",
  linksByCode: new Map([["angebot", { short_code: "angebot" }]]),
  imagesByToken: new Map([["img1", { token: "img1", ext: "png" }]]),
  filesByToken: new Map([["f1", { token: "f1", filename: "Preisliste 2026.pdf" }]]),
  recipient: { email: "a@b.de", name: "Anna <B>", token: "r1", fields: { firma: "ACME & Co" } },
};

test("replaces all placeholder kinds with r-token", () => {
  const { html, unknown } = renderMailing({ ...ctx, bodyHtml: "Hallo {{name}} ({{email}}) von {{firma}}: {{link:angebot}} {{image:img1}} {{file:f1}} {{ pixel }}" });
  assert.equal(html, "Hallo Anna &lt;B&gt; (a@b.de) von ACME &amp; Co: https://go.emha.app/angebot?r=r1 https://go.emha.app/i/img1.png?r=r1 https://go.emha.app/f/f1/Preisliste%202026.pdf?r=r1 <img src=\"https://go.emha.app/px/px123.png?r=r1\" width=\"1\" height=\"1\" alt=\"\" style=\"display:none\">");
  assert.deepEqual(unknown, []);
});
test("preview mode drops the open pixel", () => {
  const { html, unknown } = renderMailing({ ...ctx, preview: true, bodyHtml: "A{{pixel}}B" });
  assert.equal(html, "AB");
  assert.deepEqual(unknown, []);
});
test("unknown placeholders stay and are reported", () => {
  const { html, unknown } = renderMailing({ ...ctx, bodyHtml: "{{nope}} {{link:missing}} {{name}}" });
  assert.equal(html, "{{nope}} {{link:missing}} Anna &lt;B&gt;");
  assert.deepEqual(unknown, ["nope", "link:missing"]);
});
test("csv parsing: header, ; or , delimiter, validation", () => {
  const r = parseRecipientsCsv("email;name;firma\na@b.de;Anna;ACME\nbad;X;Y\n\nc@d.de;;Z\n");
  assert.deepEqual(r.recipients, [
    { email: "a@b.de", name: "Anna", fields: { firma: "ACME" } },
    { email: "c@d.de", name: "", fields: { firma: "Z" } },
  ]);
  assert.deepEqual(r.errors, [{ line: 3, message: "Ungültige E-Mail-Adresse: bad" }]);
  const c = parseRecipientsCsv("Email,Name\nx@y.de,Xavier");
  assert.deepEqual(c.recipients, [{ email: "x@y.de", name: "Xavier", fields: {} }]);
  const noHeader = parseRecipientsCsv("a@b.de;Anna");
  assert.deepEqual(noHeader.recipients, [{ email: "a@b.de", name: "Anna", fields: {} }]);
  assert.equal(parseRecipientsCsv("").recipients.length, 0);
});
test("dedupes emails case-insensitively", () => {
  const r = parseRecipientsCsv("email\nA@b.de\na@B.de");
  assert.equal(r.recipients.length, 1);
  assert.deepEqual(r.errors, [{ line: 3, message: "Doppelte E-Mail-Adresse: a@b.de" }]);
});
