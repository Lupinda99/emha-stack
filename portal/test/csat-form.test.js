// P16 csat: Bewertungsformular im Kundenportal (ticket.html + ticket.js + rating.js). Das Portal konnte
// schon bewerten (1-5 mit Kommentar, einmal je Ticket, nur der Melder); geprüft werden die Lücken:
// Sie-Form, Wörter statt nur Zahlen/Sterne, Kommentar höchstens 500 mit Zähler, Dankeseite nach dem
// Absenden, Fehlerwege -- als Seitenquelltext UND als Ablauf der echten Skripte in einem nachgebauten DOM.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const PUBLIC = path.join(__dirname, "..", "public");
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const html = read("ticket.html");

// --- Seitenquelltext --------------------------------------------------------------------------------

test("ticket.html: Bewertungsformular als Gruppe mit Legende, jede Stufe mit Zahl UND Wort, Sie-Form", () => {
  const form = /<form id="rating-card"[\s\S]*?<\/form>/.exec(html)[0];
  assert.match(form, /<fieldset class="rating-scale">\s*<legend>/);
  const radios = [...form.matchAll(/<label class="check"><input type="radio" name="score" value="(\d)"> (\d) · ([^<]+)<\/label>/g)];
  assert.deepEqual(radios.map((m) => m[1]), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(radios.map((m) => m[3]), ["gar nicht zufrieden", "wenig zufrieden", "teils, teils", "zufrieden", "sehr zufrieden"]);
  for (const m of radios) assert.equal(m[1], m[2], "Wert und angezeigte Zahl stimmen überein");
  assert.match(form, /Wie zufrieden waren Sie mit der Bearbeitung\?/);
  const text = form.replace(/<[^>]+>/g, " ");
  assert.match(text, /\b(Sie|Ihre?)\b/);
  assert.doesNotMatch(text, /\b(du|dein|deine|dich|dir)\b/i);
  // keine Sterne und keine Emojis als einzige Information
  assert.doesNotMatch(form, /[★☆⭐]/);
});

test("ticket.html: Kommentar höchstens 500 mit Beschriftung, Zähler und Hinweis für Screenreader", () => {
  assert.match(html, /<label for="rating-comment">Kommentar \(optional\)<\/label>/);
  assert.match(html, /<textarea id="rating-comment" name="comment" rows="3" maxlength="500"/);
  assert.match(html, /id="rating-count"[^>]*aria-live="polite"/);
  assert.doesNotMatch(html, /maxlength="1000"/, "die alte Grenze 1000 darf nirgends mehr stehen");
});

test("ticket.html: Dankeseite mit Zeichen und Wort, Fehlerzeile, keine Inline-Skripte, rating.js vor ticket.js", () => {
  assert.match(html, /<div id="rating-done" class="callout callout-ok" role="status" tabindex="-1" hidden>/);
  assert.match(html, /Vielen Dank für Ihre Rückmeldung/);
  // Fehlerzeile kommt aus dem gemeinsamen Helfer (stackDialog.fieldError), nicht aus eigenem Markup.
  assert.doesNotMatch(html, /id="rating-error"/);
  assert.doesNotMatch(html, /<script>(?!<\/script>)|onclick=|style="/);
  // Mit oder ohne Cache-Kennung (?v=…); -1 = fehlt.
  const at = (needle) => html.search(new RegExp(`<script src="${needle.replace(/[.]/g, "\\.")}(\\?v=[\\w-]+)?"></script>`));
  assert.ok(at("/common.js") >= 0 && at("/rating.js") > at("/common.js") && at("/rating.js") < at("/ticket.js"), "Reihenfolge common.js, rating.js, ticket.js");
});

// --- rating.js: reine Hilfen ------------------------------------------------------------------------

function loadRating() {
  const ctx = { window: {}, console };
  vm.runInNewContext(read("rating.js"), ctx);
  return ctx.window.portalRating;
}
const plain = (o) => JSON.parse(JSON.stringify(o));

test("rating.js: Grenzen, Wörter, Prüfung vor dem Senden mit Fehlertexten in Sie-Form", () => {
  const R = loadRating();
  assert.equal(R.COMMENT_MAX, 500);
  assert.deepEqual(plain(R.SCORE_WORDS), { 1: "gar nicht zufrieden", 2: "wenig zufrieden", 3: "teils, teils", 4: "zufrieden", 5: "sehr zufrieden" });
  assert.equal(R.check({ score: null, comment: "" }), "Bitte wählen Sie eine Bewertung von 1 bis 5.");
  assert.equal(R.check({ score: 0, comment: "" }), "Bitte wählen Sie eine Bewertung von 1 bis 5.");
  assert.equal(R.check({ score: 6, comment: "" }), "Bitte wählen Sie eine Bewertung von 1 bis 5.");
  assert.equal(R.check({ score: 3, comment: "x".repeat(501) }), "Bitte fassen Sie Ihren Kommentar auf höchstens 500 Zeichen zusammen.");
  assert.equal(R.check({ score: 3, comment: "x".repeat(500) }), null);
  assert.equal(R.check({ score: 5, comment: "" }), null);
  assert.equal(R.counterText(0), "0 von 500 Zeichen");
  assert.equal(R.counterText(123), "123 von 500 Zeichen");
  assert.equal(R.counterText(501), "501 von 500 Zeichen – bitte kürzen");
});

test("rating.js: Dankestext nennt Note, Wort und Kommentar; unbekannte Note fällt nicht um", () => {
  const R = loadRating();
  assert.equal(R.doneText({ score: 4, comment: "" }), "Ihre Bewertung: 4 von 5 (zufrieden)");
  assert.equal(R.doneText({ score: 1, comment: "Zu langsam" }), "Ihre Bewertung: 1 von 5 (gar nicht zufrieden) · „Zu langsam“");
  assert.equal(R.doneText({ score: 9, comment: "" }), "Ihre Bewertung: 9 von 5");
});

// --- Ablauf der echten Seite in einem nachgebauten DOM ---------------------------------------------

class El {
  constructor(id) {
    this.id = id;
    this.hidden = false;
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.checked = false;
    this.children = [];
    this.listeners = {};
    this.focused = 0;
    this.className = "";
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.style = {};
    this.files = [];
    this.placeholder = "";
    this.href = "";
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  appendChild(child) { this.children.push(child); return child; }
  focus() { this.focused += 1; }
  scrollIntoView() {}
  querySelector(sel) {
    if (sel === "input[name=score]:checked") return this.radios.find((r) => r.checked) || null;
    if (sel === "input[name=score]") return this.radios[0];
    return null;
  }
  async fire(type, event = {}) {
    for (const fn of this.listeners[type] || []) await fn({ preventDefault() {}, ...event });
  }
}

// Alle IDs der Seite aus ticket.html -- das Skript darf nur Elemente verwenden, die es dort gibt.
function buildPage({ ticket, postHandler }) {
  const els = new Map();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) els.set(m[1], new El(m[1]));
  // Ausgangszustand wie im HTML: versteckte Blöcke
  for (const m of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)) els.get(m[1]).hidden = true;
  const card = els.get("rating-card");
  card.radios = [1, 2, 3, 4, 5].map((n) => Object.assign(new El(`score-${n}`), { value: String(n) }));
  const calls = [];
  const formErrors = []; // Meldungen von stackDialog.fieldError, "" = zurückgesetzt
  const docState = { title: "" };
  const document = {
    getElementById: (id) => els.get(id) || null,
    createElement: () => new El("neu"),
    get title() { return docState.title; },
    set title(v) { docState.title = v; },
    dispatchEvent() {},
    addEventListener() {},
  };
  const api = async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === "GET") return { ok: true, status: 200, data: ticket.current };
    return postHandler(url, body);
  };
  const window = {
    portalCommon: { requireMe: async () => ({ csrfToken: "x" }), api, apiUpload: async () => ({ ok: true, data: {} }) },
    stackDialog: { confirm: async () => true, prompt: async () => null, error: () => {}, notice: async () => {}, fieldError: (scope, message) => { formErrors.push({ scope, message: message || "" }); }, clearFieldError: () => { formErrors.push({ message: "" }); } },
  };
  vm.runInNewContext(`${read("rating.js")}\n${read("ticket.js")}`, { window, document, location: { search: "?ref=ref-1", href: "" }, URLSearchParams, encodeURIComponent, console, Date });
  return { els, calls, card, formErrors, lastError: () => { const e = formErrors.filter((x) => x.message); return e.length && formErrors[formErrors.length - 1].message ? e[e.length - 1].message : ""; } };
}

const detail = (extra = {}) => ({ label: "T-1042", title: "Drucker", statusWord: "Gelöst", category: "", updatedAt: 1, description: "", messages: [], attachments: [], closed: true, canConfirm: false, canClose: false, canRate: true, rating: null, ...extra });
const tick = () => new Promise((r) => setImmediate(r));

test("Ablauf: ohne Auswahl -> Fehlertext in Sie-Form, kein Senden, Fokus auf die erste Stufe", async () => {
  const ticket = { current: detail() };
  const { calls, card, formErrors, lastError } = buildPage({ ticket, postHandler: async () => ({ ok: true, status: 201, data: {} }) });
  await tick();
  assert.equal(card.hidden, false, "Formular sichtbar, solange canRate gilt");
  await card.fire("submit");
  assert.equal(lastError(), "Bitte wählen Sie eine Bewertung von 1 bis 5.");
  assert.ok(formErrors.some((e) => e.scope === card && e.message), "Meldung am Bewertungsformular, über den gemeinsamen Helfer");
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.ok(card.radios[0].focused >= 1);
});

test("Ablauf: Zähler läuft mit; mehr als 500 Zeichen -> Fehler, kein Senden", async () => {
  const ticket = { current: detail() };
  const { els, calls, card, lastError } = buildPage({ ticket, postHandler: async () => ({ ok: true, status: 201, data: {} }) });
  await tick();
  const comment = els.get("rating-comment");
  comment.value = "abc";
  await comment.fire("input");
  assert.equal(els.get("rating-count").textContent, "3 von 500 Zeichen");
  card.radios[1].checked = true;
  comment.value = "x".repeat(501);
  await comment.fire("input");
  assert.match(els.get("rating-count").textContent, /bitte kürzen/);
  await card.fire("submit");
  assert.equal(lastError(), "Bitte fassen Sie Ihren Kommentar auf höchstens 500 Zeichen zusammen.");
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
});

test("Ablauf: gültige Bewertung geht als {score, comment} an das Portal, danach Dankeseite mit Wort und Fokus", async () => {
  const ticket = { current: detail() };
  const { els, calls, card } = buildPage({
    ticket,
    postHandler: async (url, body) => {
      ticket.current = detail({ canRate: false, rating: { score: body.score, comment: body.comment, createdAt: 2 } });
      return { ok: true, status: 201, data: { ok: true } };
    },
  });
  await tick();
  card.radios[3].checked = true;
  els.get("rating-comment").value = "  Schnell und freundlich  ";
  await card.fire("submit");
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.url, "/api/tickets/ref-1/rating");
  assert.deepEqual(plain(post.body), { score: 4, comment: "Schnell und freundlich" });
  assert.equal(card.hidden, true, "Formular verschwindet");
  const done = els.get("rating-done");
  assert.equal(done.hidden, false);
  assert.equal(els.get("rating-done-text").textContent, "Ihre Bewertung: 4 von 5 (zufrieden) · „Schnell und freundlich“");
  assert.ok(done.focused >= 1, "Fokus springt auf die Dankeseite");
  assert.equal(els.get("rating-submit").disabled, false);
});

test("Ablauf: Fehler vom Server (z. B. schon bewertet) erscheint im Formular, Knopf wieder frei", async () => {
  const ticket = { current: detail() };
  const { els, card, lastError } = buildPage({ ticket, postHandler: async () => ({ ok: false, status: 409, data: { error: "Dieser Vorgang wurde bereits bewertet." }, error: "Dieser Vorgang wurde bereits bewertet." }) });
  await tick();
  card.radios[0].checked = true;
  await card.fire("submit");
  assert.equal(lastError(), "Dieser Vorgang wurde bereits bewertet.");
  assert.equal(els.get("rating-submit").disabled, false);
  assert.equal(card.hidden, false);
});

test("Ablauf: bereits bewertetes Ticket zeigt nur die Dankeseite, kein Formular", async () => {
  const ticket = { current: detail({ canRate: false, rating: { score: 2, comment: "", createdAt: 2 } }) };
  const { els, card } = buildPage({ ticket, postHandler: async () => ({ ok: true, status: 201, data: {} }) });
  await tick();
  assert.equal(card.hidden, true);
  assert.equal(els.get("rating-done").hidden, false);
  assert.equal(els.get("rating-done-text").textContent, "Ihre Bewertung: 2 von 5 (wenig zufrieden)");
});
