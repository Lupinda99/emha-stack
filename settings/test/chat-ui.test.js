// P14 chat-kanaele: Oberfläche des Reiters „Chat-Kanäle“ (public/chat.js) — Liste und Formular laufen ohne
// Browser (vm): Zustand als Wort mit Zeichen, Adresse maskiert mit Auge und Kopieren, Ereignisse als
// label.check gruppiert nach App, Kundenfilter, Knöpfe „Testnachricht“ und „Erneut aktivieren“.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const appJs = read("app.js");
const chatJs = read("chat.js");

// Das echte secretField (Maskierung, Auge, Kopieren) aus app.js — nicht nachgebaut.
const iconCode = appJs.slice(appJs.indexOf("const ICON = {"), appJs.indexOf("// Status nie nur per Farbe"));
const secretCode = appJs.slice(appJs.indexOf("function secretField("), appJs.indexOf("// Gespeicherter Wert: „Kopieren“"));
const escapeHtml = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const sandbox = { escapeHtml, window: { stackFormat: { dateTime: (ts) => `01.10.2026, 14:05 (${ts})` } } };
vm.runInNewContext(`${iconCode}\n${secretCode}\nthis.secretField = secretField;`, sandbox);
const win = { stackFormat: sandbox.window.stackFormat };
vm.runInNewContext(chatJs, { window: win, document: undefined });
const UI = win.settingsChat;
const ctx = { esc: escapeHtml, secretField: sandbox.secretField, fmtDate: (ts) => `01.10.2026, 14:05 (${ts})` };

const KINDS = [{ kind: "teams", label: "Microsoft Teams" }, { kind: "slack", label: "Slack" }, { kind: "mattermost", label: "Mattermost" }, { kind: "generic", label: "Generisch (JSON)" }];
const EVENTS = [
  { event: "tickets.assigned", app: "tickets", appLabel: "Service Desk", label: "Ticket mir zugewiesen" },
  { event: "tickets.sla_breached", app: "tickets", appLabel: "Service Desk", label: "SLA gerissen" },
  { event: "status.outage", app: "status", appLabel: "Monitoring", label: "Monitor ausgefallen" },
  { event: "settings.chat_channel_disabled", app: "settings", appLabel: "Einstellungen", label: "Chat-Kanal nach Fehlern abgeschaltet" },
];
const DEFAULTS = { "tickets.assigned": false, "tickets.sla_breached": true, "status.outage": true, "settings.chat_channel_disabled": false };
const channel = (extra = {}) => ({
  id: "c1", name: "Alarme", kind: "slack", kindLabel: "Slack", url: { set: true, hint: "hooks.slack.test", readable: true },
  events: ["tickets.sla_breached"], customers: [], active: true, state: "aktiv", failCount: 0, lastError: null, lastOkAt: 1700000000000, createdBy: "a.schmidt", createdAt: 1, ...extra,
});
const opts = (extra = {}) => ({ channel: null, kinds: KINDS, events: EVENTS, defaults: DEFAULTS, customers: { list: [{ id: "c-100", name: "Musterbau GmbH", number: "K-1001" }, { id: "c-200", name: "Beispiel AG", number: "K-1002" }], error: null }, selected: [], keyAvailable: true, ...extra });

test("Zustand steht als Wort mit Zeichen: ✓ aktiv, ! fehlerhaft, ✕ abgeschaltet (– ohne Fehler)", () => {
  assert.match(UI.stateBadge(channel()), /badge-ok">✓ aktiv</);
  assert.match(UI.stateBadge(channel({ state: "fehlerhaft", failCount: 1, lastError: "HTTP 500 (x)" })), /badge-warn">! fehlerhaft</);
  assert.match(UI.stateBadge(channel({ active: false, state: "abgeschaltet", lastError: "HTTP 404 (x)" })), /badge-danger">✕ abgeschaltet</);
  assert.match(UI.stateBadge(channel({ active: false, state: "abgeschaltet" })), /class="badge">– abgeschaltet</);
});

test("Liste: data-table mit row-link, Zeilenmenü; zeigt nur den Host, nie eine Adresse; Name wird maskiert", () => {
  const html = UI.listHtml([channel({ name: "<b>Alarme</b>" }), channel({ id: "c2", name: "Aus", active: false, state: "abgeschaltet", lastError: "HTTP 404 (hooks.slack.test)" }), channel({ id: "c3", name: "Wacklig", state: "fehlerhaft", failCount: 2, lastError: "HTTP 500 (hooks.slack.test)" })], ctx);
  assert.match(html, /class="data-table/);
  assert.match(html, /<th scope="col">Zustand<\/th>/);
  assert.match(html, /class="row-link"/);
  assert.match(html, /data-row-menu/);
  assert.match(html, /data-row-actions hidden/);
  assert.doesNotMatch(html, /<b>Alarme/, "Name ist HTML-maskiert");
  assert.match(html, /&lt;b&gt;Alarme/);
  assert.match(html, /hooks\.slack\.test/);
  assert.doesNotMatch(html, /https?:\/\//);
  for (const word of ["aktiv", "fehlerhaft", "abgeschaltet"]) assert.match(html, new RegExp(`>[✓!✕–] ${word}<`), word);
  assert.match(html, /HTTP 404 \(hooks\.slack\.test\)/, "letzter Fehler sichtbar");
  assert.match(html, /Zuletzt zugestellt/);
  assert.doesNotMatch(html, /style=/);
});

test("Liste: „Erneut aktivieren“ nur bei abgeschaltetem Kanal, „Abschalten“ nur bei aktivem; Testnachricht und Löschen immer", () => {
  const html = UI.listHtml([channel(), channel({ id: "c2", name: "Aus", active: false, state: "abgeschaltet" })], ctx);
  const rows = html.split("<tr data-row-menu").slice(1);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /data-chat-deactivate="c1"/);
  assert.doesNotMatch(rows[0], /data-chat-activate/);
  assert.match(rows[1], /data-chat-activate="c2"/);
  assert.match(rows[1], />Erneut aktivieren</);
  assert.doesNotMatch(rows[1], /data-chat-deactivate/);
  for (const row of rows) {
    assert.match(row, /data-chat-test=/);
    assert.match(row, /btn-danger[^>]*data-chat-delete=|data-chat-delete=[^>]*btn-danger/);
  }
});

test("Liste: leer → Leerzustand mit „Kanal anlegen“", () => {
  const html = UI.listHtml([], ctx);
  assert.match(html, /class="empty-state"/);
  assert.match(html, /Kanal anlegen/);
  assert.doesNotMatch(html, /<table/);
});

test("Formular neu: Adresse maskiert (password), Auge und Kopieren, keine Testnachricht, Vorgaben vorausgewählt", () => {
  const html = UI.formHtml(opts(), ctx);
  assert.match(html, /<form id="chat-form"/);
  assert.match(html, /name="url" type="password" autocomplete="new-password"/);
  assert.match(html, /data-reveal="f-url"[^>]*aria-pressed="false"/);
  assert.match(html, /data-copy="f-url"/);
  assert.match(html, /Neuer Kanal/);
  assert.match(html, />Kanal anlegen</);
  assert.doesNotMatch(html, /data-chat-form-test/);
  assert.doesNotMatch(html, /Erneut aktivieren/);
  // Vorgaben: SLA gerissen und Monitor ausgefallen an, Zuweisung aus
  assert.match(html, /value="tickets\.sla_breached" checked/);
  assert.match(html, /value="status\.outage" checked/);
  assert.doesNotMatch(html, /value="tickets\.assigned" checked/);
  assert.match(html, /value="tickets\.assigned">/);
});

test("Formular: vier Arten im Auswahlfeld, Hilfe zur Adresse je Art, Raster-Felder mit Beschriftung", () => {
  const html = UI.formHtml(opts(), ctx);
  for (const k of KINDS) assert.match(html, new RegExp(`<option value="${k.kind}"[^>]*>${k.label.replace(/[()]/g, "\\$&")}</option>`));
  for (const kind of ["teams", "slack", "mattermost", "generic", "discord", "ntfy", "email"]) assert.ok(UI.kindHint(kind).length > 30, kind);
  assert.match(html, /data-kind-hint/);
  for (const m of html.matchAll(/<(?:select|input)[^>]*\bid="([^"]+)"/g)) {
    if (m[1] === "chat-cust-add") continue;
    assert.ok(html.includes(`for="${m[1]}"`), `Feld ${m[1]} hat ein Etikett`);
  }
  assert.match(html, /<label for="chat-cust-add" class="sr-only">/);
});

test("Ereignisse: label.check-Liste gruppiert nach App, jeder Eintrag mit Namen; Knöpfe Alle/Keine/Vorgabe", () => {
  const html = UI.formHtml(opts(), ctx);
  for (const app of ["Service Desk", "Monitoring", "Einstellungen"]) assert.match(html, new RegExp(`<legend>${app}</legend>`));
  assert.equal((html.match(/<label class="check"><input type="checkbox" name="events"/g) || []).length, EVENTS.length);
  assert.match(html, /Ticket mir zugewiesen<\/label>/);
  assert.ok(html.indexOf("<legend>Service Desk</legend>") < html.indexOf("<legend>Monitoring</legend>"), "Reihenfolge des Katalogs bleibt");
  assert.equal((html.match(/<legend>Service Desk<\/legend>/g) || []).length, 1, "eine Gruppe je App");
  for (const mode of ["all", "none", "default"]) assert.match(html, new RegExp(`data-chat-events="${mode}"`));
  assert.match(html, /data-chat-save-defaults/);
});

test("Formular bearbeiten: Adresse nur als „gespeichert“ (Kopieren gesperrt), Host als Hinweis, Ereignisse und Kunden aus dem Kanal", () => {
  const html = UI.formHtml(opts({ channel: channel({ events: ["status.outage"], customers: [{ id: "c-100", name: "Musterbau GmbH" }] }), selected: [{ id: "c-100", name: "Musterbau GmbH" }] }), ctx);
  assert.match(html, /Kanal „Alarme“/);
  assert.match(html, /placeholder="gespeichert — leer lassen = unverändert"/);
  assert.match(html, /data-stored="1" disabled aria-disabled="true"/);
  assert.match(html, /hooks\.slack\.test/);
  assert.doesNotMatch(html, /type="password"[^>]*value=/, "nie ein Wert im Adressfeld");
  assert.match(html, /value="status\.outage" checked/);
  assert.doesNotMatch(html, /value="tickets\.sla_breached" checked/);
  assert.match(html, /class="taginput-chip"/);
  assert.match(html, /Musterbau GmbH/);
  assert.match(html, /class="taginput-remove"[^>]*data-chat-cust-remove="c-100"[^>]*aria-label="Musterbau GmbH entfernen"/);
  assert.match(html, />Speichern</);
  assert.match(html, /data-chat-form-test/);
  assert.match(html, />Testnachricht senden</);
});

test("Formular: „Erneut aktivieren“ nur bei abgeschaltetem Kanal, mit Hinweis auf den letzten Fehler", () => {
  const off = UI.formHtml(opts({ channel: channel({ active: false, state: "abgeschaltet", failCount: 3, lastError: "HTTP 404 (hooks.slack.test)" }) }), ctx);
  assert.match(off, /data-chat-form-activate/);
  assert.match(off, />Erneut aktivieren</);
  assert.match(off, /HTTP 404 \(hooks\.slack\.test\)/);
  assert.match(off, /✕ abgeschaltet/);
  const on = UI.formHtml(opts({ channel: channel() }), ctx);
  assert.doesNotMatch(on, /data-chat-form-activate/);
});

test("Kundenfilter: ohne Auswahl „Alle Kunden“, Hinweis zu Ereignissen ohne Kundenbezug, Suchfeld (data-search) ohne schon gewählte Kunden", () => {
  const none = UI.formHtml(opts(), ctx);
  assert.match(none, /Alle Kunden/);
  assert.match(none, /ohne Kundenbezug/);
  assert.match(none, /<select id="chat-cust-add" data-search/);
  assert.match(none, /<option value="c-100">Musterbau GmbH \(K-1001\)<\/option>/);
  const some = UI.formHtml(opts({ selected: [{ id: "c-100", name: "Musterbau GmbH" }] }), ctx);
  assert.doesNotMatch(some, /<option value="c-100">/, "gewählte Kunden stehen nicht mehr in der Auswahl");
  assert.match(some, /<option value="c-200">/);
  assert.doesNotMatch(some, /Alle Kunden/);
});

test("Kundenliste nicht verfügbar: Hinweis im Formular, Speichern bleibt möglich", () => {
  const html = UI.formHtml(opts({ customers: { list: [], error: "Kundenstamm nicht erreichbar." } }), ctx);
  assert.match(html, /Kundenstamm nicht erreichbar\./);
  assert.match(html, /callout-warn/);
});

test("Ohne Schlüssel: Warnung statt Formular-Speichern (Schaltfläche gesperrt)", () => {
  const html = UI.formHtml(opts({ keyAvailable: false }), ctx);
  assert.match(html, /SETTINGS_ENCRYPTION_KEY/);
  assert.match(html, /<button type="submit" class="btn btn-primary" disabled/);
});

test("Mein Formular schickt: Name, Art, Adresse (nur wenn getippt), gewählte Ereignisse, gewählte Kunden", () => {
  const fake = (values, checked) => ({
    querySelector: (sel) => ({ '[name="name"]': { value: values.name }, '[name="kind"]': { value: values.kind }, '[name="url"]': { value: values.url } })[sel] || null,
    querySelectorAll: (sel) => (sel === 'input[name="events"]:checked' ? checked.map((v) => ({ value: v })) : []),
  });
  const body = UI.readForm(fake({ name: " Alarme ", kind: "teams", url: " https://flow.example.test/x " }, ["status.outage", "tickets.sla_breached"]), [{ id: "c-100", name: "Musterbau GmbH" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(body)), { name: "Alarme", kind: "teams", url: "https://flow.example.test/x", events: ["status.outage", "tickets.sla_breached"], customers: [{ id: "c-100", name: "Musterbau GmbH" }] });
  const keep = UI.readForm(fake({ name: "A", kind: "slack", url: "" }, []), []);
  assert.equal("url" in keep, false, "leere Adresse beim Ändern wird nicht mitgeschickt");
});

test("Keine Emojis, keine Inline-Stile, keine Inline-Handler in der Oberfläche", () => {
  const html = UI.listHtml([channel()], ctx) + UI.formHtml(opts({ channel: channel() }), ctx);
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
  assert.doesNotMatch(html, /style=|onclick=|<script/);
  assert.doesNotMatch(chatJs, /(?<![.\w])(?:alert|confirm|prompt)\(|localStorage/);
  assert.doesNotMatch(chatJs, /\p{Extended_Pictographic}/u);
});

test("app.js: Reiter „Chat-Kanäle“ nur für Administratoren, lädt chat.js erst beim Öffnen", () => {
  // Seit W1-S steht die Bereichsliste in shared/settings-index.js (Prüfung: scripts/test/w1s-settings-nav.test.js),
  // app.js ordnet nur die Zeichenfunktion zu.
  assert.match(appJs, /\bchat: renderChat\b/);
  assert.match(appJs, /function loadChatScript\(/);
  assert.match(appJs, /window\.settingsChat\.render\(view,/);
});

test("Hinweis oben: abgeschaltete Kanäle mit Grund, Wort „abgeschaltet“ und Weg zurück; aktive und fehlerhafte nicht", () => {
  const html = UI.alertsHtml([channel(), channel({ id: "c3", state: "fehlerhaft", failCount: 1, lastError: "HTTP 500 (x)" }), channel({ id: "c2", name: "Aus", active: false, state: "abgeschaltet", lastError: "HTTP 404 (hooks.slack.test)" })], ctx);
  assert.equal((html.match(/callout callout-danger/g) || []).length, 1);
  assert.match(html, /✕ Kanal „Aus“ ist abgeschaltet\./);
  assert.match(html, /HTTP 404 \(hooks\.slack\.test\)/);
  assert.match(html, /data-chat-activate="c2"[^>]*>Erneut aktivieren</);
  assert.match(html, /data-chat-test="c2"/);
  assert.equal(UI.alertsHtml([channel()], ctx), "");
});

test("Seite: Reiterkopf lädt chat.js nicht vorab, Cache-Marke ist hochgezählt", () => {
  const index = read("index.html");
  assert.doesNotMatch(index, /chat\.js/, "chat.js wird erst beim Öffnen des Reiters geladen");
  // Ab Welle C hochgezählt (spätere Wellen zählen weiter, z. B. 20261002-wD).
  const v = /\/app\.js\?v=(\d{8})-[A-Za-z0-9]+"/.exec(index);
  assert.ok(v && v[1] >= "20261002", "app.js-Version aus Welle C oder später");
  assert.match(appJs, /\/chat\.js\?v=20261001-wA/);
});
