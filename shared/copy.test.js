// shared/copy.js: Kopieren (WZ-03) und Geheimnis aufdecken (DK-13) — gegen eine kleine DOM-Attrappe.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "copy.js"), "utf8");

// Minimale Attrappe: Knopf mit innerHTML/Attributen/Klassen, Dokument mit Live-Region und Ereignissen.
function fakeEl(tag, text = "") {
  const attrs = {};
  const classes = new Set();
  const listeners = {};
  return {
    nodeType: 1, tagName: tag, innerHTML: "", textContent: text, disabled: false, type: "password", value: "",
    setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => (k in attrs ? attrs[k] : null),
    hasAttribute: (k) => k in attrs, removeAttribute(k) { delete attrs[k]; },
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    querySelector(sel) {
      if (sel !== "svg" || !/<svg/.test(this.innerHTML)) return null;
      const el = this;
      return { set outerHTML(html) { el.innerHTML = el.innerHTML.replace(/<svg[\s\S]*?<\/svg>/, html); } };
    },
    addEventListener(t, f) { listeners[t] = f; }, removeEventListener(t) { delete listeners[t]; },
    listeners, attrs,
  };
}
function setup({ clipboard }) {
  const region = { textContent: "" };
  const docListeners = {};
  const errors = [];
  global.document = {
    hidden: false, body: { appendChild() {} }, readyState: "complete",
    getElementById: (id) => (id === "stack-copy-live" ? region : null),
    createElement: () => region, addEventListener(t, f) { docListeners[t] = f; }, removeEventListener(t) { delete docListeners[t]; },
  };
  Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true, writable: true });
  global.stackDialog = { error: (m) => errors.push(m) };
  global.stackIcon = (n) => `<svg data-i="${n}"></svg>`;
  delete require.cache[require.resolve("./copy.js")];
  const mod = require("./copy.js");
  return { mod, region, errors, docListeners };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("stackCopy: schreibt, zeigt Häkchen + „Kopiert“, sagt an und setzt nach der Zeit zurück", async () => {
  let written = null;
  const { mod, region } = setup({ clipboard: { writeText: async (t) => { written = t; } } });
  const btn = fakeEl("BUTTON");
  btn.innerHTML = '<svg data-i="copy"></svg>';
  btn.setAttribute("title", "Kopieren");
  const ok = await mod.stackCopy(btn, "geheim", { ms: 30, announce: "Passwort kopiert" });
  assert.equal(ok, true);
  assert.equal(written, "geheim");
  assert.match(btn.innerHTML, /data-i="check"/);
  assert.match(btn.innerHTML, /<span class="copy-flag" aria-hidden="true"><svg data-i="check"><\/svg>Kopiert<\/span>/, "reiner Zeichenknopf: Marke über dem Knopf");
  assert.equal(btn.classList.contains("is-copied"), true);
  await wait(80);
  assert.equal(region.textContent, "Passwort kopiert");
  assert.equal(btn.innerHTML, '<svg data-i="copy"></svg>', "zurück zum alten Inhalt");
  assert.equal(btn.getAttribute("title"), "Kopieren");
  assert.equal(btn.classList.contains("is-copied"), false);
});

test("chooseFlagSide (W3 Punkt 4): links, wenn frei; sonst rechts; sonst keine Marke – nie über einem Nachbarknopf", () => {
  const { mod } = setup({ clipboard: { writeText: async () => {} } });
  const btn = { left: 200, right: 230, top: 10, bottom: 40 };
  const eye = { left: 166, right: 196, top: 10, bottom: 40 };    // Auge-Knopf links daneben (4 px Abstand)
  const next = { left: 234, right: 264, top: 10, bottom: 40 };   // weiterer Knopf rechts daneben
  const below = { left: 120, right: 330, top: 48, bottom: 80 };  // Zeile darunter: zählt nicht
  assert.deepEqual(mod.chooseFlagSide(btn, 72, [below], { left: 0, right: 1000 }), { side: "left", shift: 0 }, "frei: wie bisher links");
  assert.deepEqual(mod.chooseFlagSide(btn, 72, [eye, below], { left: 0, right: 1000 }), { side: "right", shift: 0 }, "Auge links: rechts");
  assert.deepEqual(mod.chooseFlagSide(btn, 72, [eye, next], { left: 0, right: 1000 }), { side: null, shift: 0 }, "beidseits Knöpfe: keine Marke");
  // Rand: links abgeschnitten → nach rechts geschoben (wie das alte keepInView), sofern dann frei
  assert.deepEqual(mod.chooseFlagSide({ left: 10, right: 40, top: 0, bottom: 30 }, 72, [], { left: 0, right: 375 }), { side: "left", shift: 36 }, "40-72 = -32 → an 4 px");
  // rechter Rand: rechts eingeschoben
  assert.deepEqual(mod.chooseFlagSide({ left: 330, right: 360, top: 0, bottom: 30 }, 72, [{ left: 280, right: 326, top: 0, bottom: 30 }], { left: 0, right: 375 }), { side: null, shift: 0 }, "rechts eingeschoben läge über dem Nachbarn");
  assert.deepEqual(mod.chooseFlagSide({ left: 330, right: 360, top: 0, bottom: 30 }, 44, [{ left: 296, right: 326, top: 0, bottom: 30 }], { left: 0, right: 375 }), { side: "right", shift: -3 }, "330+44 = 374 > 371 → 3 px nach links, Nachbar endet bei 326");
});

test("placeFlag: Marke rechts setzen bzw. entfernen; Nachbarn kommen aus dem Dokument", () => {
  const { mod } = setup({ clipboard: { writeText: async () => {} } });
  const rect = (left, right) => () => ({ left, right, top: 10, bottom: 40, width: right - left, height: 30 });
  const btn = { nodeType: 1, getBoundingClientRect: rect(200, 230), contains: (x) => x === flag, parentElement: null };
  const flag = { style: {}, parentElement: btn, getBoundingClientRect: rect(158, 230), classList: { add(c) { this.c = c; } }, removed: false, remove() { this.removed = true; } };
  const eye = { getBoundingClientRect: rect(166, 196), contains: () => false };
  const other = { getBoundingClientRect: rect(234, 264), contains: () => false };
  let controls = [eye];
  global.document.querySelectorAll = () => controls;
  global.getComputedStyle = () => ({ overflowX: "visible" });
  global.innerWidth = 1000;
  try {
    assert.equal(mod.placeFlag(btn, flag).side, "right");
    assert.equal(flag.style.right, "auto");
    assert.equal(flag.style.left, "0px");
    assert.equal(flag.classList.c, "is-right");
    controls = [eye, other, btn];
    const f2 = { ...flag, style: {}, removed: false };
    assert.equal(mod.placeFlag(btn, f2).side, null);
    assert.equal(f2.removed, true, "keine Marke: Häkchen im Knopf + Ansage reichen");
  } finally {
    delete global.getComputedStyle;
    delete global.innerWidth;
  }
});
test("obstaclesAround: nur der Stapel des Knopfs zählt, Unsichtbares nicht (Review W3 shared)", () => {
  const { mod } = setup({ clipboard: { writeText: async () => {} } });
  const r = (left, right) => () => ({ left, right, top: 10, bottom: 40, width: right - left, height: 30 });
  const pageBtn = { getBoundingClientRect: r(166, 196), contains: () => false };          // Seite hinter dem Dialog
  const hiddenBtn = { getBoundingClientRect: r(166, 196), contains: () => false, checkVisibility: () => false };
  const dialogEye = { getBoundingClientRect: r(166, 196), contains: () => false, checkVisibility: () => true };
  const card = { querySelectorAll: () => [dialogEye, hiddenBtn] };
  global.document.querySelectorAll = () => [pageBtn, dialogEye, hiddenBtn];
  let asked = null;
  const inDialog = { contains: () => false, closest: (sel) => { asked = sel; return card; } };
  const out = mod.obstaclesAround(inDialog);
  assert.match(asked, /\.overlay/);
  assert.equal(out.length, 1, "nur das Auge im selben Dialog; Seite und Unsichtbares fallen weg");
  const onPage = { contains: () => false, closest: () => null };
  assert.equal(mod.obstaclesAround(onPage).length, 2, "ohne Stapel: ganzes Dokument, ohne Unsichtbares");
  global.getComputedStyle = () => ({ visibility: "hidden" });
  try {
    assert.equal(mod.obstaclesAround({ contains: () => false, closest: () => null }).length, 1, "ohne checkVisibility: visibility aus getComputedStyle");
  } finally {
    delete global.getComputedStyle;
  }
});
test("stackCopy: Knopf mit Wort zeigt das Wort „Kopiert“; Wert als Funktion wird erst beim Klick geholt", async () => {
  let written = null;
  const { mod } = setup({ clipboard: { writeText: async (t) => { written = t; } } });
  const btn = fakeEl("BUTTON", "Link kopieren");
  btn.innerHTML = "Link kopieren";
  await mod.stackCopy(btn, async () => "https://x", { ms: 10 });
  assert.equal(written, "https://x");
  assert.match(btn.innerHTML, /<span aria-hidden="true">Kopiert<\/span>/);
  await wait(30);
});

test("stackCopy: Fehler gehen an stackDialog.error mit verständlichem Text; leerer Wert meldet „nichts zu kopieren“", async () => {
  const { mod, errors } = setup({ clipboard: { writeText: async () => { throw Object.assign(new Error("Document is not focused."), { name: "NotAllowedError" }); } } });
  global.document.execCommand = undefined;
  const btn = fakeEl("BUTTON");
  assert.equal(await mod.stackCopy(btn, "x"), false);
  assert.equal(errors[0], mod.TEXT.copyFailed);
  assert.equal(await mod.stackCopy(btn, ""), false);
  assert.equal(errors[1], mod.TEXT.nothing);
  // Ein Ladefehler (Server) wird weitergegeben, nicht als Kopierfehler getarnt.
  const { mod: m2, errors: e2 } = setup({ clipboard: { writeText: async () => {} } });
  assert.equal(await m2.stackCopy(fakeEl("BUTTON"), async () => { throw new Error("Keine Berechtigung für diesen Zugang."); }), false);
  assert.equal(e2[0], "Keine Berechtigung für diesen Zugang.");
  assert.equal(fakeEl("BUTTON").classList.contains("is-copied"), false);
});

test("stackReveal: Eingabefeld — aria-pressed, Titel, nach Ablauf und bei verstecktem Tab wieder maskiert", async () => {
  const { mod, docListeners } = setup({ clipboard: {} });
  const btn = fakeEl("BUTTON");
  const input = fakeEl("INPUT");
  const r = mod.stackReveal(btn, input, { ms: 30 });
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  btn.listeners.click();
  await wait(0);
  assert.equal(input.type, "text");
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.equal(btn.getAttribute("title"), "Verbergen");
  assert.equal(r.shown, true);
  await wait(60);
  assert.equal(input.type, "password", "nach Ablauf wieder maskiert");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  btn.listeners.click();
  await wait(0);
  global.document.hidden = true;
  docListeners.visibilitychange();
  assert.equal(input.type, "password", "Tab im Hintergrund → maskiert");
  r.destroy();
});

test("stackReveal: Textelement mit load() — holt einmal, maskiert mit „••••••••“, Fehler über stackDialog.error", async () => {
  const { mod, errors } = setup({ clipboard: {} });
  let loads = 0;
  const btn = fakeEl("BUTTON");
  const el = fakeEl("SPAN", "••••••••");
  const r = mod.stackReveal(btn, el, { load: async () => { loads++; return "pw-123"; }, ms: 0 });
  await r.show();
  assert.equal(el.textContent, "pw-123");
  assert.equal(el.getAttribute("data-revealed"), "true");
  assert.equal(r.value, "pw-123");
  r.hide();
  assert.equal(el.textContent, mod.MASK);
  await r.show();
  assert.equal(loads, 1, "einmal geholt, danach aus dem Speicher");
  r.destroy();
  const bad = mod.stackReveal(fakeEl("BUTTON"), fakeEl("SPAN"), { load: async () => { throw new Error("Abgelehnt."); } });
  await bad.show();
  assert.equal(bad.shown, false);
  assert.equal(errors[0], "Abgelehnt.");
  bad.destroy();
});

test("stackReveal: load() hält den Fokus (aria-disabled statt disabled), Klicks während des Ladens zählen nicht", async () => {
  setup({ clipboard: {} });
  const mod = require("./copy.js");
  let release;
  let loads = 0;
  const btn = fakeEl("BUTTON");
  const el = fakeEl("SPAN", "••••••••");
  const r = mod.stackReveal(btn, el, { load: () => { loads++; return new Promise((res) => { release = res; }); } });
  btn.listeners.click();
  assert.equal(btn.disabled, false, "nie disabled — der Fokus bliebe sonst nicht auf dem Knopf");
  assert.equal(btn.getAttribute("aria-disabled"), "true");
  btn.listeners.click();
  assert.equal(loads, 1, "Doppelklick lädt nicht zweimal");
  release("pw");
  await wait(0);
  assert.equal(btn.getAttribute("aria-disabled"), null);
  assert.equal(r.shown, true);
  r.destroy();
});

test("stackReveal: Eingabefeld mit load() — Wert kommt ins Feld, undefined lässt den Feldwert, Fehler hält maskiert", async () => {
  const { mod, errors } = setup({ clipboard: {} });
  const input = fakeEl("INPUT");
  let pristine = true;
  let loads = 0;
  const btn = fakeEl("BUTTON");
  const r = mod.stackReveal(btn, input, { ms: 0, load: async () => { loads++; if (!pristine) return undefined; pristine = false; return "gespeichert"; } });
  btn.listeners.click();
  assert.equal(btn.getAttribute("aria-busy"), "true", "während des Ladens beschäftigt");
  await wait(0);
  assert.equal(input.value, "gespeichert");
  assert.equal(input.type, "text");
  assert.equal(r.value, "gespeichert");
  r.hide();
  input.value = "geändert";
  await r.show();
  assert.equal(loads, 2);
  assert.equal(input.value, "geändert", "undefined: Feldwert bleibt");
  r.destroy();
  const badInput = fakeEl("INPUT");
  const bad = mod.stackReveal(fakeEl("BUTTON"), badInput, { load: async () => { throw new Error("Keine Berechtigung."); } });
  await bad.show();
  assert.equal(bad.shown, false);
  assert.equal(badInput.type, "password");
  assert.equal(errors[0], "Keine Berechtigung.");
  bad.destroy();
});

test("stackReveal: tauscht nur das Zeichen, Wort und Name bleiben; fester aria-label bei reinem Zeichenknopf", async () => {
  setup({ clipboard: {} });
  const mod = require("./copy.js");
  const worded = fakeEl("BUTTON", "Anzeigen");
  worded.innerHTML = '<svg data-i="eye"></svg> Anzeigen';
  const r1 = mod.stackReveal(worded, fakeEl("INPUT"));
  assert.equal(worded.getAttribute("aria-label"), null, "sichtbares Wort ist der Name");
  await r1.show();
  assert.equal(worded.innerHTML, '<svg data-i="eye-off"></svg> Anzeigen');
  r1.destroy();
  const iconBtn = fakeEl("BUTTON");
  iconBtn.innerHTML = '<svg data-i="eye"></svg><span class="sr-only"></span>';
  iconBtn.setAttribute("title", "Passwort anzeigen");
  const r2 = mod.stackReveal(iconBtn, fakeEl("INPUT"));
  assert.equal(iconBtn.getAttribute("aria-label"), "Passwort anzeigen");
  await r2.show();
  assert.equal(iconBtn.getAttribute("title"), "Verbergen");
  assert.equal(iconBtn.getAttribute("aria-label"), "Passwort anzeigen", "Name wechselt nicht mit dem Titel");
  assert.match(iconBtn.innerHTML, /<span class="sr-only"><\/span>$/, "übriger Inhalt bleibt");
  r2.destroy();
});

test("stackReveal: ein einziger visibilitychange-Hörer, abgelöste Knöpfe fallen heraus", async () => {
  const { mod, docListeners } = setup({ clipboard: {} });
  let adds = 0;
  const orig = global.document.addEventListener;
  global.document.addEventListener = (t, f) => { if (t === "visibilitychange") adds++; orig(t, f); };
  const btns = [];
  for (let i = 0; i < 5; i++) {
    const b = fakeEl("BUTTON");
    btns.push(b);
    mod.stackReveal(b, fakeEl("INPUT"));
  }
  assert.equal(adds, 1, "nur ein Hörer, egal wie oft neu verdrahtet wird");
  assert.equal(mod.revealed.size, 5);
  btns.slice(0, 4).forEach((b) => { b.isConnected = false; });
  const fresh = fakeEl("BUTTON");
  const input = fakeEl("INPUT");
  const r = mod.stackReveal(fresh, input);
  assert.equal(mod.revealed.size, 2, "abgelöste Knöpfe sind entfernt");
  await r.show();
  global.document.hidden = true;
  docListeners.visibilitychange();
  assert.equal(input.type, "password");
  r.destroy();
  assert.equal(mod.revealed.size, 1);
});

test("stackCopy.scheduleClear: leert nur, wenn noch derselbe Text drinsteht; neuer Aufruf ersetzt den alten; ohne Lesezugriff nichts", async () => {
  let board = "";
  const clip = { writeText: async (t) => { board = t; }, readText: async () => board };
  const { mod } = setup({ clipboard: clip });
  const sc = mod.stackCopy.scheduleClear;
  board = "geheim";
  sc("geheim", 10);
  await wait(30);
  assert.equal(board, "", "gleicher Text → geleert");
  board = "geheim";
  sc("geheim", 10);
  board = "etwas anderes";
  await wait(30);
  assert.equal(board, "etwas anderes", "inzwischen anderes kopiert → bleibt");
  board = "a";
  sc("a", 10);
  sc("b", 20);
  await wait(40);
  assert.equal(board, "a", "der erste Zeitgeber ist ersetzt (b steht nicht drin)");
  board = "c";
  const cancel = sc("c", 10);
  cancel();
  await wait(30);
  assert.equal(board, "c", "abgebrochen");
  clip.readText = async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); };
  board = "d";
  sc("d", 5);
  await wait(20);
  assert.equal(board, "d", "ohne Lesezugriff nichts löschen");
});

test("Grundregeln: 30 s, Live-Region vorab, keine eigene Zeichnung", () => {
  const { mod } = setup({ clipboard: {} });
  assert.equal(mod.REVEAL_MS, 30000);
  assert.match(src, /setAttribute\("aria-live", "polite"\)/);
  assert.match(src, /visibilitychange/);
  assert.doesNotMatch(src, /<svg viewBox/);
  delete global.document; delete global.stackDialog; delete global.stackIcon;
});

test("stackCopy: leerer Wert über ClipboardItem meldet „nichts zu kopieren“ ohne unbehandelte Ablehnung (share „Passwort kopieren“)", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    // Wie Chrome: clipboard.write lehnt ab, ohne das Versprechen des ClipboardItem je zu lesen.
    const { mod, errors } = setup({ clipboard: { write: async () => { throw Object.assign(new Error("Document is not focused."), { name: "NotAllowedError" }); } } });
    global.ClipboardItem = function ClipboardItem(items) { this.items = items; };
    assert.equal(await mod.stackCopy(fakeEl("BUTTON"), () => ""), false);
    assert.equal(errors[0], mod.TEXT.nothing);
    await wait(30);
    assert.deepEqual(unhandled.map((e) => e && e.message), [], "keine unbehandelte Ablehnung (pageerror)");
  } finally {
    process.off("unhandledRejection", onUnhandled);
    delete global.ClipboardItem;
  }
});
