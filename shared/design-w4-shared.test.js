// Design-Welle 4, Paket zentral: Bausteine in shared/ (nur Node-Bordmittel, läuft in der CI ohne node_modules).
//   Titelschema öffentlicher Seiten (stack.pageTitle / stack.setPageTitle in links.js)
//   Esc/Menü im Dialog, Dialog size:"xl", Meta-Liste, Auswahlfeld mit langem Text, Toast bei Werkzeug-Eingabe
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

// --- links.js im Kleinst-DOM -----------------------------------------------------------------------------------
function loadLinks({ name = "Muster IT", attrs = {}, title = "Vorher" } = {}) {
  const doc = {
    title,
    readyState: "complete",
    documentElement: { hasAttribute: (n) => n in attrs, dataset: { app: attrs["data-app"] || "" } },
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const sandbox = { document: doc, location: { hostname: "status.example.test" }, console };
  sandbox.window = sandbox;
  sandbox.stackBrand = { domain: "example.test", name, wordmark: "muster", tagline: "" };
  vm.createContext(sandbox);
  vm.runInContext(read("links.js"), sandbox, { filename: "links.js" });
  return { stack: sandbox.stack, doc };
}

test("pageTitle (Playbook 7f): „<Seitentitel> · <Marke>“, ohne Titel nur die Marke, nie doppelt", () => {
  const { stack } = loadLinks();
  assert.equal(stack.pageTitle("Freigabe Q3"), "Freigabe Q3 · Muster IT");
  assert.equal(stack.pageTitle(""), "Muster IT");
  assert.equal(stack.pageTitle(null), "Muster IT");
  assert.equal(stack.pageTitle("  Status \n Muster GmbH "), "Status Muster GmbH · Muster IT");
  assert.equal(stack.pageTitle("Muster IT"), "Muster IT");
  assert.equal(stack.pageTitle("Freigabe · Muster IT"), "Freigabe · Muster IT");
});

test("setPageTitle setzt document.title und gibt ihn zurück; ein Titel mit data-no-title bleibt von applyTitle unberührt", () => {
  const { stack, doc } = loadLinks({ attrs: { "data-formal": "", "data-no-title": "", "data-app": "status" }, title: "Status" });
  assert.equal(stack.setPageTitle("Dienste von Musterbau GmbH"), "Dienste von Musterbau GmbH · Muster IT");
  assert.equal(doc.title, "Dienste von Musterbau GmbH · Muster IT");
  stack.applyTitle();
  assert.equal(doc.title, "Dienste von Musterbau GmbH · Muster IT", "data-no-title: links.js ersetzt ihn nicht durch „App · Marke“");
});

// --- Kleinst-DOM aus dialog-drawer.test.js wiederverwendet (Abschnitt bis „function load()“) ---------------------
function makeDom() {
  const src = read("dialog-drawer.test.js");
  const a = src.indexOf("function makeDom()");
  const b = src.indexOf("function load()");
  assert.ok(a > 0 && b > a, "Kleinst-DOM in dialog-drawer.test.js nicht gefunden");
  return new Function(`${src.slice(a, b)}\nreturn makeDom();`)();
}
function loadDialog(extra = {}) {
  const dom = makeDom();
  const sandbox = { document: dom.doc, getComputedStyle: () => ({ position: "" }), setTimeout, clearTimeout, console, ...extra };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("dialog.js"), sandbox, { filename: "dialog.js" });
  dom.doc.body = dom.el("body");
  dom.doc.documentElement.appendChild(dom.doc.body);
  return { ...dom, D: sandbox.stackDialog, win: sandbox };
}

test("Esc bei offenem Menü im Dialog schließt zuerst das Menü, dann beim zweiten Esc den Dialog (Design-Welle 4, Rest aus Welle 3)", () => {
  const env = loadDialog();
  const { D, el, doc, press, win } = env;
  let menuOpen = true;
  const calls = [];
  win.stackMoreMenu = { escape: () => { if (!menuOpen) return false; menuOpen = false; calls.push("menu"); return true; } };
  const opener = el("button", { id: "opener" });
  doc.body.append(opener);
  opener.focus();
  const reasons = [];
  const p = D.open(el("div", {}, el("h2", {}), el("input", { id: "f" })), { onClose: (r) => reasons.push(r) });
  const ev = press("Escape");
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(calls, ["menu"]);
  assert.deepEqual(reasons, [], "Dialog bleibt offen");
  assert.ok(p.isConnected);
  press("Escape");
  assert.deepEqual(reasons, ["escape"], "zweites Esc schließt den Dialog");
});

test("Esc im Seitenpanel (drawer) mit offenem Zeilenmenü schließt zuerst das Zeilenmenü", () => {
  const env = loadDialog();
  const { D, el, doc, press, win } = env;
  let open = true;
  win.stackRowMenu = { escape: () => { if (!open) return false; open = false; return true; } };
  const opener = el("button", {});
  doc.body.append(opener);
  opener.focus();
  const reasons = [];
  const p = D.open(el("div", {}, el("h2", {}), el("input", { id: "f" })), { drawer: true, onClose: (r) => reasons.push(r) });
  press("Escape");
  assert.deepEqual(reasons, []);
  assert.ok(p.isConnected);
  press("Escape");
  assert.deepEqual(reasons, ["escape"]);
});

test("Menüs liefern escape() und isOpen() (more-menu.js, row-menu.js) – die Dialog-Prüfung hängt daran", () => {
  assert.match(read("more-menu.js"), /isOpen: \(\) => !!open, escape: \(\) => \{ if \(!open\) return false; close\(true\); return true; \}/);
  const row = read("row-menu.js");
  assert.match(row, /isOpen: \(\) => !!state/);
  assert.match(row, /escape: \(\) => \{ if \(!state\) return false; close\(true\); return true; \}/);
  const dlg = read("dialog.js");
  assert.equal((dlg.match(/if \(closeOpenMenu\(\)\) return;/g) || []).length, 2, "beide Esc-Wege (Fokusfalle und open()) fragen zuerst das Menü");
});

test("size: \"xl\" setzt .is-xl an der Karte, ersetzt wide; ohne Option bleibt die Karte unverändert", () => {
  const env = loadDialog();
  const { D, el } = env;
  const mk = (opts) => D.open(el("div", {}, el("h2", {})), opts);
  const card = (p) => p.querySelector(".dialog-card") || p;
  assert.match(String(card(mk({ size: "xl" })).className), /dialog-card is-xl(\s|$)/);
  const wide = card(mk({ wide: true }));
  assert.match(String(wide.className), /is-wide/);
  assert.doesNotMatch(String(wide.className), /is-xl/);
  const both = card(mk({ wide: true, size: "xl" }));
  assert.match(String(both.className), /is-xl/);
  assert.doesNotMatch(String(both.className), /is-wide/);
  assert.equal(String(card(mk({})).className), "dialog-card");
  const css = read("tokens.css");
  assert.match(css, /\.dialog-card\.is-xl \{ max-width: min\(880px, 100%\); \}/);
});

test("Meta-Liste: Trennpunkt nur zwischen vorhandenen Werten, nie führend (CSS-Regeln für .meta-list und Handy-Karten)", () => {
  const css = read("tokens.css");
  // Karten-Zelle: kein ::before mehr, Punkt als ::after hinter einer nicht leeren Zelle mit nicht leerer Nachfolgerin
  assert.doesNotMatch(css, /\[data-card="meta"\] ~ \[data-card="meta"\]::before/);
  assert.match(css, /\[data-card="meta"\]:not\(:empty\):has\(~ \[data-card="meta"\]:not\(:empty\)\)::after \{ content: "·"/);
  assert.match(css, /\.meta-list > :empty \{ display: none; \}/);
  assert.match(css, /\.meta-list > :not\(:empty\):has\(~ :not\(:empty\)\)::after \{ content: "·\\200b"/);
  assert.doesNotMatch(css, /\.meta-list[^{]*::before/, "kein führender Punkt");
  assert.match(read("design.html"), /class="meta-list"/);
});

test("Auswahlfeld (base-select): Zeichen sitzt absolut rechts, Text bekommt Platz rechts und wird abgeschnitten", () => {
  const css = read("tokens.css");
  const i = css.indexOf("@supports (appearance: base-select)");
  assert.ok(i > 0);
  const block = css.slice(i, i + 3000);
  assert.match(block, /padding-right: calc\(0\.7rem \+ 16px \+ var\(--space-2\)\) !important/);
  assert.match(block, /::picker-icon \{[^}]*position: absolute;[^}]*right: 0\.7rem/s);
  assert.match(block, /white-space: nowrap;\s*overflow: hidden;/);
  // Ausblendfläche in der Farbe des Feldes selbst (erbt), nie fest var(--bg): durchsichtige/andersfarbige Felder
  // (tickets .ticket-props .fact-select) zeigten sonst einen fremden Streifen. Hook --select-fade für durchsichtige.
  assert.match(block, /::after \{[^}]*background-color: var\(--select-fade, inherit\);[^}]*mask-image: linear-gradient/s);
  assert.doesNotMatch(block, /linear-gradient\([^)]*var\(--bg\)/);
});

test("Toast auf dem Handy: bei Werkzeug-Ansichten (.tool-input) oben unter der Kopfleiste, nie über dem Eingabeknopf", () => {
  const css = read("tokens.css");
  assert.match(css, /html:has\(\.tool-input\) \.toast-region,\s*html:has\(\.tool-input\):has\(\.save-bar:not\(\[hidden\]\)\) \.toast-region \{\s*top: calc\(var\(--shell-header-h, var\(--header-h, 64px\)\) \+ var\(--space-2\)\);\s*bottom: auto;/);
  // nur im Handy-Block (max-width: 640px)
  const at = css.indexOf("html:has(.tool-input) .toast-region");
  const mq = css.lastIndexOf("@media (max-width: 640px)", at);
  assert.ok(mq > 0 && css.indexOf("\n}\n", mq) > at, "Regel steht im Handy-Block");
});
