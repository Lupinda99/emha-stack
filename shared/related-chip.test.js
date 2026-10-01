// Chip „Verknüpft" (shared/related-chip.js, Paket objektref): Markup (rein) und der Ablauf gegen
// eine kleine DOM-Attrappe — Zusammenfassung mit Trennpunkten, Popover gruppiert nach App, Zustand
// als Zeichen + Wort, alles escaped, leer = Chip verborgen. Ohne node_modules (nacktes node-Image).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("./related-chip.js");

const C = "11111111-2222-3333-4444-555555555555";
const DATA = {
  ref: "emha:doku:device:g12",
  groups: [
    { app: "tickets", appLabel: "Service Desk", key: "tickets", title: "Tickets", count: 2, summary: "2 offene Tickets", detail: null,
      items: [
        { ref: "emha:tickets:ticket:5", title: "T-1005 <Drucker>", url: "https://tickets.example.test/#/tickets/5", state: "Offen", tone: "info", when: "2026-10-01T08:00:00.000Z" },
        { ref: "emha:tickets:ticket:6", title: "T-1006 Monitor", url: "https://tickets.example.test/#/tickets/6", state: "Gelöst", tone: "ok", when: null },
      ],
      moreUrl: "https://tickets.example.test/#/tickets?customer=" + C },
    { app: "know", appLabel: "Wissen", key: "entries", title: "Wissenseinträge", count: 1, summary: "1 Wissenseintrag", items: [{ title: "VPN", url: null, state: null, tone: null, when: null }], moreUrl: null },
    { app: "doku", appLabel: "Dokumentation", key: "credentials", title: "Zugangsdaten", count: 3, summary: "Zugangsdaten vorhanden", detail: "3 vorhanden", items: [], moreUrl: "https://doku.example.test/" },
  ],
  degraded: [{ module: "status", reason: "timeout" }],
};

test("summaryText: Verknüpft mit Trennpunkten, ab vier Teilen „+N weitere“, leer ohne Gruppen", () => {
  assert.equal(R.summaryText(DATA), "Verknüpft: 2 offene Tickets · 1 Wissenseintrag · Zugangsdaten vorhanden");
  const many = { groups: [1, 2, 3, 4, 5].map((i) => ({ summary: `${i} Dinge` })) };
  assert.equal(R.summaryText(many), "Verknüpft: 1 Dinge · 2 Dinge · 3 Dinge · +2 weitere");
  assert.equal(R.summaryText({ groups: [] }), "");
  assert.equal(R.summaryText(null), "");
  // Zwei Chips in einem Kopf (Ticketakte: Kunde und Gerät) unterscheidet der Kontext.
  assert.equal(R.summaryText({ groups: [{ summary: "Agent online" }] }, "Gerät PC-12"), "Verknüpft (Gerät PC-12): Agent online");
  assert.match(R.chipHtml({ ref: "emha:doku:device:g12", context: "Gerät <PC>" }), /data-context="Gerät &lt;PC&gt;"/);
  assert.match(R.popoverHtml({ groups: [] }, { context: "Kunde" }), /^<div class="related-pop-head">Verknüpft \(Kunde\)<\/div>/);
});

test("requestUrl: same-origin Console-API, Referenz und Kontext als Parameter", () => {
  assert.equal(R.requestUrl({ ref: "emha:doku:device:g12", customer: C, label: "PC 12" }), `/api/console/related?ref=emha%3Adoku%3Adevice%3Ag12&customer=${C}&label=PC+12`);
  assert.equal(R.requestUrl({ ref: "emha:know:entry:1" }), "/api/console/related?ref=emha%3Aknow%3Aentry%3A1");
  assert.equal(R.requestUrl({ ref: "kaputt" }), null, "ungültige Referenz: keine Anfrage");
});

test("chipHtml: Knopf mit data-ref/-customer/-label, escaped; ungültige Referenz → leer", () => {
  const html = R.chipHtml({ ref: "emha:doku:device:g12", customer: C, label: 'PC "12" <b>' });
  assert.match(html, /^<button type="button" class="chip related-chip" data-ref="emha:doku:device:g12" data-customer="11111111-2222-3333-4444-555555555555" data-label="PC &quot;12&quot; &lt;b&gt;" aria-haspopup="dialog" aria-expanded="false" aria-busy="true">/);
  assert.match(html, /Verknüpft …<\/span><\/button>$/);
  assert.equal(R.chipHtml({ ref: "emha:pass:vault:1" }), "");
  assert.doesNotMatch(R.chipHtml({ ref: "emha:know:entry:1", customer: "x" }), /data-customer/, "nur uuid als Kunde");
});

test("popoverHtml: gruppiert nach App, Einträge als Links, Zustand mit Zeichen und Wort, Zusatz, Ausfall", () => {
  const html = R.popoverHtml(DATA, { now: Date.parse("2026-10-01T12:00:00Z") });
  assert.match(html, /<section class="related-group" aria-label="Service Desk: Tickets">/);
  assert.match(html, /<span class="related-group-app">Service Desk<\/span>/);
  assert.match(html, /<a class="menu-item related-item" href="https:\/\/tickets\.example\.test\/#\/tickets\/5"><span class="related-item-title">T-1005 &lt;Drucker&gt;<\/span>/, "Titel escaped");
  assert.match(html, /<span class="badge badge-info"><span aria-hidden="true">– <\/span>Offen<\/span>/);
  assert.match(html, /<span class="badge badge-ok"><span aria-hidden="true">✓ <\/span>Gelöst<\/span>/);
  assert.match(html, /<span class="related-item-when">01\.10\.2026<\/span>/);
  assert.match(html, /<span class="related-item is-static"><span class="related-item-title">VPN<\/span><\/span>/, "ohne Link kein <a>");
  assert.match(html, /<p class="related-detail">3 vorhanden<\/p>/);
  assert.match(html, /<a class="related-more" href="https:\/\/tickets\.example\.test\/#\/tickets\?customer=[^"]+">Alle anzeigen<\/a>/);
  assert.match(html, /<p class="related-degraded" role="status">Nicht erreichbar: status<\/p>/);
  assert.doesNotMatch(html, /javascript:/);
});

test("popoverHtml: Links nur http(s), Zeichen je Ton (✕ ! ✓ –)", () => {
  const html = R.popoverHtml({ groups: [{ app: "x", appLabel: "X", title: "T", summary: "s", items: [
    { title: "a", url: "javascript:void 0", state: "gestört", tone: "danger" },
    { title: "b", url: "https://ok.test/", state: "überfällig", tone: "warn" },
  ] }] });
  assert.doesNotMatch(html, /javascript/);
  assert.match(html, /<span aria-hidden="true">✕ <\/span>gestört/);
  assert.match(html, /<span aria-hidden="true">! <\/span>überfällig/);
});

// --- Ablauf gegen eine DOM-Attrappe -------------------------------------------------------------
function fakeChip(attrs) {
  const a = { ...attrs };
  const text = { textContent: "Verknüpft …" };
  return {
    hidden: false,
    attrs: a,
    getAttribute: (n) => (n in a ? a[n] : null),
    setAttribute: (n, v) => { a[n] = String(v); },
    removeAttribute: (n) => { delete a[n]; },
    querySelector: (sel) => (sel === ".related-chip-text" ? text : null),
    text,
  };
}

test("load(): Zusammenfassung in den Chip, Titel für die Maus; leer oder Fehler → Chip verborgen", async () => {
  const seen = [];
  const fetchImpl = async (url) => { seen.push(url); return { ok: true, status: 200, json: async () => DATA }; };
  const chip = fakeChip({ "data-ref": "emha:doku:device:g12", "data-customer": C });
  await R.load(chip, { fetchImpl, memo: new Map() });
  assert.equal(chip.text.textContent, "Verknüpft: 2 offene Tickets · 1 Wissenseintrag · Zugangsdaten vorhanden");
  assert.equal(chip.hidden, false);
  assert.equal(chip.attrs["aria-busy"], undefined);
  assert.equal(chip.attrs.title, "Verknüpft: 2 offene Tickets · 1 Wissenseintrag · Zugangsdaten vorhanden");
  assert.equal(seen.length, 1);

  const empty = fakeChip({ "data-ref": "emha:know:entry:1" });
  await R.load(empty, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ groups: [], degraded: [] }) }), memo: new Map() });
  assert.equal(empty.hidden, true, "nichts verknüpft: kein Knopf ins Leere");

  const failing = fakeChip({ "data-ref": "emha:know:entry:1" });
  await R.load(failing, { fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) }), memo: new Map() });
  assert.equal(failing.hidden, true);

  const broken = fakeChip({ "data-ref": "kaputt" });
  await R.load(broken, { fetchImpl: async () => { throw new Error("darf nicht gefragt werden"); }, memo: new Map() });
  assert.equal(broken.hidden, true);
});

test("load(): zweiter Chip mit derselben Referenz fragt nicht erneut (Merkzettel je Seite)", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, status: 200, json: async () => DATA }; };
  const memo = new Map();
  await R.load(fakeChip({ "data-ref": "emha:doku:device:g12" }), { fetchImpl, memo });
  await R.load(fakeChip({ "data-ref": "emha:doku:device:g12" }), { fetchImpl, memo });
  assert.equal(calls, 1);
});

test("Esc bei offenem Popover: Capture-Phase am window, vor dialog.js — schließt nur das Popover", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "related-chip.js"), "utf8");
  const m = /window\.addEventListener\("keydown", \(ev\) => \{([\s\S]*?)\n    \}, true\);/.exec(src);
  assert.ok(m, "keydown-Handler am window mit capture: true");
  assert.match(m[1], /if \(!openChip \|\| ev\.key !== "Escape"\) return;/, "ohne offenes Popover läuft Esc weiter");
  assert.match(m[1], /stopImmediatePropagation\(\)/);
  assert.doesNotMatch(src, /document\.addEventListener\("keydown"/, "kein zweiter Esc-Handler am document");
});
