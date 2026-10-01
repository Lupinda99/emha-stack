// Übergabe aus dem Assistenten (shared/handoff.js): die Adresse einer Ziel-App lesen (nur mit
// gültigem `from`, jedes Feld einzeln geprüft) und den Hinweis „Vorbefüllt aus …“ bauen.
// Ohne node_modules (nacktes node-Image der CI), der Hinweis gegen eine kleine DOM-Attrappe.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./handoff.js");

test("read: ohne from wird nichts übernommen (bestehende Deep-Links mit ?title= oder ?customer= bleiben unberührt)", () => {
  assert.deepEqual(H.read("?title=Drucker&customer=abc12345", ""), { from: null, values: {} });
  assert.deepEqual(H.read("", ""), { from: null, values: {} });
});

test("read: from, title, text, customer, device, ticket aus der Query", () => {
  const r = H.read("?from=tickets%3AT-1035&title=Drucker%20offline&text=Treiber%20neu&customer=0b9a5c1e-1111-4222-8333-444455556666&device=g12&ticket=1035", "");
  assert.deepEqual(r.from, { app: "tickets", ref: "T-1035" });
  assert.deepEqual(r.values, { title: "Drucker offline", text: "Treiber neu", customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12", ticket: "1035" });
});

test("read: die Query steht auch hinter der Hash-Route, sie gewinnt bei Überschneidung", () => {
  const r = H.read("?from=doku&title=Alt", "#/new?title=Neu&customer=abc12345");
  assert.equal(r.from.app, "doku");
  assert.equal(r.values.title, "Neu");
  assert.equal(r.values.customer, "abc12345");
  assert.deepEqual(H.read("", "#/runs/new?from=assistant&title=X").values, { title: "X" });
});

test("read: unbekannte Felder, falsche Muster und zu lange Werte fallen einzeln weg", () => {
  const r = H.read("?from=doku&title=ok&evil=1&customer=a%20b&device=x7&ticket=12a&text=" + "x".repeat(601), "");
  assert.deepEqual(r.values, { title: "ok" });
  assert.equal(H.read("?from=doku&title=" + "x".repeat(201), "").values.title, undefined);
  assert.equal(H.read("?from=doku&title=" + "x".repeat(200), "").values.title.length, 200);
});

test("read: Zeilenumbrüche und Steuerzeichen werden zu Leerzeichen, strenge Felder lehnen sie ab", () => {
  const r = H.read("?from=doku&title=Zeile%201%0D%0AZeile%202%09Ende&customer=abc%0A123", "");
  assert.equal(r.values.title, "Zeile 1 Zeile 2 Ende");
  assert.equal(r.values.customer, undefined);
});

test("read: ein ungültiges from deaktiviert die ganze Übernahme", () => {
  for (const from of ["", "a", "Tickets", "x y", "<b>x</b>", "tickets:" + "a".repeat(41), "tickets:a b"]) {
    assert.deepEqual(H.read("?title=X&from=" + encodeURIComponent(from), ""), { from: null, values: {} }, from);
  }
});

test("read: kaputte Prozentkodierung wirft nicht", () => {
  assert.deepEqual(H.read("?from=doku&title=%E0%A4%A", "").from, { app: "doku", ref: "" });
});

test("sourceLabel: Anzeigename der App plus Bezug; der Assistent heißt „dem Assistenten“", () => {
  const appName = (slug) => ({ tickets: "Service Desk", doku: "Dokumentation" }[slug] || slug);
  assert.equal(H.sourceLabel({ app: "tickets", ref: "T-1035" }, appName), "Service Desk · T-1035");
  assert.equal(H.sourceLabel({ app: "doku", ref: "" }, appName), "Dokumentation");
  assert.equal(H.sourceLabel({ app: "assistant", ref: "" }, appName), "dem Assistenten");
  assert.equal(H.sourceLabel({ app: "know", ref: "" }), "know", "ohne appName der Slug");
});

// --- Hinweis gegen eine DOM-Attrappe -------------------------------------------------------------
function fakeDoc() {
  const make = (tag) => ({
    tag, className: "", attrs: {}, children: [], parent: null,
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    append(...nodes) { for (const n of nodes) { if (typeof n === "string") this.children.push({ text: n }); else { n.parent = this; this.children.push(n); } } },
    get textContent() { return this.children.map((c) => (c.text !== undefined ? c.text : c.textContent)).join(""); },
    set textContent(v) { this.children = [{ text: String(v) }]; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
  });
  const doc = { created: [], createElement(tag) { const e = make(tag); doc.created.push(e); return e; } };
  const anchor = make("div");
  anchor.before = function (node) { node.parent = anchor.parent; anchor.parent.children.splice(anchor.parent.children.indexOf(anchor), 0, node); };
  const host = make("section");
  anchor.parent = host;
  host.children.push(anchor);
  return { doc, anchor, host };
}

test("showNotice: ein callout mit role=status vor dem Anker, Text per textContent, kein Markup aus der Adresse", () => {
  const { doc, anchor, host } = fakeDoc();
  const node = H.showNotice({ app: "tickets", ref: "T-1035" }, anchor, { doc, appName: () => "Service Desk" });
  assert.equal(node.className, "callout");
  assert.equal(node.getAttribute("role"), "status");
  assert.equal(node.getAttribute("data-handoff-notice"), "");
  assert.equal(host.children[0], node, "steht vor dem Anker");
  assert.match(node.textContent, /^Vorbefüllt aus Service Desk · T-1035\./);
  assert.match(node.textContent, /gespeichert wird erst mit deinem Klick/i);
  const strong = node.children.find((c) => c.tag === "strong");
  assert.equal(strong.textContent, "Service Desk · T-1035");
});

test("showNotice ersetzt einen früheren Hinweis, statt zu stapeln", () => {
  const { doc, anchor, host } = fakeDoc();
  const first = H.showNotice({ app: "doku", ref: "" }, anchor, { doc, appName: (s) => s });
  const second = H.showNotice({ app: "know", ref: "" }, anchor, { doc, appName: (s) => s });
  assert.equal(host.children.filter((c) => c.getAttribute && c.getAttribute("data-handoff-notice") !== undefined).length, 1);
  assert.notEqual(first, second);
});

test("showNotice ohne Herkunft oder Anker tut nichts", () => {
  const { doc, anchor } = fakeDoc();
  assert.equal(H.showNotice(null, anchor, { doc }), null);
  assert.equal(H.showNotice({ app: "doku", ref: "" }, null, { doc }), null);
});

// --- Nachbesserungen aus dem Review (Sicherheit) -------------------------------------------------------
test("read: nur bekannte Apps (und „assistant“) als Herkunft — Datumswerte und Fremdwörter aktivieren nichts", () => {
  for (const from of ["2026-09-01", "evil", "evil:x", "heute"]) assert.deepEqual(H.read("?title=X&from=" + from, ""), { from: null, values: {} }, from);
  for (const from of ["doku", "assistant", "tickets:T-1", "know"]) assert.equal(H.read("?from=" + from, "").from.app, from.split(":")[0]);
});

test("read: Bidi- und Nullbreiten-Zeichen werden entfernt", () => {
  const rlo = encodeURIComponent(String.fromCharCode(0x202e));
  const zw = encodeURIComponent(String.fromCharCode(0x200b));
  assert.equal(H.read(`?from=doku&title=abc${rlo}gpj.exe`, "").values.title, "abcgpj.exe");
  assert.equal(H.read(`?from=doku&title=a${zw}b`, "").values.title, "ab");
});

test("urlAfterConsume: from und die Übergabe-Felder verschwinden, Kunde und Hash-Route bleiben", () => {
  assert.equal(H.urlAfterConsume("/", "?from=tickets%3AT-1&title=X&text=Y&customer=abc12345&ticket=1", ""), "/?customer=abc12345");
  assert.equal(H.urlAfterConsume("/", "?from=doku&title=X", ""), "/");
  assert.equal(H.urlAfterConsume("/", "", "#/runs/new?from=doku&title=X&customer=abc12345&device=g1"), "/#/runs/new?customer=abc12345");
  assert.equal(H.urlAfterConsume("/", "?other=1&from=doku", "#/runs/new?from=doku"), "/?other=1#/runs/new");
  assert.equal(H.urlAfterConsume("/x", "?other=1", "#/a"), "/x?other=1#/a", "ohne Übergabe unverändert");
});

test("consume: ersetzt die Adresse per replaceState, ohne Verlauf anzulegen", () => {
  const calls = [];
  const loc = { pathname: "/", search: "?from=doku&title=X", hash: "" };
  H.consume(loc, { replaceState: (...args) => calls.push(args) });
  assert.deepEqual(calls, [[null, "", "/"]]);
  const none = [];
  H.consume({ pathname: "/", search: "?a=1", hash: "" }, { replaceState: (...args) => none.push(args) });
  assert.deepEqual(none, [], "ohne Übergabe wird die Adresse nicht angefasst");
});

// --- Paket rmm-im-ticket (D4): action= für „Aus dem Ticket handeln“ ---------------------------------
test("read: action (kleingeschriebener Aktionsname) kommt mit, andere Schreibweisen fallen weg", () => {
  assert.equal(H.read("?from=tickets%3AT-1042&ticket=17&device=g12&action=reboot", "").values.action, "reboot");
  assert.equal(H.read("?from=tickets%3AT-1042&action=run-script", "").values.action, "run-script");
  for (const bad of ["Reboot", "re boot", "1abc", "a", "x".repeat(26), "re_boot", "reboot%0Aevil", "../x"]) {
    assert.equal("action" in H.read("?from=tickets%3AT-1042&action=" + bad, "").values, false, bad);
  }
});

test("read: ohne gültiges from wird auch action nicht gelesen", () => {
  assert.deepEqual(H.read("?action=reboot", ""), { from: null, values: {} });
});

test("urlAfterConsume: action verschwindet mit den übrigen Übergabe-Feldern", () => {
  assert.equal(H.urlAfterConsume("/", "?from=tickets%3AT-1&ticket=1&device=g1&action=reboot&customer=abc12345", ""), "/?customer=abc12345");
});
