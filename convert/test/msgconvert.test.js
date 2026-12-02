// Fixtures in test/fixtures/*.msg are copied from HiraokaHyperTools/msgreader's own test suite
// (Apache-2.0), used here to exercise the real .msg parser against real Outlook-produced files.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { parseMsg, buildEml, encodeWord, addrOf, sanitizeMailHtml } = require("../msgconvert");

// F2: LibreOffice lädt beim HTML-Import entfernte Ressourcen nach — ein fremder Mail-Body darf
// keinen Abruf aus dem Container auslösen.
test("sanitizeMailHtml entfernt alles, was einen Abruf nach außen auslöst", () => {
  const body = [
    '<p>Hallo</p><img src="http://evil.example/px.png" alt="x">',
    '<IMG\nSRC=https://evil.example/a.gif>',
    "<img/src='//evil.example/b.gif'>",
    '<img src="&#104;ttp://evil.example/c.gif">',
    '<img srcset="http://evil.example/d.gif 2x">',
    '<iframe src="file:///etc/hostname"></iframe><object data="http://evil.example/o"></object>',
    '<embed src="http://evil.example/e"><frameset><frame src="http://evil.example/f"></frameset>',
    '<link rel="stylesheet" href="http://evil.example/s.css"><base href="http://evil.example/">',
    '<meta http-equiv="refresh" content="0;url=http://evil.example/m">',
    '<table background="http://evil.example/t.png"><tr><td>z</td></tr></table>',
    '<div style="background:url(http://evil.example/u.png)">s</div>',
    '<div style="background:&#117;rl(http://evil.example/v.png)">s2</div>',
    '<div style="background:u\\72l(http://evil.example/w.png)">s3</div>',
    "<style>@import url(http://evil.example/i.css); p{background:url('http://evil.example/y.png')}</style>",
    "<style>p{color:red}",
    '<svg><image href="http://evil.example/svg.png"/></svg>',
    '<script src="http://evil.example/x.js"></script>',
    '<a href="https://example.com/info">Link</a>',
    '<img src="cid:image001.png@01D" alt="inline"><img src="data:image/png;base64,AAAA">',
  ].join("\n");
  const out = sanitizeMailHtml(body);
  assert.doesNotMatch(out, /evil\.example/);
  assert.doesNotMatch(out, /file:/);
  assert.doesNotMatch(out, /<(iframe|object|embed|frame|link|base|meta|script|svg)\b/i);
  assert.match(out, /<p>Hallo<\/p>/);
  assert.match(out, /<a href="https:\/\/example\.com\/info">Link<\/a>/);
  assert.match(out, /src="cid:image001\.png@01D"/);
  assert.match(out, /src="data:image\/png;base64,AAAA"/);
  assert.match(out, /<td>z<\/td>/);
});

test("sanitizeMailHtml lässt harmloses Markup und Inline-Stile stehen", () => {
  const out = sanitizeMailHtml('<p style="color:#333;font-weight:bold" class="x">Text &amp; mehr</p><br/>');
  assert.equal(out, '<p style="color:#333;font-weight:bold" class="x">Text &amp; mehr</p><br>');
});

test("encodeWord leaves ASCII alone and RFC2047-encodes non-ASCII", () => {
  assert.equal(encodeWord("Hello"), "Hello");
  assert.match(encodeWord("Jörg"), /^=\?UTF-8\?B\?.+\?=$/);
});

test("addrOf formats name+email and falls back to bare email", () => {
  assert.equal(addrOf({ name: "Max Mustermann", email: "max@example.com" }), "Max Mustermann <max@example.com>");
  assert.equal(addrOf({ name: "max@example.com", email: "max@example.com" }), "max@example.com");
  assert.equal(addrOf({ name: "", email: "max@example.com" }), "max@example.com");
});

test("parseMsg reads a real .msg fixture (Simple.msg)", () => {
  const buf = require("node:fs").readFileSync(path.join(__dirname, "fixtures/sample.msg"));
  const { fields } = parseMsg(buf);
  assert.equal(fields.subject, "Simple");
  assert.match(fields.body, /Simple/);
});

test("parseMsg reads a real .msg fixture with attachments", () => {
  const buf = require("node:fs").readFileSync(path.join(__dirname, "fixtures/sample-attach.msg"));
  const { reader, fields } = parseMsg(buf);
  assert.equal(fields.attachments.length, 3);
  const names = fields.attachments.map((a) => a.fileName);
  assert.ok(names.includes("jpg.jpg"));
  const content = reader.getAttachment(fields.attachments[0]).content;
  assert.ok(content.length > 0);
});

test("parseMsg rejects a non-.msg file", () => {
  assert.throws(() => parseMsg(Buffer.from("not a msg file")), /msg/);
});

test("buildEml produces a parseable RFC822 message with no attachments", () => {
  const fields = {
    subject: "Test-Betreff",
    senderName: "Absender Name",
    senderEmail: "absender@example.com",
    recipients: [{ recipType: "to", name: "Empfänger", email: "empf@example.com" }],
    body: "Hallo Welt",
    messageDeliveryTime: "2026-01-01T10:00:00Z",
  };
  const eml = buildEml(fields, []);
  assert.match(eml, /^From: Absender Name <absender@example\.com>/);
  assert.match(eml, /^To: .*<empf@example\.com>/m);
  assert.match(eml, /^Subject: Test-Betreff/m);
  assert.match(eml, /^MIME-Version: 1\.0/m);
  assert.match(eml, /Content-Type: text\/plain/);
  const b64 = Buffer.from(eml.split("\r\n\r\n")[1], "base64").toString("utf8");
  assert.equal(b64, "Hallo Welt");
});

test("buildEml wraps text+html body in multipart/alternative", () => {
  const fields = { subject: "S", senderEmail: "a@b.de", recipients: [], body: "Text", bodyHtml: "<p>Html</p>", messageDeliveryTime: null };
  const eml = buildEml(fields, []);
  assert.match(eml, /multipart\/alternative/);
  assert.match(eml, /text\/plain/);
  assert.match(eml, /text\/html/);
});

test("buildEml attaches files as base64 parts in multipart/mixed", () => {
  const fields = { subject: "Mit Anhang", senderEmail: "a@b.de", recipients: [], body: "Text" };
  const eml = buildEml(fields, [{ fileName: "test.txt", __content: Buffer.from("Anhangsinhalt", "utf8") }]);
  assert.match(eml, /multipart\/mixed/);
  assert.match(eml, /Content-Disposition: attachment; filename="test\.txt"/);
  const part = eml.split(/--mixed_\w+\r\n/).find((p) => p.includes("filename=\"test.txt\""));
  const b64Body = part.split("\r\n\r\n")[1];
  const decoded = Buffer.from(b64Body.replace(/\r\n/g, ""), "base64").toString("utf8");
  assert.equal(decoded, "Anhangsinhalt");
});
