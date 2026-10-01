// Paket D2 wiederkehrend (2026-10-01): Oberfläche — Marker in der Ticketakte, Eltern-Chip,
// Kinder-Tabelle, Übersicht #/wiederkehrend (reine HTML-Bausteine aus public/recurrences.js) und
// die Rückfrage „Kinder mitlösen?“ in app.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const UI = require("../public/recurrences");
const M = require("../public/work-shell-map");

const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);

const REC = {
  id: 7, kind: "alarm", kindWord: "Alarm wiederholt", title: "Dienst <Spooler> gestoppt", count: 4, windowDays: 30, countText: "4× in 30 Tagen",
  lastAt: Date.UTC(2026, 8, 30), customerName: "Musterbau GmbH", problem: null, problemWord: "–", dismissed: false,
  incidents: [
    { id: 11, label: "T-1011", title: "Dienst Spooler gestoppt", status: "geloest", statusWord: "gelöst", createdAt: Date.UTC(2026, 8, 3) },
    { id: 12, label: "T-1012", title: "Dienst Spooler gestoppt", status: "offen", statusWord: "offen", createdAt: Date.UTC(2026, 8, 29) },
  ],
};

test("Marker: „Wiederkehrend (4× in 30 Tagen)“, Art als Wort, Liste der Vorfälle mit Status als Wort", () => {
  const html = UI.markerHtml(REC, { canEdit: true, fmt });
  assert.match(html, /Wiederkehrend \(4× in 30 Tagen\)/);
  assert.match(html, /Alarm wiederholt/);
  assert.match(html, /href="#\/tickets\/11"[^>]*>T-1011</);
  assert.match(html, /href="#\/tickets\/12"[^>]*>T-1012</);
  assert.match(html, /gelöst/);
  assert.match(html, /Dienst &lt;Spooler&gt; gestoppt/, "Titel wird maskiert");
  assert.doesNotMatch(html, /<Spooler>/);
  assert.match(html, /id="rec-problem-new"[^>]*>[^<]*Problem-Ticket anlegen/);
  assert.match(html, /id="rec-problem-add"[^>]*>[^<]*Zu Problem hinzufügen/);
  assert.match(html, /id="rec-dismiss"/);
  assert.match(html, /id="rec-kb"[^>]*>[^<]*Passenden Wissenseintrag prüfen/);
  assert.doesNotMatch(html, /style=/);
  assert.doesNotMatch(html, /onclick=/i);
});

test("Marker: mit Problem-Ticket ein Link mit Wort statt der Anlegen-Knöpfe; ohne Recht keine Knöpfe", () => {
  const withProblem = UI.markerHtml({ ...REC, problem: { id: 40, label: "T-1040", title: "Problem: Spooler", status: "offen", statusWord: "offen", word: "offen" }, problemWord: "offen" }, { canEdit: true, fmt });
  assert.match(withProblem, /Problem-Ticket <a href="#\/tickets\/40">T-1040<\/a>/);
  assert.match(withProblem, /offen/);
  assert.doesNotMatch(withProblem, /rec-problem-new/);
  assert.doesNotMatch(withProblem, /rec-problem-add/);
  assert.match(withProblem, /id="rec-problem-join"[^>]*>Neue Vorfälle an T-1040 hängen/, "Vorfälle ohne Problem-Ticket lassen sich nachziehen");
  const allAttached = { ...REC, incidents: REC.incidents.map((i) => ({ ...i, parentId: 40 })), problem: { id: 40, label: "T-1040", word: "offen" } };
  assert.doesNotMatch(UI.markerHtml(allAttached, { canEdit: true, fmt }), /rec-problem-join/);
  assert.doesNotMatch(UI.markerHtml({ ...REC, problem: { id: 40, label: "T-1040", word: "gelöst" } }, { canEdit: true, fmt }), /rec-problem-join/, "an ein gelöstes Problem nicht");
  const readOnly = UI.markerHtml(REC, { canEdit: false, fmt });
  assert.doesNotMatch(readOnly, /rec-problem-new|rec-problem-add|rec-dismiss/);
  assert.match(readOnly, /rec-kb/, "Wissen prüfen darf jeder");
  assert.equal(UI.markerHtml(null, { canEdit: true, fmt }), "");
});

test("Eltern-Chip am Kind: „Einzelfall von Problem-Ticket T-…“ mit Status als Wort", () => {
  const html = UI.parentHtml({ parent: { id: 40, label: "T-1040", title: "Problem: Spooler", status: "offen", statusWord: "offen" } }, { canEdit: true });
  assert.match(html, /Einzelfall von Problem-Ticket/);
  assert.match(html, /class="chip"[^>]*href="#\/tickets\/40"|href="#\/tickets\/40"[^>]*class="chip"/);
  assert.match(html, /T-1040/);
  assert.match(html, /offen/);
  assert.match(html, /id="rec-unlink"/);
  assert.doesNotMatch(UI.parentHtml({ parent: { id: 40, label: "T-1040", title: "x", status: "offen", statusWord: "offen" } }, { canEdit: false }), /rec-unlink/);
  assert.equal(UI.parentHtml({ parent: null }, { canEdit: true }), "");
});

test("Kinder-Tabelle am Eltern: data-table, Zeile öffnet über .row-link, Status als Wort", () => {
  const html = UI.childrenHtml({ children: REC.incidents }, { fmt });
  assert.match(html, /Einzelfälle/);
  assert.match(html, /\(2\)/);
  assert.match(html, /<table class="data-table/);
  assert.equal((html.match(/class="row-link[ "]/g) || []).length, 2);
  assert.match(html, /gelöst/);
  assert.match(html, /offen/);
  assert.equal(UI.childrenHtml({ children: [] }, { fmt }), "");
});

test("Übersicht: Tabelle Muster, Kunde, Anzahl, zuletzt, Problem-Ticket (Wort offen/gelöst/–), Aktionen", () => {
  const items = [
    REC,
    { ...REC, id: 8, kind: "anfrage", kindWord: "Anfrage wiederholt", title: "Outlook startet nicht", countText: "3× in 60 Tagen", problem: { id: 41, label: "T-1041", word: "gelöst", statusWord: "gelöst" }, problemWord: "gelöst" },
    { ...REC, id: 9, problem: { id: 42, label: "T-1042", word: "offen", statusWord: "offen" }, problemWord: "offen", dismissed: true, dismissReason: "bekannt" },
  ];
  const html = UI.overviewTableHtml(items, { canEdit: true, fmt });
  assert.match(html, /<table class="data-table/);
  for (const h of ["Muster", "Kunde", "Anzahl", "Zuletzt", "Problem-Ticket", "Aktionen"]) assert.match(html, new RegExp(`>${h}<`));
  assert.match(html, /4× in 30 Tagen/);
  assert.match(html, /3× in 60 Tagen/);
  assert.match(html, /–/);
  assert.match(html, /gelöst/);
  assert.match(html, /T-1041/);
  assert.match(html, /href="#\/tickets\/12"/, "Zeile öffnet den jüngsten Vorfall");
  assert.match(html, /data-rec-dismiss="7"/);
  assert.match(html, /data-rec-restore="9"/, "ignorierte Muster lassen sich wieder anzeigen");
  assert.match(html, /bekannt/);
  assert.match(html, /data-rec-problem="7"/);
  assert.doesNotMatch(html, /data-rec-problem="8"/, "mit Problem-Ticket kein zweites");
  assert.doesNotMatch(html, /data-rec-join="8"/, "gelöstes Problem-Ticket: nichts nachzuziehen");
  assert.match(UI.overviewTableHtml([{ ...REC, id: 10, problem: { id: 43, label: "T-1043", word: "offen" } }], { canEdit: true, fmt }), /data-rec-join="10"/);
  assert.doesNotMatch(UI.overviewTableHtml(items, { canEdit: false, fmt }), /data-rec-dismiss|data-rec-problem|data-rec-restore/);
  assert.match(UI.overviewTableHtml([], { canEdit: true, fmt }), /class="empty-state"/);
});

test("Rückfrage „Kinder mitlösen?“ nennt die Zahl; app.js fragt per stackDialog.confirm und schickt resolveChildren", () => {
  assert.match(UI.childrenQuestion(3, "geloest"), /3 offene Einzelfälle mitlösen\?/);
  assert.match(UI.childrenQuestion(1, "geschlossen"), /1 offenen Einzelfall mitschließen\?/);
  const app = pub("app.js");
  const i = app.indexOf("async function confirmStatusIfNeeded");
  const block = app.slice(i, app.indexOf("confirmCloseDialog({", i));
  assert.match(block, /childrenQuestion\(/);
  assert.match(block, /stackDialog\.confirm\(/);
  assert.match(block, /extra\.resolveChildren\s*=/);
});

test("Navigation: #/wiederkehrend ist ein Reiter der Auswertung, recurrences.js lädt vor app.js", () => {
  assert.ok(M.EVAL_KEYS.includes("wiederkehrend"));
  assert.equal(M.activeNav("#/wiederkehrend", {}).key, "auswertung");
  assert.match(pub("app.js"), /wiederkehrend: \{ title: "Wiederkehrende Störungen", group: "Auswertung"/);
  const html = pub("index.html");
  const rec = html.indexOf("/recurrences.js");
  assert.ok(rec > 0 && rec < html.indexOf("/app.js"), "recurrences.js vor app.js");
});
