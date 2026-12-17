// Paket D3, Oberfläche (ohne Browser): die Karte „Aufgaben“ (label.check, Fortschritt als Wort, Pfeile),
// die Rückfrage beim Schließen, der Zeilen-Editor der Vorlage, die Vorschau der Textbausteine und das
// Einfügen an der Cursorposition. Die Dateien laufen in vm mit kleinen Attrappen für die Helfer aus app.js;
// der Ablauf im Browser ist als Quelltext-Vertrag geprüft.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function load(file, extra = {}, exportNames = []) {
  const sandbox = {
    escapeHtml,
    fmtDate: (ts) => `D${ts}`,
    stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }),
    TRASH_ICON: "<svg>trash</svg>",
    PLUS_ICON: "<svg>plus</svg>",
    field: (label, control, more = "") => `<div class="field">${label}${control}${more}</div>`,
    console,
    Event: class Event { constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; } },
    window: { replyTemplateCore: require("../public/reply-template-core.js"), stackDialog: {} },
    ...extra,
  };
  vm.runInNewContext(`${pub(file)}\n${exportNames.map((n) => `this.${n} = ${n};`).join("")}`, sandbox, { filename: file });
  return sandbox;
}

const ITEMS = [
  { id: 1, position: 10, text: "Benutzerkonto anlegen", done: true, doneByName: "Ben Keller", doneAt: 1000 },
  { id: 2, position: 20, text: "Postfach <b>einrichten</b>", done: false },
  { id: 3, position: 30, text: "Notebook aufsetzen", done: false },
];
const ticket = (over = {}) => ({ id: 7, checklist: ITEMS, checklistDone: 1, requireChecklistBeforeClose: false, ...over });

test("Fortschritt steht als Wort, nie nur als Balken", () => {
  const { taskProgressWord, taskFoldCount } = load("tasks.js", {}, ["taskProgressWord", "taskFoldCount"]);
  assert.equal(taskFoldCount(0, 0), "0");
  assert.equal(taskFoldCount(5, 3), "3 von 5 erledigt");
  assert.equal(taskProgressWord(0, 0), "Keine Aufgaben");
  assert.equal(taskProgressWord(5, 3), "3 von 5 erledigt");
  assert.equal(taskProgressWord(5, 5), "5 von 5 erledigt");
});

test("Karte „Aufgaben“: jede Zeile ein label.check mit Ankreuzfeld, Text maskiert, Erledigt-Vermerk mit Zeichen", () => {
  const { tasksBodyHtml } = load("tasks.js", {}, ["tasksBodyHtml"]);
  const html = tasksBodyHtml(ticket(), { editable: true, templates: [] });
  assert.equal((html.match(/<label class="check"><input type="checkbox" class="check-box"/g) || []).length, 3);
  assert.equal((html.match(/<li class="check-item/g) || []).length, 3);
  assert.match(html, /<li class="check-item is-done">/);
  assert.ok(html.includes("Postfach &lt;b&gt;einrichten&lt;/b&gt;"), "Text wird maskiert");
  assert.ok(!html.includes("<b>einrichten"), "kein ungeschütztes HTML");
  assert.match(html, /✓ Ben Keller, D1000/, "wer und wann, mit Zeichen");
  assert.match(html, /data-id="1" checked/);
  assert.doesNotMatch(html, /check-line/, "nur die zentrale Klasse .check");
  assert.doesNotMatch(html, /style=/);
  assert.ok(![...html].some((ch) => ch.codePointAt(0) >= 0x1f300 && ch.codePointAt(0) <= 0x1faff), "keine Emojis");
});

test("Reihenfolge per Pfeilknopf: je Zeile oben/unten mit Namen, am Rand gesperrt, mit Löschen", () => {
  const { tasksBodyHtml } = load("tasks.js", {}, ["tasksBodyHtml"]);
  const html = tasksBodyHtml(ticket(), { editable: true });
  assert.equal((html.match(/class="btn-icon task-move"/g) || []).length, 6);
  assert.equal((html.match(/data-dir="up"/g) || []).length, 3);
  assert.match(html, /data-id="1" data-dir="up"[^>]*aria-label="Aufgabe „Benutzerkonto anlegen“ nach oben" disabled/, "erste Zeile: hoch gesperrt");
  assert.match(html, /data-id="3" data-dir="down"[^>]*aria-label="Aufgabe „Notebook aufsetzen“ nach unten" disabled/, "letzte Zeile: runter gesperrt");
  assert.doesNotMatch(html, /data-id="2" data-dir="up"[^>]*disabled/);
  assert.equal((html.match(/class="btn-icon check-del"/g) || []).length, 3);
});

test("Ohne Bearbeiten-Recht: Ankreuzfelder gesperrt, keine Pfeile, kein Formular", () => {
  const { tasksBodyHtml } = load("tasks.js", {}, ["tasksBodyHtml"]);
  const html = tasksBodyHtml(ticket(), { editable: false });
  assert.equal((html.match(/ disabled>/g) || []).length, 3);
  assert.doesNotMatch(html, /task-move|check-del|check-form|check-text|task-from-tpl/);
});

test("Leer: ein Satz statt Liste; „aus Vorlage“ nur, wenn es eine Vorlage mit Aufgaben gibt", () => {
  const { tasksBodyHtml } = load("tasks.js", {}, ["tasksBodyHtml"]);
  const empty = tasksBodyHtml(ticket({ checklist: [], checklistDone: 0 }), { editable: true, templates: [] });
  assert.match(empty, /Noch keine Aufgaben/);
  assert.doesNotMatch(empty, /<ul class="checklist">/);
  assert.match(empty, /id="check-form"/, "freie Aufgabe lässt sich trotzdem anlegen");
  assert.doesNotMatch(empty, /task-from-tpl/);
  const withTpl = tasksBodyHtml(ticket({ checklist: [], checklistDone: 0 }), { editable: true, templates: [{ id: 1 }] });
  assert.match(withTpl, /id="task-from-tpl"[^>]*>Aufgaben aus Vorlage hinzufügen</);
});

test("Pflicht-Hinweis nur, solange etwas offen ist", () => {
  const { tasksBodyHtml } = load("tasks.js", {}, ["tasksBodyHtml"]);
  assert.match(tasksBodyHtml(ticket({ requireChecklistBeforeClose: true }), { editable: true }), /! Diese Aufgaben müssen laut Vorlage vor dem Schließen erledigt sein/);
  assert.doesNotMatch(tasksBodyHtml(ticket(), { editable: true }), /laut Vorlage/);
  const allDone = ticket({ requireChecklistBeforeClose: true, checklist: ITEMS.map((i) => ({ ...i, done: true })), checklistDone: 3 });
  assert.doesNotMatch(tasksBodyHtml(allDone, { editable: true }), /laut Vorlage/);
});

function closeEnv({ perms = ["tickets.bearbeiten"], answer = true } = {}) {
  const calls = { confirm: [], warn: [] };
  const env = load("tasks.js", {
    can: (k) => perms.includes(k),
    window: {
      replyTemplateCore: require("../public/reply-template-core.js"),
      stackDialog: {
        confirm: async (text, opts) => { calls.confirm.push({ text, opts }); return answer; },
        warn: (text) => calls.warn.push(text),
      },
    },
  }, ["confirmOpenTasksBeforeClose"]);
  return { env, calls };
}

test("Schließen: Rückfrage „Trotzdem schließen?“ nur bei Pflicht und offenen Aufgaben", async () => {
  const { env, calls } = closeEnv();
  const t = ticket({ requireChecklistBeforeClose: true });
  assert.deepEqual({ ...await env.confirmOpenTasksBeforeClose(t, "geschlossen") }, { confirmOpenTasks: true });
  assert.equal(calls.confirm.length, 1);
  assert.match(calls.confirm[0].text, /Es sind noch 2 Aufgaben offen\. Trotzdem schließen\?/);
  assert.equal(calls.confirm[0].opts.confirmLabel, "Trotzdem schließen");
  assert.deepEqual({ ...await env.confirmOpenTasksBeforeClose(ticket(), "geschlossen") }, {}, "ohne Pflicht keine Frage");
  assert.deepEqual({ ...await env.confirmOpenTasksBeforeClose(t, "offen") }, {}, "Öffnen ist nie gesperrt");
  const done = ticket({ requireChecklistBeforeClose: true, checklist: ITEMS.map((i) => ({ ...i, done: true })) });
  assert.deepEqual({ ...await env.confirmOpenTasksBeforeClose(done, "geschlossen") }, {}, "alles erledigt: keine Frage");
  assert.equal(calls.confirm.length, 1);
});

test("Schließen: Abbrechen bricht ab; Lösen sagt „lösen“; eine einzelne Aufgabe steht im Singular", async () => {
  const no = closeEnv({ answer: false });
  assert.equal(await no.env.confirmOpenTasksBeforeClose(ticket({ requireChecklistBeforeClose: true }), "geschlossen"), false);
  const one = closeEnv();
  await one.env.confirmOpenTasksBeforeClose(ticket({ requireChecklistBeforeClose: true, checklist: [ITEMS[1]] }), "geloest");
  assert.match(one.calls.confirm[0].text, /Es ist noch 1 Aufgabe offen\. Trotzdem lösen\?/);
  assert.equal(one.calls.confirm[0].opts.confirmLabel, "Trotzdem lösen");
});

test("Schließen ohne Recht „Tickets bearbeiten“: blockiert, kein „Trotzdem“", async () => {
  const { env, calls } = closeEnv({ perms: [] });
  assert.equal(await env.confirmOpenTasksBeforeClose(ticket({ requireChecklistBeforeClose: true }), "geschlossen"), false);
  assert.equal(calls.confirm.length, 0);
  assert.equal(calls.warn.length, 1);
  assert.match(calls.warn[0], /noch 2 Aufgaben offen/);
  assert.match(calls.warn[0], /Tickets bearbeiten/);
});

test("Zeilen-Editor der Vorlage: eine Zeile je Aufgabe mit Pfeilen und Entfernen, Obergrenze, Maskierung", () => {
  const { taskEditorHtml, moveInList } = load("tasks.js", {}, ["taskEditorHtml", "moveInList"]);
  const html = taskEditorHtml(["Eins", "Zwei <i>", "Drei"], { id: "tp-tasks", max: 50 });
  assert.equal((html.match(/class="task-edit-input"/g) || []).length, 3);
  assert.equal((html.match(/task-edit-move/g) || []).length, 6);
  assert.equal((html.match(/task-edit-remove/g) || []).length, 3);
  assert.match(html, /data-max="50"/);
  assert.match(html, /aria-labelledby="tp-tasks-label"/);
  assert.ok(html.includes("Zwei &lt;i&gt;"));
  assert.match(html, /Höchstens 50/);
  assert.match(html, /aria-label="Aufgabe 1 nach oben" disabled/);
  assert.doesNotMatch(html, /style=/);
  assert.deepEqual(Array.from(moveInList(["a", "b", "c"], 0, "down")), ["b", "a", "c"]);
  assert.deepEqual(Array.from(moveInList(["a", "b", "c"], 2, "up")), ["a", "c", "b"]);
  assert.deepEqual(Array.from(moveInList(["a", "b", "c"], 0, "up")), ["a", "b", "c"], "oben bleibt oben");
  assert.deepEqual(Array.from(moveInList(["a", "b", "c"], 2, "down")), ["a", "b", "c"], "unten bleibt unten");
  assert.deepEqual(Array.from(moveInList([], 0, "up")), []);
});

// --- Textbausteine ------------------------------------------------------------------------------------
test("Vorschau: Text maskiert, [?name] hervorgehoben (das Wort bleibt sichtbar), Hinweis nennt Unbekanntes und Fehlendes", () => {
  const env = load("text-templates.js", {}, ["textTemplatePreviewHtml", "textTemplateProblemsHtml", "unknownTextVariables", "textTemplateOptionLabel"]);
  const html = env.textTemplatePreviewHtml("Hallo [?ansprechpartner.vorname],\n<script>alert(1)</script> [?kunde.name]");
  assert.equal(html, 'Hallo <mark class="rt-missing">[?ansprechpartner.vorname]</mark>,\n&lt;script&gt;alert(1)&lt;/script&gt; <mark class="rt-missing">[?kunde.name]</mark>');
  assert.equal(env.textTemplateProblemsHtml({ unknown: [], missing: [] }), "");
  const p = env.textTemplateProblemsHtml({ unknown: ["kunde.name"], missing: ["frist"] });
  assert.match(p, /^! Nicht aufgelöst/);
  assert.match(p, /unbekannt: <code>kunde\.name<\/code>/);
  assert.match(p, /kein Wert für: <code>frist<\/code>/);
  assert.deepEqual(Array.from(env.unknownTextVariables("{{kunde}} {{Kunde.Name}} {{ frist }} {{x y}} {{passwort}}")), ["Kunde.Name", "passwort"]);
  assert.equal(env.textTemplateOptionLabel({ title: "Rückruf", shortcut: "rueckruf", category: "Eingang" }), "Rückruf — /rueckruf (Eingang)");
  assert.equal(env.textTemplateOptionLabel({ title: "Nur Titel" }), "Nur Titel");
});

test("Was an den Server geht: Ticket-ID, sonst Kunde/Ansprechpartner/Nummer als Rückfall (Angebot)", () => {
  const env = load("text-templates.js", {}, ["textTemplateRequestBody"]);
  assert.deepEqual({ ...env.textTemplateRequestBody({ ticket: { id: 12 } }) }, { ticketId: 12 });
  assert.deepEqual({ ...env.textTemplateRequestBody({ ticketId: 9 }) }, { ticketId: 9 });
  const quote = env.textTemplateRequestBody({ ticket: { customerName: "Musterbau GmbH", label: "A-7", reporterName: "Petra Ostermann" } });
  assert.deepEqual(JSON.parse(JSON.stringify(quote)), { fallback: { customerName: "Musterbau GmbH", contactName: "Petra Ostermann", ticketLabel: "A-7" } });
  assert.deepEqual({ ...env.textTemplateRequestBody({}) }, {});
});

function fakeTextarea(value, start, end = start, maxLength = -1) {
  const events = [];
  return {
    value, selectionStart: start, selectionEnd: end, maxLength, events,
    focus() {}, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    dispatchEvent(e) { events.push(e.type); return true; },
  };
}

test("Einfügen: an der Cursorposition, ein leeres Feld wird ersetzt, ein getipptes /kürzel wird überschrieben, maxlength gilt", () => {
  const { insertIntoTextarea } = load("text-templates.js", {}, ["insertIntoTextarea"]);
  const a = fakeTextarea("Hallo  Ende", 6);
  insertIntoTextarea(a, "Anna");
  assert.equal(a.value, "Hallo Anna Ende");
  assert.equal(a.selectionStart, 10);
  assert.deepEqual(a.events, ["input"], "löst input aus (Entwurf, Mitwachsen)");
  const b = fakeTextarea("   ", 3);
  insertIntoTextarea(b, "Neu");
  assert.equal(b.value, "Neu");
  const c = fakeTextarea("Guten Tag\n/rueckruf", 19);
  insertIntoTextarea(c, "Wir rufen zurück.", { start: 10, end: 19 });
  assert.equal(c.value, "Guten Tag\nWir rufen zurück.");
  assert.equal(c.selectionStart, 27);
  const d = fakeTextarea("abc", 3, 3, 8);
  insertIntoTextarea(d, "123456789");
  assert.equal(d.value.length, 8, "maxlength wird nachgezogen");
  // Hat sich der Text unter dem Kürzel geändert, wird nichts überschrieben.
  const e = fakeTextarea("anderer Text", 12);
  insertIntoTextarea(e, "X", { start: 0, end: 4 });
  assert.equal(e.value, "anderer TextX");
});

test("Textbausteine im Quelltext: Auswahl mit Suche, Vorschau vor dem Einfügen, Kürzel synchron, Zähler, kein alert/confirm/style", () => {
  const src = pub("text-templates.js");
  assert.match(src, /<select id="rt-pick" data-search>/, "Auswahl mit Suche über select-search.js");
  assert.match(src, /\/render`, \{ method: "POST"/, "Vorschau kommt vom Server");
  assert.match(src, /id="rt-insert" disabled/, "Einfügen erst nach der Vorschau");
  assert.match(src, /\/use`, \{ method: "POST"/, "Zähler beim tatsächlichen Einfügen");
  assert.match(src, /e\.key !== "Tab" && e\.key !== "Enter"/, "Kürzel mit Tab oder Enter");
  assert.doesNotMatch(src, /addEventListener\("keydown", async/, "preventDefault muss vor dem Standardverhalten laufen");
  assert.match(src, /openTextTemplatePicker\(textarea, kind, ctx, \{ preselectId/);
  assert.doesNotMatch(src, /(?<![.\w])(?:alert|confirm|prompt)\(/);
  assert.doesNotMatch(src, /style=/);
  assert.doesNotMatch(src, /\{kunde\}|\{ticket\}|\{melder\}|\{ich\}\b(?!\})/, "die Ersetzung im Browser ist weg — der Server löst auf");
  // Pflegeseite: zwei Karten, Bereiche, nur Team mit Verwaltungsrecht.
  assert.match(src, /Meine Textbausteine/);
  assert.match(src, /Team-Textbausteine/);
  assert.match(src, /can\("stammdaten\.verwalten"\)/);
});

test("Anbindung in app.js und index.html: Karte „Aufgaben“, Rückfrage vor der Zeitmessung, Brett-Verschieben, Verlauf, Seitentitel, Ladereihenfolge", () => {
  const app = pub("app.js");
  assert.match(app, /foldCardHtml\("fold-check", "Aufgaben", taskFoldCount\(/);
  assert.doesNotMatch(app, /foldCardHtml\("fold-check", "Checkliste"/);
  assert.match(app, /wireTasks\(view, t, \{ rerender: render \}\)/);
  const confirmFn = app.slice(app.indexOf("async function confirmStatusIfNeeded"), app.indexOf("document.getElementById(\"td-status\")"));
  assert.ok(confirmFn.indexOf("confirmOpenTasksBeforeClose") > 0 && confirmFn.indexOf("confirmOpenTasksBeforeClose") < confirmFn.indexOf("Zeitmessung läuft"), "erst die Aufgaben, dann die Zeitmessung");
  assert.match(confirmFn, /capturedTaskExtra = taskExtra/, "nach der Zeitmessung nicht noch einmal fragen: die Antwort wird mitgenommen");
  assert.match(confirmFn, /const extra = \{ \.\.\.taskExtra \};/, "confirmOpenTasks geht mit ans PATCH");
  const move = app.slice(app.indexOf("async function confirmMoveWithOpenTasks"), app.indexOf("function wireBoard"));
  assert.match(move, /err\.data\.code !== "tasks_open"/);
  assert.match(move, /confirmOpenTasks: true/);
  assert.match(move, /can\("tickets\.bearbeiten"\)/, "ohne Recht kein „Trotzdem“");
  assert.match(app, /e\.kind === "task"\)/);
  assert.match(app, /e\.kind === "tasks_template"\)/);
  assert.match(app, /textvorlagen: \{ title: "Textbausteine"/);
  assert.match(app, /id="tp-required"/);
  assert.match(app, /taskEditorHtml\(t\.checklist/);
  assert.match(app, /requireChecklistBeforeClose: overlay\.querySelector\("#tp-required"\)\.checked/);
  assert.match(app, /activeTemplatesForNewTicket\(\)/);
  const html = pub("index.html");
  const at = (name) => html.indexOf(`/${name}?v=`);
  assert.ok(at("reply-template-core.js") > 0 && at("reply-template-core.js") < at("text-templates.js"), "Kern vor text-templates.js");
  assert.ok(at("tasks.js") > 0 && at("tasks.js") < at("app.js"), "tasks.js vor app.js");
});

test("Statuslink und Portal laden keine Aufgaben-Dateien", () => {
  for (const f of ["status.html", "form.html", "anrufer.html"]) {
    const html = pub(f);
    assert.doesNotMatch(html, /tasks\.js|text-templates\.js|reply-template-core\.js/, f);
  }
});
