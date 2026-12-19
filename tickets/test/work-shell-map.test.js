// Reine Logik der Arbeitsfläche des Service Desk (public/work-shell-map.js): Breite je Adresse, Umfang einer Liste,
// aktiver Eintrag der Seitenleiste, Verlaufsziel, Stern, Einträge, Reiter und Einstellungs-Unternavigation.
// Ohne DOM und ohne node_modules (läuft auch im nackten node-Image der CI).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const M = require("../public/work-shell-map.js");

const ALL = () => true;

test("isWorkRoute: Liste, Akte, Board, Planung und die Startansicht bekommen volle Breite, die übrigen Seiten nicht", () => {
  for (const h of ["", "#", "#/", "#/tickets", "#/tickets?umfang=mir", "#/tickets/35", "#/board", "#/board?umfang=alle", "#/planung", "#/new?customer=5", "#/zeit?ticket=3", "#/kalender", "#/overview", "#/unbekannt"]) {
    assert.equal(M.isWorkRoute(h), true, h);
  }
  for (const h of ["#/projekte", "#/projekte/5", "#/angebote?id=6", "#/contracts", "#/abrechnung", "#/abrechnung/3", "#/report", "#/verwaltung", "#/stats", "#/monatsbericht",
    "#/admin", "#/email", "#/telefonie", "#/api", "#/automationen", "#/wartungsplaene", "#/kategorien", "#/zeitarten", "#/textvorlagen", "#/customers"]) {
    assert.equal(M.isWorkRoute(h), false, h);
  }
});

test("scopeOf: Umfang aus der Query — mir/gruppen/alle, Nicht zugewiesen, SLA gerissen, Ansicht, Extras", () => {
  const s = (q) => M.scopeOf(q);
  assert.equal(s("").key, "mir");
  assert.equal(s("umfang=mir").key, "mir");
  assert.equal(s("umfang=gruppen").key, "gruppen");
  assert.equal(s("umfang=alle").key, "alle");
  assert.equal(s("umfang=gibtsnicht").key, "mir", "unbekannter Wert: die Liste fällt auf mir zurück");
  assert.equal(s("customer=5").key, "alle", "Kunden-Link ohne Umfang: render() macht daraus alle");
  assert.equal(s("umfang=alle&unassigned=1").key, "unassigned");
  assert.equal(s("umfang=alle&sla=gerissen").key, "sla");
  assert.equal(s("umfang=alle&sla=verletzt").key, "sla");
  assert.equal(s("umfang=alle&sla=gefahr").key, "alle");
  assert.equal(s("umfang=mir&sla=gerissen").key, "mir", "gerissen gilt nur unter alle");
  assert.deepEqual({ k: s("view=waiting").key, v: s("view=waiting").view }, { k: "view", v: "waiting" });
  assert.equal(s("view=mine").key, "mir");
  assert.equal(s("view=unassigned").key, "unassigned");
  assert.equal(s("umfang=alle&assignee=b.keller").extras, true);
  assert.equal(s("umfang=alle&timeDay=2026-09-30&timeAuthor=me").extras, true);
  assert.equal(s("umfang=alle&customer=5").extras, false);
});

test("scopeInfo: Name des Umfangs für Titel und Pfad", () => {
  const ctx = { today: "2026-09-30", viewLabel: (k) => ({ waiting: "Wartet auf Kunde > 3 Tage" }[k] || ""), nameOf: (u) => ({ "b.keller": "Ben Keller" }[u] || "") };
  const label = (q) => M.scopeInfo(q, ctx).label;
  assert.equal(label("umfang=mir"), "Mir zugewiesen");
  assert.equal(label(""), "Mir zugewiesen");
  assert.equal(label("umfang=gruppen"), "Meine Teams");
  assert.equal(label("umfang=alle"), "Alle Tickets");
  assert.equal(label("umfang=alle&unassigned=1"), "Nicht zugewiesen");
  assert.equal(label("umfang=alle&sla=gerissen"), "SLA gerissen");
  assert.equal(label("umfang=alle&sla=gefaehrdet"), "SLA in Gefahr");
  assert.equal(label("umfang=alle&sla=bald"), "SLA bald fällig");
  assert.equal(label("view=waiting"), "Wartet auf Kunde > 3 Tage");
  assert.equal(label("view=unbekannt"), "Ansicht");
  assert.equal(label("umfang=alle&assignee=b.keller"), "Tickets von Ben Keller");
  assert.equal(label("umfang=alle&assignee=x.y"), "Tickets von x.y");
  assert.equal(label("umfang=alle&timeDay=2026-09-30&timeAuthor=me"), "Heute erfasst");
  assert.equal(label("umfang=alle&timeDay=2026-09-28&timeAuthor=me"), "Erfasst am 28.09.2026");
  assert.equal(M.scopeInfo("umfang=alle", {}).label, "Alle Tickets", "ohne Kontext");
});

test("activeNav: Liste, Board, Planung nach Umfang; Akte unter dem Umfang der letzten Liste; Seiten unter ihrem Eintrag", () => {
  const a = (h, last) => M.activeNav(h, { lastListHash: last || "" });
  assert.deepEqual(a("#/tickets?umfang=mir"), { key: "mir", exact: true, view: "" });
  assert.deepEqual(a("#/board?umfang=gruppen"), { key: "gruppen", exact: true, view: "" });
  assert.deepEqual(a("#/planung?umfang=alle"), { key: "alle", exact: true, view: "" });
  assert.equal(a("#/tickets?umfang=alle&unassigned=1").key, "unassigned");
  assert.equal(a("#/tickets?umfang=alle&sla=gerissen").key, "sla");
  assert.deepEqual(a("#/tickets?umfang=alle&assignee=b.keller"), { key: "alle", exact: false, view: "" });
  assert.deepEqual(a("#/tickets?view=sla"), { key: "view", exact: true, view: "sla" });
  // Akte: Umfang der zuletzt geöffneten Liste, aria-current="true"
  assert.deepEqual(a("#/tickets/35", "#/tickets?umfang=gruppen"), { key: "gruppen", exact: false, view: "" });
  assert.deepEqual(a("#/tickets/35", "#/board?umfang=alle&sla=gerissen"), { key: "sla", exact: false, view: "" });
  assert.deepEqual(a("#/tickets/35", "#/tickets?view=waiting"), { key: "view", exact: false, view: "waiting" });
  assert.deepEqual(a("#/tickets/35"), { key: "alle", exact: false, view: "" }, "ohne vorherige Liste gilt wie im Pfad der Akte „Alle Tickets“");
  assert.equal(M.navModel({ hash: "#/tickets/35", counts: null, allowed: ALL }).main.find((i) => i.key === "alle").current, "true", "Leiste und Pfad aus derselben Quelle");
  assert.equal(M.DEFAULT_LIST_HASH, "#/tickets?umfang=alle");
  // Seiten
  assert.deepEqual(a("#/projekte"), { key: "projekte", exact: true });
  assert.deepEqual(a("#/projekte/5"), { key: "projekte", exact: false });
  assert.deepEqual(a("#/angebote"), { key: "angebote", exact: true });
  assert.deepEqual(a("#/angebote?id=6"), { key: "angebote", exact: false });
  assert.deepEqual(a("#/angebote/6"), { key: "angebote", exact: false });
  assert.deepEqual(a("#/contracts"), { key: "contracts", exact: true });
  for (const h of ["#/abrechnung", "#/report", "#/verwaltung", "#/stats", "#/monatsbericht"]) assert.equal(a(h).key, "auswertung", h);
  assert.equal(a("#/abrechnung/3").exact, false);
  assert.equal(a("#/report").exact, true);
  for (const h of ["#/admin", "#/email", "#/telefonie", "#/api", "#/automationen", "#/wartungsplaene", "#/kategorien", "#/zeitarten", "#/textvorlagen", "#/customers"]) assert.deepEqual(a(h), { key: "settings", exact: true }, h);
});

test("historyTarget und parseFav: nur Tickets", () => {
  assert.deepEqual(M.historyTarget("#/tickets/35"), { kind: "ticket", ref: "35" });
  assert.deepEqual(M.historyTarget("#/tickets/1035?x=1"), { kind: "ticket", ref: "1035" });
  for (const h of ["", "#/tickets", "#/tickets?umfang=mir", "#/tickets/0", "#/tickets/abc", "#/tickets/35/x", "#/board/35", "#/projekte/5", "#/tickets/1234567890"]) assert.equal(M.historyTarget(h), null, h);
  assert.deepEqual(M.parseFav("ticket:35"), { kind: "ticket", ref: "35", key: "ticket:35" });
  assert.deepEqual(M.parseFav(" ticket:7 "), { kind: "ticket", ref: "7", key: "ticket:7" });
  for (const v of ["", null, undefined, "ticket:", "ticket:0", "ticket:abc", "ticket:1:2", "customer:3", "device:1:2", "ticket:35; DROP"]) assert.equal(M.parseFav(v), null, String(v));
});

test("navModel: Einträge, Zahlen (neutral, SLA gerissen rot mit Zeichen), aktiver Eintrag, Rechte", () => {
  const counts = { mineCount: 3, groupsCount: 0, allActiveCount: 25, unassignedCount: 1, slaViolatedCount: 4 };
  const m = M.navModel({ hash: "#/tickets?umfang=alle", counts, allowed: ALL });
  assert.deepEqual(m.main.map((i) => i.key), ["mir", "gruppen", "alle", "unassigned", "sla", "projekte", "angebote", "contracts", "besuche", "auswertung"]);
  assert.deepEqual(m.main.map((i) => i.count).slice(0, 5), [3, 0, 25, 1, 4]);
  // Besuche: Zahl nur, wenn etwas zu bestätigen ist
  assert.equal(m.main.find((i) => i.key === "besuche").count, undefined);
  const withVisits = M.navModel({ hash: "#/besuche", counts: { ...counts, visitsOpenCount: 2 }, allowed: ALL });
  const visits = withVisits.main.find((i) => i.key === "besuche");
  assert.equal(visits.count, 2);
  assert.equal(visits.current, "page");
  assert.equal(visits.title, "Besuche (2 zu bestätigen)");
  assert.deepEqual(m.main.find((i) => i.key === "alle").current, "page");
  assert.equal(m.main.filter((i) => i.current).length, 1);
  const sla = m.main.find((i) => i.key === "sla");
  assert.equal(sla.tone, "danger");
  assert.equal(sla.glyph, "✕");
  assert.equal(sla.title, "SLA gerissen: 4 Tickets");
  assert.equal(m.main.find((i) => i.key === "mir").title, "Mir zugewiesen: 3 aktive Tickets", "die Zahl sagt, was sie zählt");
  assert.equal(M.navModel({ hash: "", counts: { ...counts, mineCount: 1 }, allowed: ALL }).main.find((i) => i.key === "mir").title, "Mir zugewiesen: 1 aktives Ticket");
  assert.equal(M.navModel({ hash: "", counts: { ...counts, slaSoonCount: 2 }, allowed: ALL }).main.find((i) => i.key === "sla").title, "SLA gerissen: 4 Tickets, 2 bald fällig", "die frühere Meta „bald fällig“ steht im Hinweistext");
  assert.equal(m.main.find((i) => i.key === "mir").tone, undefined, "neutral");
  assert.equal(m.main.every((i) => i.count == null || i.showZero), true);
  assert.deepEqual(m.main.find((i) => i.key === "mir").href, "#/tickets?umfang=mir");
  assert.equal(m.main.find((i) => i.key === "unassigned").href, "#/tickets?umfang=alle&unassigned=1");
  assert.equal(m.main.find((i) => i.key === "sla").href, "#/tickets?umfang=alle&sla=gerissen");
  assert.deepEqual(m.bottom.map((i) => [i.key, i.href]), [["papierkorb", "#/papierkorb"], ["settings", "#/service-level/zeiten"]]);
  assert.equal(M.navModel({ hash: "#/papierkorb", counts, allowed: ALL }).bottom[0].current, "page", "Papierkorb aktiv");
  // SLA gerissen 0 bleibt neutral
  const zero = M.navModel({ hash: "", counts: { ...counts, slaViolatedCount: 0 }, allowed: ALL });
  assert.equal(zero.main.find((i) => i.key === "sla").tone, undefined);
  assert.equal(zero.main.find((i) => i.key === "sla").count, 0);
  // Ohne Zahlen (noch nicht geladen / alter Server) keine Zahl; openTotal ersetzt allActiveCount
  assert.equal(M.navModel({ hash: "", counts: null, allowed: ALL }).main[0].count, null);
  assert.equal(M.navModel({ hash: "", counts: { openTotal: 7 }, allowed: ALL }).main[2].count, 7);
  // Akte: Umfang der letzten Liste, nicht exakt
  const akte = M.navModel({ hash: "#/tickets/35", lastListHash: "#/tickets?umfang=gruppen", counts, allowed: ALL });
  assert.equal(akte.main.find((i) => i.key === "gruppen").current, "true");
  // Rechte: ohne Projekte/Angebote/Auswertung fehlen die Einträge, Einstellungen bleibt (Zeitarten für alle)
  const limited = M.navModel({ hash: "#/contracts", counts, allowed: (k) => ["contracts", "zeitarten", "textvorlagen", "customers"].includes(k) });
  assert.deepEqual(limited.main.map((i) => i.key), ["mir", "gruppen", "alle", "unassigned", "sla", "contracts"]);
  assert.equal(limited.main.find((i) => i.key === "contracts").current, "page");
  assert.deepEqual(limited.bottom.map((i) => i.href), ["#/eingang/formulare"], "erste erlaubte Einstellungsseite");
  // Auswertung: erste erlaubte Seite
  const ev = M.navModel({ hash: "", counts, allowed: (k) => ["monatsbericht", "stats"].includes(k) });
  assert.equal(ev.main.find((i) => i.key === "auswertung").href, "#/stats");
  assert.equal(M.navModel({ hash: "", counts, allowed: () => false }).bottom.length, 0);
  // Ansicht aktiv: kein Umfang-Eintrag
  assert.equal(M.navModel({ hash: "#/tickets?view=sla", counts, allowed: ALL }).main.filter((i) => i.current).length, 0);
});

test("viewItems: Gruppe Ansichten aus sidebarViewItems, aktiv nach view= der Adresse", () => {
  const items = [
    { key: "sla", label: "SLA in Gefahr", href: "#/tickets?view=sla", current: false },
    { key: "own-3", label: "Meine kritischen", href: "#/tickets?view=u3", current: false },
    { key: "ohne", label: "Ohne Schlüssel im Link", href: "#/tickets", current: true },
  ];
  const v = M.viewItems(items, "#/tickets?view=u3");
  assert.deepEqual(v.map((i) => [i.key, i.current]), [["sla", null], ["own-3", "page"], ["ohne", "page"]]);
  assert.equal(M.viewItems(items, "#/board?view=sla")[0].current, "page", "auch auf Board/Planung");
  assert.equal(M.viewItems(items, "#/tickets/35?view=sla")[0].current, null, "nicht in der Akte");
  assert.equal(M.viewItems(items, "#/projekte")[2].current, null);
  assert.deepEqual(M.viewItems(null, ""), []);
  assert.deepEqual(M.viewItems([{ key: "x" }, null, { label: "a", href: "#/tickets?view=a" }], "").map((i) => i.key), ["a"].map(() => "#/tickets?view=a"), "Einträge ohne Namen oder Adresse fallen weg; fehlender key = href");
  assert.equal(v.every((i) => i.icon === "eye"), true);
});

test("listTabs: Liste · Board · Planung nehmen den Query-Teil mit", () => {
  const t = M.listTabs("board", "umfang=alle&sla=gerissen");
  assert.deepEqual(t.map((x) => [x.label, x.href, x.current]), [
    ["Liste", "#/tickets?umfang=alle&sla=gerissen", false],
    ["Board", "#/board?umfang=alle&sla=gerissen", true],
    ["Planung", "#/planung?umfang=alle&sla=gerissen", false],
  ]);
  assert.equal(M.listTabs("tickets", "")[1].href, "#/board");
  assert.equal(M.listTabs("tickets", "?umfang=mir")[0].href, "#/tickets?umfang=mir");
});

const PAGES = {
  abrechnung: { title: "Abrechnung", perm: "abrechnung.laeufe" }, report: { title: "Leistungsnachweis", perm: "abrechnung.sehen" },
  stats: { title: "Berichte", perm: "abrechnung.sehen" }, monatsbericht: { title: "Monatsberichte", perm: "abrechnung.sehen" },
  admin: { title: "Einstellungen" }, email: { title: "E-Mail-Eingang" }, telefonie: { title: "Telefonie (3CX)" }, api: { title: "API & Webhooks" },
  automationen: { title: "Automationen" }, wartungsplaene: { title: "Wartungspläne" },
  kategorien: { title: "Kategorien, Gruppen, Tags & Vorlagen" }, zeitarten: { title: "Zeitarten" }, textvorlagen: { title: "Textvorlagen" }, customers: { title: "Kunden-Meldeformulare" },
  projekte: { title: "Projekte" }, angebote: { title: "Angebote" }, contracts: { title: "Serviceverträge" },
};

test("evalTabs: Abrechnung · Leistungsnachweis · Berichte · Monatsberichte, je Recht, Adressen bleiben", () => {
  const t = M.evalTabs("report", PAGES, ALL);
  assert.deepEqual(t.map((x) => [x.key, x.label, x.href, x.current]), [
    ["abrechnung", "Abrechnung", "#/abrechnung", false], ["report", "Leistungsnachweis", "#/report", true],
    ["stats", "Berichte", "#/stats", false], ["monatsbericht", "Monatsberichte", "#/monatsbericht", false],
  ]);
  assert.deepEqual(M.evalTabs("stats", PAGES, (k) => k !== "abrechnung").map((x) => x.key), ["report", "stats", "monatsbericht"]);
  assert.deepEqual(M.evalTabs("stats", PAGES, () => false), []);
});

test("Einstellungen: sechs Bereiche mit eigener Adresse, Unterseiten als Pillen, keine zweite Navigationsspalte", () => {
  assert.deepEqual(M.SETTINGS_AREAS.map((a) => a.key), ["service-level", "eingang", "ablaeufe", "stammdaten", "ortung", "erweitert"]);
  assert.deepEqual(M.SETTINGS_AREAS.map((a) => a.title), ["Service-Level", "Eingang", "Abläufe", "Stammdaten", "Ortung & Besuche", "Erweitert"]);
  for (const a of M.SETTINGS_AREAS) for (const t of a.tabs) assert.ok(t.intro && t.intro.endsWith("."), `${a.key}/${t.sub}: ein Einleitungssatz`);
  const tabs = M.settingsAreaTabs("telefonie", ALL);
  assert.deepEqual(tabs.map((t) => [t.key, t.href, t.current]), [
    ["service-level", "#/service-level/zeiten", false], ["eingang", "#/eingang/email", true], ["ablaeufe", "#/ablaeufe/automationen", false],
    ["stammdaten", "#/stammdaten/kategorien", false], ["ortung", "#/ortung", false], ["erweitert", "#/erweitert/ki", false]]);
  const label = (k) => k.toUpperCase();
  assert.deepEqual(M.settingsSubTabs("telefonie", ALL, label).map((t) => [t.label, t.href, t.current]),
    [["EMAIL", "#/eingang/email", false], ["TELEFONIE", "#/eingang/telefonie", true], ["CUSTOMERS", "#/eingang/formulare", false]]);
  assert.deepEqual(M.settingsSubTabs("ortung", ALL, label), [], "ein Bereich mit einer Seite braucht keine Pillen");
  assert.deepEqual(M.settingsSubTabs("telefonie", (k) => k === "telefonie", label), [], "nur eine erlaubte Seite: keine Pillen");
  // Bereiche und Unterseiten ohne Recht fallen weg
  const only = M.settingsAreaTabs("zeitarten", (k) => ["zeitarten", "textvorlagen", "customers"].includes(k));
  assert.deepEqual(only.map((t) => [t.key, t.href]), [["eingang", "#/eingang/formulare"], ["stammdaten", "#/stammdaten/textbausteine"]]);
});

test("Einstellungen: frühere Adressen leiten weiter, nichts geht verloren (Inventar alt → neu)", () => {
  const moves = {
    "#/admin": "#/service-level/zeiten", "#/email": "#/eingang/email", "#/telefonie": "#/eingang/telefonie", "#/customers": "#/eingang/formulare",
    "#/automationen": "#/ablaeufe/automationen", "#/wartungsplaene": "#/ablaeufe/wiederkehrend", "#/wartungsplaene?plan=7": "#/ablaeufe/wiederkehrend?plan=7",
    "#/kategorien": "#/stammdaten/kategorien", "#/zeitarten": "#/stammdaten/zeitarten", "#/textvorlagen": "#/stammdaten/textbausteine", "#/api": "#/erweitert/api",
  };
  for (const [from, to] of Object.entries(moves)) assert.equal(M.legacyRedirect(from), to, from);
  for (const h of ["#/ortung", "#/eingang", "#/eingang/telefonie", "#/tickets", "#/contracts", "", "#/admin/x"]) assert.equal(M.legacyRedirect(h), null, h);
  // Jede Seite hat genau eine Adresse und liegt in genau einem Bereich
  const seen = new Set();
  for (const k of M.SETTINGS_KEYS) { const h = M.settingsHref(k); assert.ok(h, k); assert.ok(!seen.has(h), `doppelte Adresse ${h}`); seen.add(h); }
  assert.equal(M.SETTINGS_KEYS.length, new Set(M.SETTINGS_KEYS).size);
  // Alle Seiten der früheren Sammelseite #/admin sind erreichbar
  for (const k of ["sla", "slacal", "kundenantwort", "alarme", "ki", "berichtsversand"]) assert.ok(M.settingsHref(k), k);
});

test("Einstellungen: resolveSettingsPage wählt die Unterseite oder die erste erlaubte", () => {
  assert.equal(M.resolveSettingsPage("eingang", "telefonie", ALL), "telefonie");
  assert.equal(M.resolveSettingsPage("eingang", "", ALL), "email");
  assert.equal(M.resolveSettingsPage("eingang", "gibtsnicht", ALL), "email");
  assert.equal(M.resolveSettingsPage("stammdaten", "", (k) => k === "zeitarten"), "zeitarten", "erste erlaubte");
  assert.equal(M.resolveSettingsPage("ortung", "", ALL), "ortung");
  assert.equal(M.resolveSettingsPage("tickets", "", ALL), null);
  assert.equal(M.isSettingsArea("erweitert"), true);
  assert.equal(M.isSettingsArea("admin"), false);
  for (const h of ["#/service-level", "#/eingang/telefonie", "#/ablaeufe/wiederkehrend", "#/stammdaten", "#/ortung", "#/erweitert/api"]) {
    assert.equal(M.isWorkRoute(h), false, h);
    assert.deepEqual(M.activeNav(h, {}), { key: "settings", exact: true }, h);
  }
});

test("Zuordnung ist vollständig: jede Seite aus PAGES (app.js) gehört zu Reitern, Unternavigation oder Leiste", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const block = /const PAGES = \{([\s\S]*?)\n\};/.exec(app);
  assert.ok(block, "PAGES in app.js gefunden");
  const keys = [...block[1].matchAll(/^\s{2}(\w+): \{ title:/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 15, `PAGES hat ${keys.length} Seiten`);
  const covered = new Set([...M.EVAL_KEYS, ...M.SETTINGS_KEYS, ...M.PLAIN_KEYS]);
  for (const k of keys) assert.ok(covered.has(k), `PAGES.${k} fehlt in work-shell-map.js (Reiter, Einstellungen oder Leiste)`);
  for (const k of covered) assert.ok(keys.includes(k), `work-shell-map.js kennt ${k}, PAGES nicht`);
  // Wo jede Seite steht, ist in der Breite und im aktiven Eintrag gleich: keine Arbeitsansicht, ein Leisteneintrag
  for (const k of keys) {
    assert.equal(M.isWorkRoute(`#/${k}`), false, k);
    assert.ok(["projekte", "angebote", "contracts", "besuche", "papierkorb", "auswertung", "settings"].includes(M.activeNav(`#/${k}`, {}).key), k);
  }
});

test("Kopf-Vertrag: setHeader() in app.js kennt die Felder aus dem Auftrag (Quelltext-Prüfung)", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const head = /function setHeader\(o = \{\}\) \{([\s\S]*?)\n\}\n/.exec(app);
  assert.ok(head, "setHeader gefunden");
  for (const f of ["crumb", "crumbs", "title", "titleHtml", "icon", "stripe", "fav", "quick", "intro", "after", "status", "primary", "secondary", "actions", "menuHtml", "menuLabel", "tabs"]) {
    assert.match(head[1], new RegExp(`\\b${f}\\b`), `setHeader liest ${f}`);
  }
  assert.doesNotMatch(app, /function moduleMenuItemsHtml/, "das Modul-Menü gibt es nicht mehr");
  assert.doesNotMatch(app, /menuHtml = moduleMenuItemsHtml\(\)/);
});

test("Gerüst: index.html hat Leiste, Schubladenknopf, Reiter-Container und die Skripte in der richtigen Reihenfolge", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  for (const id of ["work-shell", "work-side", "work-side-backdrop", "work-side-open", "view-head", "view-tabs", "page-body", "settings-sub", "view", "timer-bar", 'id="main"']) assert.ok(html.includes(id.includes("=") ? id : `id="${id}"`), id);
  assert.match(html, /<a class="skip-link" href="#main">/);
  const at = (s) => html.indexOf(s);
  assert.ok(at("/shared/work-shell.js") > 0 && at("/shared/work-shell.js") < at("/app.js"), "Motor vor app.js");
  assert.ok(at("/work-shell-map.js") > 0 && at("/work-shell-map.js") < at("/app.js"), "Map vor app.js");
  assert.ok(at("/work-shell-ui.js") > at("/app.js"), "Konfiguration nach app.js");
  assert.ok(at("/shared/dialog.js") < at("/shared/app-shell.js") && at("/shared/app-shell.js") < at("/shared/assistant-widget.js"), "Head-Reihenfolge der Shell bleibt");
});

test("Löschen eines Tickets lädt Favoriten und „Zuletzt besucht“ der Leiste neu (kein Geisterticket bis zum Neuladen)", () => {
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "work-shell-ui.js"), "utf8");
  assert.match(ui, /shell\.reloadLists\(\)/);
  // dieselben Adressen wie die Papierkorb-Wege in app.js
  const m = ui.match(/const gone = (.*);\n/);
  assert.ok(m, "Bedingung gone");
  const gone = new Function("method", "url", `return ${m[1]};`);
  assert.equal(gone("DELETE", "/api/tickets/12"), true);
  assert.equal(gone("POST", "/api/tickets/12/purge"), true);
  assert.equal(gone("POST", "/api/tickets/12/restore"), false);
  assert.equal(gone("PATCH", "/api/tickets/12"), false);
  assert.equal(gone("DELETE", "/api/tickets/12/comments/3"), false);
});
