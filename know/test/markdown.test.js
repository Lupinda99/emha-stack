const test = require("node:test");
const assert = require("node:assert/strict");
const { renderMarkdown, renderInlineMd, mdEscapeHtml } = require("../public/markdown.js");

test("mdEscapeHtml escapes HTML-relevant characters", () => {
  assert.equal(mdEscapeHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
});

test("renderInlineMd renders bold and inline code", () => {
  assert.equal(renderInlineMd("Klicke auf **Speichern** und tippe `ipconfig /all`"), "Klicke auf <strong>Speichern</strong> und tippe <code>ipconfig /all</code>");
});

test("renderInlineMd renders an attachment image reference", () => {
  assert.equal(renderInlineMd("![Screenshot](attachment:42)"), '<img class="md-image" src="/api/attachments/42/download" alt="Screenshot" loading="lazy">');
});

test("renderInlineMd uses a custom attachmentUrlBase when given (public share page)", () => {
  const out = renderInlineMd("![Screenshot](attachment:42)", { attachmentUrlBase: "/share/abc123/attachments" });
  assert.equal(out, '<img class="md-image" src="/share/abc123/attachments/42/download" alt="Screenshot" loading="lazy">');
});

test("renderInlineMd escapes raw HTML in the input (no XSS passthrough)", () => {
  const out = renderInlineMd('<img src=x onerror=alert(1)>');
  assert.ok(!out.includes("<img src=x"));
  assert.ok(out.includes("&lt;img"));
});

test("renderMarkdown wraps a plain paragraph in <p>", () => {
  assert.equal(renderMarkdown("Hallo Welt"), "<p>Hallo Welt</p>");
});

test("renderMarkdown renders a fenced code block with a copy button", () => {
  const out = renderMarkdown("Vorher\n```\nnetsh int ip reset\n```\nNachher");
  assert.match(out, /<div class="md-codeblock"><button type="button" class="md-copy-btn">Kopieren<\/button><pre><code>netsh int ip reset<\/code><\/pre><\/div>/);
  assert.match(out, /<p>Vorher<\/p>/);
  assert.match(out, /<p>Nachher<\/p>/);
});

test("renderMarkdown escapes code inside a fenced block", () => {
  const out = renderMarkdown("```\n<script>x</script>\n```");
  assert.ok(out.includes("&lt;script&gt;x&lt;/script&gt;"));
  assert.ok(!out.includes("<script>x</script>"));
});

test("renderMarkdown renders a pipe table", () => {
  const out = renderMarkdown("| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |");
  assert.match(out, /<table class="md-table">/);
  assert.match(out, /<th>A<\/th><th>B<\/th>/);
  assert.match(out, /<td>1<\/td><td>2<\/td>/);
  assert.match(out, /<td>3<\/td><td>4<\/td>/);
});

test("renderMarkdown treats a lone pipe line without a separator as a normal paragraph", () => {
  const out = renderMarkdown("A | B nicht wirklich eine Tabelle");
  assert.ok(!out.includes("<table"));
  assert.match(out, /^<p>/);
});
