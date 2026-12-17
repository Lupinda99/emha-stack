// shared/dialog.js: Seitenpanel ohne Sperre – stackDialog.open(inhalt, { drawer: true }) (AX-06 Rest, Design-Welle 3).
// Verhalten im Kleinst-DOM (ohne node_modules, nacktes node der CI): kein aria-modal, keine Fokusfalle, Hintergrund
// bleibt bedienbar, Esc im Panel schließt, Fokusrückgabe an den Öffner nur, wenn der Fokus im Panel stand;
// inPlace hält ein vorhandenes Element (know-Assistent) samt Inhalt.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// --- Kleinst-DOM ---------------------------------------------------------------------------------------------------
function makeDom() {
  const docListeners = [];
  const doc = { activeElement: null, body: null, documentElement: null };
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.nodeType = 1;
      this.attrs = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = [];
      this.hidden = false;
      this.textContent = "";
      const cls = new Set();
      this.classList = {
        add: (...c) => c.forEach((x) => cls.add(x)),
        remove: (...c) => c.forEach((x) => cls.delete(x)),
        contains: (c) => cls.has(c),
        toString: () => [...cls].join(" "),
      };
      Object.defineProperty(this, "className", { get: () => [...cls].join(" "), set: (v) => { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => cls.add(x)); } });
    }
    get id() { return this.attrs.id || ""; }
    set id(v) { this.attrs.id = String(v); }
    set innerHTML(_) { throw new Error("Kleinst-DOM: innerHTML nicht nachgebaut – Element übergeben"); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return k in this.attrs; }
    appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; }
    append(...cs) { cs.forEach((c) => this.appendChild(c)); }
    prepend(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.unshift(c); }
    remove() { if (!this.parentNode) return; const p = this.parentNode; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    get isConnected() { return doc.documentElement.contains(this); }
    get offsetParent() { for (let x = this; x; x = x.parentNode) if (x.hidden || (x.classList && x.classList.contains("hidden"))) return null; return this.isConnected ? doc.body : null; }
    descendants() { const out = []; const walk = (e) => e.children.forEach((c) => { out.push(c); walk(c); }); walk(this); return out; }
    matches(sel) { return matches(this, sel); }
    querySelectorAll(sel) { return this.descendants().filter((e) => matches(e, sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (matches(x, sel)) return x; return null; }
    addEventListener(t, fn) { this.listeners.push({ t, fn }); }
    removeEventListener(t, fn) { this.listeners = this.listeners.filter((l) => !(l.t === t && l.fn === fn)); }
    focus() { doc.activeElement = this; }
  }
  function matches(el, sel) {
    if (sel.includes("a[href], button:not([disabled])")) {
      const t = el.tagName;
      if (el.hasAttribute("disabled")) return false;
      return (t === "A" && el.hasAttribute("href")) || ["BUTTON", "INPUT", "SELECT", "TEXTAREA"].includes(t) || (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1");
    }
    if (sel.startsWith("input:not([type=hidden])")) {
      return ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) && !el.hasAttribute("disabled") && !el.hasAttribute("readonly") && el.getAttribute("type") !== "hidden";
    }
    if (sel === "[autofocus]") return el.hasAttribute("autofocus");
    if (sel.includes('[role="menu"]')) return el.getAttribute("role") === "menu" || el.classList.contains("more-menu-list");
    if (/^[a-z0-9]+$/.test(sel)) return el.tagName === sel.toUpperCase();
    if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
    return false;
  }
  doc.documentElement = new El("html");
  doc.createElement = (t) => new El(t);
  doc.contains = (n) => doc.documentElement.contains(n);
  doc.getElementById = (id) => doc.documentElement.descendants().find((e) => e.id === id) || null;
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);
  doc.addEventListener = (t, fn, capture) => docListeners.push({ t, fn, capture: capture === true || (capture && capture.capture) });
  doc.removeEventListener = (t, fn) => { const i = docListeners.findIndex((l) => l.t === t && l.fn === fn); if (i >= 0) docListeners.splice(i, 1); };
  // Taste auf dem fokussierten Element: erst Erfassungs-Zuhörer am Dokument, dann Blasen vom Ziel aufwärts.
  function press(key, opts = {}) {
    const target = doc.activeElement || doc.body;
    let stopped = false;
    const ev = { key, shiftKey: !!opts.shift, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
    for (const l of docListeners.filter((x) => x.t === "keydown" && x.capture)) { l.fn(ev); if (stopped) return ev; }
    for (let x = target; x && x.nodeType === 1; x = x.parentNode) {
      for (const l of x.listeners.filter((y) => y.t === "keydown")) l.fn(ev);
      if (stopped) return ev;
    }
    for (const l of docListeners.filter((x) => x.t === "keydown" && !x.capture)) l.fn(ev);
    return ev;
  }
  const el = (tag, attrs = {}, ...kids) => { const e = new El(tag); for (const [k, v] of Object.entries(attrs)) k === "class" ? (e.className = v) : e.setAttribute(k, v); kids.forEach((k) => e.appendChild(k)); return e; };
  return { doc, El, el, press, docListeners };
}

function load() {
  const dom = makeDom();
  const sandbox = { document: dom.doc, getComputedStyle: () => ({ position: "" }), setTimeout, clearTimeout, console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "dialog.js"), "utf8"), sandbox, { filename: "dialog.js" });
  // body erst nach dem Laden: dialog.js legt die Toast-Ablage dann nicht sofort an (DOMContentLoaded-Zweig).
  dom.doc.body = dom.el("body");
  dom.doc.documentElement.appendChild(dom.doc.body);
  return { ...dom, D: sandbox.stackDialog };
}

// Seite mit Öffner-Knopf und einem Knopf im Hintergrund; Panel-Inhalt mit Überschrift, Feld und Knopf.
function page() {
  const env = load();
  const { el, doc } = env;
  const opener = el("button", { id: "opener" });
  const other = el("button", { id: "other" });
  doc.body.append(opener, other);
  opener.focus();
  const content = () => el("div", { class: "sidepanel-body" }, el("h2", {}), el("input", { id: "f-name" }), el("button", { id: "p-save" }));
  return { ...env, opener, other, content };
}

test("drawer: role=dialog ohne aria-modal, Name aus der Überschrift, kein Hintergrund, keine Falle", () => {
  const { D, doc, opener, content, docListeners } = page();
  const before = docListeners.filter((l) => l.t === "keydown").length;
  const p = D.open(content(), { drawer: true });
  assert.equal(p.tagName, "ASIDE");
  assert.equal(p.className, "sidepanel is-drawer");
  assert.equal(p.getAttribute("role"), "dialog");
  assert.equal(p.getAttribute("aria-modal"), null, "nicht modal");
  const h2 = p.querySelector("h2");
  assert.ok(h2.id && p.getAttribute("aria-labelledby") === h2.id);
  assert.equal(p.parentNode, doc.body, "direkt im body, ohne .overlay davor");
  assert.equal(doc.body.querySelector(".overlay"), null);
  assert.equal(D.isOpen(), false, "keine Fokusfalle aktiv");
  assert.equal(docListeners.filter((l) => l.t === "keydown").length, before, "kein Tasten-Zuhörer am Dokument");
  assert.equal(doc.activeElement.id, "f-name", "Fokus ins erste Feld");
  assert.equal(p.card, p);
  assert.ok(opener.isConnected);
});

test("drawer: Hintergrund bleibt bedienbar – Tab am Ende und Fokus in der Seite werden nicht zurückgeholt", () => {
  const { D, doc, other, content, press } = page();
  const p = D.open(content(), { drawer: true });
  p.querySelector("button").focus();
  const ev = press("Tab");
  assert.equal(ev.defaultPrevented, false, "Tab läuft aus dem Panel hinaus");
  other.focus();
  press("Tab");
  assert.equal(doc.activeElement, other, "kein Zurückholen ins Panel");
  assert.ok(p.isConnected, "Panel bleibt offen");
});

test("drawer: Esc im Panel schließt (onClose „escape“) und gibt den Fokus an den Öffner zurück", () => {
  const { D, doc, opener, content, press } = page();
  const reasons = [];
  const p = D.open(content(), { drawer: true, onClose: (r) => reasons.push(r) });
  const ev = press("Escape");
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(reasons, ["escape"]);
  assert.equal(p.isConnected, false, "entfernt");
  assert.equal(doc.activeElement, opener);
});

test("drawer: Esc in der Seite gehört der Seite; Schließen ohne Fokus im Panel reißt den Fokus nicht zurück", () => {
  const { D, doc, other, content, press } = page();
  const p = D.open(content(), { drawer: true });
  other.focus();
  const ev = press("Escape");
  assert.equal(ev.defaultPrevented, false);
  assert.ok(p.isConnected, "Panel bleibt offen");
  p.close();
  assert.equal(p.isConnected, false);
  assert.equal(doc.activeElement, other, "Fokus bleibt, wo gearbeitet wird");
});

test("drawer: Vorschlagsliste im Panel fängt Esc zuerst ab (defaultPrevented) – Panel bleibt offen", () => {
  const { D, content, press, doc } = page();
  const p = D.open(content(), { drawer: true });
  doc.activeElement.addEventListener("keydown", (e) => { if (e.key === "Escape") e.preventDefault(); });
  press("Escape");
  assert.ok(p.isConnected);
});

test("drawer: beforeClose hält offen, force schließt; remove() und closeAll schließen ebenfalls", () => {
  const { D, content } = page();
  let dirty = true;
  const p = D.open(content(), { drawer: true, beforeClose: () => !dirty });
  assert.equal(p.close("close"), false);
  assert.ok(p.isConnected);
  assert.equal(p.close("close", { force: true }), true);
  assert.equal(p.isConnected, false);
  const q = D.open(content(), { drawer: true });
  q.remove();
  assert.equal(q.isConnected, false);
  dirty = false;
  const reasons = [];
  const r = D.open(content(), { drawer: true, onClose: (x) => reasons.push(x) });
  D.closeAll();
  assert.equal(r.isConnected, false);
  assert.deepEqual(reasons, ["route"]);
});

test("drawer inPlace: vorhandenes Element wird das Panel, Schließen versteckt nur, Inhalt bleibt, zweites open gibt es zurück", () => {
  const { D, el, doc, opener, press } = page();
  const msgs = el("div", { id: "assistant-messages" });
  const input = el("input", { id: "assistant-input" });
  const panel = el("div", { id: "assistant-panel", class: "assistant-panel hidden", "aria-label": "KI-Assistent" }, msgs, input);
  doc.body.appendChild(panel);
  const p = D.open(panel, { drawer: true, inPlace: true });
  assert.equal(p, panel);
  assert.equal(panel.classList.contains("hidden"), false, "sichtbar");
  assert.equal(panel.hidden, false);
  assert.equal(panel.getAttribute("role"), "dialog");
  assert.equal(panel.getAttribute("aria-modal"), null);
  assert.equal(panel.getAttribute("aria-label"), "KI-Assistent", "vorhandener Name bleibt");
  assert.equal(doc.activeElement, input);
  msgs.appendChild(el("p", { class: "assistant-msg" }));
  assert.equal(D.open(panel, { drawer: true, inPlace: true }), panel, "schon offen: dasselbe Panel");
  press("Escape");
  assert.ok(panel.isConnected, "bleibt im Dokument");
  assert.equal(panel.hidden, true);
  assert.equal(panel.classList.contains("hidden"), true, "Klasse wie vorher");
  assert.equal(doc.activeElement, opener);
  D.open(panel, { drawer: true, inPlace: true });
  assert.equal(msgs.children.length, 1, "Verlauf bleibt zwischen zwei Öffnungen");
  assert.equal(panel.hidden, false);
});

test("drawer: Name über label oder title, wenn keine Überschrift da ist", () => {
  const { D, el } = page();
  const a = D.open(el("div", {}, el("input", {})), { drawer: true, label: "Benutzer bearbeiten" });
  assert.equal(a.getAttribute("aria-label"), "Benutzer bearbeiten");
  const b = D.open(el("div", {}, el("input", {})), { drawer: true, title: "Benutzer anlegen" });
  assert.equal(b.querySelector("h2").textContent, "Benutzer anlegen", "title wird zur Überschrift");
  assert.equal(b.getAttribute("aria-labelledby"), b.querySelector("h2").id);
});

test("modaler Dialog bleibt modal: aria-modal und Fokusfalle wie bisher", () => {
  const { D, content, press, doc } = page();
  const o = D.open(content(), {});
  assert.equal(o.card.getAttribute("aria-modal"), "true");
  assert.equal(D.isOpen(), true);
  o.card.querySelector("button").focus();
  const ev = press("Tab");
  assert.equal(ev.defaultPrevented, true, "Tab bleibt im Dialog");
  assert.equal(doc.activeElement.id, "f-name");
  o.close();
  assert.equal(D.isOpen(), false);
});
