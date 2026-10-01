// Karte „Wissen sichern?" in der Ticketakte (P8 "wissen-aus-ticket", public/know-prompt-ui.js):
// Aufbau der Karte, Text der Bestätigung (Zahl der entfernten Stellen, Vorschau ohne Werte) und der
// Ablauf Vorschau -> Bestätigung -> Übernahme bzw. „Nicht für dieses Ticket". Läuft ohne Browser:
// die Datei wird in einer vm geladen, document/api/stackDialog sind Attrappen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Attrappen: ein Dokument, dessen Elemente Klick-Handler merken, und ein Aufrufprotokoll.
function load({ apiReply = {}, confirmAnswer = true } = {}) {
  const log = [];
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, { id, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; }, fire(type) { return this.handlers[type]({ target: this }); } });
    return elements.get(id);
  };
  const sandbox = {
    escapeHtml,
    document: { getElementById: (id) => (elements.has(id) ? elements.get(id) : null) },
    window: {
      stackDialog: {
        confirm: async (text, opts) => { log.push(["confirm", text, opts]); return confirmAnswer; },
        notice: (text) => log.push(["notice", text]),
        error: (text) => log.push(["error", text]),
        warn: (text) => log.push(["warn", text]),
      },
      open: (...args) => log.push(["open", ...args]),
    },
    api: async (url, opts) => {
      log.push(["api", opts && opts.method ? opts.method : "GET", url]);
      const reply = apiReply[url];
      if (reply instanceof Error) throw reply;
      return reply === undefined ? {} : reply;
    },
    flash: (text, kind) => log.push(["flash", text, kind || "ok"]),
  };
  vm.createContext(sandbox);
  vm.runInContext(pub("know-prompt-ui.js"), sandbox);
  return { sandbox, log, el, reload: () => log.push(["reload"]) };
}

const T = { id: 7, title: "Drucker druckt nicht mehr", knowPrompt: true };
const PREVIEW = {
  redactionCount: 3,
  redactions: [
    { kind: "zugangsdaten", preview: "Passwort: [entfernt]" },
    { kind: "zugangsdaten", preview: "PIN [entfernt]" },
    { kind: "url-zugang", preview: "https://[entfernt]@git.example.test" },
  ],
};

// --- Karte ----------------------------------------------------------------------------------------
test("Karte: ohne knowPrompt nichts", () => {
  const { sandbox } = load();
  assert.equal(sandbox.knowPromptCardHtml({ ...T, knowPrompt: false }), "");
  assert.equal(sandbox.knowPromptCardHtml({ id: 1 }), "");
});

test("Karte: Überschrift, Text, zwei Knöpfe, nicht blockierend, Aufbau wie ein Leerzustand", () => {
  const { sandbox } = load();
  const html = sandbox.knowPromptCardHtml(T);
  assert.match(html, /^<section class="empty-state no-print know-prompt-card" id="know-prompt" aria-labelledby="h-know-prompt">/);
  assert.doesNotMatch(html, /class="card/, "keine Karte in der Karte");
  assert.match(html, /<h2 id="h-know-prompt">Wissen sichern\?<\/h2>/);
  assert.match(html, /<button type="button" class="btn btn-primary btn-sm" id="know-prompt-suggest">Wissenseintrag vorschlagen<\/button>/);
  assert.match(html, /<button type="button" class="btn btn-ghost btn-sm" id="know-prompt-dismiss">Nicht für dieses Ticket<\/button>/);
  assert.match(html, /Passwörter/, "sagt, dass Zugangsdaten vorher entfernt werden");
  assert.doesNotMatch(html, /style=|onclick=|<script/i);
  assert.doesNotMatch(html, /role="dialog"|aria-modal/, "kein Dialog, der etwas blockiert");
});

// --- Text der Bestätigung --------------------------------------------------------------------------
test("Bestätigung: nennt die Zahl der entfernten Stellen und zeigt die Vorschau ohne Werte", () => {
  const { sandbox } = load();
  const text = sandbox.knowEntryConfirmText(T, PREVIEW);
  assert.match(text, /3 Stellen entfernt/);
  assert.match(text, /Passwort: \[entfernt\]/);
  assert.match(text, /PIN \[entfernt\]/);
  assert.match(text, /https:\/\/\[entfernt\]@git\.example\.test/);
  assert.match(text, /Drucker druckt nicht mehr/);
  assert.match(text, /intern/);
});

test("Bestätigung: Einzahl und keine Funde", () => {
  const { sandbox } = load();
  assert.match(sandbox.knowEntryConfirmText(T, { redactionCount: 1, redactions: [{ kind: "pem", preview: "PEM-Block (RSA PRIVATE KEY)" }] }), /1 Stelle entfernt/);
  const none = sandbox.knowEntryConfirmText(T, { redactionCount: 0, redactions: [] });
  assert.doesNotMatch(none, /entfernt:|Stellen entfernt|Stelle entfernt/);
  assert.match(none, /keine Passwörter oder Schlüssel/i);
});

test("Bestätigung: lange Listen werden gekürzt, die Zahl bleibt die echte", () => {
  const { sandbox } = load();
  const many = { redactionCount: 12, redactions: Array.from({ length: 12 }, (_v, i) => ({ kind: "zeichenkette", preview: `Zeichenkette (${30 + i} Zeichen)` })) };
  const text = sandbox.knowEntryConfirmText(T, many);
  assert.match(text, /12 Stellen entfernt/);
  assert.match(text, /und 4 weitere/);
  assert.equal((text.match(/Zeichenkette \(/g) || []).length, 8);
});

// --- Ablauf: vorschlagen --------------------------------------------------------------------------
test("Vorschlagen: Vorschau, Bestätigung mit Anzahl, dann Übernahme, Meldung, Neuladen, Eintrag öffnen", async () => {
  const { sandbox, log, el, reload } = load({
    apiReply: {
      "/api/tickets/7/know-entry/preview": PREVIEW,
      "/api/tickets/7/know-entry": { entry: { id: 900, url: "https://know.example.test/?entry=900" }, redactionCount: 3 },
    },
  });
  el("know-prompt-suggest");
  el("know-prompt-dismiss");
  sandbox.wireKnowPromptCard(T, reload);
  await el("know-prompt-suggest").fire("click");

  const kinds = log.map((l) => l[0] + (l[0] === "api" ? ":" + l[1] + " " + l[2] : ""));
  assert.deepEqual(kinds, [
    "api:POST /api/tickets/7/know-entry/preview",
    "confirm",
    "notice",
    "api:POST /api/tickets/7/know-entry",
    "flash",
    "reload",
    "open",
  ]);
  const confirm = log.find((l) => l[0] === "confirm");
  assert.match(confirm[1], /3 Stellen entfernt/);
  assert.equal(confirm[2].danger, false, "„entfernt“ im Text darf den Knopf nicht zum Gefahr-Knopf machen");
  assert.ok(confirm[2].title && confirm[2].confirmLabel);
  assert.match(log.find((l) => l[0] === "flash")[1], /3 Stellen entfernt/);
  assert.deepEqual(log.find((l) => l[0] === "open").slice(1), ["https://know.example.test/?entry=900", "_blank", "noopener"]);
});

test("Vorschlagen: Abbrechen in der Bestätigung schickt nichts an know", async () => {
  const { sandbox, log, el, reload } = load({ apiReply: { "/api/tickets/7/know-entry/preview": PREVIEW }, confirmAnswer: false });
  el("know-prompt-suggest");
  sandbox.wireKnowPromptCard(T, reload);
  await el("know-prompt-suggest").fire("click");
  assert.equal(log.filter((l) => l[0] === "api").length, 1, "nur die Vorschau");
  assert.ok(!log.some((l) => l[0] === "reload"));
});

test("Vorschlagen: scheitert die Vorschau, kommt eine Fehlermeldung statt einer Bestätigung", async () => {
  const { sandbox, log, el, reload } = load({ apiReply: { "/api/tickets/7/know-entry/preview": new Error("Nur gelöste oder geschlossene Tickets lassen sich als Wissensartikel übernehmen.") } });
  el("know-prompt-suggest");
  sandbox.wireKnowPromptCard(T, reload);
  await el("know-prompt-suggest").fire("click");
  assert.ok(log.some((l) => l[0] === "error" && /gelöste oder geschlossene/.test(l[1])));
  assert.ok(!log.some((l) => l[0] === "confirm"));
});

test("Vorschlagen: scheitert die Übernahme, bleibt die Karte stehen (kein Neuladen) und der Fehler ist zu sehen", async () => {
  const { sandbox, log, el, reload } = load({
    apiReply: { "/api/tickets/7/know-entry/preview": { redactionCount: 0, redactions: [] }, "/api/tickets/7/know-entry": new Error("know hat nicht rechtzeitig geantwortet — bitte gleich noch einmal versuchen.") },
  });
  el("know-prompt-suggest");
  sandbox.wireKnowPromptCard(T, reload);
  await el("know-prompt-suggest").fire("click");
  assert.ok(log.some((l) => l[0] === "error" && /nicht rechtzeitig/.test(l[1])));
  assert.ok(!log.some((l) => l[0] === "reload" || l[0] === "open"));
});

// --- Ablauf: ablehnen -----------------------------------------------------------------------------
test("Ablehnen: merkt es am Ticket und lädt neu, ohne know zu fragen", async () => {
  const { sandbox, log, el, reload } = load({ apiReply: { "/api/tickets/7/know-entry/dismiss": { ok: true } } });
  el("know-prompt-suggest");
  el("know-prompt-dismiss");
  sandbox.wireKnowPromptCard(T, reload);
  await el("know-prompt-dismiss").fire("click");
  assert.deepEqual(log.filter((l) => l[0] === "api"), [["api", "POST", "/api/tickets/7/know-entry/dismiss"]]);
  assert.ok(log.some((l) => l[0] === "reload"));
  assert.ok(!log.some((l) => l[0] === "confirm"), "keine Rückfrage für eine harmlose Ablehnung");
});

test("Ablehnen: Fehler wird gemeldet, nicht verschluckt", async () => {
  const { sandbox, log, el, reload } = load({ apiReply: { "/api/tickets/7/know-entry/dismiss": new Error("Nicht gefunden") } });
  el("know-prompt-suggest");
  el("know-prompt-dismiss");
  sandbox.wireKnowPromptCard(T, reload);
  await el("know-prompt-dismiss").fire("click");
  assert.ok(log.some((l) => l[0] === "error" && /Nicht gefunden/.test(l[1])));
  assert.ok(!log.some((l) => l[0] === "reload"));
});

test("Ohne Karte im DOM tut wireKnowPromptCard nichts", () => {
  const { sandbox, reload } = load();
  assert.doesNotThrow(() => sandbox.wireKnowPromptCard({ id: 7, knowPrompt: false }, reload));
});

// --- Einbindung in die Ticketakte (Quelltext-Vertrag) ---------------------------------------------
test("Einbindung: Skript in index.html, Karte in der Mittelspalte, Menüweg nutzt denselben Ablauf", () => {
  const html = pub("index.html");
  const app = pub("app.js");
  assert.match(html, /<script src="\/know-prompt-ui\.js\?v=[^"]+"><\/script>/);
  assert.ok(html.indexOf("know-prompt-ui.js") < html.indexOf('src="/app.js'), "vor app.js geladen");
  assert.match(app, /\$\{knowPromptCardHtml\(t\)\}/);
  assert.match(app, /wireKnowPromptCard\(t, render\)/);
  const menu = app.slice(app.indexOf('getElementById("m-know-entry")'), app.indexOf('getElementById("m-know-entry")') + 400);
  assert.match(menu, /startKnowEntry\(t/);
  assert.doesNotMatch(app, /Sichtbarkeit „kunde“\/„intern“ je nachdem/, "alter Text über Sichtbarkeit „kunde“ stimmt nicht mehr");
});

test("Einbindung: Karte fällt ohne Recht „tickets.bearbeiten“ weg", () => {
  const app = pub("app.js");
  const line = app.split("\n").find((l) => l.includes('["tickets.bearbeiten", \'#hdr-close'));
  assert.ok(line, "Gate-Zeile gefunden");
  assert.match(line, /#know-prompt,/, "ganze Karte wird ausgeblendet");
});

test("Verlauf nennt die entfernten Stellen", () => {
  const app = pub("app.js");
  assert.match(app, /e\.kind === "know_entry"[^\n]*entfernt/);
});
