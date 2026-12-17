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
  assert.deepEqual(parts([col("neu", 0), col("offen", 0), col("wartet_kunde", 0), col("geloest", 0), col("geschlossen", 25)]), [{ n: 0, word: "aktiv" }, { n: 25, word: "geschlossen" }]);
  // Aktiv = neu + offen + wartet (genau die Zahl der Seitenleiste).
  assert.deepEqual(parts([col("neu", 2), col("offen", 5), col("wartet_kunde", 1), col("geloest", 3), col("geschlossen", 20)]),
    [{ n: 8, word: "aktiv" }, { n: 3, word: "gelöst" }, { n: 20, word: "geschlossen" }]);
  // Spalten außerhalb der Auswahl (Status einer Ansicht) zählen nicht.
  assert.deepEqual(parts([col("neu", 0, { outside: true }), col("offen", 4), col("geschlossen", 0, { outside: true })]), [{ n: 4, word: "aktiv" }]);
  const html = ctx.boardCountHtml([col("offen", 8), col("geloest", 3)]);
  assert.match(html, /<strong>8<\/strong> aktiv/);
  assert.match(html, /3 gelöst/);
  assert.match(ctx.boardCountHtml([col("offen", 0)]), /<strong>0<\/strong> aktiv/);
  // Nur Gelöst/Geschlossen zur Auswahl: kein „0 aktiv“.
  assert.deepEqual(parts([col("offen", 0, { outside: true }), col("geloest", 2)]), [{ n: 2, word: "gelöst" }]);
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
  // Review W3: beim Reiterwechsel Liste ↔ Board und zurück aus der Akte (gleicher Umfang) bleiben Priorität, Tag und Suche
  // stehen — vorher setzte jeder Wechsel den gemeinsamen Stand zurück (das Board verlor seine Filter).
  const r = fn("render");
  assert.ok(r.includes('const sameScope = scopedTab && (query || "") === (currentQuery || "");'));
  assert.ok(r.indexOf("const sameScope") < r.indexOf("currentQuery = scopedTab"), "Vergleich vor dem Überschreiben");
  assert.ok(/const kept = sameScope \? \{ priority: [^}]*tagId: [^}]*q: [^}]*\} : \{\};\s*ticketFilter = \{ \.\.\.EMPTY_FILTER, \.\.\.prefs, customerId: ticketFilter\.customerId \|\| "", \.\.\.kept, \.\.\.listHashFilter \};/.test(r));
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

test("TK-03: ohne ausdrücklichen Status zählen die Chips des Boards die aktiven Tickets (wie die Leiste)", () => {
  const body = fn("renderBoard");
  const at = body.indexOf("if (sel.statuses) facetQs.set(");
  assert.ok(at > 0 && body.slice(at, body.indexOf('facetQs.set("facets", "1")')).includes('else facetQs.set("open", "1");'));
});

test("ID-03: Kennzahl mit Wert 0 ist grau (is-quiet), nie grün; Kopf-Links tragen die Trefferfläche", () => {
  const ctx = vm.createContext({ escapeHtml: (s) => String(s) });
  vm.runInContext(src.slice(src.indexOf("const kpiClass"), src.indexOf("\n", src.indexOf("const kpiClass"))) + fn("statTile") + "\nglobalThis.kpiClass = kpiClass;", ctx);
  assert.equal(ctx.kpiClass(0, "st-ok"), "is-quiet");
  assert.equal(ctx.kpiClass("0", "st-ok"), "is-quiet");
  assert.equal(ctx.kpiClass("—", "st-ok"), "is-quiet");
  assert.equal(ctx.kpiClass(3, "st-ok"), "st-ok");
  assert.match(ctx.statTile("Tickets gelöst", 0, "im Zeitraum", "st-ok"), /class="kpi is-quiet"/);
  assert.match(ctx.statTile("Tickets gelöst", 4, "im Zeitraum", "st-ok"), /class="kpi st-ok"/);
  assert.match(ctx.statTile("SLA Reaktion", "50 %", "x", "st-warn"), /class="kpi st-warn"/, "Abweichungen behalten ihre Stufe");
  assert.ok(!/class="kpi st-ok"><span class="kpi-value">\$\{t\.closed\}/.test(src), "gelöst 0 nicht grün");
  const parts = fn("moduleStatusParts");
  assert.equal((parts.match(/<a class="hit-area" /g) || []).length, 2, "beide Kopf-Links tragen .hit-area");
});

test("TK-04: Gesamtstand im festen Kopf, Rückmeldung am Feld, keine Hinweiszeile in der scrollenden Spalte", () => {
  assert.ok(!src.includes('class="autosave-line"') && !pub("styles.css").includes(".autosave-line") && !pub("styles.css").includes(".inline-tip"), "die Zeile, die die Spalten verschob, ist weg");
  const status = fn("ticketStatusLineHtml");
  assert.ok(status.includes('id=\\"autosave\\"') || status.includes('id="autosave"'), "#autosave steht in der Kopf-Statuszeile");
  assert.ok(status.includes('id="status-error"') && status.includes('id="tag-error"') && status.includes('id="device-error"'), "Fehlerplätze bleiben erhalten");
  assert.ok(pub("styles.css").includes(".page-status > .status-live:not(:has(> :not(:empty)))"), "der Eintrag erscheint erst mit Text (kein Trennstrich ohne Inhalt)");
  // Rückmeldung am Feld mit Zeichen und Wort
  const ctx = vm.createContext({});
  vm.runInContext(src.slice(src.indexOf("const PATCH_FIELD_SELECTORS"), src.indexOf("\n", src.indexOf("const PATCH_FIELD_SELECTORS"))) + fn("patchFieldSelector") + "\nglobalThis.patchFieldSelector = patchFieldSelector;", ctx);
  assert.equal(ctx.patchFieldSelector({ priority: "hoch" }), "#td-priority");
  assert.equal(ctx.patchFieldSelector({ assignee: "anna" }), "#td-assignee");
  assert.equal(ctx.patchFieldSelector({ status: "geloest", appointmentsOnClose: "absagen" }), "#td-status");
  assert.equal(ctx.patchFieldSelector({ unbekannt: 1 }), "");
  const mark = fn("markField");
  assert.ok(mark.includes("✓ gespeichert") && mark.includes("✕ nicht gespeichert"));
  const patch = src.slice(src.indexOf("async function patch(body) {"), src.indexOf("if (pendingAutosave) { setAutosave"));
  assert.ok(patch.includes("markField(patchFieldSelector(body), false)") && patch.includes("pendingFieldMark = { selector: patchFieldSelector(body), ok: true }"));
});

test("TK-05: sichtbarer Einstieg ins Bearbeiten (Beschreibung, Details), am Handy genügt Antippen, Kürzel bleiben", () => {
  const body = fn("renderTicketDetail");
  assert.ok(body.includes('id="desc-edit"') && body.includes('id="m-edit"'));
  assert.ok(body.includes('can("tickets.bearbeiten") ? `<button type="button" class="btn btn-ghost btn-sm no-print" id="m-edit"'), "Details-Knopf nur mit Recht");
  assert.ok(!fn("ticketMenuItemsHtml").includes('id="m-edit"'), "genau ein Ort: nicht noch einmal im Menü");
  const wire = fn("wireInlineEditing");
  assert.ok(wire.includes("(pointer: coarse), (max-width: 640px)") && wire.includes('e.target.closest("a, button")'), "Tippen nur am Handy, Links bleiben Links");
  assert.ok(wire.includes('e.key === "F2"') && wire.includes("e.ctrlKey || e.metaKey"), "Strg+Klick und F2 bleiben");
});

test("Knopf-Inventar: Leerzustände wiederholen den Hauptknopf des Kopfs nicht (eine Stelle je Funktion)", () => {
  const ids = ["empty-new-ticket", "board-empty-new", "empty-new-customer", "empty-new-contract", "empty-new-project", "qt-empty-new", "apik-new", "mb-new", "tcx-new"];
  const all = ["app.js", "projects.js", "quotes.js", "api-webhooks.js", "mailboxes.js", "threecx.js"].map(pub).join("\n");
  for (const id of ids) assert.ok(!all.includes(id), `${id}: zweiter Knopf für dieselbe Funktion entfernt`);
  // Die Funktion bleibt im Kopf erreichbar.
  for (const id of ["hdr-new-ticket", "hdr-new-customer", "hdr-new-contract", "hdr-new-project", "hdr-new-quote", "hdr-new-api-key", "hdr-new-mailbox", "hdr-new-3cx"]) {
    assert.ok(all.includes(id), `${id} fehlt im Kopf`);
  }
  // Ohne eingerichtetes Handy steht „Handy einrichten“ nur im Leerzustand, danach im Kopf.
  const ort = pub("ortung.js");
  assert.ok(ort.includes('if (!me.device) setPageHeader("besuche", {});') && ort.includes('id="ort-setup"'));
});

test("ID-04: ein gesunder SLA-Zustand steht leise (Text mit Zeichen, ohne Pille), Abweichungen bleiben Pille", () => {
  const ctx = vm.createContext({
    SLA_LABELS: { verletzt: "✕ SLA verletzt", bald_faellig: "! bald fällig", ok: "✓ im Rahmen", erfuellt: "✓ erfüllt" },
    SLA_BADGE: { verletzt: "st-crit", bald_faellig: "st-warn", ok: "st-ok", erfuellt: "st-ok" },
    SLA_SIGN: { verletzt: "✕", bald_faellig: "!", ok: "✓" },
    fmtRemaining: () => "3 h",
  });
  vm.runInContext(src.slice(src.indexOf("const slaTag"), src.indexOf("\n", src.indexOf("const slaTag"))) + fn("slaCell") + "\nglobalThis.slaCell = slaCell;", ctx);
  assert.match(ctx.slaCell({ status: "geschlossen", sla: { worst: "erfuellt" } }), /class="st-text st-ok is-quiet">✓ erfüllt</);
  assert.match(ctx.slaCell({ status: "offen", sla: { worst: "ok", remainingMs: 1 } }), /class="st-text st-ok is-quiet"/);
  assert.match(ctx.slaCell({ status: "offen", sla: { worst: "verletzt", remainingMs: -1 } }), /class="badge st-crit"/);
  assert.match(ctx.slaCell({ status: "offen", sla: { worst: "bald_faellig", remainingMs: 1 } }), /class="badge st-warn"/);
});

test("Nachzug W3: „mehr anzeigen“ verschwindet mit dem geöffneten Beschreibungs-Editor, die Statuszeile des Kopfes bleibt einzeilig", () => {
  const edit = fn("startInlineEdit");
  assert.match(edit, /getElementById\("desc-more"\)/);
  assert.match(edit, /moreBtn\.hidden = true/);
  assert.match(edit, /moreBtn\.hidden = false/);
  const css = pub("styles.css");
  assert.match(css, /\.status-live \{[^}]*white-space: nowrap/);
  assert.match(src, /statusLive\.title = statusLive\.innerText/);
});

test("Nachzug W3: die Aktionsleiste der Akte hat keinen Hauptknopf (Hauptknopf: „Erfassen“ im Formular bzw. „Schließen“ im Kopf)", () => {
  const bar = fn("detailBarHtml");
  assert.match(bar, /class="btn btn-secondary btn-sm" data-bar="activity"/);
  assert.doesNotMatch(bar, /btn-primary/);
});
