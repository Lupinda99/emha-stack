// Paket secret-hygiene (2026-10-01): Oberfläche des Reiters „System“ (public/system.js) ohne Browser (vm):
// Zustand als Wort mit Zeichen, Daten deutsch, Filter, Hinweis ohne Protokoll; der Reiter erscheint
// in app.js nur, wenn /api/me secretRotation meldet.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const escapeHtml = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const win = {};
vm.runInNewContext(read("system.js"), { window: win });
const UI = win.settingsSystem;

const ROWS = [
  { name: "TICKETS_ALERTS_SECRET", zweck: "status → tickets <Alarme>", intervallTage: 365, last: "2025-09-01", kind: "rotiert", ageDays: 395, dueAt: "2026-09-01", state: "faellig" },
  { name: "CONVERT_INTERNAL_SECRET", zweck: "App-Sperre", intervallTage: 365, last: "2026-10-01", kind: "erfasst", ageDays: 1, dueAt: "2027-10-01", state: "ok" },
  { name: "DOKU_ENCRYPTION_KEY", zweck: "Feldverschlüsselung", intervallTage: null, last: "2026-10-01", kind: "erfasst", ageDays: 0, dueAt: null, state: "ohne-intervall" },
  { name: "PG_PASS", zweck: "Postgres", intervallTage: 365, last: null, kind: null, ageDays: null, dueAt: null, state: "offen" },
];

test("Zeilen: Zustand immer mit Zeichen und Wort, Daten deutsch, Zweck maskiert", () => {
  const html = UI.rowsHtml(ROWS, escapeHtml);
  assert.match(html, /badge st-warn">! fällig</);
  // „ok ist leise“: gesund = gedämpfter Text ohne Pille, Pillen nur für Abweichungen.
  assert.match(html, /st-text st-ok is-quiet">✓ aktuell</);
  assert.doesNotMatch(html, /badge st-ok/);
  assert.match(html, />– nur bei Verdacht</);
  assert.match(html, />– nicht protokolliert</);
  assert.match(html, /01\.09\.2025/);
  assert.match(html, /fällig seit 01\.09\.2026/);
  assert.match(html, /01\.10\.2026 <span class="muted small">\(erfasst\)<\/span>/);
  assert.match(html, /395 Tage/);
  assert.match(html, /1 Tag</);
  assert.match(html, /&lt;Alarme&gt;/);
  assert.doesNotMatch(html, /<Alarme>/);
  assert.equal((html.match(/<tr>/g) || []).length, 4);
});

test("Zusammenfassung, Filter, Tabelle mit data-table, leere Auswahl", () => {
  const s = UI.summaryHtml({ total: 4, faellig: 1, ok: 1, ohneIntervall: 1, offen: 1 });
  assert.match(s, /! 1 fällig/);
  assert.match(s, /✓ 1 aktuell/);
  assert.match(s, /– 1 nicht protokolliert/);
  assert.match(UI.summaryHtml({ total: 2, faellig: 0, ok: 2, ohneIntervall: 0, offen: 0 }), /✓ nichts fällig/);
  // RA-11: die Zusammenfassung und die vorgewählte Auswahl sagen dasselbe, Zahl in der Auswahl.
  assert.equal(UI.filterLabel(ROWS, UI.FILTERS[0]), "Fällig oder nicht protokolliert (2)");
  assert.equal(UI.filterLabel(ROWS, UI.FILTERS[1]), "Alle (4)");
  assert.doesNotMatch(UI.FILTERS.map((f) => f[1]).join(" "), /Aufmerksamkeit/);
  assert.deepEqual(UI.filterRows(ROWS, "faellig").map((r) => r.name), ["TICKETS_ALERTS_SECRET"]);
  assert.equal(UI.filterRows(ROWS, "").length, 4);
  assert.match(UI.tableHtml(ROWS, escapeHtml), /<table class="data-table">/);
  assert.match(UI.tableHtml([], escapeHtml), /class="empty-state"/);
});

test("Hinweise: ohne Protokoll der --init-Aufruf, bei Lesefehler eine Warnung mit Zeichen", () => {
  assert.match(UI.noticeHtml({ missing: true }, escapeHtml), /rotation-log\.sh --init/);
  assert.match(UI.noticeHtml({ error: "Rotationsprotokoll nicht lesbar (EACCES)." }, escapeHtml), /callout-warn">! Rotationsprotokoll nicht lesbar/);
  assert.equal(UI.noticeHtml({}, escapeHtml), "");
});

test("app.js: Bereich System nur für Admins; Rotationsstand nur mit eingebundenem Protokoll, Skript nachgeladen", () => {
  const app = read("app.js");
  assert.match(app, /\(!s\.admin \|\| me\.isAdmin\) && \(!s\.needs \|\| \(NEEDS\[s\.needs\] && NEEDS\[s\.needs\]\(\)\)\)/);
  // „Jetzt umschlüsseln“ muss auch ohne Rotationsprotokoll erreichbar bleiben: nur der Rotationsteil hängt
  // daran (Bereichsdefinition: scripts/test/w1s-settings-nav.test.js).
  const fn = /async function renderSystem\(\) \{[\s\S]*?\n  \}\n/.exec(app)[0];
  assert.match(fn, /btn-rekey/);
  assert.match(fn, /if \(!me\.secretRotation\)/);
  assert.match(app, /s\.src = "\/system\.js\?v=/);
});
