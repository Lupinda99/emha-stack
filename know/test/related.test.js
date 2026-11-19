"use strict";
// „Verknüpft" (Paket objektref): GET /api/internal/related in know — Kunde → Einträge des Kunden,
// Gerät → Einträge des Kunden, deren Titel/Schlagworte den Gerätenamen als ganzes Wort tragen (nur
// wenn eindeutig, sonst leer). Ohne Recht „Einträge lesen" bzw. ohne tool-know: leer. Gegen eine
// Pool-Attrappe — die SQL-Form selbst prüft der CI-Lauf mit Postgres nicht zusätzlich, die Logik hier.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { relatedGroups, mayRead, deviceNameMatches, usableDeviceLabel } = require("../lib/related");
const { parseRef } = require("@emha/stack-core/object-ref");

const C = "11111111-2222-3333-4444-555555555555";
const BASE = "https://know.example.test";
const q = (ref, extra = {}) => ({ ref: parseRef(ref), customer: null, label: null, ...extra });

function fakePool(rows) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: typeof rows === "function" ? rows(sql, params) : rows };
    },
  };
}

test("Kunde → Einträge mit customer_central_id, Zahl über alle, höchstens fünf, Deep-Link mit Kunde", async () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, title: `Eintrag ${i + 1}`, updated_at: new Date("2026-09-30T10:00:00Z"), total: "7" }));
  const pool = fakePool(rows);
  const [g] = await relatedGroups(pool, q(`emha:customers:customer:${C}`), { baseUrl: BASE, trashed: new Set() });
  assert.equal(g.key, "entries");
  assert.equal(g.count, 7);
  assert.equal(g.summary, "7 Wissenseinträge");
  assert.equal(g.items.length, 5);
  assert.deepEqual(g.items[0], { ref: "emha:know:entry:1", title: "Eintrag 1", url: `${BASE}/?entry=1&customer=${C}`, when: "2026-09-30T10:00:00.000Z" });
  assert.equal(g.moreUrl, `${BASE}/?customer=${C}`);
  assert.equal(pool.calls[0].params[0], C, "Kunde als Parameter, nie im SQL-Text");
  assert.ok(!pool.calls[0].sql.includes(C));
});

test("Kunde ohne Einträge oder im Papierkorb → nichts", async () => {
  assert.deepEqual(await relatedGroups(fakePool([]), q(`emha:customers:customer:${C}`), { baseUrl: BASE, trashed: new Set() }), []);
  const pool = fakePool([{ id: 1, title: "x", total: "1" }]);
  assert.deepEqual(await relatedGroups(pool, q(`emha:customers:customer:${C}`), { baseUrl: BASE, trashed: new Set([C]) }), []);
  assert.equal(pool.calls.length, 0, "Papierkorb-Kunde: gar nicht erst gefragt");
});

test("Gerät → nur Einträge, die den Namen als ganzes Wort oder Schlagwort tragen; Platzhalter maskiert", async () => {
  const pool = fakePool([
    { id: 1, title: "PC-12 startet nicht", tags: [], updated_at: null },
    { id: 2, title: "PC-123 Drucker", tags: [], updated_at: null },
    { id: 3, title: "Drucker im Empfang", tags: ["pc-12"], updated_at: null },
  ]);
  const [g] = await relatedGroups(pool, q("emha:doku:device:g12", { customer: C, label: "PC-12" }), { baseUrl: BASE, trashed: new Set() });
  assert.deepEqual(g.items.map((i) => i.ref), ["emha:know:entry:1", "emha:know:entry:3"]);
  assert.equal(g.summary, "2 Wissenseinträge");
  const likePool = fakePool([]);
  assert.deepEqual(await relatedGroups(likePool, q("emha:doku:device:g1", { customer: C, label: "50%_x" }), { baseUrl: BASE, trashed: new Set() }), []);
  assert.equal(likePool.calls[0].params[1], "50\\%\\_x", "% und _ sind Zeichen, keine Platzhalter");
  assert.equal(likePool.calls[0].params[0], C);
});

test("Gerät: ohne Kunde, ohne oder mit unbrauchbarem Namen → leer, ohne Abfrage", async () => {
  for (const extra of [{ label: "PC-12" }, { customer: C }, { customer: C, label: "PC" }, { customer: C, label: "1234" }]) {
    const pool = fakePool([{ id: 1, title: "PC-12", tags: [] }]);
    assert.deepEqual(await relatedGroups(pool, q("emha:doku:device:g12", extra), { baseUrl: BASE, trashed: new Set() }), []);
    assert.equal(pool.calls.length, 0, JSON.stringify(extra));
  }
});

test("Wissenseintrag → der Kunde des Eintrags als Bezug (Chip „Verknüpft“ war bei jedem Eintrag leer)", async () => {
  const pool = fakePool([{ id: 5, customer: "Musterbau GmbH", customer_central_id: C }]);
  const groups = await relatedGroups(pool, q("emha:know:entry:5"), { baseUrl: BASE, domain: "example.test", trashed: new Set() });
  assert.equal(groups.length, 1);
  const [g] = groups;
  assert.equal(g.key, "context");
  assert.equal(g.title, "Bezüge");
  assert.equal(g.count, 1);
  assert.equal(g.summary, "Kunde");
  assert.deepEqual(g.items, [{ ref: `emha:customers:customer:${C}`, title: "Musterbau GmbH", url: `https://customers.example.test/?customer=${C}#/kunden/${C}` }]);
  assert.deepEqual(pool.calls[0].params, [5], "Eintrag als Zahl-Parameter, nie im SQL-Text");
  assert.match(pool.calls[0].sql, /FROM entries WHERE id = \$1/);
  // Ohne Namen am Eintrag (nur die Kennung) steht trotzdem ein Wort da.
  const unnamed = await relatedGroups(fakePool([{ id: 5, customer: "", customer_central_id: C }]), q("emha:know:entry:5"), { baseUrl: BASE, domain: "example.test", trashed: new Set() });
  assert.equal(unnamed[0].items[0].title, "Kunde");
});

test("Wissenseintrag ohne zentralen Kunden, unbekannt oder Kunde im Papierkorb → nichts (kein Chip ins Leere)", async () => {
  const opts = { baseUrl: BASE, domain: "example.test", trashed: new Set() };
  assert.deepEqual(await relatedGroups(fakePool([{ id: 5, customer: "Freitext GmbH", customer_central_id: null }]), q("emha:know:entry:5"), opts), [], "Freitext-Kunde hat keine Identität im Stack");
  assert.deepEqual(await relatedGroups(fakePool([]), q("emha:know:entry:999"), opts), [], "Eintrag gibt es nicht");
  const pool = fakePool([{ id: 5, customer: "Alt GmbH", customer_central_id: C }]);
  assert.deepEqual(await relatedGroups(pool, q("emha:know:entry:5"), { ...opts, trashed: new Set([C]) }), [], "Kunde im Papierkorb");
});

test("Wissenseintrag: die Tickets nennt tickets selbst (kein Doppel hier), Ticket und andere Typen beantwortet know nicht", async () => {
  const pool = fakePool([{ id: 1, customer: "X", customer_central_id: C }]);
  const [g] = await relatedGroups(pool, q("emha:know:entry:1"), { baseUrl: BASE, domain: "example.test", trashed: new Set() });
  assert.ok(!/ticket/i.test(`${g.key} ${g.title}`), "keine Ticket-Gruppe von know");
  for (const ref of ["emha:tickets:ticket:1", "emha:doku:location:1"]) {
    assert.deepEqual(await relatedGroups(fakePool([]), q(ref), { baseUrl: BASE, domain: "example.test", trashed: new Set() }), []);
  }
});

test("deviceNameMatches / usableDeviceLabel", () => {
  assert.ok(deviceNameMatches({ title: "Server SRV01: Backup", tags: [] }, "srv01"));
  assert.ok(!deviceNameMatches({ title: "SRV011 Backup", tags: [] }, "SRV01"));
  assert.ok(deviceNameMatches({ title: "x", tags: ["Empfangs-PC"] }, "empfangs-pc"));
  assert.ok(!deviceNameMatches({ title: "x", tags: null }, "PC-1"));
  assert.ok(usableDeviceLabel("PC-12"));
  assert.ok(!usableDeviceLabel("PC"));
  assert.ok(!usableDeviceLabel("4711"));
  assert.ok(!usableDeviceLabel(null));
});

test("mayRead: admins immer; sonst tool-know UND „Einträge lesen“; gesperrte Rechte, kein Aufrufer → nein", async () => {
  const perms = (set, source = "rollen") => ({ permissionsFor: async () => ({ source, permissions: new Set(set) }), isLocked: (a) => a.source === "gesperrt" });
  assert.equal(await mayRead("a", ["admins"], perms([])), true);
  assert.equal(await mayRead("a", ["tool-know"], perms(["know.lesen"])), true);
  assert.equal(await mayRead("a", ["tool-know"], perms([])), false);
  assert.equal(await mayRead("a", ["tool-lookup"], perms(["know.lesen"])), false, "ohne App-Zugang nichts");
  assert.equal(await mayRead("a", ["tool-know"], perms(["know.lesen"], "gesperrt")), false);
  assert.equal(await mayRead("", ["admins"], perms([])), false);
  const throwing = { permissionsFor: async () => { throw new Error("weg"); }, isLocked: () => false };
  assert.equal(await mayRead("a", ["tool-know"], throwing), false);
});
