// Design-Welle 5, Paket werkzeuge: Endkunden-Seiten über publicPageHtml (WZ-14).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const render = require("../../lib/render");

const read = (...p) => fs.readFileSync(path.join(__dirname, "../..", ...p), "utf8");
const entry = { token: "tok", title: "Freigabe", message: "Hallo", expiresAt: Date.now() + 3600e3, senderName: "", brandingLogoUrl: null };

test("WZ-14: alle Seiten kommen aus dem zentralen Gerüst (Wortmarke über der Karte, dunkel nach System)", () => {
  const pages = [
    render.invalidPage({ reason: "x", brandName: "Muster IT" }),
    render.passwordPage({ entry, action: "/d/tok/unlock", brandName: "Muster IT" }),
    render.downloadPage({ entry, files: [{ id: "f1", filename: "a.pdf", size: 1, previewable: false }], brandName: "Muster IT" }),
    render.requestPage({ entry, brandName: "Muster IT" }),
    render.requestPage({ entry, done: true, brandName: "Muster IT" }),
  ];
  for (const html of pages) {
    assert.match(html, /<html lang="de" data-formal data-no-title data-theme-auto>/);
    assert.ok(html.indexOf('class="public-brand"') < html.indexOf('class="public-card'), "Wortmarke steht über der Karte");
    assert.match(html, /<footer class="public-foot">Muster IT<\/footer>/);
    assert.match(html, /href="\/d\/public-page\.css"/);
    assert.match(html, /src="\/shared\/theme\.js"/);
    assert.doesNotMatch(html, /<style|\sstyle=|onclick=/, "kein Inline-Style, kein Inline-Handler (CSP)");
  }
});

test("WZ-14: Mehrdatei-Freigabe nutzt die breite Karte, einzelne die schmale", () => {
  const f = (id) => ({ id, filename: id + ".pdf", size: 1, previewable: false });
  assert.match(render.downloadPage({ entry, files: [f("a"), f("b")] }), /class="public-card is-wide"/);
  assert.doesNotMatch(render.downloadPage({ entry, files: [f("a")] }), /is-wide/);
});

test("WZ-14: Passwortfeld hat eine Beschriftung, falsches Passwort wird am Feld angesagt", () => {
  const html = render.passwordPage({ entry, action: "/d/tok/unlock", wrongPassword: true });
  assert.match(html, /<label for="dl-password">Passwort<\/label>/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /class="field-error"[^>]*role="alert">Falsches Passwort\./);
});

test("WZ-14: Stylesheet nur mit Token, ausgeliefert unter /d und /u (Caddy-Freigabe), Upload-Skript kennt die neue Karte", () => {
  const css = read("public", "pages", "public-page.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, "keine Farbwerte in App-CSS");
  assert.match(read("server.js"), /app\.use\(\["\/d", "\/u"\], express\.static\(path\.join\(__dirname, "public", "pages"\)/);
  const js = read("public", "upload-request.js");
  assert.match(js, /querySelector\("\.public-card"\)/);
  assert.doesNotMatch(js, /class="(center|icon-big|sub)"/);
});

test("WZ-07: share zeigt den Kundenchip und das Kundenfeld folgt ihm ohne Neuladen", () => {
  assert.doesNotMatch(read("public", "index.html"), /data-shell-customer="off"/, "Werkzeug mit Kundenfeld: Chip an");
  const js = read("public", "app.js");
  assert.match(js, /document\.addEventListener\("stack:customer", \(ev\) => followShellCustomer\(ev\.detail\)\)/);
  assert.match(js, /document\.getElementById\("opt-customer"\)/);
  // Eine Vorbelegung aus Übergabe/Adresse wird vom Start-Chip nicht überschrieben.
  assert.match(js, /if \(!prefill\.customerName && !prefill\.customerCentralId && window\.stackShell/);
});

test("ID-R2: Ticketnummern in den Freigaben stehen als Kennung (.ident)", () => {
  const js = read("public", "app.js");
  assert.equal((js.match(/<span class="ident">\$\{escapeHtml\(s\.ticketNumber\)\}<\/span>/g) || []).length, 3);
});
