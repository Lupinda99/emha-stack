// shared/app-shell.js: Seitentitel und Fokus je Ansicht (AX-07), unbekannte Hash-Route (RA-01),
// Kopfleiste am Handy (RA-10/ID-07) und zweizeilige Leiste (DK-11).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "app-shell.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "app-shell.css"), "utf8");
const fnSrc = (name) => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(name);
};
const viewTitle = new Function(`${fnSrc("viewTitle")}; return viewTitle;`)();

test("AX-07: Titel „H1 · App · Marke“, ohne Doppelung", () => {
  assert.equal(viewTitle("Geräte", "Dokumentation", "emha.app"), "Geräte · Dokumentation · emha.app");
  assert.equal(viewTitle("  Kunde\n  Musterbau ", "Dokumentation", "emha.app"), "Kunde Musterbau · Dokumentation · emha.app");
  assert.equal(viewTitle("Dokumentation", "Dokumentation", "emha.app"), "Dokumentation · emha.app", "Startansicht heißt wie die App");
  assert.equal(viewTitle("", "Einstellungen", "emha.app"), "Einstellungen · emha.app");
  assert.equal(viewTitle("emha.app", "", "emha.app"), "emha.app");
});

test("AX-07: Apps mit eigenem Titel bleiben unberührt; Fokus nur nach Navigation, nie beim Tippen", () => {
  assert.match(src, /const OWN_TITLE_APPS = \["tickets", "customers", "go", "portal"\]/);
  assert.match(src, /appSlug === "know" && \/\\\/handbuch\/\.test\(location\.pathname\)/);
  assert.match(src, /root\.hasAttribute\("data-own-title"\)/);
  const apply = fnSrc("applyViewTitle");
  assert.match(apply, /document\.title !== lastTitle\)\) \{\s*titleOwned = true;/, "Titel, den die App selbst ändert, gehört ihr");
  const focus = fnSrc("focusViewHeading");
  assert.match(focus, /typingTarget\(activeEl\)/, "nie während jemand tippt");
  assert.match(focus, /intent\.hashChanged \|\| location\.hash !== intent\.startHash/, "nur nach Adresswechsel");
  assert.match(focus, /if \(!stillOnNav\) return;/, "die App hat den Fokus selbst gesetzt");
  assert.match(focus, /intent\.wasTab && text === intent\.h1Text/, "Reiter derselben Sache: Fokus bleibt in der Reiterleiste");
  const intent = fnSrc("noteNavIntent");
  assert.match(intent, /closest\(NAV_SCOPE\)/);
  assert.match(intent, /url\.hash === location\.hash\) return;/);
  // Erstes Laden: es gibt keine Absicht ohne Klick.
  assert.match(src, /let navIntent = null;/);
  assert.match(src, /document\.addEventListener\("click", noteNavIntent, true\)/);
});

test("AX-07: Fokus-Nachführung holt die H1 nur zurück, wenn sie ersetzt wurde — nie nach eigenem Klick daneben", () => {
  const make = new Function("document", "viewHeading", "putFocus",
    `let focusFollow = null; ${fnSrc("followFocus")}; ${fnSrc("stopFollowOnPointer")};
     return { set: (f) => { focusFollow = f; }, get: () => focusFollow, followFocus, stopFollowOnPointer };`);
  const body = { tag: "body" };
  const doc = { body, activeElement: body };
  const mkH1 = (connected) => ({ textContent: "Geräte", isConnected: connected, contains: (t) => t === "in-h1" });
  let heading = null;
  const focused = [];
  const api = make(doc, () => heading, (h) => focused.push(h));
  // 1) Überschrift steht noch, Fokus auf <body> (Klick daneben): nicht zurückholen, Nachführung endet.
  const old = mkH1(true);
  heading = old;
  api.set({ text: "Geräte", until: Date.now() + 2000, h1: old });
  api.followFocus();
  assert.equal(focused.length, 0);
  assert.equal(api.get(), null);
  // 2) Überschrift wurde ersetzt (Daten nachgeladen): neue H1 bekommt den Fokus.
  const gone = mkH1(false);
  const fresh = mkH1(true);
  heading = fresh;
  api.set({ text: "Geräte", until: Date.now() + 2000, h1: gone });
  api.followFocus();
  assert.deepEqual(focused, [fresh]);
  assert.equal(api.get().h1, fresh, "folgt ab jetzt der neuen Überschrift");
  // 3) Eigener Klick außerhalb der H1 beendet die Nachführung sofort.
  api.stopFollowOnPointer({ target: "irgendwo" });
  assert.equal(api.get(), null);
  api.set({ text: "Geräte", until: Date.now() + 2000, h1: fresh });
  api.stopFollowOnPointer({ target: "in-h1" });
  assert.ok(api.get(), "Klick auf die H1 selbst stört nicht");
});

test("RA-01: unknownRoute meldet und fällt ohne neuen Verlaufseintrag auf die Startansicht zurück", () => {
  const fn = fnSrc("unknownRoute");
  assert.match(fn, /Diese Ansicht gibt es nicht\./);
  assert.match(fn, /stackDialog\.notice\(message\)/);
  assert.match(fn, /location\.replace\(home\)/);
  assert.match(src, /unknownRoute: unknownRoute,/);
});

test("SY-09: die Shell zeichnet ihre Zeichen aus shared/icons.js", () => {
  assert.doesNotMatch(src, /const ICONS = \{/);
  assert.match(fnSrc("icon"), /window\.stackIcon/);
});

test("RA-10/ID-07: Avatar am Handy nach Glocke und Suche, Menü ganz außen; DK-11: Innenabstand der zweizeiligen Leiste", () => {
  const phone = css.slice(css.indexOf("@media (max-width: 640px) {", css.indexOf("Telefon: Hamburger")));
  assert.match(phone, /\.app-header > \.shell-bar > \.shell-tools > \* \{ order: 3;/);
  assert.match(phone, /\.app-header > nav \{ order: 4;/);
  assert.match(phone, /\.shell-burger \{ order: 5; \}/);
  const tablet = css.slice(css.indexOf("@media (min-width: 641px) and (max-width: 1279px) {"));
  assert.match(tablet.slice(0, 800), /\.app-header \{ flex-wrap: wrap; row-gap: 0; padding-top: var\(--space-2\); \}/);
  assert.match(css, /\.app-header\.nav-below \{ flex-wrap: wrap; row-gap: 0; padding-top: var\(--space-2\); \}/);
});
