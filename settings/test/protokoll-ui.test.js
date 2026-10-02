// Oberfläche „Protokoll → Alle Apps" (P12): Filter als Raster-Formular, Status immer mit Wort und
// Zeichen, Detail zum Aufklappen, keine Inline-Handler. Die Bausteine in public/protokoll.js sind
// reine Funktionen (HTML-Text) und laufen deshalb auch in node.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../public/protokoll.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const META = {
  apps: ["doku", "tickets"],
  customers: [{ id: "kunde-a", name: "Musterbau <GmbH>" }, { id: "kunde-b", name: "" }],
  sources: [],
  retention: { days: 730, deleteEnabled: false },
  exportMax: 50000,
};

test("Filter: Raster-Formular mit allen Feldern, Auswahl bleibt stehen, Namen escaped", () => {
  const html = P.filterFormHtml(META, { app: "tickets", customer: "kunde-a", actor: "a.schmidt", from: "2026-09-01", q: "Drucker" });
  assert.match(html, /<form class="form-grid"[^>]*id="central-filter"/);
  for (const label of ["App", "Kunde", "Akteur", "Aktion", "Von", "Bis", "Suche"]) assert.ok(html.includes(`>${label}</label>`), label);
  assert.match(html, /<option value="tickets" selected>/);
  assert.match(html, /<option value="kunde-a" selected>Musterbau &lt;GmbH&gt;<\/option>/);
  assert.match(html, /<option value="kunde-b">kunde-b<\/option>/);
  assert.match(html, /name="from" type="date" value="2026-09-01"/);
  assert.match(html, /value="Drucker"/);
  assert.match(html, /CSV exportieren/);
});

test("Kette prüfen: Ergebnis als Wort mit Zeichen", () => {
  assert.equal(P.verifyText(null), "– Noch nicht geprüft");
  assert.match(P.verifyText({ ok: true, rows: 1234, redacted: 0, anchors: { checked: 3, broken: 0 } }), /^✓ Kette unverändert · 1\.234 Zeilen geprüft/);
  assert.match(P.verifyText({ ok: false, rows: 9, firstBrokenId: 7, anchors: { checked: 1, broken: 0 } }), /^! Kette verändert ab Zeile 7/);
  assert.match(P.verifyText({ ok: false, rows: 9, firstBrokenId: null, anchors: { checked: 2, broken: 1, firstBrokenDay: "2026-09-30" } }), /^! Tagesanker vom 30\.09\.2026 stimmt nicht/);
  assert.match(P.verifyBadge({ ok: true, rows: 1, anchors: {} }), /class="badge badge-ok badge-wrap"/);
  assert.match(P.verifyBadge({ ok: false, rows: 1, firstBrokenId: 1, anchors: {} }), /class="badge badge-danger badge-wrap"/);
});

test("Kette prüfen: Einzahl und Mehrzahl (1 Tagesanker stimmt, 2 stimmen; 1 Zeile)", () => {
  assert.match(P.verifyText({ ok: true, rows: 5, anchors: { checked: 1, broken: 0 } }), /· 1 Tagesanker stimmt$/);
  assert.match(P.verifyText({ ok: true, rows: 5, anchors: { checked: 2, broken: 0 } }), /· 2 Tagesanker stimmen$/);
  assert.match(P.verifyText({ ok: true, rows: 1, anchors: {} }), /· 1 Zeile geprüft$/);
  assert.match(P.verifyText({ ok: true, rows: 0, anchors: {} }), /· 0 Zeilen geprüft$/);
  assert.ok(!P.verifyText({ ok: true, rows: 5, anchors: { checked: 1 } }).includes("1 Tagesanker stimmen"));
});

test("Ergebnis-Etikett: ein ganzer Satz darf umbrechen (zentrale .badge-wrap, kein App-CSS)", () => {
  const tokens = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "tokens.css"), "utf8");
  const base = tokens.match(/\n\.badge \{[^}]*\}/)[0];
  assert.match(base, /max-width:\s*100%/);
  assert.match(base, /overflow-wrap:\s*anywhere/);
  assert.match(tokens, /\.badge-wrap \{[^}]*white-space:\s*normal/);
  for (const v of [null, { ok: true, rows: 3, anchors: {} }, { ok: false, rows: 3, firstBrokenId: 2, anchors: {} }]) {
    assert.match(P.verifyBadge(v), /class="badge[^"]* badge-wrap"/);
  }
});

test("Namen der Quellen: Protokoll nennt „Kundenportal“, nicht den Slug portal", () => {
  const prev = globalThis.stack;
  globalThis.stack = { appName: (slug) => ({ portal: "Kundenportal", doku: "Dokumentation" }[slug] || slug) };
  try {
    assert.equal(P.appLabel("portal"), "Kundenportal");
    assert.match(P.sourcesHtml({ sources: [{ app: "portal", configured: true, lastOkAt: 1, imported: 2, rejected: 0 }] }, (t) => `T${t}`), /<td>Kundenportal<\/td>/);
    assert.match(P.filterFormHtml({ apps: ["portal"] }, {}), /<option value="portal">Kundenportal<\/option>/);
  } finally {
    if (prev === undefined) delete globalThis.stack;
    else globalThis.stack = prev;
  }
});

test("Stand je App: nie nur Farbe", () => {
  assert.match(P.sourceBadge({ configured: false, lastError: "nicht angebunden (X fehlt)" }), /– Nicht angebunden/);
  assert.match(P.sourceBadge({ configured: true, lastError: "HTTP 500", lastOkAt: null }), /! Fehler/);
  assert.match(P.sourceBadge({ configured: true, lastError: null, lastOkAt: 1 }), /✓ Verbunden/);
  assert.match(P.sourceBadge({ configured: true, lastError: null, lastOkAt: null }), /– Noch nicht abgeholt/);
});

test("Zeilen: escaped, Akteur zugeordnet oder roh, Detail aufklappbar, geschwärzt als Wort", () => {
  const fmt = (ts) => `T${ts}`;
  const html = P.rowsHtml([
    { id: 1, ts: 5, app: "doku", actorUsername: "a.schmidt", actorRaw: "a@b", customerCentralId: "kunde-a", entityType: "device", entityId: "7", action: "update", detail: { name: "<b>x</b>" }, redacted: false },
    { id: 2, ts: 6, app: "tickets", actorUsername: null, actorRaw: "fremd@example.test", customerCentralId: null, entityType: null, entityId: null, action: "status", detail: null, redacted: true },
  ], { fmt, customers: new Map([["kunde-a", "Musterbau GmbH"]]) });
  assert.ok(!html.includes("<b>x</b>"));
  assert.ok(html.includes("&lt;b&gt;x&lt;/b&gt;"));
  assert.match(html, /a\.schmidt/);
  assert.match(html, /fremd@example\.test <span class="small muted">\(nicht zugeordnet\)<\/span>/);
  assert.match(html, /<details><summary>Details<\/summary>/);
  assert.match(html, /– geschwärzt/);
  assert.match(html, /Musterbau GmbH/);
});

test("queryString: nur gesetzte Filter", () => {
  assert.equal(P.queryString({ app: "doku", q: "", customer: null, from: "2026-09-01" }), "app=doku&from=2026-09-01");
  assert.equal(P.queryString({}), "");
});

test("protokoll.js/app.js: keine Inline-Handler, keine Popups, Unteransicht #/protokoll/alle mit Segmenten", () => {
  const js = read("protokoll.js");
  for (const bad of ["onclick=", "style=", "alert(", "confirm(", "prompt(", "innerHTML = '<script"]) assert.ok(!js.includes(bad), bad);
  const app = read("app.js");
  assert.match(app, /#\/protokoll\/alle/);
  assert.match(app, /\/protokoll\.js\?v=/);
  assert.match(app, /class="segmented" role="group" aria-label="Protokoll"/);
  assert.match(app, /aria-pressed=/);
});
