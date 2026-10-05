"use strict";
// Wartungsoberfläche (Paket G1 „Wartung-Delta“): der reine Teil von public/maintenance-ui.js — die Zustandsworte
// aktiv · geplant · Serie · beendet mit Zeichen, die Zeilen der Liste (Serie mit Rhythmus, Termin mit Hinweis,
// Aktionen nur mit Recht), die Anfrage aus dem Dialog (einmalig oder wöchentlich, Patches bevorzugt).
// Läuft ohne DOM und ohne node_modules.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const U = require("./public/maintenance-ui.js");

const STATES = require("./lib/maintenance").STATES;
const fmt = { dateTime: (v) => `T(${v})` };
// stackRowMenu.buttonHtml maskiert die Beschriftung selbst; die Attrappe tut dasselbe.
const escLabel = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ctx = { may: true, fmt, rowMenuButton: (label) => `<button class="row-menu-btn" aria-label="${escLabel(label)}">⋯</button>` };
const base = { id: 7, scope: "device", customer_id: 3, customer_name: "Muster GmbH", general_device_id: 41, device_name: "SRV-FILE01", location_id: null, location_name: null,
  starts_at: "2026-10-04T00:00:00Z", ends_at: "2026-10-04T03:00:00Z", ended_at: null, ended_by: "", reason: "Patchtag", created_by: "anna", series_id: null, recurrence: null, prefer_patching: false };
const withState = (m, key) => ({ ...m, state: STATES[key] });

test("Zustand als Abzeichen: Zeichen UND Wort, zentrale Klassen, nichts ohne Zustand", () => {
  assert.equal(U.stateBadgeHtml(STATES.active), '<span class="badge badge-warn"><span aria-hidden="true">‖</span> aktiv</span>');
  assert.match(U.stateBadgeHtml(STATES.planned), /badge-info.*○.*geplant/);
  assert.match(U.stateBadgeHtml(STATES.series), /badge-info.*↻.*Serie/);
  assert.match(U.stateBadgeHtml(STATES.ended), /badge-ok.*✓.*beendet/);
  assert.equal(U.stateBadgeHtml(null), "");
  assert.equal(U.stateBadgeHtml({}), "");
  for (const s of Object.values(STATES)) assert.match(U.stateBadgeHtml(s), new RegExp(`> ${s.word}</span>$`));
});

test("Liste: laufendes Einzelfenster — Bereich als Zeilen-Link, Zustand aktiv, Ende, Aktion 'Wartung beenden' im Zeilenmenü", () => {
  const html = U.listRowHtml(withState(base, "active"), ctx);
  assert.match(html, /<a class="row-link" href="#\/kunden\/3\/geraete\/41">Gerät SRV-FILE01<\/a>/);
  assert.match(html, /‖<\/span> aktiv/);
  assert.match(html, /data-label="Wann">T\(2026-10-04T00:00:00Z\)</);
  assert.match(html, /data-label="Ende">T\(2026-10-04T03:00:00Z\)</);
  assert.match(html, /<div data-row-actions hidden><button type="button" class="btn btn-danger btn-sm" data-mw-action="end" data-mw-id="7">Wartung beenden<\/button><\/div>/);
  assert.match(html, /aria-label="Aktionen für Gerät SRV-FILE01"/);
  assert.doesNotMatch(html, /Termin einer Serie|Patches bevorzugt/);
});

test("Liste: Serie — Zustand Serie, Rhythmus statt Beginn, Enddatum oder unbefristet, drei Aktionen (Bearbeiten, Beenden, Löschen)", () => {
  const rec = { weekdays: [7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null };
  const m = withState({ ...base, scope: "location", general_device_id: null, device_name: null, location_id: 9, location_name: "Zentrale Ulm", recurrence: rec, series_id: "s1",
    recurrence_text: "wöchentlich So 02:00–05:00 (3 h)", prefer_patching: true }, "series");
  const html = U.listRowHtml(m, ctx);
  assert.match(html, /Standort Zentrale Ulm/);
  assert.match(html, /↻<\/span> Serie/);
  assert.match(html, /data-label="Wann">wöchentlich So 02:00–05:00 \(3 h\)</);
  assert.match(html, /data-label="Ende">unbefristet</);
  assert.match(html, /<div class="text-xs muted">Patches bevorzugt<\/div>/);
  assert.match(html, /data-mw-action="edit-series" data-mw-id="7">Serie bearbeiten …</);
  assert.match(html, /btn-danger btn-sm" data-mw-action="end-series"[^>]*>Serie beenden</);
  assert.match(html, /btn-danger btn-sm" data-mw-action="delete-series"[^>]*>Serie löschen</);
  assert.match(html, /href="#\/kunden\/3"/, "Standort-Zeile führt zur Kundenakte");
  const dated = U.listRowHtml({ ...m, recurrence: { ...rec, until: "2026-12-31" } }, ctx);
  assert.match(dated, /data-label="Ende">bis 31\.12\.2026</);
});

test("Liste: Termin einer Serie nennt seine Herkunft, ein beendetes Fenster zeigt das vorzeitige Ende und hat keine Aktionen", () => {
  const inst = U.listRowHtml(withState({ ...base, series_id: "s1", series_master_id: 5 }, "planned"), ctx);
  assert.match(inst, /○<\/span> geplant/);
  assert.match(inst, /Termin einer Serie/);
  assert.match(inst, /data-mw-action="end"/, "ein einzelner Termin lässt sich beenden");
  const done = U.listRowHtml(withState({ ...base, ended_at: "2026-10-04T01:00:00Z", ended_by: "berta" }, "ended"), ctx);
  assert.match(done, /✓<\/span> beendet/);
  assert.match(done, /T\(2026-10-04T01:00:00Z\) <span class="muted">\(vorzeitig, berta\)<\/span>/);
  assert.doesNotMatch(done, /data-row-actions|data-mw-action/);
  const noRight = U.listRowHtml(withState(base, "active"), { ...ctx, may: false });
  assert.doesNotMatch(noRight, /data-row-actions|data-mw-action|row-menu-btn/, "ohne Recht keine Aktionen");
});

test("Liste: Namen, Grund und Anwender werden maskiert", () => {
  const html = U.listRowHtml(withState({ ...base, device_name: '<img src=x onerror="a">', customer_name: "A&B <GmbH>", reason: "<script>x</script>", created_by: "o'brien" }, "active"), ctx);
  assert.doesNotMatch(html, /<img|<script|onerror="a"/);
  assert.match(html, /&lt;img src=x onerror=&quot;a&quot;&gt;/);
  assert.match(html, /A&amp;B &lt;GmbH&gt;/);
  assert.match(html, /o&#39;brien/);
});

test("Aktionen: Serie beendet = keine, Serie läuft = drei, Fenster läuft = eine", () => {
  assert.deepEqual(U.rowActions(withState({ ...base, recurrence: {} }, "series")).map((a) => a.key), ["edit-series", "end-series", "delete-series"]);
  assert.deepEqual(U.rowActions(withState({ ...base, recurrence: {} }, "ended")), []);
  assert.deepEqual(U.rowActions(withState(base, "planned")).map((a) => a.key), ["end"]);
  assert.deepEqual(U.rowActions(withState(base, "ended")), []);
  assert.deepEqual(U.rowActions({ ...base, ended_at: "2026-10-04T01:00:00Z" }), [], "ohne state: ended_at entscheidet");
});

test("Anfrage aus dem Dialog, einmalig: Dauer in Stunden oder Zeitpunkt in der Zukunft", () => {
  const now = new Date("2026-10-02T08:00:00Z");
  assert.deepEqual(U.payloadFromForm({ kind: "once", dur: "4", reason: "  Umzug ", preferPatching: false }, now), { payload: { reason: "Umzug", hours: 4 } });
  assert.deepEqual(U.payloadFromForm({ kind: "once", dur: "2", reason: "", preferPatching: true }, now), { payload: { reason: "", preferPatching: true, hours: 2 } });
  const until = U.payloadFromForm({ kind: "once", dur: "until", until: "2026-10-03T10:00:00Z", reason: "x" }, now);
  assert.equal(until.payload.until, "2026-10-03T10:00:00.000Z");
  assert.match(U.payloadFromForm({ kind: "once", dur: "until", until: "2026-10-01T10:00:00Z" }, now).error, /Zukunft/);
  assert.match(U.payloadFromForm({ kind: "once", dur: "until", until: "" }, now).error, /Zukunft/);
  assert.match(U.payloadFromForm({ kind: "once", dur: "abc" }, now).error, /Dauer/);
});

test("Anfrage aus dem Dialog, wöchentlich: Wochentage sortiert ohne Doppelte, Startzeit, Dauer, Enddatum, Patches bevorzugt", () => {
  const ok = U.payloadFromForm({ kind: "weekly", weekdays: ["7", 1, 7], startTime: "02:00", durationMin: "180", untilDate: "2026-12-31", reason: "Patchtag", preferPatching: true }, new Date("2026-10-02T08:00:00Z"));
  assert.deepEqual(ok, { payload: { reason: "Patchtag", preferPatching: true, recurrence: { weekdays: [1, 7], startTime: "02:00", durationMin: 180, until: "2026-12-31" } } });
  const open = U.payloadFromForm({ kind: "weekly", weekdays: [7], startTime: "23:30", durationMin: 60, untilDate: "", reason: "" });
  assert.deepEqual(open.payload.recurrence, { weekdays: [7], startTime: "23:30", durationMin: 60 }, "ohne Enddatum kein until");
  assert.equal(open.payload.preferPatching, undefined);
  assert.match(U.payloadFromForm({ kind: "weekly", weekdays: [], startTime: "02:00", durationMin: 60 }).error, /Wochentag/);
  assert.match(U.payloadFromForm({ kind: "weekly", weekdays: [0, 8, "x"], startTime: "02:00", durationMin: 60 }).error, /Wochentag/);
  assert.match(U.payloadFromForm({ kind: "weekly", weekdays: [7], startTime: "", durationMin: 60 }).error, /Startzeit/);
  assert.match(U.payloadFromForm({ kind: "weekly", weekdays: [7], startTime: "25:00", durationMin: 60 }).error, /Startzeit/);
  assert.match(U.payloadFromForm({ kind: "weekly", weekdays: [7], startTime: "02:00", durationMin: 2000 }).error, /24 Stunden/);
  assert.match(U.payloadFromForm({ kind: "weekly", weekdays: [7], startTime: "02:00", durationMin: 0 }).error, /24 Stunden/);
});

test("Auswahllisten des Dialogs: sieben Wochentage Montag bis Sonntag, Dauern bis 24 Stunden", () => {
  assert.deepEqual(U.WEEKDAYS.map((d) => d[1]).join(" "), "Mo Di Mi Do Fr Sa So");
  assert.deepEqual(U.WEEKDAYS.map((d) => d[0]), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(U.DURATIONS[U.DURATIONS.length - 1][0], 1440);
  assert.ok(U.DURATIONS.every(([min]) => min >= 5 && min <= 1440));
});

test("Rückmeldung nach dem Anlegen: Fenster, Serie, mehrere Geräte", () => {
  assert.equal(U.createdNotice({ created: 1, ids: [1] }), "Wartung gestartet.");
  assert.equal(U.createdNotice({ created: 3 }), "Wartung für 3 Geräte gestartet.");
  assert.equal(U.createdNotice({ created: 1, series: true, text: "wöchentlich So 02:00–05:00 (3 h)" }), "Wartungsserie angelegt: wöchentlich So 02:00–05:00 (3 h).");
  assert.equal(U.createdNotice({ created: 2, series: true, text: "täglich 02:00–03:00 (1 h)" }), "Wartungsserie für 2 Geräte angelegt: täglich 02:00–03:00 (1 h).");
});

// Der Dialog selbst hängt am Browser (rmmDialog); sein Markup und die Verdrahtung prüft dieser Quelltext-Test: die
// Bausteine aus dem Design-System (label.check für Wochentage, label.switch-line mit role=switch), die Wörter der
// Oberfläche und die Aufrufe der Routen.
test("Dialog und Liste im Quelltext: Wochentage als label.check, Schalter als switch-line, Wörter, Routen, keine Popups", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "public", "rmm-worklist-ui.js"), "utf8");
  const block = src.slice(src.indexOf("R6 — Wartungsmodus"), src.indexOf("R8 — Leistungsverlauf"));
  assert.ok(block.length > 3000, "Abschnitt gefunden");
  assert.match(block, /<label class="check"><input type="checkbox" data-mw-day=/);
  assert.match(block, /<label class="switch-line"><input type="checkbox" role="switch" id="mw-prefer" aria-describedby="mw-prefer-hint">/);
  assert.match(block, /Patches bevorzugt in dieses Fenster/);
  assert.match(block, /wöchentlich \(Serie\)/);
  assert.match(block, /role="group" aria-labelledby="mw-days-label"/);
  assert.match(block, /type="time"/);
  assert.match(block, /Bis \(optional\)/);
  assert.match(block, /Wartung jetzt/);
  assert.match(block, /stackDialog\.prompt\(/);
  for (const re of [/\/api\/rmm\/maintenance`?"?, \{ method: "POST"/, /method: "PATCH"/, /method: "DELETE"/, /\/end`, \{ method: "POST"/]) assert.match(block, re);
  // Keine nativen Popups und keine Inline-Handler (Bauregeln 14 und 22).
  assert.doesNotMatch(block, /(?<![.\w])(alert|confirm|prompt)\(/);
  assert.doesNotMatch(block, /\bonclick=|style="/);
  // Die Seite benutzt die Zeilen und Zustandsworte aus dem reinen Teil.
  assert.match(block, /dm\.listRowHtml\(/);
  assert.match(block, /dm\.payloadFromForm\(/);
  const html = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
  assert.ok(html.indexOf("/maintenance-ui.js") !== -1 && html.indexOf("/maintenance-ui.js") < html.indexOf("/rmm-worklist-ui.js"), "maintenance-ui.js lädt vor rmm-worklist-ui.js");
});

// Nachbesserung Welle G (Review-Rest): ist die Liste gekappt, steht das unter der Tabelle — nie stumm.
test("Hinweis bei gekappter Liste: nur wenn der Server truncated meldet, mit Zahlen und dem Grund der Reihenfolge", () => {
  assert.equal(U.truncatedNoteHtml({ items: [{}], total: 1, truncated: false }), "");
  assert.equal(U.truncatedNoteHtml(null), "");
  assert.equal(U.truncatedNoteHtml({}), "");
  const html = U.truncatedNoteHtml({ items: new Array(200).fill({}), total: 437, truncated: true });
  assert.match(html, /role="note"/);
  assert.match(html, /Angezeigt werden 200 von 437 Einträgen/);
  assert.match(html, /Einzelfenster gehen vor, gekürzt werden zuerst Serien und ihre Termine/);
  assert.match(html, /Kundenfilter/);
  assert.match(U.truncatedNoteHtml({ items: [{}, {}], truncated: true }), /2 von 2 Einträgen/, "ohne total nicht NaN");
});
