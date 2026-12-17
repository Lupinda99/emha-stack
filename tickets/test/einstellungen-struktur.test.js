// Einstellungen des Service Desk (Audit B, Paket W1-T): Struktur, ein Speichermodell, keine Interna im Text.
// Quelltext-Prüfungen ohne DOM und ohne node_modules (wie work-shell-map.test.js).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const M = require("../public/work-shell-map.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8").replace(/\r\n/g, "\n");
const app = read("app.js");
const pagesBlock = /const PAGES = \{([\s\S]*?)\n\};/.exec(app)[1];

test("jede Einstellungsseite hat einen Titel in PAGES und einen Renderer in renderPage()", () => {
  const renderPage = /async function renderPage\(tab, query\) \{([\s\S]*?)\n\}\n/.exec(app)[1];
  const sectionOf = /const SECTION_OF = \{([^}]*)\}/.exec(renderPage)[1];
  for (const key of M.SETTINGS_KEYS) {
    assert.match(pagesBlock, new RegExp(`^\\s{2}${key}: \\{ title: "[^"]+"`, "m"), `PAGES.${key}`);
    const handled = renderPage.includes(`tab === "${key}"`) || new RegExp(`\\b${key}: "`).test(sectionOf);
    assert.ok(handled, `renderPage kennt ${key}`);
  }
  assert.doesNotMatch(pagesBlock, /^\s{2}admin: /m, "die Sammelseite admin gibt es nicht mehr");
});

test("Einstellungskarten speichern sich selbst: kein Speichern-Knopf, Statuszeile statt dessen", () => {
  const files = ["app.js", "ai-triage-ui.js", "ortung.js"].map(read).join("\n");
  for (const id of ["sla", "slacal", "reopen", "alerts", "ai", "ra", "os"]) {
    assert.match(files, new RegExp(`autosaveNoteHtml\\("${id}-status"\\)`), `${id}: Statuszeile`);
    assert.doesNotMatch(files, new RegExp(`id="${id}-status"[^\\n]*>Speichern</button>`), `${id}: kein Speichern-Knopf`);
  }
  // Signatur pflegt seit Welle 2 (2026-11-18) nur Einstellungen › Unternehmen: hier nur Anzeige.
  assert.doesNotMatch(app, /id="sig-form"/);
  // Der Monatsbericht-Schalter speicherte früher sofort ohne Statuszeile: jetzt ein Autosave-Formular.
  assert.match(app, /id="ra-form"/);
  assert.doesNotMatch(app, /#ra-enabled"\)\?\.addEventListener\("change"/);
  assert.match(read("ortung.js"), /wireAutosaveForm\(ortForm/);
  assert.match(read("autosave.js"), /function autosaveNoteHtml\(id\)/);
});

test("Kopf der Einstellungen: H1 = Bereichsname, Einleitung je Seite, Bereiche als Reiter, Seiten als Pillen", () => {
  const head = /function setPageHeader\(key[\s\S]*?\n\}\n/.exec(app)[0];
  assert.match(head, /title: loc\.area\.title, intro: loc\.tab\.intro/);
  assert.match(head, /tabs: M\.settingsAreaTabs\(key, pageAllowed\)/);
  assert.match(head, /setSettingsSub\(key\)/);
  assert.doesNotMatch(app, /setSettingsNav|side-nav-layout|settings-nav/);
  const html = read("index.html");
  assert.match(html, /<nav class="tabs is-pills is-sub" id="settings-sub"/);
  assert.doesNotMatch(html, /side-nav/);
});

test("render() leitet frühere Adressen weiter und löst Bereiche auf", () => {
  assert.match(app, /legacyRedirect\(location\.hash\)/);
  assert.match(app, /resolveSettingsPage\(tab, parsed\.sub, pageAllowed\)/);
});

test("Begriffe: keine Wartungspläne und keine Gruppen (Teams) mehr in sichtbaren Texten", () => {
  const files = fs.readdirSync(path.join(__dirname, "..", "public")).filter((f) => f.endsWith(".js") || f.endsWith(".html"));
  for (const f of files) {
    const text = read(f).split("\n").filter((l) => !/^\s*(\/\/|<!--|\*)/.test(l)).join("\n");
    assert.doesNotMatch(text, /Wartungspl(an|äne)\b/, `${f}: Wartungsplan`);
    assert.doesNotMatch(text, /Meine Gruppen|Neue Gruppe|Gruppenpflege|Gruppentermine/, `${f}: Gruppen statt Teams`);
  }
  assert.equal(M.SCOPE_LABEL.gruppen, "Meine Teams");
});

test("keine Interna (Umgebungsvariablen, .env) in sichtbaren Texten der Oberfläche", () => {
  const files = fs.readdirSync(path.join(__dirname, "..", "public")).filter((f) => f.endsWith(".js") || f.endsWith(".html"));
  for (const f of files) {
    const text = read(f).split("\n").filter((l) => !/^\s*(\/\/|<!--|\*)/.test(l)).join("\n");
    assert.doesNotMatch(text, /TICKETS_[A-Z_]{3,}|ANTHROPIC_API_KEY|in der \.env|Datei <code>\.env/, `${f}: Umgebungsvariable im Text`);
    assert.doesNotMatch(text, /Kap\. \d+/, `${f}: Kapitelnummer im Text`);
  }
});
