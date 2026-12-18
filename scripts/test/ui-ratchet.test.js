"use strict";
// Sperrklinken-Zähler je App (Playbook Abschnitt 8, Design-Welle 2): Muster, die gemeinsame Bausteine
// ersetzt haben, dürfen je App nicht mehr werden. Erlaubter Stand: fixtures/ui-ratchet/<app>.json.
// Wer bereinigt, senkt den Wert im selben Commit. Bei Rot den Code anpassen, nie den Stand anheben.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./ui-ratchet-lib.js");

const sources = L.loadSources();
const { perApp, perFile } = L.countAll(sources);
const fixtures = L.loadFixtures();

test("Sperrklinken-Zähler je App: kein Zähler über dem erlaubten Stand", (t) => {
  const { ueber, unter } = L.compare(perApp, fixtures);
  for (const u of unter) t.diagnostic(`gesunken — bitte fixtures/ui-ratchet/${u.app}.json „${u.name}“ auf ${u.ist} senken (war ${u.soll})`);
  const msg = ueber
    .map((u) => {
      const where = (perFile[u.name] || []).filter((f) => u.name === "katalog" || f.startsWith(`${u.app}/`)).join("\n      ");
      const hint = u.name === "katalog" ? "Katalog shared/design.html ergänzen bzw. tote Klasse entfernen" : L.CHECKS[u.name].hinweis;
      return `${u.app} · ${u.name}: ${u.ist} statt höchstens ${u.soll} — ${hint}\n      ${where}`;
    })
    .join("\n");
  assert.equal(ueber.length, 0, `Zähler gestiegen:\n${msg}`);
});

test("Sperrklinken-Zähler: jede App mit Fundstellen hat eine Fixture-Datei", () => {
  const fehlend = Object.keys(perApp).filter((app) => !fixtures[app]);
  assert.deepEqual(fehlend, [], "fixtures/ui-ratchet/<app>.json fehlt");
});

// Selbsttest: je Zähler einen Verstoß im Speicher an eine echte Datei hängen und Rot erwarten —
// zeigt, dass jeder Zähler wirklich greift (nichts davon landet im Repo).
for (const [name, chk] of Object.entries(L.CHECKS)) {
  test(`Selbsttest „${name}“: ein eingespielter Verstoß macht den Zähler rot`, () => {
    const datei = [...sources.keys()].find((r) => chk.probe.ext.test(r) && !r.startsWith("shared/") && r.includes("/public/"));
    assert.ok(datei, "keine passende Datei für den Selbsttest");
    const kopie = new Map(sources);
    kopie.set(datei, sources.get(datei) + chk.probe.add);
    const { ueber } = L.compare(L.countAll(kopie).perApp, fixtures);
    const app = datei.split("/")[0];
    assert.ok(ueber.some((u) => u.app === app && u.name === name), `Verstoß in ${datei} nicht erkannt`);
  });
}

test("Selbsttest „katalog“: Klasse ohne Regel im Katalog und neue gemeinsame Klasse ohne Eintrag werden rot", () => {
  const ohneRegel = new Map(sources);
  ohneRegel.set("shared/design.html", sources.get("shared/design.html").replace("</main>", '<span class="gibt-es-nicht-mehr"></span></main>'));
  assert.ok(L.compare(L.countAll(ohneRegel).perApp, fixtures).ueber.some((u) => u.name === "katalog"));

  const neueKlasse = new Map(sources);
  neueKlasse.set("shared/tokens.css", sources.get("shared/tokens.css") + "\n.probe-baustein-xy { gap: 0; }\n");
  const apps = [...new Set([...sources.keys()].filter((r) => /\/public\/.*\.js$/.test(r) && !r.startsWith("shared/")).map((r) => r.split("/")[0]))].slice(0, 2);
  for (const app of apps) {
    const f = [...sources.keys()].find((r) => r.startsWith(`${app}/public/`) && r.endsWith(".js"));
    neueKlasse.set(f, sources.get(f) + '\nel.className = "probe-baustein-xy";\n');
  }
  assert.ok(L.compare(L.countAll(neueKlasse).perApp, fixtures).ueber.some((u) => u.name === "katalog"));
});

test("Zählhilfen: Regeln auf rohe Elemente, Tags mit ${…}", () => {
  assert.equal(L.rawElementRules("table td { x: 1 } .a table { y: 1 } html { z: 1 } @keyframes k { from { o: 0 } } @media (x) { h2 { a: 1 } }"), 2);
  assert.deepEqual(L.openTags('<button class="btn-icon" ${a ? `aria-label="${b}"` : ""}>x', "button"), ['<button class="btn-icon" ${a ? `aria-label="${b}"` : ""}>']);
});

test("Nachzug: Selektoren nur an Kommas auf Klammerebene 0 teilen – kein Fehlalarm bei :where(a, b)", () => {
  assert.deepEqual(L.splitSelectors(".x :where(input, select), td"), [".x :where(input, select)", "td"]);
  assert.deepEqual(L.splitSelectors('a[title="x, y"], .b:not(.c, .d)'), ['a[title="x, y"]', ".b:not(.c, .d)"]);
  assert.equal(L.rawElementRules(".filter-bar :where(input, select) { min-height: 44px; }"), 0, "früher Fehlalarm: „select)“ sah aus wie ein rohes Element");
  assert.equal(L.rawElementRules(".x :is(a, b), table { y: 1 }"), 1, "ein echtes rohes Element in der Liste zählt weiter");
});

test("Nachzug: Ladetexte mit eigenem Wortlaut in abweichender Form zählen, „Lädt <was> …“ nicht", () => {
  const n = (s) => L.ladetextCount(s);
  for (const bad of ["Lädt …", "Wird geladen", "Laden …", "Lade Feiertage …", "Lade 3 Dateien hoch...", "Lädt Geräte...", "Standorte werden geladen…", "Übersicht wird geladen.", "Cockpit lädt …", "Fristen laden …"]) {
    assert.equal(n(`x = "${bad}";`), 1, bad);
  }
  for (const ok of ["Lädt Geräte …", "Lädt den Stand Ihrer Anfrage …", "Laden fehlgeschlagen", "Datei hochladen", "Neu laden", "Seite neu laden und es noch einmal versuchen.", "heruntergeladen", "wird gerade erzeugt"]) {
    assert.equal(n(`x = "${ok}";`), 0, ok);
  }
});

test("Kommentar-Entferner: „/*“ in //-Kommentar, String oder Regex öffnet keinen Block", () => {
  const src = [
    "// Läuft über /api/*, das …",
    'const a = "Lädt...";',
    'app.get("/api/*", h);',
    "const re = /a\\/*b/;",
    "const t = `x ${'/*'} y`;",
    'el.className = "badge badge-ok";',
    "/* echter Block */ const z = 1; // Rest",
  ].join("\n");
  const out = L.stripComments(src, "x/public/app.js");
  assert.equal(out.split("\n").length, 7, "Zeilen bleiben erhalten");
  assert.match(out, /Lädt\.\.\./);
  assert.match(out, /badge-ok/, "Code nach „// /api/*“ wird weiter gezählt");
  assert.doesNotMatch(out, /echter Block|Rest|Läuft über/);
  assert.match(out, /const z = 1;/);
  // Ein Verstoß hinter so einem Kommentar wird gezählt.
  const vorher = L.CHECKS["zustand-alt"].count(L.stripComments("// /api/*\nconst c = \"badge-ok\";\n/* */", "a/x.js"), "a/x.js");
  assert.equal(vorher, 1);
  assert.equal(L.stripComments('.a { content: "/*"; } /* weg */ .b{}', "a/x.css").includes("weg"), false);
  assert.match(L.stripComments('.a { content: "/*"; } .badge-ok {}', "a/x.css"), /badge-ok/);
});

test("zustand-alt: .kpi/.hint-bar is-danger/is-muted zählen, Knöpfe und Menüeinträge mit is-danger nicht", () => {
  assert.equal(L.oldStateCount('tile.classList.add("is-muted");'), 1);
  assert.equal(L.oldStateCount('<div class="hint-bar is-danger">'), 1);
  assert.equal(L.oldStateCount('const KPI_TONE = { crit: "is-danger", none: "is-muted" };'), 2);
  assert.equal(L.oldStateCount('<button type="button" class="btn-icon is-danger">'), 0);
  assert.equal(L.oldStateCount('const cls = `menu-item${d ? " is-danger" : ""}`;'), 0);
  assert.equal(L.oldStateCount('<button class="btn btn-sm btn-ghost is-danger">'), 0);
  assert.equal(L.oldStateCount('<span class="badge badge-danger">'), 1);
});

test("fehler-nackt: Meldungen zählen, Stufenwörter in Tabellen nicht", () => {
  assert.equal(L.fehlerNackt('throw new Error(data.error || "Fehler");'), 1);
  assert.equal(L.fehlerNackt("throw new Error(`Fehler (${res.status})`);"), 1);
  assert.equal(L.fehlerNackt('return `Fehler (${res.status})`;'), 1, "mit Statuscode immer");
  assert.equal(L.fehlerNackt('res.status(500).json({ error: "Fehler" });'), 1);
  assert.equal(L.fehlerNackt('const LABELS = { info: "Hinweis", error: "Fehler" };'), 0);
  assert.equal(L.fehlerNackt('const L = [["error", "Fehler"], ["warning", "Warnung"]];'), 0);
  assert.equal(L.fehlerNackt('return s === "fail" ? "Fehler" : "Info";'), 0);
  assert.equal(L.fehlerNackt("failed: { label: \"Fehler\", kind: \"danger\" },"), 0);
});

test("stroke-width: nur Zeichen im 24er-Raster, Diagramme nicht", () => {
  assert.equal(L.strokeWidthCount('<svg viewBox="0 0 24 24" stroke-width="2"><path d="M0 0"/></svg>', "a/x.js"), 1);
  assert.equal(L.strokeWidthCount('<svg viewBox="0 0 24 24" stroke-width="1.5"><path stroke-width="2" d=""/></svg>', "a/x.html"), 1);
  assert.equal(L.strokeWidthCount('<svg viewBox="0 0 800 400"><line stroke-width="1.25"/></svg>', "a/x.js"), 0, "Netzplan");
  assert.equal(L.strokeWidthCount('`<rect stroke-width="1"/>`', "a/x.js"), 0, "Diagramm-Teil ohne Zeichen-SVG");
  assert.equal(L.strokeWidthCount(".netplan-edge-hit { stroke-width: 12px; } .spark .spark-base { stroke-width: 1; }", "a/x.css"), 0);
  assert.equal(L.strokeWidthCount(".x svg { stroke-width: 2; }", "a/x.css"), 1);
  assert.equal(L.strokeWidthCount(".x { mask: url(\"data:image/svg+xml,%3Csvg viewBox='0 0 24 24' stroke-width='2'%3E%3C/svg%3E\"); }", "a/x.css"), 1);
});

// --- Design-Welle 3: neue Zähler (Playbook 8) — Fehlalarm-Proben ----------------------------------
test("fehlerzeichen (ID-05): „✗“/„✘“ zählen, „✕“ und Kommentare nicht", () => {
  const c = (src, r = "a/public/x.js") => L.CHECKS.fehlerzeichen.count(L.stripComments(src, r), r, src);
  assert.equal(c('el.textContent = ok ? "✓" : "✗";'), 1);
  assert.equal(c('el.textContent = "✘ fehlt";'), 1);
  assert.equal(c('el.textContent = ok ? "✓" : "✕";'), 0);
  assert.equal(c("// Liste mit ✓/✗\nconst a = 1;"), 0, "Kommentar");
  assert.equal(c("<!-- ✗ --><span>✕</span>", "a/public/x.html"), 0);
  assert.equal(c("<span>✗ Fehler</span>", "shared/design.html"), 0, "Katalog zeigt das Gegenbeispiel");
});

test("app-kuerzel (TX-07): Kürzel nach Präposition in Text für Menschen, nicht in Pfaden, Code, Kommentaren, Protokoll", () => {
  const c = (src, r = "a/public/x.js") => L.CHECKS["app-kuerzel"].count(L.stripComments(src, r), r, src);
  assert.equal(c('const t = "Vertrag in tickets anlegen";'), 1);
  assert.equal(c("const t = `Noch kein Monitor in status`;"), 1);
  assert.equal(c("const t = 'Aus doku übernehmen';"), 1);
  assert.equal(c('return { error: "Kunde in doku nicht gefunden" };', "a/server.js"), 1, "Servertexte zählen");
  assert.equal(c("<button>Aus doku übernehmen</button>", "a/public/index.html"), 1);
  // Review W3 shared: Satzzeichen am Ende schließen nicht aus, nur Satzzeichen vor einem Wort (Dateiname, Schlüssel)
  assert.equal(c('const t = "wartet auf Freigabe in doku.";'), 1, "Satzende mit Punkt");
  assert.equal(c('const t = `Vorlage in emergency: <a href="/x">öffnen</a>`;'), 1, "Doppelpunkt vor Leerzeichen");
  assert.equal(c('const t = "Fehler bei tickets und settings";'), 1, "„bei“");
  assert.equal(c('const t = "Übergabe an know geht";'), 1, "„an“");
  // Live-Prüfung Welle 3: das Kürzel in Klammern hinter dem Anzeigenamen („RMM (doku)“) zählt ebenso
  assert.equal(c('const t = "Alarme in RMM (doku) nicht aufgelöst";'), 1, "Klammer hinter dem Anzeigenamen");
  assert.equal(c('el.innerHTML = `<p class="muted">Monitoring (status), RMM (doku) und die Watchlist (lookup)</p>`;'), 3, "drei Klammern in einem Satz");
  assert.equal(c('const t = "Dienste (tickets, doku) fehlen";'), 1, "mehrere Kürzel in einer Klammer");
  assert.equal(c("<p>Service Desk (tickets)</p>", "a/public/index.html"), 1, "HTML-Text");
  // keine Treffer:
  assert.equal(c('if ("open" in status) x();'), 0, "Code: in-Operator");
  assert.equal(c('fetch("/api/status/in"); const u = "in /tickets/1";'), 0, "Pfade");
  assert.equal(c('const t = "steht in status.js";'), 0, "Dateiname");
  assert.equal(c('const t = "Feld in customers.merged_into";'), 0, "Spaltenname");
  assert.equal(c('const t = "Siehe in doku:/pfad";'), 0, "Doppelpunkt vor Pfad");
  assert.equal(c('const t = "Recht tickets.view";'), 0, "Rechteschlüssel ohne Präposition");
  assert.equal(c('const t = "Dann (go live) weiter";'), 0, "Klammer mit Fließtext");
  assert.equal(c('const t = "Datei (status.js) lesen";'), 0, "Klammer mit Dateiname");
  assert.equal(c('const t = "Pfad (tickets/api) lesen";'), 0, "Klammer mit Pfad");
  assert.equal(c('const t = `Monitoring (${stack.appName("status")})`;'), 0, "Klammer mit Anzeigename");
  assert.equal(c('const t = `In ${stack.appName("lookup")} prüfen`;'), 0, "Anzeigename über appName");
  // Nachzug W4: der Schlüssel eines Objektliterals ist kein Text für Menschen – aber nur, wenn er allein aus „Präposition Kürzel“
  // besteht; ein Text als Schlüssel, ein Wert, ein Ternär und eine Beschriftung zählen weiter
  assert.equal(c('return { meta: { "in status": inStatus } };', "a/lib/x.js"), 0, "Meta-Schlüssel (lookup)");
  assert.equal(c("const m = { 'in status': 1, 'aus doku': 2 };", "a/lib/x.js"), 0, "einfache Anführungszeichen, mehrere Schlüssel");
  assert.equal(c('const m = {\n  "in status": 1,\n};'), 0, "Schlüssel in eigener Zeile");
  assert.equal(c('const m = { "Vertrag in tickets anlegen": fn };'), 1, "Text als Schlüssel bleibt Text");
  assert.equal(c('const m = { label: "in status" };'), 1, "Wert");
  assert.equal(c('const t = ok ? "in status" : "x";'), 1, "Ternär");
  assert.equal(c('const t = ok ? "x" : "in status";'), 1, "Ternär, zweiter Zweig");
  assert.equal(c('x({ "in status": 1 }, "in status");'), 1, "Argument bleibt Text");
  assert.equal(c("const m = { [`in status`]: 1 };"), 1, "Vorlagenschlüssel zählt (nie als Schlüssel erkannt)");
  assert.equal(c('x("in", "tickets");'), 0, "zwei Zeichenketten sind kein Satz");
  assert.equal(c("// Vertrag in tickets anlegen\nconst a = 1;"), 0, "Kommentar");
  assert.equal(c('console.warn(`share: Benachrichtigung über settings fehlgeschlagen`);'), 0, "Protokollzeile");
  assert.equal(c('const t = "Im Status steht in Status";'), 0, "deutsches Wort „Status“ (groß)");
  assert.equal(c('el.innerHTML = `<!-- Sprung aus tickets --><p>x</p>`;'), 0, "HTML-Kommentar in einer Vorlage");
  assert.equal(c('console.log("Gerät in doku");', "a/seed-demo.js"), 0);
  assert.equal(c('const t = "Gerät in doku";', "a/seed-demo-rmm.js"), 0, "Kommandozeilen-Werkzeug");
});

test("platzhalter-bedeutung (AX-02): „leer = …“ im Platzhalter zählt, im Hinweis oder aria-label nicht", () => {
  const n = (src) => L.placeholderMeaningCount(src);
  assert.equal(n(`<input placeholder="leer = keine">`), 1);
  assert.equal(n(`{ placeholder: "leer = dynamisch" }`), 1);
  assert.equal(n(`<input placeholder="z. B. Buchhaltung (leer = alle)">`), 1);
  assert.equal(n(`<input aria-label="Vertritt (leer = alle)" placeholder="alle">`), 0);
  assert.equal(n(`<input placeholder="z. B. 120"><span class="hint">Leer lassen: keine Pauschale.</span>`), 0);
  // Schlussreview W3: „leer lassen“, groß geschrieben, und der Platzhalter als Argument eines Bausteins der Datei.
  assert.equal(n(`<input placeholder="gespeichert — leer lassen, um ihn zu behalten">`), 1);
  assert.equal(n(`<input placeholder="Leer = kein Passwort">`), 1);
  const helper = 'function pwHtml(id, placeholder = "x") { return `<input id="${id}" placeholder="${placeholder}">`; }\n';
  assert.equal(n(helper + 'a = pwHtml("p1", "Leer = kein Passwort");'), 1);
  assert.equal(n(helper + 'a = pwHtml("p1", "leer lassen = offen");'), 1);
  assert.equal(n(helper + 'a = pwHtml("p1");'), 0);
  const hintHelper = 'function fieldHtml(id, label, hint) { return `<input id="${id}"><span class="hint">${hint}</span>`; }\n';
  assert.equal(n(hintHelper + 'a = fieldHtml("p1", "Passwort", "Leer lassen = bleibt");'), 0, "Hinweis-Argument zählt nicht");
});

test("kopf-arbeitsflaeche (DK-02): .view-header ohne page-head bzw. ohne Pfad zählt nur auf Arbeitsflächen-Seiten", () => {
  assert.equal(L.workHeadCount('v.innerHTML = `<div class="view-header"><h1>Fristen</h1></div>`;'), 1);
  assert.equal(L.workHeadCount('v.innerHTML = `<div class="view-header page-head"><nav class="page-crumbs"></nav><h1>X</h1></div>`;'), 0);
  assert.equal(L.workHeadCount('v.innerHTML = `<div class="view-header page-head"><h1>X</h1></div>`;'), 1, "ohne Pfad");
  assert.equal(L.workHeadCount('document.querySelector(".view-header h1")'), 0, "Selektor ist kein Kopf");
  assert.equal(L.workHeadCount('<div class="view-header page-head" id="view-head"><h1>X</h1></div>', true), 0, "fester Kopf, den ein Skript mit Pfad füllt");
  assert.equal(L.workHeadCount('<div class="view-header page-head" id="view-head"><h1>X</h1></div>', false), 1);
  const files = L.workShellFiles(sources);
  assert.ok(files.has("doku/public/index.html") && files.has("doku/public/app.js") && files.has("tickets/public/app.js"));
  assert.ok(!files.has("tickets/public/anrufer.html") && !files.has("status/public/app.js"), "nur Seiten mit work-shell.js");
});

// --- Design-Welle 4: werkzeug-ohne-ergebnis (WZ-02) ----------------------------------------------------------------
test("werkzeug-ohne-ergebnis (WZ-02): Werkzeug-App ohne <… class=\"tool-result\"> zählt 1, mit Ergebnis oder Kommentar-Attrappe richtig", () => {
  const apps = (files) => [...L.werkzeugOhneErgebnisApps(new Map(Object.entries(files)))].map(([a]) => a).sort();
  const html = (body) => `<main class="page-narrow stack">${body}</main>`;
  // Liste der Werkzeug-Apps zählt auch ohne page-narrow (nicht austricksbar durch Entfernen)
  assert.deepEqual(apps({ "convert/public/index.html": "<main><h1>x</h1></main>" }), ["convert"]);
  // page-narrow ohne Ergebnis in einer unbekannten App: zählt
  assert.deepEqual(apps({ "neu/public/index.html": html("<div class=\"card\"></div>") }), ["neu"]);
  // mit echtem Ergebnisbereich samt Kopf (auch in einem Skript-Template, auch mit weiteren Klassen): 0
  const head = '<div class="tool-result-head"><div class="tool-result-title"><h2>Ergebnis</h2></div></div>';
  assert.deepEqual(apps({ "neu/public/index.html": html(`<section class="tool-result">${head}</section>`) }), []);
  assert.deepEqual(apps({ "convert/public/app.js": "el.innerHTML = `<div class=\"card tool-result is-ready\"><div class=\"tool-result-head\"></div>${x}</div>`;" }), []);
  // Nachzug W4: ein leeres Ergebnis-Element ohne Kopf erfüllt den Zähler nicht – weder allein noch mit „Kopf“ nur als Text/Selektor/Kommentar
  assert.deepEqual(apps({ "neu/public/index.html": html('<section class="tool-result"></section>') }), ["neu"], "leer");
  assert.deepEqual(apps({ "convert/public/app.js": "el.innerHTML = `<div class=\"card tool-result is-ready\">${x}</div>`;" }), ["convert"], "ohne Kopf");
  assert.deepEqual(apps({ "neu/public/index.html": html('<div class="tool-result"></div><!-- <div class="tool-result-head"> -->') }), ["neu"], "Kopf nur im Kommentar");
  assert.deepEqual(apps({ "neu/public/index.html": html('<div class="tool-result"></div><p>tool-result-head</p>'), "neu/public/styles.css": ".tool-result-head { display: flex; }" }), ["neu"], "Kopf nur als Text/Selektor");
  // Kopf per Skript gebaut (lookup): className-Zuweisung zählt, Kopf in einer anderen Datei der App ebenso
  assert.deepEqual(apps({ "neu/public/index.html": html('<section class="tool-result"></section>'), "neu/public/app.js": 'h.className = "tool-result-head";' }), []);
  // Attrappen: Kommentar, Text, Selektor, ähnlicher Klassenname, Namensliste
  assert.deepEqual(apps({ "convert/public/index.html": "<!-- <section class=\"tool-result\"> -->" }), ["convert"]);
  assert.deepEqual(apps({ "convert/public/app.js": "// <section class=\"tool-result\">\nconst a = 1;" }), ["convert"]);
  assert.deepEqual(apps({ "convert/public/index.html": "<p>tool-result</p><span class=\"tool-result-actions\"></span>" }), ["convert"]);
  assert.deepEqual(apps({ "convert/public/styles.css": ".tool-result { margin: 0; }" }), ["convert"]);
  assert.deepEqual(apps({ "convert/public/app.js": "const names = ['tool-result', 'tool-result-head'];" }), ["convert"]);
  assert.deepEqual(apps({ "convert/public/app.js": "const names = ['tool-result-head', 'x'];", "convert/public/index.html": '<section class="tool-result"></section>' }), ["convert"], "Kopf nur in einer Namensliste");
  assert.deepEqual(apps({ "convert/public/index.html": '<button class="tool-result">x</button>' }), ["convert"], "nur section/div/article");
  // Nicht-Werkzeuge mit page-narrow bleiben draußen
  assert.deepEqual(apps({ "profile/public/index.html": html("<div class=\"card\"></div>"), "dashboard/404.html": html("") }), []);
  // Nachzug W4: die Endkunden-Seiten status und portal sind keine Werkzeuge, auch wenn sie page-narrow tragen
  assert.deepEqual(apps({ "status/public/public.html": html("<div class=\"card\"></div>"), "portal/public/index.html": html("") }), []);
  // Ergebnis in irgendeiner Datei der App genügt (Ansichten sind auf mehrere Skripte verteilt)
  assert.deepEqual(apps({ "pass/public/index.html": html(""), "pass/public/secret.js": 'x = `<div class="tool-result"><div class="tool-result-head"></div></div>`;' }), []);
});
