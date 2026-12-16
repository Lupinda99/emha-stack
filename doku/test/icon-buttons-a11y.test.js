"use strict";
// AX-11 (Design-Audit 2026-12-16): Icon-Knöpfe (.btn-icon) tragen einen Namen (aria-label, zusätzlich
// zum Tooltip title), und das Aufdecken (Auge) setzt seinen Zustand an einer Stelle: setRevealState()
// in public/app.js setzt aria-pressed, Tooltip und .active. Der Name bleibt dabei gleich.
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

test("setRevealState: aria-pressed, Tooltip und .active folgen dem Zustand, der Name bleibt", () => {
  const m = read("app.js").match(/function setRevealState\(btn, shown\) \{[\s\S]*?\n\}/);
  assert.ok(m, "setRevealState fehlt in doku/public/app.js");
  const setRevealState = new Function(`${m[0]}\nreturn setRevealState;`)();
  const btn = {
    attrs: { "aria-label": "Passwort anzeigen", "aria-pressed": "false" },
    title: "Anzeigen",
    on: new Set(),
    classList: { toggle(c, force) { force ? btn.on.add(c) : btn.on.delete(c); } },
    setAttribute(k, v) { this.attrs[k] = v; },
  };
  setRevealState(btn, true);
  assert.equal(btn.attrs["aria-pressed"], "true");
  assert.equal(btn.title, "Verbergen");
  assert.ok(btn.on.has("active"));
  setRevealState(btn, false);
  assert.equal(btn.attrs["aria-pressed"], "false");
  assert.equal(btn.title, "Anzeigen");
  assert.ok(!btn.on.has("active"));
  assert.equal(btn.attrs["aria-label"], "Passwort anzeigen", "der Name ändert sich nicht (der Zustand steht in aria-pressed)");
});

test("die Aufdecken-Handler setzen den Zustand nur über setRevealState", () => {
  const src = read("app.js");
  assert.ok(!/revealBtn\.setAttribute\("aria-label"/.test(src), "wireSensitiveDisplays darf den Namen nicht mehr umschreiben");
  assert.ok(!/btn\.setAttribute\("aria-label", showing/.test(src), "pw-reveal-Handler darf den Namen nicht mehr umschreiben");
  assert.ok((src.match(/setRevealState\(/g) || []).length >= 4, "Definition plus drei Aufrufer erwartet");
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
