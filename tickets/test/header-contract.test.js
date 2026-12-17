// Vertrag setHeader() (Paket R → Paket W, Tickets-Leiste): die Funktionen des Kopfes aus public/app.js laufen hier in
// einer vm mit Attrappen für document/window und liefern das Markup, auf das W (Akte) und die Seiten bauen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
function extractFunction(name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} fehlt in app.js`);
  // Parameterliste überspringen (kann Destrukturierung mit { } enthalten), dann den Rumpf mit { } zählen.
  let i = src.indexOf("(", start);
  let paren = 0;
  for (; i < src.length; i++) {
    if (src[i] === "(") paren++;
    else if (src[i] === ")" && --paren === 0) break;
  }
  let depth = 0;
  i = src.indexOf("{", i);
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}
const NAMES = ["headerButtonHtml", "moreMenuHtml", "legacyCrumbs", "crumbsHtml", "quickButtonsHtml", "headTabsHtml", "setHeadTabs", "setHeader"];
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function env() {
  const els = { "view-head": { innerHTML: "" }, "view-tabs": { innerHTML: "", hidden: true, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } } };
  const sandbox = {
    document: { getElementById: (id) => els[id] || null, title: "" },
    window: { stack: { name: "emha" } },
    escapeHtml: esc,
  };
  vm.createContext(sandbox);
  vm.runInContext(`const APP_TITLE = "Service Desk"; let moduleHeaderLive = true; const MORE_ICON = "<svg></svg>";\n${NAMES.map(extractFunction).join("\n")}`, sandbox);
  return { els, doc: sandbox.document, setHeader: (o) => vm.runInContext("setHeader", sandbox)(o), live: () => vm.runInContext("moduleHeaderLive", sandbox) };
}
const head = (o) => { const e = env(); e.setHeader(o); return { html: e.els["view-head"].innerHTML, tabs: e.els["view-tabs"], doc: e.doc, live: e.live() }; };

test("Pfad: crumbs mit Links, der letzte Eintrag ohne href ist die aktuelle Seite", () => {
  const { html } = head({ crumbs: [{ label: "Service Desk", href: "#/tickets" }, { label: "Alle Tickets", href: "#/tickets?umfang=alle&x=1" }, { label: "T-1035" }], title: "T-1035" });
  assert.match(html, /<nav class="page-crumbs" aria-label="Pfad">/);
  assert.match(html, /<a href="#\/tickets">Service Desk<\/a><span aria-hidden="true">›<\/span><a href="#\/tickets\?umfang=alle&amp;x=1">Alle Tickets<\/a><span aria-hidden="true">›<\/span><span aria-current="page">T-1035<\/span>/);
});

test("Pfad: alte Form crumb (HTML mit „ / “) bleibt gültig", () => {
  const { html } = head({ crumb: '<a href="#/tickets">Service Desk</a> / Arbeit', title: "Projekte" });
  assert.match(html, /<a href="#\/tickets">Service Desk<\/a><span aria-hidden="true">›<\/span><span aria-current="page">Arbeit<\/span>/);
  assert.equal(head({ title: "Ohne Pfad" }).html.includes("page-crumbs"), false);
});

test("Titel: escaped; titleHtml bleibt HTML; Symbol, Streifen, Stern, Schnellsymbole", () => {
  const a = head({ title: "<b>Drucker</b> & Co" }).html;
  assert.match(a, /<h1>&lt;b&gt;Drucker&lt;\/b&gt; &amp; Co<\/h1>/);
  assert.match(head({ titleHtml: 'T-1 <span class="x">neu</span>', title: "T-1" }).html, /<h1>T-1 <span class="x">neu<\/span><\/h1>/);
  const { html } = head({
    title: "Titel", icon: "<svg id=\"i\"></svg>", stripe: "st-crit", fav: "ticket:35",
    quick: [{ id: "q-time", label: "Zeit messen", icon: "<svg></svg>", attrs: 'aria-pressed="false"' }, { id: "q-comment", label: 'Kommentar "neu"', icon: "" }],
  });
  assert.match(html, /<span class="page-icon"><svg id="i"><\/svg><\/span>/);
  assert.match(html, /<div class="page-title has-stripe st-crit">/);
  assert.match(html, /<button type="button" class="fav-star" data-fav="ticket:35" aria-pressed="false" title="Zu Favoriten" aria-label="Favorit"><\/button>/);
  assert.match(html, /<span class="page-quick no-print"><button type="button" class="btn-icon" id="q-time" aria-label="Zeit messen" title="Zeit messen" aria-pressed="false"><svg><\/svg><\/button>/);
  assert.match(html, /id="q-comment" aria-label="Kommentar &quot;neu&quot;"/);
  // ungültiger Streifen fällt weg (keine beliebige Klasse aus Daten), ohne fav/quick/icon kein Markup dafür
  const plain = head({ title: "Nur Titel", stripe: "st-boese x" }).html;
  assert.doesNotMatch(plain, /has-stripe|fav-star|page-quick|page-icon/);
  assert.match(head({ title: "t", fav: 'ticket:1" onclick="x' }).html, /data-fav="ticket:1&quot; onclick=&quot;x"/);
});

test("Einleitung und Statuszeile: intro wird escaped, introHtml/after bleiben HTML, status je Eintrag ein Stück", () => {
  assert.match(head({ title: "t", intro: "a < b & c" }).html, /<p class="page-intro">a &lt; b &amp; c<\/p>/);
  assert.match(head({ title: "t", introHtml: '<span class="muted">x</span>' }).html, /<p class="page-intro"><span class="muted">x<\/span><\/p>/);
  assert.match(head({ title: "t", after: "<b>alt</b>" }).html, /<p class="page-intro"><b>alt<\/b><\/p>/, "alte Form after");
  assert.equal(head({ title: "t" }).html.includes("page-intro"), false);
  const s = head({ title: "t", status: ['<span class="st-text st-crit">✕ SLA gerissen</span>', '<a href="#/x">Kunde</a>'] }).html;
  assert.match(s, /<p class="page-status" id="hdr-status"><span><span class="st-text st-crit">✕ SLA gerissen<\/span><\/span><span><a href="#\/x">Kunde<\/a><\/span><\/p>/);
  assert.match(head({ title: "t", status: [] }).html, /<p class="page-status" id="hdr-status" hidden><\/p>/, "leere Statuszeile bleibt für das Nachziehen da, verborgen");
  assert.equal(head({ title: "t" }).html.includes("page-status"), false, "ohne status kein Element");
});

test("Aktionen rechts: actions, secondary, primary, Menü „Aktionen“ — kein Modul-Menü als Vorgabe", () => {
  const { html } = head({
    title: "t", actions: [{ id: "a1", label: "Extra" }], secondary: { id: "s1", label: "Abschließen" }, primary: { id: "hdr-activity", label: "Tätigkeit erfassen", icon: "<svg></svg>" },
    menuHtml: '<button class="menu-item">X</button>',
  });
  const order = ["id=\"a1\"", "id=\"s1\"", "id=\"hdr-activity\"", "data-more-menu"].map((x) => html.indexOf(x));
  assert.ok(order.every((n) => n > 0) && [...order].sort((a, b) => a - b).join() === order.join(), "Reihenfolge actions, secondary, primary, Menü");
  assert.match(html, /<div class="page-actions no-print">/);
  assert.match(html, /<button type="button" class="btn btn-primary" id="hdr-activity"><svg><\/svg>Tätigkeit erfassen<\/button>/);
  assert.match(html, /data-more-menu[^>]*aria-controls="hdr-more">[\s\S]*? Aktionen<\/button>/);
  assert.match(head({ title: "t", menuHtml: "<i></i>", menuLabel: "Mehr" }).html, / Mehr<\/button>/);
  const bare = head({ title: "t" }).html;
  assert.doesNotMatch(bare, /more-menu|page-actions/, "ohne Knöpfe und Menü kein Aktionsblock, kein Modul-Menü");
  // Anlegen-Knöpfe tragen das Kürzel „n“ (shared/app-shell.js)
  assert.match(head({ title: "t", primary: { id: "hdr-new-ticket", label: "Ticket anlegen" } }).html, /id="hdr-new-ticket" data-shortcut="new"/);
  assert.doesNotMatch(head({ title: "t", secondary: { id: "hdr-new-x", label: "X" } }).html, /data-shortcut/);
});

test("Reiter: Links mit aria-current, Zahl optional, ohne tabs verborgen", () => {
  const { tabs } = head({ title: "t", tabs: [{ key: "a", label: "Liste", href: "#/tickets?umfang=mir", current: true }, { key: "b", label: "Board", href: "#/board", count: 3 }], tabsLabel: "Ansicht" });
  assert.equal(tabs.hidden, false);
  assert.equal(tabs.attrs["aria-label"], "Ansicht");
  assert.match(tabs.innerHTML, /<a class="tab-btn active" href="#\/tickets\?umfang=mir" aria-current="page">Liste<\/a>/);
  assert.match(tabs.innerHTML, /<a class="tab-btn" href="#\/board">Board <span class="tab-count">3<\/span><\/a>/);
  const none = head({ title: "t" }).tabs;
  assert.equal(none.hidden, true);
  assert.equal(none.innerHTML, "");
  assert.equal(none.attrs["aria-label"], "Reiter");
});

test("Dokumenttitel: Seitenname · App · Marke; docTitle ersetzt den Titel; der App-Name allein wird nicht doppelt genannt", () => {
  assert.equal(head({ title: "Zeitarten" }).doc.title, "Zeitarten · Service Desk · emha");
  assert.equal(head({ title: "Auswertung", docTitle: "Leistungsnachweis" }).doc.title, "Leistungsnachweis · Service Desk · emha");
  assert.equal(head({ title: "Service Desk" }).doc.title, "Service Desk · emha");
});

test("setHeader nimmt die Live-Statuszeile des Modul-Kopfes weg (setModuleHeader schaltet sie danach wieder an)", () => {
  assert.equal(head({ title: "t" }).live, false);
});

test("Adresse ohne Umfang wird auch für Board und Planung auf einen ausdrücklichen Umfang gesetzt (Kopf, Leiste und Inhalt stimmen überein)", () => {
  assert.match(src, /if \(\(tab === "tickets" && !activeTicketId\) \|\| tab === "board" \|\| tab === "planung"\) \{\s+const qp = new URLSearchParams\(query \|\| ""\);/);
  assert.match(src, /history\.replaceState\(null, "", `#\/\$\{tab\}\$\{legacy\.toString\(\) \? `\?\$\{legacy\}` : ""\}`\);/);
  // „Heute geplant“ zählt alle sichtbaren Termine von heute — das Ziel zeigt sie auch
  assert.match(src, /<a class="hit-area" href="#\/planung\?umfang=alle">Heute geplant/);
});

test("Kein sichtbarer Text verweist noch auf den alten Weg („Mehr-Menü“, „Mehr →“, „Verwaltung →“)", () => {
  const dir = path.join(__dirname, "..", "public");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  const bad = [];
  for (const f of files) {
    fs.readFileSync(path.join(dir, f), "utf8").split("\n").forEach((line, i) => {
      const code = line.replace(/^\s*(\/\/.*|\/\*.*\*\/|\*.*)$/, ""); // reine Kommentarzeilen sind Doku, keine Oberfläche
      if (/Mehr-Menü|Mehr →|Mehr ›|Verwaltung →/.test(code)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
  const lib = fs.readFileSync(path.join(__dirname, "..", "lib", "mailbox-poll.js"), "utf8");
  assert.doesNotMatch(lib, /in der Verwaltung neu eingeben/);
});

test("Zahlen der Seitenleiste: erst nach feststehendem Kundenkontext, nur Anfragen, die die Zahlen berühren (Quelltext)", () => {
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "work-shell-ui.js"), "utf8");
  assert.match(ui, /enabled: \(\) => contextKnown/);
  assert.match(ui, /customerContextReady\.then\(\(\) => \{ contextKnown = true; shell\.refreshCounts\(false\); \}\);/);
  const re = /const COUNT_PATHS = (\/.*\/);/.exec(ui);
  assert.ok(re, "COUNT_PATHS gefunden");
  const paths = new RegExp(re[1].slice(1, -1));
  for (const u of ["/api/tickets/5", "/api/tickets", "/api/tickets/bulk", "/api/tickets/5/time", "/api/time-entries/3", "/api/timer/stop", "/api/appointments/4", "/api/teams/2"]) assert.ok(paths.test(u), u);
  for (const u of ["/api/console/recent", "/api/me/recent", "/api/dashboard", "/api/assistant/interpret", "/api/views", "/api/notifications"]) assert.ok(!paths.test(u), u);
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /document\.addEventListener\("stack:shell-api", \(\) => \{\s+customerHandling\.then/);
  assert.match(app, /renderResolvedCustomer = true;\s+settleCustomerContext\(\);/);
});

test("Erstladen mit Kunde der Shell: render() wartet auf die Shell, onShellCustomer baut den Filter in dieser Phase nicht neu und lädt nicht selbst (Quelltext)", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /if \(!shellCustomerSettled && \(\(tab === "tickets" && !activeTicketId\) \|\| tab === "board" \|\| tab === "planung" \|\| tab === "contracts"\)\) \{\s+showLoadingState\(\);\s+await shellCustomerPromise;/);
  const handler = /async function onShellCustomer\(ev\) \{([\s\S]*?)\n  \}\n/.exec(app);
  assert.ok(handler, "onShellCustomer gefunden");
  // Beim Erstladen: nur den Kunden merken und zurückkehren — vor jedem Rendern
  const initial = handler[1].indexOf("if (!shellCustomerSettled) {");
  assert.ok(initial >= 0 && initial < handler[1].indexOf("if (onListView) render();"), "Erstladen-Zweig steht vor dem Rendern");
  assert.match(handler[1], /if \(!shellCustomerSettled\) \{\s+ticketFilter = \{ \.\.\.ticketFilter, customerId: localId \};[\s\S]*?return;\s+\}/);
  // Danach lädt render() neu (wendet die Adresse an) statt renderTickets() mit einem leeren Filter
  assert.doesNotMatch(handler[1], /renderTickets\(\)/);
  assert.match(handler[1], /if \(onListView\) render\(\);/);
});
