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

test("renderMarkdown: \"#\" im Text wird zu h2 abgestuft, \"##\" zu h3, tiefer zu h4 (der gespeicherte Text bleibt)", () => {
  const src = "# Vorbereitung\nText\n## Details\n#### Ganz tief";
  const out = renderMarkdown(src);
  assert.match(out, /<h2 class="md-heading">Vorbereitung<\/h2>/);
  assert.match(out, /<p>Text<\/p>/);
  assert.match(out, /<h3 class="md-heading is-sub">Details<\/h3>/);
  assert.match(out, /<h4 class="md-heading is-sub">Ganz tief<\/h4>/);
  assert.ok(!/<h1/.test(out));
  assert.equal(src.split("\n")[0], "# Vorbereitung");
});

test("renderMarkdown: Überschrift beendet einen Absatz, escaped HTML, braucht Leerzeichen nach \"#\"", () => {
  assert.equal(renderMarkdown("Zeile\n# <b>x</b>"), '<p>Zeile</p>\n<h2 class="md-heading">&lt;b&gt;x&lt;/b&gt;</h2>');
  assert.equal(renderMarkdown("#hashtag"), "<p>#hashtag</p>");
  assert.equal(renderMarkdown("# Titel **fett** #"), '<h2 class="md-heading">Titel <strong>fett</strong></h2>');
});

test("renderMarkdown: \"#\" im Codeblock bleibt Text", () => {
  assert.ok(renderMarkdown("```\n# kommentar\n```").includes("# kommentar"));
  assert.ok(!/<h2/.test(renderMarkdown("```\n# kommentar\n```")));
});
