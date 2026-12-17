// Fehlerseite des Dashboards (Audit 2026-12-16 RA-01): eine unbekannte Adresse zeigt die Seite im
// vollen Rahmen statt einer leeren weißen Fläche; der Status bleibt 404. Rein statisch -- Caddy
// selbst läuft in dieser CI nicht.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "..", "..", "dashboard");
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");

test("dashboard/404.html existiert und trägt Rahmen und Kopf wie index.html", () => {
  assert.ok(fs.existsSync(path.join(dir, "404.html")));
  const html = read("404.html");
  assert.match(html, /<html lang="de" data-apex data-app="dashboard" data-no-title data-no-current>/);
  assert.match(html, /<div class="view-header">\s*<div>\s*<h1>Seite nicht gefunden<\/h1>\s*<p>[^<]+<\/p>\s*<\/div>/);
  assert.match(html, /<a class="btn btn-primary" href="\/" data-link="dashboard">Zur Übersicht<\/a>/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  // Dieselben Platzhalter wie index.html: Markenname aus der Umgebung, kein fester Name im Code.
  assert.match(html, /\{\{env "BRAND_NAME" \| html\}\}/);
  assert.doesNotMatch(html, /emha/i);
  assert.match(html, /id="user-data"/, "Konto-Menü bekommt dieselben Authentik-Angaben");
});

test("404.html: kein aktiver Ort über data-no-current (app-shell.js), kein eigenes Skript mit MutationObserver", () => {
  const html = read("404.html");
  assert.ok(!fs.existsSync(path.join(dir, "404.js")), "dashboard/404.js entfällt");
  assert.doesNotMatch(html, /404\.js/);
  const shell = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "app-shell.js"), "utf8");
  assert.match(shell, /const currentSlug = root\.hasAttribute\("data-no-current"\) \? "" : appSlug;/);
  // Jede Markierung des aktuellen Orts vergleicht mit currentSlug, keine mehr mit appSlug.
  const marks = shell.split("\n").filter((l) => /aria-current|inCore|inAccount|inTools|sheetLink\(|m\.slug === /.test(l));
  assert.ok(marks.some((l) => /=== currentSlug/.test(l)));
  assert.deepEqual(marks.filter((l) => /(===|indexOf\()\s*appSlug/.test(l)), []);
});

test("404.html: Head- und Skript-Reihenfolge nach Playbook, keine Inline-Skripte", () => {
  const html = read("404.html");
  const order = (refs) => {
    let last = -1;
    for (const ref of refs) {
      const at = html.indexOf(ref);
      assert.ok(at > last, `${ref} in der richtigen Reihenfolge`);
      last = at;
    }
  };
  order(["/shared/tokens.css", "/shared/branding/brand.css", "/shared/branding/favicon.svg", "/shared/brand.js", "/shared/theme.js", "/shared/links.js", "/shared/app-shell.css"]);
  order(["/shared/account-menu.js", "/shared/dialog.js", "/shared/app-shell.js", "/shared/assistant-widget.js"]);
  assert.doesNotMatch(html, /<script>(?!<\/script>)|<script(?![^>]*\ssrc=)|onclick=|style="/);
});

test("dashboard/Caddyfile: handle_errors für 404 mit Status 404, templates und Cache-Control in route { }", () => {
  const cf = read("Caddyfile");
  const m = cf.match(/handle_errors 404 \{([\s\S]*?)\n\t\}\n/);
  assert.ok(m, "handle_errors 404 fehlt");
  const body = m[1];
  assert.match(body, /\n\t\troute \{/, "reihenfolgeabhängiges steht in route { }");
  assert.match(body, /rewrite \* \/404\.html/);
  assert.match(body, /root \* \/srv/);
  assert.match(body, /header Cache-Control "no-cache"/);
  assert.match(body, /\btemplates\b/);
  assert.match(body, /file_server \{\s*status 404\s*\}/, "Status bleibt 404");
  // Die normale Auslieferung bleibt wie sie war.
  assert.match(cf, /^\theader Cache-Control "no-cache"\n\ttemplates\n\troot \* \/srv\n\tfile_server\n/m);
});
