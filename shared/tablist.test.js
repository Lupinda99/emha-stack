// shared/tablist.js: Reiter mit eigener Adresse (WZ-04).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { wireTablist, keyOf, readKey, writeKey, config } = require("./tablist.js");

test("Schlüssel eines Reiters: data-hash, data-tab, data-mode, sonst id ohne „tab-“", () => {
  assert.equal(keyOf({ dataset: { hash: "a", tab: "b" }, id: "tab-c" }), "a");
  assert.equal(keyOf({ dataset: { tab: "b", mode: "m" }, id: "tab-c" }), "b");
  assert.equal(keyOf({ dataset: { mode: "m" }, id: "tab-c" }), "m");
  assert.equal(keyOf({ dataset: {}, id: "tab-passphrase" }), "passphrase");
});

test("hash:true — ganze Ansicht „#/<reiter>“, übrige Parameter bleiben", () => {
  const cfg = config({ hash: true });
  assert.equal(readKey("#/passphrase", cfg), "passphrase");
  assert.equal(readKey("#/passphrase?x=1", cfg), "passphrase");
  assert.equal(readKey("", cfg), null);
  assert.equal(readKey("#", cfg), null);
  assert.equal(readKey("#/%E0", cfg), null, "kaputte Prozentkodierung wirft nicht");
  assert.equal(readKey("#/%", cfg), null);
  assert.equal(writeKey("", "zufall", cfg), "#/zufall");
  assert.equal(writeKey("#/alt?x=1", "neu", cfg), "#/neu?x=1");
});

test("hash:{param} — nur der Parameter, der Pfad der App bleibt; fremde Pfade werden nicht angefasst", () => {
  const cfg = config({ hash: { param: "tab", path: "#/pdf" } });
  assert.equal(readKey("#/pdf?tab=merge", cfg), "merge");
  assert.equal(readKey("#/bild?tab=merge", cfg), null, "andere Ansicht der App");
  assert.equal(writeKey("#/pdf?seite=2", "split", cfg), "#/pdf?seite=2&tab=split");
  const loose = config({ hash: { param: "tab" } });
  assert.equal(readKey("#/irgendwo?tab=x", loose), "x");
  assert.equal(writeKey("#/irgendwo", "y", loose), "#/irgendwo?tab=y");
  assert.equal(config({}), null);
});

test("Klick schreibt die Adresse (replaceState), hashchange und Verdrahten aktivieren den Reiter aus der Adresse", async () => {
  const listeners = {};
  const history = [];
  const loc = { hash: "#/zwei" };
  const root = globalThis;
  root.location = loc;
  root.history = { state: null, replaceState: (s, t, url) => { history.push(url); loc.hash = url; } };
  root.addEventListener = (t, f) => { listeners[t] = f; };
  const mkTab = (key, sel) => {
    const l = {};
    return { dataset: { tab: key }, id: `tab-${key}`, tabIndex: 0, getAttribute: (k) => (k === "aria-selected" ? String(sel) : null), addEventListener: (t, f) => { l[t] = f; }, l };
  };
  const tabs = [mkTab("eins", true), mkTab("zwei", false)];
  const container = { id: "", isConnected: true, querySelectorAll: () => tabs };
  root.document = { getElementById: () => null };
  const activated = [];
  const sources = [];
  wireTablist(container, (t, info) => { activated.push(t.dataset.tab); sources.push(info && info.source); }, { hash: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(activated, ["zwei"], "Adresse beim Laden gewinnt");
  tabs[0].l.click();
  assert.deepEqual(activated, ["zwei", "eins"]);
  assert.equal(history.at(-1), "#/eins", "Klick schreibt die Adresse ohne neuen Verlaufseintrag");
  loc.hash = "#/zwei";
  listeners.hashchange();
  assert.deepEqual(activated, ["zwei", "eins", "zwei"], "hashchange (Link, Zurück) aktiviert den Reiter");
  assert.deepEqual(sources, ["hash", "click", "hash"], "Herkunft: aus der Adresse kein Fokus, beim Klick schon");
  tabs[1].getAttribute = () => "true"; tabs[0].getAttribute = () => "false";
  tabs[0].l.keydown({ key: "Home", preventDefault() {} });
  assert.equal(sources.at(-1), "key");
  loc.hash = "#/%E0";
  assert.doesNotThrow(() => listeners.hashchange(), "kaputte Adresse bricht den Hörer nicht ab");
  loc.hash = "#/gibtsnicht";
  listeners.hashchange();
  assert.equal(activated.length, 4, "unbekannter Schlüssel: der Router der App bleibt zuständig");
  // Ohne Option: kein Hash-Hörer, keine Adresse.
  const before = history.length;
  const plain = [mkTab("a", true), mkTab("b", false)];
  wireTablist({ querySelectorAll: () => plain }, () => {});
  plain[1].l.click();
  assert.equal(history.length, before);
  delete root.location; delete root.history; delete root.addEventListener; delete root.document;
});

test("Parameter-Modus: unbekannter Reiter → Hinweis und Adresse auf den offenen Reiter (Schlussreview W2)", async () => {
  const history = [];
  const notices = [];
  const loc = { hash: "#/pdf?tab=gibtsnicht" };
  const root = globalThis;
  root.location = loc;
  root.history = { state: null, replaceState: (s, t, url) => { history.push(url); loc.hash = url; } };
  root.addEventListener = () => {};
  root.stackDialog = { notice: (m) => notices.push(m) };
  const mkTab = (key, sel, text) => ({ dataset: { op: key, hash: key }, id: `tab-${key}`, textContent: text, tabIndex: 0, getAttribute: (k) => (k === "aria-selected" ? String(sel) : null), addEventListener: () => {} });
  const tabs = [mkTab("merge", true, " Zusammenführen "), mkTab("split", false, "Aufteilen")];
  root.document = { getElementById: () => null };
  const activated = [];
  wireTablist({ id: "pdf-tabs-test", isConnected: true, querySelectorAll: () => tabs }, (t) => activated.push(t.dataset.op), { hash: { param: "tab", path: "#/pdf" } });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(activated, [], "kein Reiterwechsel");
  assert.equal(loc.hash, "#/pdf?tab=merge", "Adresse zeigt den offenen Reiter");
  assert.equal(history.length, 1, "replaceState, kein neuer Verlaufseintrag");
  assert.deepEqual(notices, ["Diesen Reiter gibt es nicht. Du siehst jetzt „Zusammenführen“."]);
  // Fremde Ansicht der App (anderer Pfad): nichts anfassen.
  loc.hash = "#/bilder?tab=gibtsnicht";
  wireTablist({ id: "pdf-tabs-test2", isConnected: true, querySelectorAll: () => tabs }, (t) => activated.push(t.dataset.op), { hash: { param: "tab", path: "#/pdf" } });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(loc.hash, "#/bilder?tab=gibtsnicht");
  assert.equal(notices.length, 1);
  delete root.location; delete root.history; delete root.addEventListener; delete root.document; delete root.stackDialog;
});
