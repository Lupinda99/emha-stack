"use strict";
// AX-11 (Design-Audit 2026-12-16): Icon-Knöpfe (.btn-icon) tragen einen Namen (aria-label, zusätzlich
// zum Tooltip title), und das Aufdecken (Auge) setzt seinen Zustand an einer Stelle: stackReveal()
// aus shared/copy.js setzt aria-pressed, Tooltip und .active. Der Name bleibt dabei gleich.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PUBLIC = path.join(__dirname, "..", "public");
const files = fs.readdirSync(PUBLIC).filter((f) => f.endsWith(".js"));
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

// Alle öffnenden <button>/<a>-Tags mit Klasse btn-icon, samt Quelltextzeile. ${…} in Vorlagen wird
// übersprungen (dort darf ein „>“ stehen).
function iconTags(src) {
  const out = [];
  const re = /<(button|a)\b[^>]*?class="[^"]*\bbtn-icon\b/g;
  let m;
  while ((m = re.exec(src))) {
    let j = m.index;
    let depth = 0;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === "$" && src[j + 1] === "{") { depth++; j++; continue; }
      if (depth > 0) { if (c === "{") depth++; else if (c === "}") depth--; continue; }
      if (c === ">") break;
    }
    out.push({ tag: src.slice(m.index, j + 1), line: src.slice(0, m.index).split("\n").length });
  }
  return out;
}

test("jeder .btn-icon trägt ein aria-label (title allein ist kein verlässlicher Name)", () => {
  const missing = [];
  let total = 0;
  for (const f of files) {
    for (const { tag, line } of iconTags(read(f))) {
      total++;
      if (!/\saria-label=/.test(tag)) missing.push(`${f}:${line}`);
    }
  }
  assert.ok(total > 30, `zu wenige Icon-Knöpfe gefunden (${total}) — Suchmuster kaputt?`);
  assert.deepEqual(missing, [], `Icon-Knöpfe ohne aria-label: ${missing.join(", ")}`);
});

test("jeder Aufdecken-Knopf (Auge) startet mit aria-pressed", () => {
  const missing = [];
  for (const f of files) {
    for (const { tag, line } of iconTags(read(f))) {
      const reveal = /\b(pw-reveal-btn|reveal-btn)\b/.test(tag) || /\sdata-reveal=/.test(tag);
      if (reveal && !/\saria-pressed=/.test(tag)) missing.push(`${f}:${line}`);
    }
  }
  assert.deepEqual(missing, [], `Aufdecken-Knöpfe ohne aria-pressed: ${missing.join(", ")}`);
});

test("Aufdecken läuft über stackReveal (aria-pressed, Wieder-Maskieren), Kopieren über stackCopy – keine eigene Fassung", () => {
  const src = [...files.map(read)].join("\n");
  assert.ok(!/function setRevealState|function flashCopied|function copyLazyValue/.test(src), "alte Aufdecken-/Kopier-Helfer sind gelöscht");
  assert.ok(!/navigator\.clipboard/.test(src), "kein direkter Clipboard-Aufruf in doku (stackCopy aus shared/copy.js)");
  const app = read("app.js");
  assert.ok((app.match(/stackReveal\(/g) || []).length >= 2, "wireSensitiveDisplays und wirePasswordInputs nutzen stackReveal");
  assert.ok((app.match(/stackCopy\(/g) || []).length >= 2, "beide Kopierknöpfe nutzen stackCopy");
  assert.ok(!/revealBtn\.setAttribute\("aria-label"/.test(app), "wireSensitiveDisplays darf den Namen nicht umschreiben");
  assert.ok(/forget: true/.test(app), "aufgedeckte Werte werden beim Maskieren aus dem Speicher genommen");
  assert.ok(!/setAttribute\("aria-label", show/.test(read("rmm-automation-ui.js")), "Geheimnisfelder der Automatik schreiben den Namen nicht um");
});

test("index.html: icons.js direkt vor dialog.js, copy.js danach (Reihenfolge nach API.md)", () => {
  const html = read("index.html");
  const at = (n) => html.indexOf(`<script src="/shared/${n}"></script>`);
  assert.ok(at("icons.js") > 0 && at("icons.js") < at("dialog.js"), "icons.js steht vor dialog.js");
  assert.ok(at("copy.js") > at("dialog.js") && at("copy.js") < at("app-shell.js"), "copy.js steht nach dialog.js, vor app-shell.js");
  assert.ok(!/id="dialog-overlay"|role="dialog"/.test(html), "kein statisches Dialog-Overlay: stackDialog.open baut es");
});

test("Entfernen-Knöpfe (.btn-icon) zeigen das gemeinsame Schließen-Icon, kein Textzeichen „×“", () => {
  assert.match(read("app.js"), /const CLOSE_ICON =/, "CLOSE_ICON fehlt in app.js");
  const bad = [];
  for (const f of files) {
    for (const { tag, line } of iconTags(read(f))) {
      const rest = read(f).split("\n").slice(line - 1).join("\n");
      const after = rest.slice(rest.indexOf(tag) + tag.length);
      if (/^\s*×\s*<\/button>/.test(after)) bad.push(`${f}:${line}`);
    }
  }
  assert.deepEqual(bad, [], `Icon-Knöpfe mit „×“: ${bad.join(", ")}`);
});
