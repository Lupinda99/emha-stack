"use strict";
// TX-01 (Design-Audit 2026-12-16): Rückfragen benennen die Handlung. Gilt für doku, labels und
// emergency (Quelltext der Oberfläche):
//   - Das Knopfwort ist nie das nichtssagende „Bestätigen“ (ohne confirmLabel leitet shared/dialog.js
//     es aus dem Fragetext ab; findet es nichts, muss die Stelle confirmLabel setzen).
//   - Geht es ums Abbrechen, sind die beiden Knöpfe nie gleich beschriftet: confirmLabel „Abbrechen“
//     verlangt ein eigenes cancelLabel, und jede Frage, die mit „abbrechen“ endet, setzt cancelLabel.
//   - Ein Knopf, der „Löschen/Entfernen/Widerrufen“ heißt, ist ein gefährlicher Knopf (danger oder
//     per Fragetext abgeleitet).
// Fragen, die nur als Variable übergeben werden, lassen sich statisch nicht lesen; sie werden übersprungen
// (rmm-flags-ui, rmm-tools-ui, rmm-access-ui, app-itdoku-tabs, rmm.js decideReenroll sind von Hand geprüft).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const dialogSrc = fs.readFileSync(path.join(ROOT, "shared", "dialog.js"), "utf8");

// LABELS / DANGER_RE / labelFor aus shared/dialog.js herauslösen — dieselbe Regel wie im Browser.
const { labelFor, DANGER_RE } = new Function(
  `${dialogSrc.match(/const DANGER_RE = [^\n]+/)[0]}\n${dialogSrc.match(/const LABELS = \[[\s\S]*?\n {2}\];/)[0]}\n${dialogSrc.match(/function labelFor\(message\) \{[\s\S]*?\n {2}\}/)[0]}\nreturn { labelFor, DANGER_RE };`
)();

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

// Jeder Aufruf stackDialog.confirm(…): die Argumentliste als Text, mit Quelltextzeile.
function calls() {
  const out = [];
  for (const app of ["doku", "labels", "emergency"]) {
    for (const file of walk(path.join(ROOT, app, "public")).filter((f) => f.endsWith(".js"))) {
      const src = fs.readFileSync(file, "utf8");
      let i = -1;
      while ((i = src.indexOf("stackDialog.confirm(", i + 1)) >= 0) {
        let j = i + "stackDialog.confirm(".length;
        let depth = 1;
        let quote = null;
        for (; j < src.length && depth > 0; j++) {
          const c = src[j];
          if (quote) {
            if (c === "\\") j++;
            else if (c === quote) quote = null;
            else if (quote === "`" && c === "$" && src[j + 1] === "{") {
              let d = 1;
              j += 2;
              while (d > 0 && j < src.length) { if (src[j] === "{") d++; else if (src[j] === "}") d--; j++; }
              j--;
            }
            continue;
          }
          if (c === '"' || c === "'" || c === "`") quote = c;
          else if (c === "(") depth++;
          else if (c === ")") depth--;
        }
        const arg = src.slice(i + "stackDialog.confirm(".length, j - 1);
        out.push({ where: `${path.relative(ROOT, file)}:${src.slice(0, i).split("\n").length}`, arg });
      }
    }
  }
  return out;
}

const ALL = calls();
const labelOf = (arg) => (/confirmLabel:\s*"([^"]*)"/.exec(arg) || [])[1];
const hasLabelOption = (arg) => /confirmLabel:/.test(arg);
// Die Frage als Text, wenn sie ein Literal ist (sonst null).
const literalMessage = (arg) => (/^\s*(["`])((?:\\.|(?!\1)[\s\S])*)\1/.exec(arg) || [])[2] ?? null;

test("es gibt Rückfragen zu prüfen (Suchmuster lebt)", () => {
  assert.ok(ALL.length > 100, `nur ${ALL.length} Aufrufe gefunden`);
});

test("kein Knopf heißt „Bestätigen“: ohne confirmLabel muss der Fragetext ein Knopfwort ergeben", () => {
  const bad = [];
  for (const { where, arg } of ALL) {
    if (hasLabelOption(arg)) {
      if (labelOf(arg) === "Bestätigen") bad.push(where);
      continue;
    }
    const msg = literalMessage(arg);
    if (msg !== null && labelFor(msg) === "Bestätigen") bad.push(where);
  }
  assert.deepEqual(bad, [], `Rückfragen mit dem Knopf „Bestätigen“: ${bad.join(", ")}`);
});

test("Abbrechen-Rückfragen: Bestätigen- und Abbruch-Knopf sind nie beide „Abbrechen“", () => {
  const bad = [];
  for (const { where, arg } of ALL) {
    const msg = literalMessage(arg) || "";
    const aboutCancel = /abbrechen\?/i.test(msg) || /abbrech/i.test(labelOf(arg) || "");
    if (!aboutCancel) continue;
    if (!/cancelLabel:/.test(arg) && labelOf(arg) === "Abbrechen") bad.push(`${where} (beide Knöpfe „Abbrechen“)`);
    else if (!/cancelLabel:/.test(arg)) bad.push(`${where} (Frage nach dem Abbrechen ohne cancelLabel)`);
  }
  assert.deepEqual(bad, [], bad.join("; "));
});

test("Knöpfe „Löschen“, „Entfernen“, „Widerrufen“ und „Verwerfen“ sind gefährlich gestaltet", () => {
  const bad = [];
  for (const { where, arg } of ALL) {
    const label = labelOf(arg);
    if (!label || !/^(Löschen|Entfernen|Widerrufen|Verwerfen|Sperren)$/.test(label)) continue;
    const explicit = /danger:\s*(true|false)/.exec(arg);
    const danger = explicit ? explicit[1] === "true" : DANGER_RE.test(arg);
    if (!danger) bad.push(where);
  }
  assert.deepEqual(bad, [], `Knopf „${"Löschen"} …“ ohne rote Gestaltung: ${bad.join(", ")}`);
});
