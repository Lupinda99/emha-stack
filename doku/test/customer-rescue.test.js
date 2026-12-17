"use strict";
// Kundenrahmen (customer-tabs-ui.js) und eingebettete Köpfe (Design-Welle 3, Nachzug): der Rahmen ersetzt den Kopf einer
// eingebetteten Ansicht durch den Kundenkopf und rettet nur, was er kennt. Rot wird dieser Test, sobald
//   (1) die Rettung nicht mehr ALLES im .page-actions des eingebetteten Kopfes mitnimmt (statt einer festen Liste), oder
//   (2) ein eingebetteter Kopf (customerSlotHtml) eine Option setzt, die der Rahmen fallen lässt (Pfad, Symbol, Zeile neben
//       der H1, Statuszeile, Zusatz unter der Einleitung, eigene Attribute). Übernommen werden nur title, intro/introHtml, actions.
// Die Quelltexte sind klassische Browser-Skripte ohne DOM-Test in der CI: geprüft wird am Quelltext.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PUBLIC = path.join(__dirname, "..", "public");
const FRAME = fs.readFileSync(path.join(PUBLIC, "customer-tabs-ui.js"), "utf8");
const KEPT = new Set(["title", "cls", "intro", "introHtml", "actions"]);

// Schlüssel der obersten Ebene eines Objektliterals ab `{` (Zeichenketten, Schablonen und Klammern werden übersprungen).
function topLevelKeys(src, open) {
  const keys = [];
  let depth = 0, i = open, tpl = [];
  const skipString = (q) => { for (i++; i < src.length && src[i] !== q; i++) if (src[i] === "\\") i++; };
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') { skipString(c); continue; }
    if (c === "`") {
      // Schablone mit ${…}: verschachtelt zählen
      let d = 0;
      for (i++; i < src.length; i++) {
        if (src[i] === "\\") { i++; continue; }
        if (src[i] === "`" && d === 0) break;
        if (src[i] === "$" && src[i + 1] === "{") { d++; i++; continue; }
        if (src[i] === "}" && d > 0) d--;
        else if (src[i] === "`" && d > 0) { // verschachtelte Schablone in ${…}
          for (i++; i < src.length && src[i] !== "`"; i++) if (src[i] === "\\") i++;
        }
      }
      continue;
    }
    if (c === "{" || c === "(" || c === "[") { depth++; continue; }
    if (c === "}" || c === ")" || c === "]") { depth--; if (depth === 0) break; continue; }
    if (depth === 1) {
      const m = /^([A-Za-z_$][\w$]*)\s*:/.exec(src.slice(i, i + 80));
      const prev = src.slice(0, i).replace(/\s+$/, "").slice(-1);
      if (m && (prev === "{" || prev === ",")) { keys.push(m[1]); i += m[1].length - 1; }
    }
  }
  return keys;
}

test("Kundenrahmen rettet alles aus .page-actions des eingebetteten Kopfes, nicht nur eine Liste", () => {
  const m = /const RESCUE_HEADER_SELECTORS = \[([^\]]*)\]/.exec(FRAME);
  assert.ok(m, "RESCUE_HEADER_SELECTORS fehlt");
  assert.match(m[1], /"\.page-actions > \*"/, "ein Knoten, der in .page-actions steht, wird immer gerettet");
  // Menüs gehen ins Menü des Kundenkopfs: sie werden vor der Rettung herausgenommen, sonst stünde ein zweites „Mehr“ im Kopf.
  assert.ok(FRAME.indexOf('querySelectorAll(".more-menu")') < FRAME.indexOf("for (const sel of RESCUE_HEADER_SELECTORS)"), "Menüs zuerst herausnehmen");
});

test("eingebettete Köpfe (customerSlotHtml) setzen nur Optionen, die der Kundenrahmen übernimmt", () => {
  const seen = [];
  for (const f of fs.readdirSync(PUBLIC).filter((n) => n.endsWith(".js") && n !== "page-head.js")) {
    const src = fs.readFileSync(path.join(PUBLIC, f), "utf8");
    for (const m of src.matchAll(/customerSlotHtml\(\{/g)) {
      const keys = topLevelKeys(src, m.index + m[0].length - 1);
      seen.push(f);
      assert.ok(keys.length > 0, `${f}: Optionen von customerSlotHtml nicht lesbar`);
      for (const k of keys) assert.ok(KEPT.has(k), `${f}: customerSlotHtml({ ${k}: … }) – der Kundenrahmen lässt „${k}“ fallen. Aktion gehört in actions, sonst den Rahmen erweitern.`);
    }
  }
  assert.ok(seen.length >= 3, "mindestens die drei bekannten eingebetteten Köpfe (IT-Doku, RMM-Einstellungen, Compliance-Bericht)");
});
