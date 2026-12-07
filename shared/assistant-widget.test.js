// Übergabe-Karte des Assistenten (shared/assistant-widget.js, Paket P5): die Ziel-URL einer
// Übergabe wird im Browser noch einmal geprüft, die Karte sagt in Worten, WELCHE App sie öffnet,
// und ein Klick auf „Weiter in …" öffnet im selben Tab. Ohne node_modules, gegen eine kleine
// DOM-Attrappe (das Skript exportiert seine reinen Teile, wenn es kein document gibt).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const W = require("./assistant-widget.js");

const LOC = { protocol: "https:", hostname: "tickets.example.org" };
const NAMES = { know: "Wissen", labels: "Etiketten", tickets: "Service Desk" };
const appName = (slug) => NAMES[slug] || slug;

// --- URL-Prüfung ----------------------------------------------------------------------------------
test("isSafeHandoffUrl: eine Stack-App derselben Basisdomain ist erlaubt", () => {
  const r = W.isSafeHandoffUrl("https://know.example.org/?title=Drucker&from=tickets%3AT-1", LOC);
  assert.equal(r.ok, true);
  assert.equal(r.app, "know");
  assert.equal(W.isSafeHandoffUrl("https://runbooks.example.org/#/runs/new?from=doku", LOC).ok, true);
});

test("isSafeHandoffUrl: fremde Hosts, falsches Schema, Anmeldedaten, Port und unbekannte Apps werden abgelehnt", () => {
  const bad = [
    "https://know.evil.example/", "https://know.example.org.evil.example/", "https://evil.example.org/",
    "http://know.example.org/", "javascript:void(0)", "data:text/html,x", "//know.example.org/", "/relativ",
    "https://user:pw@know.example.org/", "https://know.example.org:8443/", "https://example.org/",
    "https://know.example.org\\@evil.example/", "", null, undefined, 42, {},
    "https://know.example.org/?" + "x".repeat(2600),
  ];
  for (const u of bad) assert.equal(W.isSafeHandoffUrl(u, LOC).ok, false, String(u).slice(0, 60));
});

test("isSafeHandoffUrl: ohne Unterdomäne (localhost, Apex) gibt es keine Basisdomain, also keine Übergabe", () => {
  assert.equal(W.isSafeHandoffUrl("https://know.localhost/", { protocol: "https:", hostname: "localhost" }).ok, false);
  assert.equal(W.isSafeHandoffUrl("https://know.org/", { protocol: "https:", hostname: "example.org" }).ok, false);
});

test("describeTarget: Host und Pfad, Parameter gekürzt (steht aufklappbar in der Karte)", () => {
  assert.equal(W.describeTarget("https://know.example.org/?title=a"), "know.example.org/?title=a");
  assert.ok(W.describeTarget("https://know.example.org/?title=" + "x".repeat(500)).length <= 140);
});

// --- Kein Katalog aus dem Browser (Welle A) ------------------------------------------------------
test("Das Widget schickt keinen Sammel-Katalog mehr mit (den holt der Server der App selbst)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "assistant-widget.js"), "utf8");
  const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /assistantCatalog/);
  assert.doesNotMatch(code, /\/api\/console\/assistant-catalog/);
  assert.equal(W.catalogForRequest, undefined);
});

// --- Karte gegen eine DOM-Attrappe ---------------------------------------------------------------
function fakeDoc() {
  const created = [];
  const make = (tag) => {
    const el = {
      tag, className: "", attrs: {}, children: [], handlers: {}, disabled: false,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      append(...nodes) { for (const n of nodes) this.children.push(typeof n === "string" ? { text: n } : n); },
      appendChild(n) { this.children.push(n); return n; },
      addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); },
      click() { for (const fn of this.handlers.click || []) fn({ preventDefault() {} }); },
      get textContent() { return this.children.map((c) => (c.text !== undefined ? c.text : c.textContent)).join(""); },
      set textContent(v) { this.children = [{ text: String(v) }]; },
    };
    created.push(el);
    return el;
  };
  return { createElement: make, created };
}
function walk(node, fn) {
  fn(node);
  for (const c of node.children || []) if (c.tag) walk(c, fn);
}
const findAll = (root, pred) => { const out = []; walk(root, (n) => pred(n) && out.push(n)); return out; };

const HANDOFF = {
  understood: true, kind: "handoff", app: "know", action: "know.create_entry",
  title: "Wissenseintrag anlegen", description: "Legt aus der Lösung einen Wissenseintrag an.",
  params: { title: "Drucker offline", text: "Treiber neu installieren", customer: "0b9a5c1e-1111-4222-8333-444455556666" },
  url: "https://know.example.org/?title=Drucker%20offline&from=tickets%3AT-1",
};

test("buildHandoffCard: sagt in Worten, welche App sich öffnet, und trägt den Knopf „Weiter in …“", () => {
  const doc = fakeDoc();
  const card = W.buildHandoffCard(doc, HANDOFF, { appName, onOpen() {}, onCancel() {} });
  const text = card.textContent;
  assert.match(text, /Öffnet Wissen/);
  assert.match(text, /Wissenseintrag anlegen/);
  assert.match(text, /Legt aus der Lösung einen Wissenseintrag an\./);
  const buttons = findAll(card, (n) => n.tag === "button");
  assert.deepEqual(buttons.map((b) => b.textContent), ["Verwerfen", "Weiter in Wissen"]);
  assert.match(card.className, /ops-assistant-proposal/);
  assert.match(card.className, /ops-assistant-handoff/);
  assert.ok(findAll(card, (n) => /ops-assistant-risk/.test(n.className)).length === 1, "die Absicht steht als Wort in der Risikozeile");
});

test("buildHandoffCard: Klick auf „Weiter in …“ öffnet die URL, „Verwerfen“ öffnet nichts", () => {
  const doc = fakeDoc();
  const opened = [];
  let cancelled = 0;
  const card = W.buildHandoffCard(doc, HANDOFF, { appName, onOpen: (u) => opened.push(u), onCancel: () => { cancelled++; } });
  const [cancel, go] = findAll(card, (n) => n.tag === "button");
  cancel.click();
  assert.deepEqual(opened, []);
  assert.equal(cancelled, 1);
  go.click();
  assert.deepEqual(opened, [HANDOFF.url]);
});

test("buildHandoffCard: Text aus dem Modell wird nie als Markup gesetzt (kein innerHTML)", () => {
  const doc = fakeDoc();
  const evil = { ...HANDOFF, title: "<img src=x onerror=boom()>", description: "<script>boom()</script>", params: { title: "<b>x</b>" } };
  const card = W.buildHandoffCard(doc, evil, { appName, onOpen() {}, onCancel() {} });
  for (const el of doc.created) assert.equal("innerHTML" in el, false, `${el.tag}: innerHTML gesetzt`);
  assert.match(card.textContent, /<script>boom\(\)<\/script>/, "steht als Text da");
});

test("buildHandoffCard: Parameter stehen aufklappbar in der Karte, Geheimnis-artige Namen maskiert", () => {
  const doc = fakeDoc();
  const card = W.buildHandoffCard(doc, { ...HANDOFF, params: { title: "t", token: "geheim" } }, { appName, onOpen() {}, onCancel() {} });
  const pre = findAll(card, (n) => n.tag === "pre")[0];
  assert.ok(pre, "Parameter-Block vorhanden");
  assert.match(pre.textContent, /"title": "t"/);
  assert.doesNotMatch(pre.textContent, /geheim/);
  assert.match(pre.textContent, /••••••/);
});

// --- Live-Check 2026-10-02: ehrliche Karte, lesbarer Text, Beispiele aus dem geöffneten Ticket ------
test("buildHandoffCard: nennt genau die vorbefüllten Felder und den Hinweis des Servers", () => {
  const doc = fakeDoc();
  const opts = { appName, onOpen() {}, onCancel() {} };
  const card = W.buildHandoffCard(doc, { ...HANDOFF, prefilled: ["Titel", "Gerät"], notice: "Kunde „X“ habe ich nicht zugeordnet – bitte im Formular wählen." }, opts);
  assert.match(card.textContent, /Vorbefüllt: Titel, Gerät/);
  assert.match(card.textContent, /bitte im Formular wählen/);
  assert.match(W.buildHandoffCard(doc, { ...HANDOFF, prefilled: [] }, opts).textContent, /Nichts vorbefüllt/);
  const junk = W.buildHandoffCard(doc, { ...HANDOFF, prefilled: [5, "x".repeat(80), "Titel\nZweite"] , notice: 7 }, opts).textContent;
  assert.match(junk, /Nichts vorbefüllt/);
  assert.doesNotMatch(junk, /xxxx|Zweite/);
  assert.doesNotMatch(W.buildHandoffCard(doc, HANDOFF, opts).textContent, /Vorbefüllt|Nichts vorbefüllt/, "ältere Server ohne Angabe: keine Behauptung");
});

test("appendRichText: **fett** und Überschriften ohne Sternchen, nur Stack-Adressen werden Links", () => {
  const doc = fakeDoc();
  const box = doc.createElement("div");
  const know = "https://know.example.org/?title=Drucker&from=tickets%3AT-1";
  W.appendRichText(doc, box, `## Symptom\n**Drucker** druckt nicht.\nIm Wissen anlegen: ${know}.\nFremd: https://evil.example/x und javascript:void(0)`, LOC);
  assert.deepEqual(findAll(box, (n) => n.tag === "strong").map((n) => n.textContent), ["Symptom", "Drucker"]);
  const links = findAll(box, (n) => n.tag === "a");
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, know, "Satzzeichen am Ende gehört nicht zur Adresse");
  assert.equal(links[0].textContent, W.describeTarget(know));
  assert.match(box.textContent, /Fremd: https:\/\/evil\.example\/x und javascript:void\(0\)/);
  assert.doesNotMatch(box.textContent, /\*\*|##/);
  assert.match(box.textContent, /\n/, "Zeilen bleiben Zeilen (pre-wrap)");
  for (const el of doc.created) assert.equal("innerHTML" in el, false, `${el.tag}: innerHTML gesetzt`);
  const plain = doc.createElement("div");
  W.appendRichText(doc, plain, "<b>kein Markup</b> 2 * 3 = 6", LOC);
  assert.equal(plain.textContent, "<b>kein Markup</b> 2 * 3 = 6");
});

test("fillExamples: Platzhalter aus dem Seitenkontext; ohne gültigen Wert fällt das Beispiel weg", () => {
  const ex = ["Fasse {ticket} zusammen", "Ähnliche Tickets zu „Drucker“", "Lege einen Wissenseintrag aus {ticket} an"];
  assert.deepEqual(W.fillExamples(ex, { ticket: "T-1021" }), ["Fasse T-1021 zusammen", "Ähnliche Tickets zu „Drucker“", "Lege einen Wissenseintrag aus T-1021 an"]);
  assert.deepEqual(W.fillExamples(ex, undefined), ["Ähnliche Tickets zu „Drucker“"]);
  for (const ticket of ["T-1\n<b>", 5, "x".repeat(41), "", null]) assert.deepEqual(W.fillExamples(ex, { ticket }), ["Ähnliche Tickets zu „Drucker“"], String(ticket));
  assert.equal(W.fillExamples(Array(10).fill("a"), {}).length, 6);
  assert.deepEqual(W.fillExamples(null, {}), []);
});

// --- Nachzug W4 C1/C3: Kopf-Kunde und Suchtreffer ---------------------------------------------------
test("headerCustomerId: nur die zentrale Kennung des Kopf-Kunden, sonst null", () => {
  const id = "aaaaaaaa-0000-4000-8000-00000000000a";
  assert.equal(W.headerCustomerId({ id, name: "A", number: "1" }), id);
  assert.equal(W.headerCustomerId({ id: "<script>" }), null);
  assert.equal(W.headerCustomerId({ id: 5 }), null);
  assert.equal(W.headerCustomerId(null), null);
});

test("buildSearchResult: Treffer als Links nur auf Pfade dieser Seite", () => {
  const made = [];
  const node = (tag) => {
    const n = { tag, attrs: {}, children: [], textContent: "", setAttribute(k, v) { n.attrs[k] = v; }, append(...c) { n.children.push(...c); } };
    made.push(n);
    return n;
  };
  const doc = { createElement: node };
  const parent = node("div");
  W.buildSearchResult(doc, parent, {
    description: "Treffer für „sw“:",
    results: [
      { type: "Rack-Gerät", label: "sw-core-01", customerName: "Kunde A", link: "/kunden/1" },
      { label: "fremd", link: "//fremd.example/x" },
      { label: "js", link: "javascript:void(0)" },
    ],
  });
  const links = made.filter((n) => n.tag === "a");
  assert.deepEqual(links.map((a) => a.attrs.href), ["/kunden/1"]);
  assert.equal(links[0].textContent, "sw-core-01");
});
