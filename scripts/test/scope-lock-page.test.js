"use strict";
// Sperrseite für Konten mit beschränktem Kundenkreis (Durchklick Phase O, 2026-12-08). Vorher sah eine
// gesperrte App aus wie kaputt: Maske sichtbar, jede Abfrage 403, Knöpfe ohne Wirkung, Kontomenü
// „Unbekannt“. Der Vertrag hat drei Teile, und jeder bricht still, wenn man ihn einzeln ändert:
//   stack-core (scopeLock)     kennzeichnet Antworten an gesperrte Konten mit dem Kopf X-Scope-Locked
//   shared/account-menu.js     liest den Kopf an /api/me, setzt data-scope-locked, meldet stack:scope-locked
//   shared/app-shell.js        zeigt die Sperrseite — außer die Seite trägt data-scope-lock="off"
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const SHELL = read("shared", "app-shell.js");
const MENU = read("shared", "account-menu.js");
const CORE = read("packages", "stack-core", "stack-scope.js");

// Apps mit Sperrriegel: jedes Verzeichnis, dessen server.js scopeLock( einhängt.
const LOCKED = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith(".") && fs.existsSync(path.join(ROOT, d.name, "server.js")))
  .map((d) => d.name)
  .filter((app) => /scopeLock\(\{/.test(read(app, "server.js")))
  .sort();

function htmlFiles(app) {
  const dir = path.join(ROOT, app, "public");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".html")).map((f) => path.join(app, "public", f)) : [];
}

test("Vertrag: derselbe Kopfname, dasselbe Merkmal und dasselbe Ereignis in allen drei Teilen", () => {
  const header = /const LOCK_HEADER = "([^"]+)";/.exec(CORE);
  assert.ok(header, "LOCK_HEADER in stack-scope.js");
  assert.ok(MENU.includes(`.get("${header[1]}")`), "account-menu.js liest genau diesen Kopf");
  assert.ok(MENU.includes('setAttribute("data-scope-locked", lock === "1" ? "" : "unknown")'), "account-menu.js setzt das Merkmal (leer = beschränkt, unknown = Rechte nicht prüfbar)");
  assert.ok(CORE.includes('res.setHeader(LOCK_HEADER, unknown ? "unknown" : "1")'), "stack-scope.js kennt genau diese zwei Werte");
  assert.ok(SHELL.includes('getAttribute("data-scope-locked") === "unknown"'), "app-shell.js wählt danach den Text");
  assert.ok(SHELL.includes('hasAttribute("data-scope-locked")'), "app-shell.js liest das Merkmal (Antwort kam vor dem Start der Shell)");
  const event = /new CustomEvent\("(stack:[a-z-]+)"\)/.exec(MENU);
  assert.ok(event, "account-menu.js meldet ein Ereignis");
  assert.ok(SHELL.includes(`addEventListener("${event[1]}", showScopeLock)`), "app-shell.js hört auf dasselbe Ereignis");
  assert.match(SHELL, /function init\(\) \{[\s\S]{0,200}watchScopeLock\(\);[\s\S]*?if \(!buildShell\(\)\) return;/, "vor dem frühen Ausstieg von init() eingehängt");
});

// Review vor Ausrollen 3, Befund 1 (im Browser nachgestellt): know beantwortet /api/me einem gesperrten
// Konto mit 200 + ETag + Kopf. Wird das Konto entsperrt, schickt der Server auf die Nachfrage ein 304
// ohne den Kopf, der Browser-Cache behält den alten, und die Sperrseite bliebe stehen. Das Kontomenü
// fragt deshalb am Cache vorbei.
test("Kontomenü fragt /api/me am HTTP-Cache vorbei (ein 304 brächte den alten Sperrkopf zurück)", () => {
  const calls = [...MENU.matchAll(/fetch\("\/api\/me"([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(calls, [', { cache: "no-store" }']);
});

test("gesperrte Apps: es sind die acht ohne Kundenfilter, und jede Startseite kann die Sperrseite zeigen", () => {
  assert.deepEqual(LOCKED, ["emergency", "go", "know", "labels", "lookup", "runbooks", "share", "speak"]);
  for (const app of LOCKED) {
    const html = read(app, "public", "index.html");
    assert.ok(html.includes('src="/shared/account-menu.js"'), `${app}: account-menu.js`);
    assert.ok(html.includes('src="/shared/app-shell.js"'), `${app}: app-shell.js`);
    assert.match(html, /<main[\s>]/, `${app}: <main>`);
    assert.ok(!/data-scope-lock=/.test(html), `${app}: die Startseite schaltet die Sperrseite nicht ab`);
  }
});

test("abgeschaltet ist die Sperrseite nur im Handbuch, und nur dessen Lesepfade sind im Riegel offen", () => {
  const off = LOCKED.flatMap(htmlFiles).filter((f) => /<html[^>]*data-scope-lock="off"/.test(read(f)));
  assert.deepEqual(off.map((f) => f.split(path.sep).join("/")), ["know/public/handbuch.html"]);
  for (const app of LOCKED) {
    const readable = /readable:\s*(\/.+?\/i?)\s*[,}]/.exec(read(app, "server.js"));
    if (app === "know") assert.ok(readable && /handbuch/.test(readable[1]), "know: readable nennt das Handbuch");
    else assert.equal(readable, null, `${app}: kein lesbarer Pfad`);
  }
});

// --- showScopeLock im vm-Kontext mit einem kleinen DOM-Ersatz ----------------------------------------

function extract(name) {
  const at = SHELL.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} nicht gefunden`);
  let i = SHELL.indexOf("{", at), depth = 0;
  for (; i < SHELL.length; i++) {
    if (SHELL[i] === "{") depth++;
    else if (SHELL[i] === "}" && --depth === 0) break;
  }
  return SHELL.slice(at, i + 1);
}

function fakePage({ optOut = false, unknown = false, links = { dashboard: "https://stack.example.test/", help: "https://know.stack.example.test/handbuch" } } = {}) {
  const attrs = (init = {}) => {
    const a = { ...init };
    return { a, getAttribute: (k) => (k in a ? a[k] : null), setAttribute: (k, v) => { a[k] = String(v); }, hasAttribute: (k) => k in a };
  };
  const state = { inserted: [], parts: {}, anchors: [] };
  const root = attrs({ "data-app": "runbooks", ...(optOut ? { "data-scope-lock": "off" } : {}), ...(unknown ? { "data-scope-locked": "unknown" } : {}) });
  const appMain = { ...attrs(), hidden: false };
  appMain.parentNode = { insertBefore: (node, ref) => state.inserted.push({ node, before: ref }) };
  const skip = attrs({ href: "#main" });
  const part = (sel) => state.parts[sel] || (state.parts[sel] = {
    textContent: "", children: [], firstChild: null, removed: false,
    appendChild(c) { this.children.push(c); this.firstChild = this.children[0]; },
    remove() { this.removed = true; },
  });
  const document = {
    documentElement: root,
    getElementById: (id) => (id === "scope-lock" && state.inserted.length ? state.inserted[0].node : null),
    querySelector: (sel) => (sel === "main" ? appMain : null),
    querySelectorAll: (sel) => (sel === "a.skip-link" ? [skip] : []),
    createElement: () => { const a = { ...attrs(), className: "", textContent: "" }; state.anchors.push(a); return a; },
  };
  const ctx = vm.createContext({
    document,
    location: { href: "https://runbooks.stack.example.test/#/liste" },
    window: { stack: { links } },
    el: () => ({ id: "scope-lock", querySelector: part }),
    appLabel: (slug) => ({ runbooks: "Runbooks" })[slug] || slug,
    safeUrl: (u) => (typeof u === "string" && /^https:\/\//.test(u) ? u : null),
  });
  vm.runInContext(`${extract("scopeLockText")}\n${extract("showScopeLock")}\nthis.show = showScopeLock;`, ctx);
  return { show: ctx.show, state, root, appMain, skip };
}

test("Sperrseite: steht vor dem <main> der App, nennt die App, bietet Übersicht und Handbuch", () => {
  const p = fakePage();
  assert.equal(p.show(), true);
  assert.equal(p.state.inserted.length, 1);
  assert.equal(p.state.inserted[0].before, p.appMain, "vor dem <main> der App eingefügt");
  assert.equal(p.appMain.hidden, true);
  assert.equal(p.appMain.a.inert, "", "per Tastatur nicht mehr erreichbar");
  assert.equal(p.root.a["data-scope-lock"], "on", "trägt die Regel in app-shell.css");
  assert.equal(p.state.parts.h1.textContent, "Runbooks");
  assert.match(p.state.parts[".empty-state p"].textContent, /^Runbooks trennt .* Verwaltung\.$/);
  assert.ok(p.state.parts.h2.textContent.length > 10);
  assert.deepEqual(p.state.anchors.map((a) => [a.textContent, a.a.href, a.className]), [
    ["Zur Übersicht", "https://stack.example.test/", "btn btn-primary"],
    ["Handbuch öffnen", "https://know.stack.example.test/handbuch", "btn btn-secondary"],
  ]);
  assert.equal(p.skip.a.href, "#scope-lock", "der Sprunglink zeigt auf die Sperrseite");
  assert.equal(p.show(), true, "zweiter Aufruf");
  assert.equal(p.state.inserted.length, 1, "nie doppelt");
});

test("Sperrseite bei nicht prüfbaren Rechten: eigener Text ohne Behauptung über den Kundenkreis, „Erneut versuchen“", () => {
  const p = fakePage({ unknown: true });
  assert.equal(p.show(), true);
  assert.equal(p.state.parts.h1.textContent, "Runbooks");
  const words = [p.state.parts[".view-header p"], p.state.parts.h2, p.state.parts[".empty-state p"]].map((n) => n.textContent).join(" ");
  assert.match(words, /Rechte konnten gerade nicht geprüft werden/);
  assert.doesNotMatch(words, /beschränkt|Kundenkreis|einzelne Kunden/, "träfe auch unbeschränkte Konten");
  assert.deepEqual(p.state.anchors.map((a) => [a.textContent, a.a.href, a.className]), [
    ["Erneut versuchen", "https://runbooks.stack.example.test/#/liste", "btn btn-primary"],
    ["Zur Übersicht", "https://stack.example.test/", "btn btn-secondary"],
  ]);
  // Der Normalfall nennt den Grund weiter ausdrücklich.
  const normal = fakePage();
  normal.show();
  assert.match(normal.state.parts.h2.textContent, /einzelne Kunden beschränkt/);
});

test("Sperrseite: bleibt aus, wenn die Seite sie abschaltet; ohne Ziele keine leere Knopfzeile", () => {
  const off = fakePage({ optOut: true });
  assert.equal(off.show(), false);
  assert.equal(off.state.inserted.length, 0);
  assert.equal(off.appMain.hidden, false);
  assert.equal(off.root.a["data-scope-lock"], "off");

  const bare = fakePage({ links: {} });
  assert.equal(bare.show(), true);
  assert.equal(bare.state.anchors.length, 0);
  assert.equal(bare.state.parts[".cluster"].removed, true);
});

// Der DOM-Ersatz oben liefert zu jedem Selektor einen Knoten. Im Browser gäbe ein Selektor ohne Treffer
// null und damit einen Skriptfehler genau auf der Seite, die Fehler erklären soll: Markup und Selektoren
// von showScopeLock müssen deshalb zusammenpassen, und das Markup folgt dem Katalog (shared/design.html).
test("Sperrseite: jeder Selektor trifft das eigene Markup; Kopf und Leerzustand wie im Katalog", () => {
  const fn = extract("showScopeLock");
  const html = [...fn.matchAll(/'(<[^']*>)'/g)].map((m) => m[1]).join("") + "</main>";
  assert.match(html, /^<main id="scope-lock" class="page-narrow" tabindex="-1"><div class="view-header"><div><h1><\/h1><p><\/p><\/div><\/div><div class="empty-state"><h2><\/h2><p><\/p><div class="cluster"><\/div><\/div><\/main>/);
  const selectors = [...fn.matchAll(/lock\.querySelector\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual(selectors, ["h1", ".view-header p", "h2", ".empty-state p", ".cluster"]);
  for (const sel of selectors) {
    const [first, second] = sel.split(" ");
    const scope = second ? html.slice(html.indexOf(`class="${first.slice(1)}"`)) : html;
    const target = second || first;
    assert.ok(second ? html.includes(`class="${first.slice(1)}"`) : true, `${sel}: Rahmen fehlt`);
    assert.ok(target.startsWith(".") ? scope.includes(`class="${target.slice(1)}"`) : scope.includes(`<${target}>`), `${sel}: kein Treffer im Markup`);
  }
});

test("Stil: die Regel hält das <main> der App zu, die Sperrseite selbst nicht", () => {
  const css = read("shared", "app-shell.css");
  assert.match(css, /html\[data-scope-lock="on"\] main:not\(#scope-lock\) \{ display: none !important; \}/);
});
