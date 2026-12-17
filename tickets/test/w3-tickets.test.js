"use strict";
// Design-Welle 3, Paket tickets: Zahlen der Leiste und des Boards (TK-03), ein Wort je Zustand (TX-02),
// SLA/Vertrag nur im Kopf und in Details (TK-12), leise Unterebene (TK-08). Quelltext- und vm-Prüfungen
// der Browser-Datei public/app.js (wie arbeitsansichten.test.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const src = pub("app.js");
function fn(name) {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} fehlt`);
  const end = src.indexOf("\n}\n", at);
  const start = src.slice(at - 6, at) === "async " ? at - 6 : at;
  return src.slice(start, end + 3);
}
const plain = (v) => JSON.parse(JSON.stringify(v));

const col = (status, total, extra = {}) => ({ status, total, tickets: [], ...extra });
const STATUSES = ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"];

test("TK-03: Board nennt seine Zahlen mit Wort — aktiv · gelöst · geschlossen, die Leistenzahl ist die aktive Menge", () => {
  const ctx = vm.createContext({});
  vm.runInContext(fn("boardCountParts") + fn("boardCountHtml"), ctx);
  const parts = (cols) => plain(ctx.boardCountParts(cols));
  // „Mir zugewiesen“: Leiste 0, im Archiv 25 — das Board sagt es ausdrücklich.
  assert.deepEqual(parts([col("neu", 0), col("offen", 0), col("wartet_kunde", 0), col("geloest", 0), col("geschlossen", 25)]), [{ n: 25, word: "geschlossen" }]);
  // Aktiv = neu + offen + wartet (genau die Zahl der Seitenleiste).
  assert.deepEqual(parts([col("neu", 2), col("offen", 5), col("wartet_kunde", 1), col("geloest", 3), col("geschlossen", 20)]),
    [{ n: 8, word: "aktiv" }, { n: 3, word: "gelöst" }, { n: 20, word: "geschlossen" }]);
  // Spalten außerhalb der Auswahl (Status einer Ansicht) zählen nicht.
  assert.deepEqual(parts([col("neu", 0, { outside: true }), col("offen", 4), col("geschlossen", 0, { outside: true })]), [{ n: 4, word: "aktiv" }]);
  const html = ctx.boardCountHtml([col("offen", 8), col("geloest", 3)]);
  assert.match(html, /<strong>8<\/strong> aktiv/);
  assert.match(html, /3 gelöst/);
  assert.match(ctx.boardCountHtml([col("offen", 0)]), /<strong>0<\/strong> Tickets/);
});

test("TK-03: „Geschlossen“ steht bei der Vorgabe eingeklappt; ein ausdrücklicher Status oder „Einblenden“ zeigt sie", () => {
  const ctx = vm.createContext({});
  vm.runInContext("let boardClosedOpen = false;\n" + src.slice(src.indexOf("const boardFoldedStatuses"), src.indexOf("\n", src.indexOf("const boardFoldedStatuses"))) + "\nglobalThis.boardFoldedStatuses = boardFoldedStatuses;", ctx);
  assert.deepEqual(plain(ctx.boardFoldedStatuses({ statuses: null })), ["geschlossen"]);
  assert.deepEqual(plain(ctx.boardFoldedStatuses({ statuses: ["geschlossen"] })), [], "wer Geschlossen gewählt hat, sieht sie");
  vm.runInContext("boardClosedOpen = true;", ctx);
  assert.deepEqual(plain(ctx.boardFoldedStatuses({ statuses: null })), []);
  const body = fn("renderBoard");
  assert.ok(body.includes('id="b-show-closed"') && body.includes('id="b-hide-closed"'), "einblenden und wieder einklappen");
  assert.ok(body.includes('data-status="${c.status}"'), "die eingeklappte Spalte bleibt Ablageziel (Ziehen und Tastatur)");
});

test("TK-03: Board und Liste teilen EINEN Filterstand (Kunde, Priorität, Tag, Suche) und „Zurücksetzen“ führt auf den Umfang zurück", () => {
  assert.ok(!/\bboardFilter = /.test(src.replace("const boardFilter = boardFilterOf();", "")), "kein eigener Board-Filterstand mehr");
  const body = fn("renderBoard");
  assert.ok(body.includes("ticketFilter = scopeBaseFilter();"), "Zurücksetzen wie in der Liste");
  assert.ok(body.includes("const boardFiltered = filterDiffersFromScope();"));
  const ctx = vm.createContext({ ticketFilter: { customerId: 7, priority: "hoch", tagId: 3, q: "drucker", status: "open" } });
  vm.runInContext(src.slice(src.indexOf("const boardFilterOf"), src.indexOf("\n", src.indexOf("const boardFilterOf"))) + "\nglobalThis.boardFilterOf = boardFilterOf;", ctx);
  assert.deepEqual(plain(ctx.boardFilterOf()), { customerId: "7", priority: "hoch", tagId: "3", q: "drucker" });
});

test("TK-03: Zahlen der Seitenleiste sagen im Hinweistext, was sie zählen", () => {
  const M = require("../public/work-shell-map.js");
  const main = M.navModel({ hash: "", counts: { mineCount: 1, groupsCount: 0, allActiveCount: 12, unassignedCount: 2, slaViolatedCount: 0 }, allowed: () => true }).main;
  const by = (k) => main.find((i) => i.key === k);
  assert.equal(by("mir").title, "Mir zugewiesen: 1 aktives Ticket");
  assert.equal(by("alle").title, "Alle Tickets: 12 aktive Tickets");
  assert.equal(by("gruppen").title, "Meine Teams: 0 aktive Tickets");
  assert.equal(by("mir").srPrefix, "Aktive Tickets: ");
});

test("TX-02: ein Wort je Zustand — „Lösen“ → Gelöst, „Schließen“ → Geschlossen, „Abschließen“ entfällt", () => {
  const ctx = vm.createContext({});
  vm.runInContext(fn("nextStatusOf"), ctx);
  assert.deepEqual(plain(ctx.nextStatusOf({ status: "offen" })), { status: "geloest", label: "Lösen" });
  assert.deepEqual(plain(ctx.nextStatusOf({ status: "neu" })), { status: "geloest", label: "Lösen" });
  assert.deepEqual(plain(ctx.nextStatusOf({ status: "geloest" })), { status: "geschlossen", label: "Schließen" });
  assert.deepEqual(plain(ctx.nextStatusOf({ status: "geschlossen" })), { status: "offen", label: "Wieder öffnen" });
  for (const f of ["app.js", "activities.js", "know-prompt-ui.js", "recurrences.js", "dispatch.js", "planning.js"]) {
    assert.ok(!/abschließen|Abschließen/.test(pub(f).replace(/\/\/.*$/gm, "")), `${f}: „Abschließen“ als Verb entfällt`);
  }
  // Der Melder wird beim Lösen benachrichtigt — die Unterzeile steht nur, wenn wirklich eine Mail ginge.
  const hint = vm.createContext({ meta: { mail: { outbound: true } } });
  vm.runInContext(fn("nextStatusOf") + fn("nextStatusHintHtml"), hint);
  assert.match(hint.nextStatusHintHtml({ status: "offen", reporterEmail: "a@b.de" }), /Melder wird benachrichtigt/);
  assert.equal(hint.nextStatusHintHtml({ status: "offen", reporterEmail: "" }), "");
  assert.equal(hint.nextStatusHintHtml({ status: "geloest", reporterEmail: "a@b.de" }), "", "beim Schließen geht keine Mail");
});

test("TK-12: SLA und Vertrag stehen im Kopf und in den Details — nicht noch einmal in den Eigenschaften", () => {
  const body = fn("renderTicketDetail");
  const props = body.slice(body.indexOf('<dl class="kv-list ticket-props">'), body.indexOf("</dl>", body.indexOf('<dl class="kv-list ticket-props">')));
  assert.ok(!props.includes("<dt>Vertrag</dt>") && !props.includes("SLA-Rest"), "Eigenschaften ohne Vertrag und SLA");
  const details = body.slice(body.indexOf('id="h-details"'), body.indexOf("</section>", body.indexOf('id="h-details"')));
  assert.ok(details.includes("<dt>Vertrag</dt>") && details.includes("slaRow(`Reaktion") && details.includes("slaRow(`Lösung"), "Details tragen Vertrag und Fristen");
  assert.ok(fn("ticketStatusLineHtml").includes("SLA ") && fn("ticketStatusLineHtml").includes("Vertrag "), "Kopf trägt beides");
});

test("TK-08: die Einstellungs-Unterseiten sind die leise Unterebene .is-sub, ohne eigene Abstandsregel; lange Erklärtexte klappen auf", () => {
  assert.match(pub("index.html"), /<nav class="tabs is-pills is-sub" id="settings-sub"/);
  assert.ok(!/#settings-sub\s*\{\s*margin/.test(pub("styles.css")), "die id-Regel würde den zentralen Abstand überstimmen");
  const ctx = vm.createContext({});
  vm.runInContext(fn("introTextHtml"), ctx);
  const html = ctx.introTextHtml("Kurz.", "Lang.");
  assert.match(html, /<p class="muted">Kurz\.<\/p><details class="fold is-plain"><summary>Mehr dazu<\/summary>/);
  assert.equal(ctx.introTextHtml("Nur kurz.", ""), '<p class="muted">Nur kurz.</p>');
  // Die Regelseite führt mit höchstens zwei Sätzen.
  const m = src.match(/introTextHtml\("(Eine Regel prüft[^"]*)"/);
  assert.ok(m && (m[1].match(/[.!?](\s|$)/g) || []).length <= 2, "Regeln: zwei Sätze sichtbar");
});
