// „Verknüpft" (Paket objektref): GET /api/internal/related — Kunde → aktive Freigaben (Zahl + Titel).
// Die Sichtbarkeit (share.alle-sehen, sonst nur eigene) und das App-Recht (tool-share) entscheidet
// server.js und reicht sie herein; ohne Recht ist die Antwort leer.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { relatedGroups, mayAsk } = require("../../lib/related");
const { parseRef } = require("@emha/stack-core/object-ref");

const NOW = Date.parse("2026-10-01T10:00:00Z");
const H = 3600e3;
const BASE = "https://share.example.test";
const C = "11111111-2222-3333-4444-555555555555";
const query = (ref, extra = {}) => ({ ref: parseRef(ref), customer: null, label: null, ...extra });

function entry(over = {}) {
  return {
    id: "Abc_" + Math.random().toString(36).slice(2, 8),
    kind: "share", title: "Angebot PDF", createdAt: NOW - 2 * H, expiresAt: NOW + 48 * H,
    disabled: false, deletedAt: null, createdByUsername: "anna", customerCentralId: C, customerName: "Musterbau", files: [],
    ...over,
  };
}

test("Kunde → nur aktive Freigaben dieses Kunden, Zahl und Titel, Link auf die Freigabe", () => {
  const index = [
    entry({ id: "a1", title: "Angebot PDF" }),
    entry({ id: "a2", title: "Belege Q3", kind: "request" }),
    entry({ id: "x1", title: "abgelaufen", expiresAt: NOW - H }),
    entry({ id: "x2", title: "aus", disabled: true }),
    entry({ id: "x3", title: "gelöscht", deletedAt: NOW }),
    entry({ id: "x4", title: "anderer Kunde", customerCentralId: "99999999-2222-3333-4444-555555555555" }),
  ];
  const [g] = relatedGroups(index, query(`emha:customers:customer:${C}`), { baseUrl: BASE, now: NOW });
  assert.equal(g.key, "shares");
  assert.equal(g.count, 2);
  assert.equal(g.summary, "2 aktive Freigaben");
  assert.deepEqual(g.items.map((i) => i.title).sort(), ["Angebot PDF", "Belege Q3"]);
  const a1 = g.items.find((i) => i.ref === "emha:share:share:a1");
  assert.equal(a1.url, `${BASE}/?share=a1`);
  assert.equal(a1.state, "aktiv");
  assert.equal(g.items.find((i) => i.title === "Belege Q3").state, "Datei-Anfrage aktiv");
  assert.equal(g.moreUrl, `${BASE}/?customer=${C}`);
});

test("Sichtbarkeit: ohne share.alle-sehen nur eigene; nichts Sichtbares → keine Gruppe", () => {
  const index = [entry({ id: "a1", createdByUsername: "anna" }), entry({ id: "b1", createdByUsername: "bert" })];
  const [g] = relatedGroups(index, query(`emha:customers:customer:${C}`), { baseUrl: BASE, now: NOW, visible: (e) => e.createdByUsername === "bert" });
  assert.deepEqual(g.items.map((i) => i.ref), ["emha:share:share:b1"]);
  assert.deepEqual(relatedGroups(index, query(`emha:customers:customer:${C}`), { baseUrl: BASE, now: NOW, visible: () => false }), []);
});

test("Fremde Typen liefern nichts; höchstens fünf Einträge, die Zahl zählt alle", () => {
  assert.deepEqual(relatedGroups([entry()], query("emha:doku:device:g1"), { baseUrl: BASE, now: NOW }), []);
  const many = Array.from({ length: 8 }, (_, i) => entry({ id: `m${i}`, title: `F${i}` }));
  const [g] = relatedGroups(many, query(`emha:customers:customer:${C}`), { baseUrl: BASE, now: NOW });
  assert.equal(g.items.length, 5);
  assert.equal(g.count, 8);
});

test("mayAsk: nur mit Aufrufer UND App-Recht (admins oder tool-share) — sonst leer, nie 403", () => {
  assert.equal(mayAsk("anna", ["tool-share"]), true);
  assert.equal(mayAsk("anna", ["admins"]), true);
  assert.equal(mayAsk("anna", ["tool-lookup"]), false);
  assert.equal(mayAsk("", ["admins"]), false);
});
