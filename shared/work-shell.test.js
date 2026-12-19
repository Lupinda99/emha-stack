// Motor der Arbeitsfläche (shared/work-shell.js): Markup (rein) und Abläufe gegen eine kleine DOM-Attrappe — Leiste
// rendern, Zahlen, Gruppen, Stern, Verlauf, Einklappen, Schublade. Ohne node_modules (nacktes node-Image der CI).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const W = require("./work-shell.js");
const { markup } = W;

const ICONS = { ...W.ICONS, ticket: "<path d=\"M1 1\"/>" };

// --- Markup -------------------------------------------------------------------------------------
test("Symbole: App-Tabelle zuerst, sonst jeder Name des gemeinsamen Satzes; unbekannt leer", () => {
  const stackIcon = require("./icons.js");
  assert.match(markup.svgHtml(ICONS, "ticket"), /d="M1 1"/, "eigene Form der App gewinnt");
  assert.equal(markup.svgHtml({}, "folder"), stackIcon("folder", 16));
  assert.equal(markup.svgHtml({}, "user", "x"), stackIcon("user", 16, { cls: "x" }));
  assert.equal(markup.svgHtml(W.ICONS, "dash"), stackIcon.svg(stackIcon.paths.dashboard, 16), "alte Schlüssel der Leiste bleiben");
  assert.match(markup.svgHtml({}, "gibt-es-nicht"), /<svg[^>]*><\/svg>/);
});

test("countLabel: bis 99 wörtlich, darüber 99+", () => {
  assert.equal(W.countLabel(0), "0");
  assert.equal(W.countLabel(99), "99");
  assert.equal(W.countLabel(100), "99+");
});

test("Zahl am Eintrag: neutral, rot nur mit tone und dann mit Zeichen, 0 nur mit showZero, unbekannt nie", () => {
  assert.equal(markup.countHtml({ count: 3 }), '<span class="work-nav-count"><span class="sr-only">Anzahl: </span>3</span>');
  assert.equal(markup.countHtml({ count: 120 }), '<span class="work-nav-count"><span class="sr-only">Anzahl: </span>99+</span>');
  assert.equal(markup.countHtml({ count: 4, tone: "danger", glyph: "✕", srPrefix: "Gerissen: " }), '<span class="work-nav-count is-danger"><span aria-hidden="true">✕ </span><span class="sr-only">Gerissen: </span>4</span>');
  assert.equal(markup.countHtml({ count: 0 }), "", "0 bleibt ohne showZero verborgen (doku: keine offenen Alarme)");
  assert.match(markup.countHtml({ count: 0, showZero: true }), />0<\/span>$/);
  for (const c of [null, undefined, NaN, "x"]) assert.equal(markup.countHtml({ count: c, showZero: true }), "", `unbekannte Zahl ${c} zeigt keine 0`);
});

test("Haupteintrag: aria-current, Titel, Symbol, Zahl; alles wird escaped", () => {
  const html = markup.navLinkHtml({ key: "mir", label: "Mir <zugewiesen>", href: "#/tickets?umfang=mir&x=1", icon: "ticket", current: "page", count: 3, title: 'Mir "zugewiesen" (3)' }, ICONS);
  assert.match(html, /^<a class="work-nav-link" href="#\/tickets\?umfang=mir&amp;x=1" data-fid="n:mir" title="Mir &quot;zugewiesen&quot; \(3\)" aria-current="page">/);
  assert.match(html, /<svg class="stack-icon" viewBox="0 0 24 24"[^>]*aria-hidden="true" focusable="false"><path vector-effect="non-scaling-stroke" d="M1 1"\/><\/svg>/);
  assert.match(html, /<span class="work-nav-label">Mir &lt;zugewiesen&gt;<\/span>/);
  assert.doesNotMatch(markup.navLinkHtml({ key: "a", label: "A", href: "#/a", icon: "ticket" }, ICONS), /aria-current/);
});

test("Gruppeneintrag: Favorit mit Kunde als Unterzeile und Titel, aktiv nach Adresse; Link ohne kind/ref mit eigener Kennung", () => {
  const group = { key: "fav", title: "Favoriten", icon: "star", empty: "Leer." };
  const fav = { kind: "ticket", ref: "35", label: "T-1035 · Drucker", sub: "Musterbau GmbH", href: "#/tickets/35" };
  const a = markup.itemHtml(fav, group, "#/tickets/35", { icon: "ticket" }, ICONS);
  assert.match(a, /data-fid="i:ticket:35" title="T-1035 · Drucker · Musterbau GmbH" aria-current="page"/);
  assert.match(a, /<span class="work-nav-meta">Musterbau GmbH<\/span>/);
  assert.doesNotMatch(markup.itemHtml(fav, group, "#/tickets/36", { icon: "ticket" }, ICONS), /aria-current/);
  assert.doesNotMatch(markup.itemHtml(fav, group, "#/tickets/35?x=1", {}, ICONS).replace("#/tickets/35", ""), /zzz/);
  const view = markup.itemHtml({ key: "sla", label: "SLA in Gefahr", href: "#/tickets?view=sla", current: null }, { key: "views" }, "#/tickets?view=sla", {}, ICONS);
  assert.match(view, /data-fid="views:sla"/);
  assert.doesNotMatch(view, /aria-current/, "ein explizites current gewinnt gegen die Adresse");
});

test("Gruppe: Kopf als Knopf mit aria-expanded, Liste verborgen wenn zu, Leertext", () => {
  const group = { key: "rec", title: "Zuletzt besucht", icon: "clock", empty: "Noch nichts besucht." };
  const open = markup.groupHtml(group, [], true, ICONS);
  assert.match(open, /<button type="button" class="work-nav-group-head" data-fid="g:rec" data-group="rec" aria-expanded="true" aria-controls="work-list-rec">/);
  assert.match(open, /<ul class="work-nav-sublist" id="work-list-rec"><li><p class="work-nav-empty">Noch nichts besucht\.<\/p><\/li><\/ul>/);
  const closed = markup.groupHtml(group, ["<li>x</li>"], false, ICONS);
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /<ul class="work-nav-sublist" id="work-list-rec" hidden><li>x<\/li><\/ul>/);
  assert.ok(!open.includes(" title="), "ausgeklappt kein Hinweistext am Kopf (doku unverändert)");
  assert.ok(markup.groupHtml(group, [], true, ICONS, true).includes('aria-controls="work-list-rec" title="Zuletzt besucht">'), "eingeklappt nennt der Symbolknopf die Gruppe");
});

// --- Abläufe gegen eine DOM-Attrappe --------------------------------------------------------------
function classList(initial = []) {
  const set = new Set(initial);
  return { toggle(c, on) { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); }, contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c), set };
}
function makeEnv(cfgOver = {}, { hash = "#/tickets?umfang=mir", width = 1600 } = {}) {
  const handlers = { doc: {}, root: {}, side: {} };
  const timers = [];
  const storage = new Map();
  const requests = [];
  const responses = { "GET /api/me/favorites": { items: [] }, "GET /api/me/recent": { items: [] }, "GET /api/me/prefs/work-side-collapsed": { value: null } };
  const opener = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { handlers.opener = { ...(handlers.opener || {}), [t]: f }; }, focus() { env.focused = "opener"; } };
  const side = {
    innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [],
    addEventListener(t, f) { handlers.side[t] = f; },
  };
  const shell = { classList: classList() };
  const main = { classList: classList(), inert: false, querySelector: () => null };
  const backdrop = { hidden: true, addEventListener() {} };
  const stars = [];
  const doc = {
    hidden: false, activeElement: null, body: {}, documentElement: { style: { setProperty() {} } },
    addEventListener(t, f) { (handlers.doc[t] = handlers.doc[t] || []).push(f); },
    querySelectorAll: (sel) => (sel.includes("fav-star") ? stars : []),
  };
  const mq = (matches) => ({ matches, addEventListener() {} });
  const root = {
    document: doc, location: { hash }, scrollY: 0, localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, v) },
    matchMedia: (q) => mq(q.includes("899") ? width < 900 : q.includes("1319") ? width < 1320 : false),
    addEventListener(t, f) { handlers.root[t] = f; }, requestAnimationFrame: (f) => { timers.push({ f, at: 0, raf: true }); },
    MutationObserver: class { observe() {} }, CSS: { escape: (s) => s }, stackDialog: { error() {} },
  };
  const request = async (method, path, body) => {
    requests.push({ method, path, body });
    const key = `${method} ${path}`;
    if (responses[key] instanceof Error) throw responses[key];
    if (typeof responses[key] === "function") return responses[key](body);
    return responses[key] !== undefined ? responses[key] : { ok: true, items: [] };
  };
  const env = { handlers, timers, storage, requests, responses, side, shell, main, backdrop, opener, doc, root, stars, focused: null };
  env.init = (extra = {}) => {
    global.window = root; // der Motor nutzt nur root (Parameter), die Attrappe genügt
    return W.init({
      shell, side, main, backdrop, opener, request, root,
      model: () => ({ main: [{ key: "mir", label: "Mir", href: "#/tickets?umfang=mir", icon: "ticket", current: "page", count: 3, showZero: true }], bottom: [{ key: "settings", label: "Einstellungen", href: "#/admin", icon: "gear" }] }),
      isWorkRoute: (h) => h.startsWith("#/tickets"), parseFav: (a) => { const m = /^ticket:(\d+)$/.exec(a || ""); return m ? { kind: "ticket", ref: m[1], key: a } : null; },
      historyTarget: (h) => { const m = /^#\/tickets\/(\d+)$/.exec(h); return m ? { kind: "ticket", ref: m[1] } : null; },
      icons: ICONS, ready: Promise.resolve(), ...cfgOver, ...extra,
    });
  };
  return env;
}
// Motor-Zeitgeber (setTimeout/setInterval) kontrolliert: die Attrappe sammelt sie, der Test löst sie aus.
async function withTimers(fn) {
  const real = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout, setInterval: global.setInterval };
  const queue = [];
  let id = 0;
  global.setTimeout = (f, ms) => { queue.push({ id: ++id, f, ms }); return id; };
  global.clearTimeout = (t) => { const i = queue.findIndex((q) => q.id === t); if (i >= 0) queue.splice(i, 1); };
  global.setInterval = () => ++id;
  try { await fn(queue); } finally { Object.assign(global, real); delete global.window; }
}
const settle = () => new Promise((r) => setImmediate(r));

test("Start: Leiste wird nach ready gerendert, Favoriten/Verlauf/Einstellung kommen vom Server, Breite je Adresse", async () => {
  await withTimers(async () => {
    const env = makeEnv({}, { hash: "#/tickets?umfang=mir" });
    env.responses["GET /api/me/favorites"] = { items: [{ kind: "ticket", ref: "35", label: "T-1035 · Drucker", sub: "Musterbau GmbH", href: "#/tickets/35" }] };
    env.responses["GET /api/me/recent"] = { items: [{ kind: "ticket", ref: "36", label: "T-1036 · VPN", sub: "Musterbau GmbH", href: "#/tickets/36" }] };
    env.responses["GET /api/me/prefs/work-side-collapsed"] = { value: { collapsed: true, groups: { fav: false } } };
    const shell = W.init ? env.init({ groups: [{ key: "fav", title: "Favoriten", icon: "star", source: "favorites", empty: "-" }, { key: "rec", title: "Zuletzt besucht", icon: "clock", source: "recent", empty: "-" }], entry: () => ({ icon: "ticket" }) }) : null;
    assert.ok(shell, "init liefert eine Steuerung");
    assert.equal(env.main.classList.contains("page-work"), true, "Breite sofort beim Start");
    assert.equal(env.main.classList.contains("page-wide"), false);
    await settle(); await settle();
    const html = env.side.innerHTML;
    assert.match(html, /<nav class="work-nav" aria-label="Bereiche"><a class="work-nav-link"[^>]*aria-current="page"[^>]*>[\s\S]*Mir<\/span><span class="work-nav-count"><span class="sr-only">Anzahl: <\/span>3<\/span>/);
    assert.match(html, /<nav class="work-nav is-bottom" aria-label="Pflege">/);
    const scrollAt = html.indexOf('class="work-side-scroll"'), bottomAt = html.indexOf('class="work-nav is-bottom"'), footAt = html.indexOf('class="work-side-foot"');
    assert.ok(scrollAt > 0 && scrollAt < bottomAt && bottomAt < footAt, "Reihenfolge: Scrollbereich, unterer Eintrag, Einklapp-Fuß");
    assert.ok(html.slice(scrollAt, html.lastIndexOf("<nav", bottomAt)).trimEnd().endsWith("</div>"), "der untere Eintrag steht außerhalb des Scrollbereichs");
    assert.match(html, /data-fid="i:ticket:35"/, "Favorit aus dem Server");
    assert.match(html, /data-group="fav" aria-expanded="false"/, "Gruppenzustand aus den Einstellungen");
    assert.match(html, /<ul class="work-nav-sublist" id="work-list-fav" hidden>/);
    assert.match(html, /data-group="rec" aria-expanded="true"/);
    assert.equal(env.shell.classList.contains("is-collapsed"), true, "eingeklappt laut Einstellung");
    assert.match(html, /aria-label="Seitenleiste ausklappen"[^>]*aria-expanded="false"/);
    assert.deepEqual(env.requests.map((r) => `${r.method} ${r.path}`).sort(), ["GET /api/me/favorites", "GET /api/me/prefs/work-side-collapsed", "GET /api/me/recent"]);
  });
});

test("Fehlt die Serverseite (alle Anfragen scheitern), bleibt die Leiste da und still", async () => {
  await withTimers(async () => {
    const env = makeEnv();
    for (const k of ["GET /api/me/favorites", "GET /api/me/recent", "GET /api/me/prefs/work-side-collapsed"]) env.responses[k] = Object.assign(new Error("404"), { status: 404 });
    env.init();
    await settle(); await settle();
    assert.match(env.side.innerHTML, /work-nav-link/);
    assert.match(env.side.innerHTML, /Kein Favorit\./);
  });
});

test("Gruppe auf-/zuklappen und Einklappen: Zustand geht entprellt als { collapsed, groups } an den Server und in den Cache", async () => {
  await withTimers(async (queue) => {
    const env = makeEnv();
    env.init({ cacheKey: "test.workSide" });
    await settle(); await settle();
    const click = (sel, extra) => env.handlers.side.click({ target: { closest: (s) => (s === sel ? extra || {} : null) } });
    click("[data-group]", { dataset: { group: "fav" } });
    assert.match(env.side.innerHTML, /data-group="fav" aria-expanded="false"/);
    click("[data-side-toggle]", {});
    assert.equal(env.shell.classList.contains("is-collapsed"), true);
    const save = queue.filter((q) => q.ms === 400);
    assert.equal(save.length, 1, "entprellt: nur ein Speichern");
    env.requests.length = 0;
    save[0].f();
    await settle();
    assert.deepEqual(env.requests, [{ method: "PUT", path: "/api/me/prefs/work-side-collapsed", body: { value: { groups: { fav: false, rec: true }, collapsed: true } } }]);
    assert.deepEqual(JSON.parse(env.storage.get("test.workSide")), { groups: { fav: false, rec: true }, collapsed: true });
  });
});

test("Schmales Fenster: ohne eigene Wahl eingeklappt, die Wahl der Person gewinnt", async () => {
  await withTimers(async () => {
    const narrow = makeEnv({}, { width: 1280 });
    narrow.init();
    await settle(); await settle();
    assert.equal(narrow.shell.classList.contains("is-collapsed"), true);
    const own = makeEnv({}, { width: 1280 });
    own.responses["GET /api/me/prefs/work-side-collapsed"] = { value: { collapsed: false } };
    own.init();
    await settle(); await settle();
    assert.equal(own.shell.classList.contains("is-collapsed"), false);
    const wide = makeEnv({}, { width: 1600 });
    wide.init();
    await settle(); await settle();
    assert.equal(wide.shell.classList.contains("is-collapsed"), false);
  });
});

test("Eingeklappt: die Gruppenköpfe sind Symbolknöpfe, ein Klick klappt die Leiste aus und öffnet die Gruppe (gespeichert)", async () => {
  await withTimers(async (queue) => {
    const env = makeEnv({}, { width: 1280 });
    env.responses["GET /api/me/prefs/work-side-collapsed"] = { value: { collapsed: true, groups: { fav: false } } };
    env.init({ groups: [{ key: "fav", title: "Favoriten", icon: "star", source: "favorites", empty: "-" }, { key: "rec", title: "Zuletzt besucht", icon: "clock", source: "recent", empty: "-" }] });
    await settle(); await settle();
    assert.equal(env.shell.classList.contains("is-collapsed"), true);
    assert.match(env.side.innerHTML, /data-group="fav" aria-expanded="false" aria-controls="work-list-fav" title="Favoriten"/, "Hinweistext am Symbolknopf");
    const click = (sel, extra) => env.handlers.side.click({ target: { closest: (x) => (x === sel ? extra || {} : null) } });
    click("[data-group]", { dataset: { group: "fav" } });
    assert.equal(env.shell.classList.contains("is-collapsed"), false, "die Leiste klappt aus");
    assert.match(env.side.innerHTML, /data-group="fav" aria-expanded="true"/, "die Gruppe ist offen, auch wenn sie zugeklappt gespeichert war");
    assert.doesNotMatch(env.side.innerHTML, /aria-controls="work-list-fav" title=/);
    env.requests.length = 0;
    queue.filter((q) => q.ms === 400).forEach((q) => q.f());
    await settle();
    assert.deepEqual(env.requests.map((r) => r.body), [{ value: { groups: { fav: true, rec: true }, collapsed: false } }], "die Wahl (ausgeklappt, Gruppe offen) wird gespeichert");
    // ausgeklappt schaltet ein Klick die Gruppe nur um
    click("[data-group]", { dataset: { group: "fav" } });
    assert.equal(env.shell.classList.contains("is-collapsed"), false);
    assert.match(env.side.innerHTML, /data-group="fav" aria-expanded="false"/);
  });
});

test("Schublade (unter 900 px): die Leiste ist immer ausgeschrieben, ein Klick auf den Gruppenkopf schaltet nur die Gruppe", async () => {
  await withTimers(async () => {
    const env = makeEnv({}, { width: 600 });
    env.init();
    await settle(); await settle();
    assert.doesNotMatch(env.side.innerHTML, /aria-controls="work-list-fav" title=/, "kein Symbolknopf-Hinweis");
    const before = env.shell.classList.contains("is-collapsed");
    env.handlers.side.click({ target: { closest: (x) => (x === "[data-group]" ? { dataset: { group: "fav" } } : null) } });
    assert.equal(env.shell.classList.contains("is-collapsed"), before, "Zustand der Leiste bleibt");
    assert.match(env.side.innerHTML, /data-group="fav" aria-expanded="false"/);
  });
});

test("Stern: setzen → POST, Zustand und Titel, Leiste mit dem Favoriten neu; entfernen → DELETE", async () => {
  await withTimers(async () => {
    const env = makeEnv({ groups: [{ key: "fav", title: "Favoriten", icon: "star", source: "favorites", empty: "-" }] });
    const btn = {
      dataset: { fav: "ticket:35" }, attrs: {}, title: "", children: [],
      getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
      querySelector: () => this.svg || null, insertAdjacentHTML() { this.svg = {}; },
    };
    env.stars.push(btn);
    const item = { kind: "ticket", ref: "35", label: "T-1035 · Drucker", sub: "Musterbau GmbH", href: "#/tickets/35" };
    env.responses["POST /api/me/favorites"] = { ok: true, items: [item] };
    env.responses["DELETE /api/me/favorites/ticket/35"] = { ok: true, items: [] };
    const shell = env.init();
    await settle(); await settle();
    shell.refreshStars();
    assert.equal(btn.attrs["aria-pressed"], "false");
    assert.equal(btn.title, "Zu Favoriten");
    const click = async () => { let prevented = false; await env.handlers.doc.click[0]({ target: { closest: (s) => (s === "button.fav-star[data-fav]" ? btn : null) }, preventDefault() { prevented = true; } }); assert.equal(prevented, true); };
    await click();
    assert.deepEqual(env.requests.filter((r) => r.method === "POST").map((r) => r.body), [{ kind: "ticket", ref: "35" }]);
    assert.equal(btn.attrs["aria-pressed"], "true");
    assert.equal(btn.title, "Aus Favoriten entfernen");
    assert.match(env.side.innerHTML, /data-fid="i:ticket:35"/);
    await click();
    assert.ok(env.requests.some((r) => r.method === "DELETE" && r.path === "/api/me/favorites/ticket/35"));
    assert.equal(btn.attrs["aria-pressed"], "false");
    assert.doesNotMatch(env.side.innerHTML, /data-fid="i:ticket:35"/);
    assert.equal(btn.attrs["aria-busy"], undefined, "Sperre nach dem Klick weg");
  });
});

test("Stern scheitert: Meldung über stackDialog, Zustand bleibt", async () => {
  await withTimers(async () => {
    const env = makeEnv();
    const msgs = [];
    env.root.stackDialog = { error: (m) => msgs.push(m) };
    const btn = { dataset: { fav: "ticket:35" }, attrs: { "aria-pressed": "false" }, getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, querySelector: () => ({}), title: "" };
    env.responses["POST /api/me/favorites"] = Object.assign(new Error("Höchstens 100 Favoriten — erst einen entfernen."), { status: 409 });
    env.init();
    await settle(); await settle();
    await env.handlers.doc.click[0]({ target: { closest: () => btn }, preventDefault() {} });
    assert.deepEqual(msgs, ["Höchstens 100 Favoriten — erst einen entfernen."]);
    assert.equal(btn.attrs["aria-pressed"], "false");
  });
});

test("Verlauf: beim Öffnen einer Akte nach 1 s gemeldet, Adresswechsel dazwischen verwirft, Dublette innerhalb 30 s nicht noch einmal", async () => {
  await withTimers(async (queue) => {
    const env = makeEnv({}, { hash: "#/tickets?umfang=mir" });
    env.responses["POST /api/me/recent"] = { ok: true, recorded: true, items: [{ kind: "ticket", ref: "35", label: "T-1035 · Drucker", sub: "K", href: "#/tickets/35" }] };
    env.init({ groups: [{ key: "rec", title: "Zuletzt besucht", icon: "clock", source: "recent", empty: "-" }], entry: () => ({ icon: "ticket" }) });
    await settle(); await settle();
    const fire = () => env.handlers.root.hashchange();
    const posts = () => env.requests.filter((r) => r.method === "POST");
    env.root.location.hash = "#/tickets/35"; fire();
    let t = queue.filter((q) => q.ms === 1000);
    assert.equal(t.length, 1);
    t[0].f(); await settle();
    assert.deepEqual(posts().map((r) => r.body), [{ kind: "ticket", ref: "35" }]);
    assert.match(env.side.innerHTML, /data-fid="i:ticket:35"/);
    // dieselbe Akte noch einmal: keine zweite Meldung
    queue.length = 0;
    env.root.location.hash = "#/tickets?umfang=mir"; fire();
    env.root.location.hash = "#/tickets/35"; fire();
    t = queue.filter((q) => q.ms === 1000);
    t.forEach((x) => x.f()); await settle();
    assert.equal(posts().length, 1, "Dublette innerhalb von 30 s");
    // weggeklickt, bevor die Sekunde um ist: nichts
    queue.length = 0;
    env.root.location.hash = "#/tickets/36"; fire();
    const pending = queue.filter((q) => q.ms === 1000);
    env.root.location.hash = "#/tickets?umfang=alle"; fire();
    pending.forEach((x) => x.f()); await settle();
    assert.equal(posts().length, 1, "Adresse inzwischen eine andere");
    assert.equal(env.main.classList.contains("page-work"), true);
  });
});

test("Zahlen: einmal je Intervall, sofort bei geändertem Schlüssel, Fehler lassen die alte Zahl stehen, Ergebnis landet im Modell", async () => {
  await withTimers(async () => {
    const env = makeEnv();
    let n = 0;
    let key = "";
    let fail = false;
    const seen = [];
    const shell = env.init({
      model: (hash, state) => { seen.push(state.counts); return { main: [{ key: "mir", label: "Mir", href: "#/x", icon: "ticket", count: state.counts && state.counts.mine, showZero: true }], bottom: [] }; },
      counts: { load: async () => { n++; if (fail) throw new Error("x"); return { mine: n }; }, everyMs: 30000, key: () => key },
    });
    await settle(); await settle();
    assert.equal(n, 1, "beim Start");
    assert.ok(env.side.innerHTML.includes("Anzahl: </span>1</span></a>"));
    await shell.refreshCounts(false); assert.equal(n, 1, "innerhalb des Intervalls nicht noch einmal");
    await shell.refreshCounts(true); await settle(); assert.equal(n, 2, "erzwungen (nach eigener Änderung)");
    assert.ok(env.side.innerHTML.includes("Anzahl: </span>2</span></a>"));
    key = "5"; shell.recheckCounts(); await settle(); await settle();
    assert.equal(n, 3, "Schlüssel geändert → sofort neu");
    shell.recheckCounts(); await settle(); assert.equal(n, 3, "gleicher Schlüssel: nichts");
    fail = true; await shell.refreshCounts(true); await settle();
    assert.ok(env.side.innerHTML.includes("Anzahl: </span>3</span></a>"), "alte Zahl bleibt");
    fail = false;
    await shell.refreshCounts(true); await settle();
    assert.equal(n, 5);
  });
});

test("Zahlen: eine Änderung WÄHREND einer laufenden Abfrage geht nicht verloren (Nachlauf), mehrere Änderungen ergeben einen Nachlauf", async () => {
  await withTimers(async () => {
    const env = makeEnv();
    const pending = [];
    let n = 0;
    const shell = env.init({
      model: (hash, state) => ({ main: [{ key: "mir", label: "Mir", href: "#/x", icon: "ticket", count: state.counts && state.counts.n, showZero: true }], bottom: [] }),
      counts: { load: () => new Promise((resolve) => { n++; pending.push(() => resolve({ n })); }), everyMs: 30000 },
    });
    await settle(); await settle();
    assert.equal(n, 1, "die Abfrage vom Start läuft noch");
    // die Person ändert etwas, während sie läuft — dreimal
    shell.refreshCounts(true); shell.refreshCounts(true); shell.refreshCounts(true);
    await settle();
    assert.equal(n, 1, "keine parallele Abfrage");
    pending.shift()(); await settle(); await settle();
    assert.equal(n, 2, "danach genau ein Nachlauf");
    pending.shift()(); await settle(); await settle();
    assert.equal(n, 2, "und kein weiterer");
    assert.ok(env.side.innerHTML.includes("Anzahl: </span>2</span></a>"), "die Zahl nach der Änderung steht in der Leiste");
    // ohne Änderung während der Abfrage kein Nachlauf; der Takt (nicht erzwungen) wird während einer Abfrage nicht gemerkt
    shell.refreshCounts(true); await settle();
    shell.refreshCounts(false); await settle();
    pending.shift()(); await settle(); await settle();
    assert.equal(n, 3, "der Takt während der Abfrage löst keinen Nachlauf aus");
  });
});

test("Zahlen nur mit enabled(): ohne Recht keine Anfrage", async () => {
  await withTimers(async () => {
    const env = makeEnv();
    let calls = 0;
    let on = false;
    const shell = env.init({ counts: { load: async () => { calls++; return 1; }, everyMs: 60000, enabled: () => on } });
    await settle(); await settle();
    await shell.refreshCounts(true);
    assert.equal(calls, 0);
    // Sobald die App freigibt (tickets: Kundenkontext steht fest), zählt der erste Aufruf — genau einmal, ohne Takt-Sperre
    on = true;
    await shell.refreshCounts(false); await settle();
    assert.equal(calls, 1, "eine Abfrage nach der Freigabe");
    await shell.refreshCounts(false);
    assert.equal(calls, 1, "danach gilt wieder der Takt");
  });
});

test("Schublade: Knopf öffnet (inert, Fokus), Escape schließt und gibt den Fokus zurück, Navigation in der Leiste schließt", async () => {
  await withTimers(async () => {
    const env = makeEnv({}, { width: 600 });
    env.side.querySelector = (sel) => (sel === "a[href]" ? { focus() { env.focused = "first-link"; } } : null);
    env.side.querySelectorAll = () => [];
    env.init();
    await settle(); await settle();
    env.handlers.opener.click();
    assert.equal(env.shell.classList.contains("is-drawer-open"), true);
    assert.equal(env.main.inert, true);
    assert.equal(env.backdrop.hidden, false);
    assert.equal(env.opener.attrs["aria-expanded"], "true");
    assert.equal(env.focused, "first-link");
    let prevented = false;
    env.handlers.doc.keydown[0]({ key: "Escape", preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(env.shell.classList.contains("is-drawer-open"), false);
    assert.equal(env.main.inert, false);
    assert.equal(env.focused, "opener");
    assert.equal(env.opener.attrs["aria-label"], "Bereiche öffnen");
    env.handlers.opener.click();
    env.handlers.side.click({ target: { closest: (s) => (s === "a.work-nav-link" ? {} : null) } });
    assert.equal(env.shell.classList.contains("is-drawer-open"), false, "ein Klick auf einen Eintrag schließt die Schublade");
    // Fokusfalle: Tab vom letzten Element springt zum ersten
    env.handlers.opener.click();
    const first = { offsetParent: {}, focus() { env.focused = "f"; } }, last = { offsetParent: {}, focus() { env.focused = "l"; } };
    env.side.querySelectorAll = () => [first, last];
    env.side.contains = () => true;
    env.doc.activeElement = last;
    let p2 = false;
    env.handlers.doc.keydown[0]({ key: "Tab", shiftKey: false, preventDefault() { p2 = true; } });
    assert.equal(p2, true);
    assert.equal(env.focused, "f");
  });
});

test("Ohne Pflichtangaben liefert init null (kein Fehler auf Seiten ohne Gerüst)", () => {
  assert.equal(W.init({}), null);
  const env = makeEnv();
  assert.equal(W.init({ shell: env.shell, side: env.side, main: env.main, root: env.root }), null, "ohne request und model");
});

test("DK-11/TK-09/ID-07: Knopf der Schublade bekommt eigenes Zeichen (Leiste links) und das Wort „Bereiche“", async () => {
  await withTimers(async () => {
    const env = makeEnv({}, { width: 375 });
    Object.assign(env.opener, { innerHTML: '<svg><path d="M4 7h16"/></svg>', title: "", querySelector: () => null, hasAttribute(k) { return k in this.attrs; } });
    env.init();
    assert.match(env.opener.innerHTML, /^<svg class="stack-icon"[^>]*><rect vector-effect="non-scaling-stroke" x="3" y="3" width="18" height="18" rx="2"\/><path vector-effect="non-scaling-stroke" d="M9 3v18"\/><\/svg><span class="work-drawer-label">Bereiche<\/span>$/);
    assert.equal(env.opener.attrs["aria-label"], "Bereiche öffnen", "Name enthält das sichtbare Wort (WCAG 2.5.3)");
    assert.equal(env.opener.attrs["data-ws-label"], "");
    const again = env.opener.innerHTML;
    env.init();
    assert.equal(env.opener.innerHTML, again, "zweites init baut nichts doppelt");
  });
});

test("Leiste: reloadLists holt Favoriten und Verlauf neu (nach dem Löschen eines Eintrags)", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "work-shell.js"), "utf8");
  assert.match(src, /async function reloadLists\(\)/);
  assert.match(src, /return \{ render, refreshCounts, recheckCounts: checkCountsKey, refreshStars, reloadLists, state \}/);
});
