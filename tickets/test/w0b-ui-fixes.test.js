// Welle 0b (Tickets): Aktionsleiste schmal, Mehr-Menü im Fenster, eine Abschlussfrage, Rückfragen
// bei Terminabsage und Geräteentfernung, Glocke ohne Abfrage-Flut, Sprunglink ohne Router.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
// Die tickets-Dateien liegen neben dem Test; shared/ nur im vollen Repo (im App-Container fehlt es,
// dort werden die shared-Tests übersprungen und laufen in der CI/im Arbeitsbaum).
const read = (...p) => fs.readFileSync(p[0] === "shared" ? path.join(ROOT, ...p) : path.join(__dirname, "..", ...p.slice(1)), "utf8");
const HAS_SHARED = fs.existsSync(path.join(ROOT, "shared", "more-menu.js"));
const sharedOnly = { skip: HAS_SHARED ? false : "shared/ nicht eingehängt" };

test("F3: Aktionsleiste bricht auf dem Handy um statt abzuschneiden", () => {
  const css = read("tickets", "public", "styles.css");
  const m = css.match(/@media \(max-width: 640px\) \{[^}]*?\.detail-bar \{([^}]*)\}/);
  assert.ok(m, "Handy-Regel für .detail-bar fehlt");
  assert.match(m[1], /flex-wrap:\s*wrap/);
  assert.doesNotMatch(m[1], /nowrap/);
});

test("F4: Aktionsleiste hat kein transform (sonst wäre sie der Bezug für position: fixed)", () => {
  const css = read("tickets", "public", "styles.css");
  const rule = css.slice(css.indexOf(".detail-bar {"), css.indexOf("}", css.indexOf(".detail-bar {")));
  assert.doesNotMatch(rule.replace(/\/\*[\s\S]*?\*\//g, ""), /transform/);
});

// placeAt gegen einen Vorfahren mit transform: der Versatz der (0,0)-Ecke wird ausgeglichen.
function loadMoreMenu(originOffset) {
  const listeners = [];
  const doc = { documentElement: { clientWidth: 1440 }, addEventListener() {}, contains: () => true };
  const win = { innerHeight: 900, addEventListener() {} };
  vm.runInNewContext(read("shared", "more-menu.js"), { window: win, document: doc, Node: function () {} });
  return win.stackMoreMenu;
}
function fakeList(originOffset) {
  const style = {};
  return {
    style,
    classList: { contains: () => false, toggle() {} },
    offsetWidth: 200,
    scrollHeight: 300,
    getBoundingClientRect() {
      // Bezug ist ein um (offX, offY) verschobener Vorfahre: top/left 0 liegen dort.
      return { left: parseFloat(style.left) + originOffset.x, top: parseFloat(style.top) + originOffset.y };
    },
  };
}
test("F4: Mehr-Menü bleibt im Fenster, auch wenn ein Vorfahre transformiert ist", sharedOnly, () => {
  const mm = loadMoreMenu();
  for (const origin of [{ x: 0, y: 0 }, { x: -308, y: 826 }]) {
    const list = fakeList(origin);
    const btn = { getBoundingClientRect: () => ({ left: 900, right: 1000, top: 850, bottom: 880 }) };
    mm.placeAt(btn, list);
    const top = parseFloat(list.style.top) + origin.y;
    const left = parseFloat(list.style.left) + origin.x;
    assert.ok(top >= 0 && top + 300 <= 900, `oben/unten im Fenster (top ${top}) bei Versatz ${origin.y}`);
    assert.ok(left >= 0 && left + 200 <= 1440, `links/rechts im Fenster (left ${left})`);
    assert.ok(top + 300 <= 850, "öffnet nach oben, weil unten kein Platz ist");
  }
});

test("Abschluss mit laufender Zeitmessung: genau eine Rückfrage", () => {
  const app = read("tickets", "public", "app.js");
  const i = app.indexOf("async function confirmStatusIfNeeded");
  const body = app.slice(i, app.indexOf("document.getElementById(\"td-status\")", i));
  assert.match(body, /confirmed = true;/);
  assert.match(body, /const ok = confirmed \|\| await confirmCloseDialog/);
  assert.match(body, /confirmStatusIfNeeded\(status, \{ confirmed: true \}\)/);
});

test("Termin absagen und Gerät entfernen fragen vorher; Erledigt bleibt ohne Rückfrage", () => {
  const pl = read("tickets", "public", "planning.js");
  const j = pl.indexOf("else if (st) {");
  const st = pl.slice(j, pl.indexOf("} else if (del)", j));
  assert.match(st, /apptStatus === "abgesagt"[\s\S]*confirmDialog\([\s\S]*benachrichtigt/);
  assert.ok(st.indexOf("confirmDialog") < st.indexOf("api("));
  const app = read("tickets", "public", "app.js");
  const k = app.indexOf('getElementById("device-clear")');
  const blk = app.slice(k, app.indexOf("loadKnowledge(t.id)", k));
  assert.match(blk, /stackDialog\.confirm\(/);
  assert.ok(blk.indexOf("stackDialog.confirm") < blk.indexOf("api("));
});

test("Glocke: höchstens eine Zählerabfrage je Fenster, Antwort seitenübergreifend gemerkt", sharedOnly, () => {
  const bell = read("shared", "bell.js");
  assert.match(bell, /MIN_GAP_MS = 20000/);
  assert.match(bell, /if \(Date\.now\(\) - lastFetchAt < MIN_GAP_MS\) return;/);
  assert.match(bell, /sessionStorage/);
  assert.match(bell, /refresh: \(\) => refreshCount\(true\)/);
});

test("Sprunglink: Fokus aufs Ziel per Skript, kein Hash-Wechsel (zentral in app-shell.js)", sharedOnly, () => {
  const shell = read("shared", "app-shell.js");
  assert.match(shell, /closest\("a\.skip-link"\)/);
  const i = shell.indexOf('closest("a.skip-link")');
  const blk = shell.slice(i, i + 700);
  assert.match(blk, /preventDefault\(\)/);
  assert.match(blk, /dest\.focus\(/);
});
