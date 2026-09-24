const test = require("node:test");
const assert = require("node:assert/strict");
const { expiredPage, passwordPage, ogPreviewPage, notFoundPage } = require("../../lib/pages");

test("expiredPage: eigene Seite, unterscheidbar von notFoundPage (Ablauf vs. existiert nicht)", () => {
  const expired = expiredPage();
  const notFound = notFoundPage();
  assert.match(expired, /Link abgelaufen/);
  assert.notEqual(expired, notFound);
});

test("passwordPage: Formular postet an /<code>/unlock, kein Inline-Skript", () => {
  const html = passwordPage("abc123");
  assert.match(html, /<form method="post" action="\/abc123\/unlock">/);
  assert.match(html, /<input type="password" name="password"/);
  assert.doesNotMatch(html, /<script>(?!<\/script>)[^<]*\S/, "keine Inline-Skripte mit Inhalt");
  assert.doesNotMatch(html, /onclick=/);
});

test("passwordPage: zeigt Fehlermeldung passend zum error-Code, sonst keine", () => {
  assert.match(passwordPage("abc123", { error: "wrong" }), /Falsches Passwort/);
  assert.match(passwordPage("abc123", { error: "limited" }), /Zu viele Versuche/);
  assert.doesNotMatch(passwordPage("abc123"), /<p class="field-error">/);
});

test("passwordPage: Code wird escaped (kein Markup-Einbruch aus der URL)", () => {
  const html = passwordPage('"><script>alert(1)</script>');
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test("ogPreviewPage: setzt og:title/description/image/url, escaped Nutzereingaben", () => {
  const html = ogPreviewPage({ target: "https://example.test/ziel", title: "Mein <b>Titel</b>", description: "Beschreibung & mehr", image: "https://example.test/bild.png" });
  assert.match(html, /<meta property="og:title" content="Mein &lt;b&gt;Titel&lt;\/b&gt;">/);
  assert.match(html, /<meta property="og:description" content="Beschreibung &amp; mehr">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/example\.test\/bild\.png">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/example\.test\/ziel">/);
  assert.match(html, /twitter:card" content="summary_large_image"/);
  assert.match(html, /href="https:\/\/example\.test\/ziel" rel="noopener"/);
});

test("ogPreviewPage: ohne Bild fällt twitter:card auf summary zurück, kein og:image", () => {
  const html = ogPreviewPage({ target: "https://example.test/z", title: "T" });
  assert.doesNotMatch(html, /og:image/);
  assert.match(html, /twitter:card" content="summary"/);
});
