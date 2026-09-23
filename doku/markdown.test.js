// Tests für den eigenen Markdown-Renderer und den Zeilenvergleich der Kundendokumente.
//
// Läuft ohne node_modules und ohne Datenbank — genau so startet die CI `node --test` im
// doku-Verzeichnis gegen ein nacktes node:20-alpine.
//
// Der wichtigste Teil sind die Escaping-Fälle: dieser Renderer erzeugt HTML, das ungeprüft in
// innerHTML landet. Käme auch nur an einer Stelle unbehandelter Eingabetext durch, wäre jedes
// Kundendokument ein Einfallstor — und Dokumente schreibt jeder Techniker, ein Importlauf auch.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const md = require("./public/markdown");
const diff = require("./public/diff");
const docs = require("./documents");

// --- Escaping -----------------------------------------------------------------------------

test("ein <script>-Block wird Text, niemals Markup", () => {
  const html = md.render('Hallo <script>alert("x")</script> Welt');
  assert.ok(!html.includes("<script"), "rohes <script> im Ergebnis");
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&quot;x&quot;"));
});

// Audit 2026-09-23: eine URL, die über einen Platzhalter (Code-Span, fertiger Link) hinweg lief,
// bekam beim Zurücksetzen fertiges HTML samt Anführungszeichen ins href — das Attribut brach auf.
test("kein href enthält fertiges Markup aus Code-Spans oder verschachtelten Links", () => {
  const cases = [
    "https://x[l](https://y/style=position:fixed`1`)",
    "[a](https://x`q`)",
    "https://x`a`b",
    "https://a.de/\u0000" + "0\u0001 [b](https://c.de)",
  ];
  for (const src of cases) {
    const html = md.render(src);
    for (const m of html.matchAll(/href="([^"]*)"/g)) {
      assert.ok(!/[<>]/.test(m[1]), `Markup im href bei ${JSON.stringify(src)}: ${m[1]}`);
    }
    assert.ok(!/href="[^"]*<a /.test(html));
    assert.ok(!/[\u0000\u0001]/.test(html), "Platzhalterzeichen im Ergebnis");
  }
});

test("Escaping greift auch in Überschriften, Listen, Zitaten, Tabellen und Code", () => {
  const html = md.render(
    [
      "# <img src=x onerror=alert(1)>",
      "",
      "- <b>fett?</b>",
      "",
      "> <iframe></iframe>",
      "",
      "| <u>A</u> |",
      "| --- |",
      "| <s>B</s> |",
      "",
      "```",
      "<script>x</script>",
      "```",
    ].join("\n")
  );
  for (const tag of ["<img", "<b>", "<iframe", "<u>", "<s>", "<script"]) {
    assert.ok(!html.includes(tag), `durchgereichtes Markup: ${tag}`);
  }
  assert.ok(html.includes("&lt;img"));
  assert.ok(html.includes("&lt;script&gt;x&lt;/script&gt;"));
});

test("Anführungszeichen und Apostrophe werden escapt, auch in Attributwerten", () => {
  const html = md.render('Text mit " und \'');
  assert.ok(html.includes("&quot;"));
  assert.ok(html.includes("&#39;"));
});

// --- Links --------------------------------------------------------------------------------

test("nur http und https werden zu Links", () => {
  const ok = md.render("[Portal](https://example.invalid/pfad)");
  assert.match(ok, /<a href="https:\/\/example\.invalid\/pfad" target="_blank" rel="noopener noreferrer">Portal<\/a>/);
  assert.match(md.render("[x](http://example.invalid)"), /<a href="http:\/\/example\.invalid"/);
});

test("javascript:, data: und relative Ziele werden nie zum Link", () => {
  for (const evil of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>", "/intern/pfad", "mailto:a@b.example", "//example.invalid"]) {
    const html = md.render(`[klick](${evil})`);
    assert.ok(!html.includes("<a "), `unerwarteter Link für ${evil}`);
    assert.ok(html.includes("klick"), "der Text muss sichtbar bleiben");
  }
});

test("jeder erzeugte Link trägt rel=noopener", () => {
  const html = md.render("Siehe https://example.invalid/x und [y](https://example.invalid/y)");
  const links = html.match(/<a [^>]*>/g) || [];
  assert.equal(links.length, 2);
  for (const a of links) assert.match(a, /rel="noopener noreferrer"/);
});

test("eine nackte http-Adresse wird verlinkt, ohne den Satzpunkt mitzunehmen", () => {
  const html = md.render("Handbuch unter https://example.invalid/doku.");
  assert.ok(html.includes('href="https://example.invalid/doku"'));
  assert.ok(html.endsWith(".</p>"));
});

// --- Blockelemente ------------------------------------------------------------------------

test("Überschriften aller sechs Ebenen bekommen eine Ankerkennung", () => {
  const html = md.render("# Eins\n\n## Zwei\n\n###### Sechs");
  assert.ok(html.includes('<h1 id="md-eins"'));
  assert.ok(html.includes('<h2 id="md-zwei"'));
  assert.ok(html.includes('<h6 id="md-sechs"'));
});

test("Umlaute in Überschriften ergeben brauchbare Anker, doppelte bleiben eindeutig", () => {
  const h = md.headings("# Netzwerkübersicht\n\n## Größe\n\n## Größe");
  assert.deepEqual(h.map((x) => x.id), ["netzwerkuebersicht", "groesse", "groesse-2"]);
  assert.deepEqual(h.map((x) => x.level), [1, 2, 2]);
  assert.equal(h[0].text, "Netzwerkübersicht");
});

test("Absätze behalten ihre Zeilenumbrüche, Leerzeilen trennen sie", () => {
  const html = md.render("Zeile eins\nZeile zwei\n\nNeuer Absatz");
  assert.equal((html.match(/<p>/g) || []).length, 2);
  assert.ok(html.includes("Zeile eins<br>Zeile zwei"));
});

test("Aufzählung und Nummerierung ergeben ul bzw. ol", () => {
  const ul = md.render("- eins\n- zwei\n- drei");
  assert.equal((ul.match(/<li>/g) || []).length, 3);
  assert.ok(ul.startsWith('<ul class="md-list">'));
  const ol = md.render("1. eins\n2. zwei");
  assert.ok(ol.startsWith('<ol class="md-list">'));
  assert.equal((ol.match(/<li>/g) || []).length, 2);
});

test("eingerückte Listenpunkte werden verschachtelt", () => {
  const html = md.render("- oben\n  - unten\n- oben zwei");
  assert.ok(html.includes("<ul"), "äußere Liste fehlt");
  assert.equal((html.match(/<ul/g) || []).length, 2, "innere Liste fehlt");
  assert.ok(html.includes("unten"));
});

test("ein Codeblock bleibt unverändert und wird nicht ausgezeichnet", () => {
  const html = md.render("```\n**nicht fett**\n<b>x</b>\n```");
  assert.ok(html.includes("<pre class=\"md-pre\"><code>"));
  assert.ok(html.includes("**nicht fett**"), "im Codeblock darf nichts ausgezeichnet werden");
  assert.ok(!html.includes("<strong>"));
});

test("Code in Backticks wird nicht weiter interpretiert", () => {
  const html = md.render("Setze `**wert**` ein");
  assert.ok(html.includes('<code class="md-code-inline">**wert**</code>'));
  assert.ok(!html.includes("<strong>"));
});

test("Zitate werden zu blockquote und dürfen Listen enthalten", () => {
  const html = md.render("> Hinweis:\n> - eins\n> - zwei");
  assert.ok(html.startsWith('<blockquote class="md-quote">'));
  assert.equal((html.match(/<li>/g) || []).length, 2);
});

test("eine Tabelle mit Ausrichtungen wird zur table mit thead und tbody", () => {
  const html = md.render("| A | B |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |");
  assert.ok(html.includes("<table class=\"md-table\">"));
  assert.equal((html.match(/<th[\s>]/g) || []).length, 2);
  assert.equal((html.match(/<tr>/g) || []).length, 3);
  assert.ok(html.includes('class="md-al-right"'));
});

test("fehlende Zellen einer Tabellenzeile werden aufgefüllt statt zu verschieben", () => {
  const html = md.render("| A | B | C |\n|---|---|---|\n| 1 |\n");
  assert.equal((html.match(/<td/g) || []).length, 3);
});

test("--- ergibt eine Trennlinie, nicht eine Liste", () => {
  assert.ok(md.render("oben\n\n---\n\nunten").includes('<hr class="md-hr">'));
});

// --- Aufgabenzeilen (Task-Listen) -----------------------------------------------------------
//
// Eine "- [ ] "/"- [x] "-Zeile innerhalb einer Liste wird zur (deaktivierten) Checkbox mit
// data-task-index — das Klicken selbst verdrahtet eine spätere Aufgabe (Task 10), hier entsteht
// nur das Markup und der Index, unter dem die API (documents-routes.js, POST .../task) dieselbe
// Zeile im Rohtext wiederfindet.

test("eine offene Aufgabenzeile [ ] wird zur unmarkierten Checkbox", () => {
  const html = md.render("- [ ] Sichern");
  assert.ok(html.includes('<li class="task">'), "kein Aufgaben-Listenpunkt");
  assert.match(html, /<input type="checkbox" data-task-index="0" disabled>/);
  assert.ok(!html.includes("checked"), "eine offene Aufgabe darf nicht als abgehakt gelten");
  assert.ok(html.includes("<span>Sichern</span>"), "der Text steht in einem span, nicht im Attribut");
});

test("eine abgehakte Aufgabenzeile [x] wird zur markierten Checkbox", () => {
  const html = md.render("- [x] Fertig");
  assert.match(html, /<input type="checkbox" data-task-index="0" checked disabled>/);
  assert.ok(html.includes("<span>Fertig</span>"));
});

test("eine Aufgabenzeile, verschachtelt unter einem normalen Punkt, bleibt eine normale Liste — nur der Punkt selbst wird zur Aufgabe", () => {
  const html = md.render("- normaler Punkt\n  - [ ] verschachtelte Aufgabe");
  assert.ok(html.startsWith('<ul class="md-list">'), "die äußere Liste bleibt eine normale Liste");
  assert.ok(html.includes("<li>normaler Punkt"), "der äußere Punkt bleibt ein normaler Listenpunkt");
  assert.ok(!/normaler Punkt<\/span>/.test(html), "der äußere Punkt darf nicht zur Aufgabe werden");
  assert.ok(html.includes('<li class="task">'), "der innere Punkt wird zur Aufgabe");
  assert.match(html, /<input type="checkbox" data-task-index="0" disabled>/);
});

test("Aufgaben-Indizes zählen über das gesamte Dokument fort, auch über mehrere Listen und Absätze hinweg", () => {
  const html = md.render("- [ ] eins\n- [x] zwei\n\nText dazwischen\n\n- [ ] drei");
  const idx = [...html.matchAll(/data-task-index="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(idx, [0, 1, 2]);
});

test("eine eckige Klammer in einem normalen Absatz wird nicht zur Aufgabe", () => {
  const html = md.render("[ ] das ist kein Listenpunkt");
  assert.ok(!html.includes('class="task"'));
  assert.ok(!html.includes("data-task-index"));
});

test("eine Aufgabenzeile innerhalb eines Codeblocks wird nicht zur Checkbox (fix round 1)", () => {
  const html = md.render("- [ ] a\n\n```\n- [ ] fake\n```\n\n- [ ] b");
  const idx = [...html.matchAll(/data-task-index="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(idx, [0, 1], "die Zeile im Codeblock darf nicht mitgezählt werden");
  assert.ok(html.includes("<span>a</span>"));
  assert.ok(html.includes("<span>b</span>"));
  assert.ok(html.includes("- [ ] fake"), "der Codeblock-Inhalt bleibt unangetastet als Text stehen");
});

test("eine nummerierte Aufgabenzeile (1. [ ] …) wird ebenfalls zur Checkbox (fix round 1)", () => {
  const html = md.render("1. [ ] Erstens\n2. [x] Zweitens");
  assert.ok(html.startsWith('<ol class="md-list">'));
  const idx = [...html.matchAll(/data-task-index="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(idx, [0, 1]);
  assert.equal((html.match(/class="task"/g) || []).length, 2);
});

test("fett, kursiv, durchgestrichen — und snake_case bleibt heil", () => {
  assert.ok(md.render("**fett**").includes("<strong>fett</strong>"));
  assert.ok(md.render("__auch fett__").includes("<strong>auch fett</strong>"));
  assert.ok(md.render("*kursiv*").includes("<em>kursiv</em>"));
  assert.ok(md.render("_auch kursiv_").includes("<em>auch kursiv</em>"));
  assert.ok(md.render("~~weg~~").includes("<del>weg</del>"));
  const snake = md.render("die Spalte general_device_id bleibt");
  assert.ok(!snake.includes("<em>"), "snake_case wurde zerlegt");
});

test("leerer und nicht vorhandener Text ergeben leeres Ergebnis statt eines Fehlers", () => {
  assert.equal(md.render(""), "");
  assert.equal(md.render(null), "");
  assert.equal(md.render(undefined), "");
  assert.deepEqual(md.headings(""), []);
});

test("blocks() liefert die Struktur, aus der auch das PDF gebaut wird", () => {
  const blocks = md.blocks("# T\n\nAbsatz\n\n- a\n\n```\nx\n```\n", 0);
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "list", "code"]);
  assert.equal(blocks[3].text, "x");
});

// --- Zeilenvergleich ----------------------------------------------------------------------

test("Diff: gleicher Text ergibt nur unveränderte Zeilen", () => {
  const r = diff.diffLines("a\nb\nc", "a\nb\nc");
  assert.equal(r.stats.added, 0);
  assert.equal(r.stats.removed, 0);
  assert.equal(r.stats.unchanged, 3);
  assert.ok(r.rows.every((x) => x.type === "gleich"));
});

test("Diff: eine eingefügte Zeile erscheint als neu, der Rest bleibt gleich", () => {
  const r = diff.diffLines("a\nc", "a\nb\nc");
  assert.deepEqual(r.rows.map((x) => x.type), ["gleich", "neu", "gleich"]);
  assert.equal(r.rows[1].text, "b");
  assert.equal(r.rows[1].oldLine, null);
  assert.equal(r.rows[1].newLine, 2);
});

test("Diff: eine entfernte Zeile erscheint als weg", () => {
  const r = diff.diffLines("a\nb\nc", "a\nc");
  assert.deepEqual(r.rows.map((x) => x.type), ["gleich", "weg", "gleich"]);
  assert.equal(r.rows[1].text, "b");
  assert.equal(r.stats.removed, 1);
});

test("Diff: eine geänderte Zeile ist ein Paar aus weg und neu", () => {
  const r = diff.diffLines("a\nalt\nc", "a\nneu\nc");
  const types = r.rows.map((x) => x.type);
  assert.ok(types.includes("weg") && types.includes("neu"));
  assert.equal(r.stats.added, 1);
  assert.equal(r.stats.removed, 1);
  assert.equal(r.stats.unchanged, 2);
});

test("Diff: leerer Ausgangstext heißt, alles ist neu", () => {
  const r = diff.diffLines("", "a\nb");
  assert.deepEqual(r.rows.map((x) => x.type), ["neu", "neu"]);
  assert.equal(r.stats.removed, 0);
});

test("Diff: sehr große Texte werden nicht gerechnet, sondern gemeldet", () => {
  const big = Array.from({ length: diff.MAX_LINES + 5 }, (_, i) => `Zeile ${i}`).join("\n");
  const r = diff.diffLines(big, `${big}\nnoch eine`);
  assert.equal(r.tooLarge, true);
  assert.deepEqual(r.rows, []);
});

test("Diff: collapse() zeigt nur die Umgebung der Änderungen", () => {
  const a = Array.from({ length: 30 }, (_, i) => `z${i}`).join("\n");
  const b = a.replace("z15", "z15 geändert");
  const rows = diff.collapse(diff.diffLines(a, b).rows, 2);
  assert.ok(rows.length < 30, "es wurde nichts zusammengefasst");
  assert.ok(rows.some((r) => r.type === "luecke"));
  assert.ok(rows.some((r) => r.type === "neu" && r.text === "z15 geändert"));
});

test("Diff: summarize() formuliert die Zusammenfassung auf Deutsch", () => {
  assert.equal(diff.summarize({ added: 1, removed: 0, unchanged: 5 }), "1 Zeile ergänzt");
  assert.equal(diff.summarize({ added: 3, removed: 2, unchanged: 5 }), "3 Zeilen ergänzt, 2 Zeilen entfernt");
  assert.equal(diff.summarize({ added: 0, removed: 0, unchanged: 5 }), "keine Textänderung");
});

// --- Normalisierung der Dokumentfelder ------------------------------------------------------

test("Ordnerpfade werden normalisiert und auf drei Ebenen begrenzt", () => {
  assert.equal(docs.normalizeFolder(" /Netzwerk // Standort Ulm/ "), "Netzwerk/Standort Ulm");
  assert.equal(docs.normalizeFolder("a/b/c/d/e"), "a/b/c");
  assert.equal(docs.normalizeFolder(""), "");
  assert.equal(docs.normalizeFolder(null), "");
});

test("Schlagworte werden entdoppelt, getrimmt und begrenzt", () => {
  assert.deepEqual(docs.normalizeTags([" Backup ", "backup", "SLA", ""]), ["Backup", "SLA"]);
  assert.deepEqual(docs.normalizeTags("a, b , a"), ["a", "b"]);
  assert.equal(docs.normalizeTags(Array.from({ length: 50 }, (_, i) => `t${i}`)).length, docs.MAX_TAGS);
  assert.deepEqual(docs.normalizeTags(null), []);
});

test("der Dateiname eines Exports bleibt harmlos und nie leer", () => {
  assert.equal(docs.exportFilename("Backup-Konzept", "pdf"), "Backup-Konzept.pdf");
  assert.equal(docs.exportFilename('../../etc/passwd"', "md"), "etcpasswd.md");
  assert.equal(docs.exportFilename("", "md"), "Dokument.md");
});

test("der Ordnerbaum enthält auch Zwischenebenen ohne eigenes Dokument", () => {
  const tree = docs.folderTree([{ folder: "Netzwerk/Ulm", tags_json: [] }, { folder: "Netzwerk/Ulm", tags_json: [] }, { folder: "Vertrag", tags_json: [] }]);
  assert.deepEqual(tree.map((t) => t.path), ["Netzwerk", "Netzwerk/Ulm", "Vertrag"]);
  assert.equal(tree[0].direct, 0);
  assert.equal(tree[0].total, 2);
  assert.equal(tree[1].direct, 2);
});

test("der Listenauszug ist Klartext ohne Markdown-Zeichen", () => {
  const text = docs.excerpt("# Überschrift\n\nDas **Backup** läuft *täglich*.\n\n- Punkt");
  assert.ok(!text.includes("*"));
  assert.ok(!text.includes("#"));
  assert.ok(text.startsWith("Das Backup läuft täglich."));
});

// --- toggleTask: die n-te Aufgabenzeile im Rohtext -----------------------------------------
//
// Arbeitet bewusst auf dem Rohtext, nicht über markdown.blocks(): der Index, den die Oberfläche
// über data-task-index schickt, muss derselbe sein, den der Renderer vergeben hat — beide zählen
// Aufgabenzeilen in Dokumentreihenfolge von 0 (siehe markdown.test.js weiter oben).

test("toggleTask hakt genau die n-te Aufgabenzeile ab, der Rest bleibt unverändert", () => {
  const out = docs.toggleTask("- [ ] Eins\n- [ ] Zwei\n- [ ] Drei", 1, true);
  assert.equal(out, "- [ ] Eins\n- [x] Zwei\n- [ ] Drei");
});

test("toggleTask öffnet eine abgehakte Aufgabe wieder", () => {
  const out = docs.toggleTask("- [x] Erledigt", 0, false);
  assert.equal(out, "- [ ] Erledigt");
});

test("toggleTask erhält Einrückung, Markerzeichen und den restlichen Zeilentext", () => {
  const out = docs.toggleTask("Text\n\n  * [ ] Eingerückt mit Sternchen", 0, true);
  assert.equal(out, "Text\n\n  * [x] Eingerückt mit Sternchen");
});

test("toggleTask liefert null, wenn der Index nicht existiert", () => {
  assert.equal(docs.toggleTask("- [ ] Einzige Aufgabe", 1, true), null);
  assert.equal(docs.toggleTask("Kein Markdown-Text ohne Aufgaben", 0, true), null);
  assert.equal(docs.toggleTask("", 0, true), null);
});

test("toggleTask zählt nur echte Aufgabenzeilen, keine normalen Listenpunkte oder Absätze", () => {
  const out = docs.toggleTask("- normaler Punkt\n- [ ] echte Aufgabe", 0, true);
  assert.equal(out, "- normaler Punkt\n- [x] echte Aufgabe");
});

// --- Fix Runde 1: Codezäune und nummerierte Listen -----------------------------------------
//
// Fund aus dem Review: toggleTask zählte vorher eine "- [ ] "-Zeile INNERHALB eines Codezauns
// mit (der Renderer tut das nie, weil er Codeblöcke vollständig konsumiert, bevor er Listen
// prüft) und akzeptierte nur "-"/"*"/"+" als Marker, nie einen nummerierten ("1. [ ] "). Beide
// Lücken hätten dazu geführt, dass ein Klick auf Checkbox n im Browser eine andere Zeile trifft
// als die, die dort mit data-task-index="n" gezeigt wurde.

test("toggleTask lässt eine gleich aussehende Zeile innerhalb eines Codezauns unangetastet", () => {
  const src = "- [ ] a\n\n```\n- [ ] fake\n```\n\n- [ ] b";
  // Zeile 3 ("- [ ] fake") steckt im Codezaun (Zeilen 2–4) und darf nicht mitgezählt werden —
  // Aufgabe 0 ist "a" (Zeile 0), Aufgabe 1 ist "b" (Zeile 6, nicht 5: dazwischen liegt eine
  // Leerzeile).
  assert.deepEqual(docs.taskLineIndices(src), [0, 6]);
  assert.equal(docs.toggleTask(src, 1, true), "- [ ] a\n\n```\n- [ ] fake\n```\n\n- [x] b");
  assert.equal(docs.toggleTask(src, 0, true), "- [x] a\n\n```\n- [ ] fake\n```\n\n- [ ] b");
});

test("toggleTask akzeptiert nummerierte Listenmarker, genau wie der Renderer", () => {
  const out = docs.toggleTask("1. [ ] Erstens\n2. [x] Zweitens", 0, true);
  assert.equal(out, "1. [x] Erstens\n2. [x] Zweitens");
  assert.equal(docs.toggleTask("1) [ ] Klammer-Variante", 0, true), "1) [x] Klammer-Variante");
});

test("Renderer-Index und toggleTask-Index treffen dieselbe Zeile — Codezaun, nummerierte Liste, Zitat und verschachteltes Zitat", () => {
  const src = "- [ ] a\n\n```\n- [ ] fake\n```\n\n1. [ ] b\n2. [x] c\n\n> - [ ] quoted\n\n> > - [ ] nested quoted";
  const html = md.render(src);
  // Je Index: sichtbarer Text UND ob die Checkbox im Renderer schon angehakt ist — damit wir
  // toggleTask gezielt in den JEWEILS ANDEREN Zustand schicken und garantiert eine echte
  // Textänderung bekommen (ein "c" ist im Beispiel bereits [x]; ein erneutes checked:true wäre
  // ein No-op und würde die Prüfung selbst verfälschen).
  const byIndex = new Map();
  const re = /<input type="checkbox" data-task-index="(\d+)"( checked)? disabled>\s*<span>([^<]*)<\/span>/g;
  let m;
  while ((m = re.exec(html))) byIndex.set(Number(m[1]), { text: m[3], checked: !!m[2] });
  assert.deepEqual(
    [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v.text),
    ["a", "b", "c", "quoted", "nested quoted"]
  );

  for (const [index, { text, checked }] of byIndex) {
    const out = docs.toggleTask(src, index, !checked);
    const before = src.split("\n");
    const after = out.split("\n");
    const changed = after.map((l, i) => (l !== before[i] ? i : -1)).filter((i) => i !== -1);
    assert.equal(changed.length, 1, `toggleTask(${index}) hätte genau eine Zeile ändern müssen`);
    assert.ok(after[changed[0]].includes(text), `die geänderte Zeile passt nicht zu "${text}" (Index ${index})`);
    assert.ok(after[changed[0]].includes(checked ? "[ ]" : "[x]"));
    // Zitat-Marker bleiben in der zurückgeschriebenen Zeile erhalten — genau das war der Fund aus
    // Review-Runde 2: der Rohtext trägt sie noch, auch wenn der Renderer sie längst abgestreift hat.
    const before_prefix_gt_count = (before[changed[0]].match(/>/g) || []).length;
    const after_prefix_gt_count = (after[changed[0]].match(/>/g) || []).length;
    assert.equal(after_prefix_gt_count, before_prefix_gt_count, `Zitat-Marker in Zeile ${changed[0]} dürfen sich nicht ändern`);
  }
});

// --- Fix Runde 2: Aufgaben in Blockzitaten (auch verschachtelt) -----------------------------
//
// Fund aus dem Review: derselbe Fehlertyp wie Runde 1 (Renderer und toggleTask zählten
// unterschiedliche Zeilenmengen), diesmal bei Aufgaben innerhalb eines ">"-Zitats. Der
// strukturelle Fix (statt einer dritten Nachbesserung an einer zweiten Implementierung):
// toggleTask zählt nicht mehr selbst — markdown.taskLines() läuft denselben Baum wie render()
// ab und liefert die Rohtext-Zeile jeder Aufgabe direkt. Eine künftige Markdown-Feinheit kann
// damit nicht mehr zwischen Renderer und API auseinanderlaufen, weil es nur noch einen Zähler gibt.

test("markdown.taskLines() findet Aufgaben in einem Zitat und in einem doppelt verschachtelten Zitat", () => {
  const src = "- [ ] a\n\n> - [ ] quoted\n> > - [ ] double quoted";
  // Zeile 0 = a, Zeile 2 = "> - [ ] quoted", Zeile 3 = "> > - [ ] double quoted".
  assert.deepEqual(md.taskLines(src), [0, 2, 3]);
  assert.deepEqual(docs.taskLineIndices(src), [0, 2, 3], "documents.js muss dieselbe Antwort liefern wie der Renderer");
});

test("ein Codezaun INNERHALB eines Zitats wird genauso übersprungen wie ein normaler — render() und toggleTask stimmen überein", () => {
  const src = "> ```\n> - [ ] fake im zitierten Codezaun\n> ```\n\n> - [ ] echte zitierte Aufgabe";
  const html = md.render(src);
  assert.equal((html.match(/data-task-index/g) || []).length, 1, "die Zeile im zitierten Codezaun darf nicht zählen");
  assert.match(html, /<pre class="md-pre"><code>- \[ \] fake im zitierten Codezaun<\/code><\/pre>/);
  assert.deepEqual(docs.taskLineIndices(src), [4]);
  assert.equal(docs.toggleTask(src, 0, true), "> ```\n> - [ ] fake im zitierten Codezaun\n> ```\n\n> - [x] echte zitierte Aufgabe");
});

test("toggleTask schreibt eine zitierte Aufgabenzeile mit erhaltenem '>'-Präfix zurück", () => {
  assert.equal(docs.toggleTask("> - [ ] quoted", 0, true), "> - [x] quoted");
  assert.equal(docs.toggleTask("> > - [ ] doppelt zitiert", 0, true), "> > - [x] doppelt zitiert");
  assert.equal(docs.toggleTask("  > - [ ] eingerücktes Zitat", 0, true), "  > - [x] eingerücktes Zitat");
  // und zurück:
  assert.equal(docs.toggleTask("> - [x] quoted", 0, false), "> - [ ] quoted");
});
