// Scan-Seite (#/scan/<token>, public/scan-ui.js): der reine Teil — Statuswort, Knöpfe je Recht,
// Karten, „Nicht gefunden“ — als HTML-Text geprüft, ohne Browser (wie device-page.test.js), dazu die
// Einbindung (app.js, index.html, styles.css) als Quelltextprüfung. Läuft ohne node_modules.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
require("./public/device-tickets.js"); // setzt globalThis.deviceTickets (newTicketHtml), wie im Browser
const S = require("./public/scan-ui.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");

const NOW = Date.parse("2026-10-01T12:00:00Z");
const AGENT = { id: 5, hostname: "PC-12", status: "active", service_mode: true, last_heartbeat_at: "2026-10-01T11:59:00Z", last_seen_at: "2026-10-01T11:59:00Z", approval_pending_at: null, agent_version: "2.7.3" };
const DATA = {
  device: { key: "g12", source: "general", id: 12, name: "PC-12", kind: "Client", os: "Windows 11", ip: "10.0.0.12" },
  customer: { id: 7, name: "Musterbau GmbH", centralId: "central-7" },
  location: "Büro",
  rack: "",
  rmm: { agent: AGENT, alerts: { total: 0, items: [] } },
  credentials: { count: 3 },
  activity: [
    { action: "updated", detail: "IP geändert", actor: "tech", created_at: "2026-10-01T08:00:00Z" },
  ],
};
const RACK = {
  device: { key: "r4", source: "rack", id: 4, name: "SW-1", kind: "switch", os: "", ip: "" },
  customer: { id: 7, name: "Musterbau GmbH", centralId: "central-7" },
  location: "Serverraum",
  rack: "Schrank 1",
  rmm: { agent: null, alerts: { total: 0, items: [] } },
  credentials: { count: 0 },
  activity: [],
};

// Zustand des Agenten wie agentContact in app.js (Online / Zuletzt … / Offline seit … / noch nie gemeldet).
const contactOf = (label, dot) => () => ({ dot, label });
function env(over = {}) {
  const all = new Set(["rmm.view", "rmm.remote.desktop"]);
  return {
    can: (p) => all.has(p),
    agentContact: contactOf("Online", "st-ok"),
    time: (iso) => `Zeit(${iso})`,
    ticketHref: "https://tickets.example.test/#/new?customer=central-7&device=g12",
    tickets: { available: true, open: [{ label: "#41", title: "Drucker", url: "https://t.example.test/41", statusWord: "offen" }], closed: [], canCreate: true },
    remote: { ok: true, reason: "" },
    ...over,
  };
}
const html = (data, over) => S.scanHtml(data, env(over));
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const buttons = (h) => [...h.matchAll(/<(?:a|button)\b[^>]*class="btn[^"]*"[^>]*>([^<]*)</g)].map((m) => m[1].trim());

test("Kopf: .view-header mit Gerätename als H1, Kunde und Standort darunter", () => {
  const h = html(DATA);
  assert.match(h, /<div class="view-header page-head">/);
  assert.match(h, /<h1>PC-12<\/h1>/);
  assert.match(text(h), /Musterbau GmbH/);
  assert.match(text(h), /Büro/);
  // Gerätedaten: Typ, Betriebssystem, IP.
  assert.match(text(h), /Client/);
  assert.match(text(h), /Windows 11/);
  assert.match(text(h), /10\.0\.0\.12/);
  // Die H1 steht im Kopf, nie in einer Karte.
  assert.doesNotMatch(h, /<section class="card[^>]*>\s*<h1/);
});

test("Schrankgerät: Standort mit Schrank, ohne Betriebssystem und IP", () => {
  const h = html(RACK, { tickets: null });
  assert.match(h, /<h1>SW-1<\/h1>/);
  assert.match(text(h), /Serverraum/);
  assert.match(text(h), /Schrank 1/);
});

// --- Statuszeile: Wort und Zeichen, nie nur Farbe ------------------------------------------------

test("Status online: Zeichen ✓ und das Wort „Online“ in der Statuszeile", () => {
  const m = S.buildScan(DATA, env());
  assert.deepEqual({ st: m.status.st, sign: m.status.sign, word: m.status.word }, { st: "st-ok", sign: "✓", word: "Online" });
  const h = S.scanHtml(DATA, env());
  assert.match(h, /class="page-status"/);
  assert.match(h, /<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> Online<\/span>/);
});

test("Status je Kontakt: zuletzt (Warnung), offline und nie gemeldet (grau), jeweils mit Zeichen und Wort", () => {
  const stale = S.buildScan(DATA, env({ agentContact: contactOf("Zuletzt vor 3 Stunden", "is-stale") })).status;
  assert.deepEqual([stale.st, stale.sign, stale.word], ["st-warn", "!", "Zuletzt vor 3 Stunden"]);
  const off = S.buildScan(DATA, env({ agentContact: contactOf("Offline seit 4 Tagen", "is-never") })).status;
  assert.deepEqual([off.st, off.sign, off.word], ["st-off", "○", "Offline seit 4 Tagen"]);
  const never = S.buildScan(DATA, env({ agentContact: contactOf("noch nie gemeldet", "is-never") })).status;
  assert.deepEqual([never.st, never.sign, never.word], ["st-off", "○", "Noch nie gemeldet"]);
});

test("Status wartet auf Freigabe: Warnzeichen und Wort, auch wenn der Agent „online“ ist", () => {
  const pending = { ...DATA, rmm: { agent: { ...AGENT, approval_pending_at: "2026-10-01T10:00:00Z" }, alerts: { total: 0, items: [] } } };
  const s = S.buildScan(pending, env()).status;
  assert.deepEqual([s.st, s.sign, s.word], ["st-warn", "!", "Wartet auf Freigabe"]);
});

test("Status ohne Agent, Schrankgerät und ohne RMM-Recht: grau, mit „–“ und Wort", () => {
  const none = S.buildScan({ ...DATA, rmm: { agent: null, alerts: { total: 0, items: [] } } }, env()).status;
  assert.deepEqual([none.st, none.sign, none.word], ["st-none", "–", "Kein RMM-Agent"]);
  const rack = S.buildScan(RACK, env()).status;
  assert.deepEqual([rack.st, rack.sign, rack.word], ["st-none", "–", "Schrankgerät ohne Agent"]);
  const blind = S.buildScan({ ...DATA, rmm: null }, env({ can: () => false })).status;
  assert.deepEqual([blind.st, blind.sign, blind.word], ["st-none", "–", "RMM-Status nicht sichtbar"]);
});

test("Alarme in der Statuszeile: Zahl und Wort, „Keine offenen Alarme“ mit ✓", () => {
  const withAlerts = { ...DATA, rmm: { agent: AGENT, alerts: { total: 2, items: [
    { id: 1, title: "Platte voll", severity: "critical", status: "open", opened_at: "2026-10-01T09:00:00Z" },
    { id: 2, title: "Dienst steht", severity: "warning", status: "acknowledged", opened_at: "2026-10-01T09:30:00Z" },
  ] } } };
  const h = html(withAlerts);
  assert.match(text(h), /✕ 2 offene Alarme/);
  assert.match(html(DATA), /✓<\/span> Keine offenen Alarme/);
  // Ohne RMM-Recht steht dort nichts über Alarme.
  assert.doesNotMatch(text(html({ ...DATA, rmm: null }, { can: () => false })), /Alarm/);
});

// --- Knöpfe je Recht ---------------------------------------------------------------------------

test("Knöpfe mit allen Rechten, Agent online: Ticket anlegen, Fernzugriff, Zur Geräteakte", () => {
  const b = buttons(html(DATA));
  assert.deepEqual(b, ["Ticket anlegen", "Fernzugriff", "Zur Geräteakte"]);
  const h = html(DATA);
  // Ticket: Übergabe an tickets mit Gerät und Kunde (Adresse kommt fertig aus app.js/moduleUrlDF).
  assert.match(h, /<a class="btn btn-primary" href="https:\/\/tickets\.example\.test\/#\/new\?customer=central-7&amp;device=g12">Ticket anlegen<\/a>/);
  // Fernzugriff: der vorhandene Remote-Weg der Geräteseite (Werkzeuge › Fernsteuerung).
  assert.match(h, /href="#\/kunden\/7\/geraete\/12\/werkzeuge\/fernsteuerung"[^>]*>Fernzugriff</);
  assert.match(h, /href="#\/kunden\/7\/geraete\/12"[^>]*>Zur Geräteakte</);
});

test("Fernzugriff nur mit Recht UND online UND wenn die Richtlinie ihn zulässt", () => {
  assert.deepEqual(buttons(html(DATA, { can: (p) => p === "rmm.view" })), ["Ticket anlegen", "Zur Geräteakte"], "ohne rmm.remote.desktop");
  assert.deepEqual(buttons(html(DATA, { agentContact: contactOf("Offline seit 4 Tagen", "is-never") })), ["Ticket anlegen", "Zur Geräteakte"], "offline");
  assert.deepEqual(buttons(html(DATA, { agentContact: contactOf("Zuletzt vor 3 Stunden", "is-stale") })), ["Ticket anlegen", "Zur Geräteakte"], "nur zuletzt gesehen");
  assert.deepEqual(buttons(html(DATA, { remote: { ok: false, reason: "Die Richtlinie sperrt die Fernsteuerung." } })), ["Ticket anlegen", "Zur Geräteakte"], "Richtlinie sperrt");
  assert.deepEqual(buttons(html({ ...DATA, rmm: { agent: null, alerts: { total: 0, items: [] } } })), ["Ticket anlegen", "Zur Geräteakte"], "ohne Agent");
  assert.deepEqual(buttons(html({ ...DATA, rmm: null }, { can: () => false })), ["Ticket anlegen", "Zur Geräteakte"], "ohne RMM-Recht");
  assert.deepEqual(buttons(html(RACK)), ["Ticket anlegen", "Zur Geräteakte"], "Schrankgerät");
});

test("Ticket anlegen: ohne Recht in tickets oder ohne Antwort deaktiviert, mit Grund als Text — nie ein toter Link", () => {
  const noRight = html(DATA, { tickets: { available: true, open: [], closed: [], canCreate: false } });
  assert.match(noRight, /<button type="button" class="btn btn-primary" disabled[^>]*>Ticket anlegen<\/button>/);
  assert.match(noRight, /Recht „Tickets anlegen“/);
  const unknown = html(DATA, { tickets: null });
  assert.match(unknown, /<button type="button" class="btn btn-primary" disabled/);
  assert.doesNotMatch(unknown, /<a class="btn btn-primary"[^>]*>Ticket anlegen/);
});

test("Ticket anlegen fehlt ganz, wenn der Kunde keine zentrale ID hat (nichts zu übergeben)", () => {
  const h = html({ ...DATA, customer: { ...DATA.customer, centralId: null } }, { ticketHref: null });
  assert.deepEqual(buttons(h), ["Fernzugriff", "Zur Geräteakte"]);
});

test("Zur Geräteakte: Doku-Gerät #/kunden/<id>/geraete/<n>, Schrankgerät …/geraete/r<n>", () => {
  assert.match(html(RACK), /href="#\/kunden\/7\/geraete\/r4"[^>]*>Zur Geräteakte</);
});

// --- Karten ------------------------------------------------------------------------------------

test("Karte RMM-Status: Agent, Verbindung, letzter Kontakt und offene Alarme als Wort — nur mit RMM-Recht", () => {
  const withAlerts = { ...DATA, rmm: { agent: AGENT, alerts: { total: 7, items: [
    { id: 1, title: "Platte voll", severity: "critical", status: "open", opened_at: "2026-10-01T09:00:00Z" },
    { id: 2, title: "Dienst steht", severity: "warning", status: "acknowledged", opened_at: "2026-10-01T09:30:00Z" },
  ] } } };
  const h = html(withAlerts);
  assert.match(h, /<h2>RMM-Status<\/h2>/);
  assert.match(text(h), /PC-12/);
  assert.match(text(h), /2\.7\.3/);
  assert.match(text(h), /Letzter Kontakt/);
  assert.match(text(h), /Zeit\(2026-10-01T11:59:00Z\)/);
  // Alarme mit Schweregrad und Zustand als Wort (nicht nur Farbe).
  assert.match(text(h), /Kritisch/);
  assert.match(text(h), /Platte voll/);
  assert.match(text(h), /Warnung/);
  assert.match(text(h), /bestätigt/);
  assert.match(text(h), /2 von 7/, "es sind mehr offen, als die Karte zeigt");
  assert.match(h, /href="#\/kunden\/7\/geraete\/12\/alarme"/);
  const noRmm = html({ ...DATA, rmm: null }, { can: () => false });
  assert.doesNotMatch(noRmm, /RMM-Status<\/h2>/);
  assert.doesNotMatch(text(noRmm), /2\.7\.3/);
});

test("Karte Verknüpft: Zugangsdaten nur als Zahl, offene Tickets, Platzhalter für den Verknüpft-Chip", () => {
  const h = html(DATA);
  assert.match(h, /<h2>Verknüpft<\/h2>/);
  assert.match(text(h), /Zugangsdaten/);
  assert.match(text(h), /3 vorhanden/);
  assert.match(text(h), /Offene Tickets/);
  assert.match(h, /<div class="scan-related" data-related-ref="emha:doku:device:g12"><\/div>/);
  assert.match(html(RACK), /data-related-ref="emha:doku:device:r4"/);
  assert.match(text(html({ ...DATA, credentials: { count: 0 } })), /Zugangsdaten[^.]*keine/);
  // Nie ein Wert: nur Wort und Zahl, kein Passwort-Feld, kein Aufdecken-Knopf.
  assert.doesNotMatch(h, /<input|type="password"|reveal|aufdecken/i);
});

test("Karte Verknüpft: mit Chip-Baustein (P4) steht der Chip im Platzhalter — Referenz, zentrale Kundenkennung, Gerätename", () => {
  const seen = [];
  const relatedChip = (o) => { seen.push(o); return `<button class="chip related-chip" data-ref="${o.ref}"></button>`; };
  const h = html(DATA, { relatedChip });
  assert.match(h, /<div class="scan-related" data-related-ref="emha:doku:device:g12"><button class="chip related-chip" data-ref="emha:doku:device:g12"><\/button><\/div>/);
  assert.deepEqual(seen, [{ ref: "emha:doku:device:g12", customer: "central-7", label: DATA.device.name }]);
  assert.match(html(DATA, { relatedChip: () => "" }), /<div class="scan-related" data-related-ref="emha:doku:device:g12"><\/div>/, "leerer Chip → leerer Platzhalter");
});

test("Karte Verknüpft: ist die Ticket-Abfrage nicht möglich, steht „nicht verfügbar“ statt einer erfundenen Zahl", () => {
  assert.match(text(html(DATA, { tickets: { available: false, open: [], closed: [], canCreate: false } })), /Offene Tickets[^.]*nicht verfügbar/);
  assert.match(text(html(DATA, { tickets: null })), /Offene Tickets[^.]*wird geladen|Offene Tickets[^.]*nicht verfügbar/);
});

test("Karte Letzte Aktivitäten: höchstens fünf Einträge", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ action: "updated", detail: `Eintrag ${i + 1}`, actor: "tech", created_at: "2026-10-01T08:00:00Z" }));
  const h = html({ ...DATA, activity: many });
  assert.match(h, /<h2>Letzte Aktivitäten<\/h2>/);
  assert.equal((h.match(/Eintrag \d/g) || []).length, 5);
  assert.match(text(html({ ...DATA, activity: [] })), /noch nichts aufgezeichnet/);
});

test("alle Werte maskiert: ein Gerätename mit HTML bleibt Text", () => {
  const evil = { ...DATA, device: { ...DATA.device, name: `<img src=x onerror=alert(1)>` }, customer: { ...DATA.customer, name: `"><script>x</script>` }, location: "<b>Büro</b>" };
  const h = html(evil);
  assert.doesNotMatch(h, /<img|<script|<b>/);
  assert.match(h, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// --- Nicht gefunden ----------------------------------------------------------------------------

test("Nicht gefunden: .view-header mit H1, Erklärung, Weg zurück — und nie „Kein Zugriff“", () => {
  const h = S.notFoundHtml();
  assert.match(h, /<div class="view-header page-head">/);
  assert.match(h, /<h1>Nicht gefunden<\/h1>/);
  assert.doesNotMatch(h, /Kein Zugriff|keine Berechtigung|verboten/i);
  assert.match(h, /href="#\/kunden"/);
  assert.match(h, /data-status="404"/);
});

// --- Einbindung und Konventionen ---------------------------------------------------------------

test("Einbindung: Route #/scan/<token> in app.js, Skript in index.html, Stil am Ende von styles.css", () => {
  assert.match(require("./test/app-source").appSource(), /parts\[0\] === "scan" && parts\.length === 2\) return dispatchRoute\(renderScanPage\(parts\[1\]\)\)/);
  assert.match(read("index.html"), /<script src="\/scan-ui\.js\?v=[^"]+"><\/script>/);
  assert.match(read("styles.css"), /\.scan-actions/);
});

test("Konventionen: keine Inline-Handler, kein style=, keine festen Farben, kein alert/confirm, keine Emojis", () => {
  const src = read("scan-ui.js").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\son[a-z]+=/i);
  assert.doesNotMatch(src, /style="/);
  assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(src, /\b(alert|confirm|prompt)\(/);
  assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}]/u);
});

test("Der Token geht nie in die Adresse einer anderen Seite: renderScanPage fragt nur /api/scan/<token>", () => {
  const src = read("scan-ui.js");
  assert.match(src, /api\(`\/api\/scan\/\$\{encodeURIComponent\(token\)\}`\)/);
});

// --- Browser-Teil (renderScanPage) in einer nachgebauten Umgebung ---------------------------------
// Fängt, was der reine Teil nicht sieht: Namenskollisionen mit den globalen Bausteinen aus app.js (api, can,
// view …), den Ablauf Laden → Zeichnen → Knopfleiste nachziehen, und dass nach einem Seitenwechsel nichts
// mehr geschrieben wird.
const vm = require("node:vm");
const TOKEN = "AbCdEfGhIjKlMnOpQrSt-_";

function browser({ scan, hash = `#/scan/${TOKEN}`, can = () => true, tickets, quick, related } = {}) {
  const els = { "scan-actions": { innerHTML: "" }, "scan-hint": { innerHTML: "" }, "scan-open-tickets": { innerHTML: "" } };
  const calls = [];
  const view = { innerHTML: "" };
  const win = { location: { hash }, stackFormat: { dateTime: (x) => `T(${x})` }, deviceTickets: globalThis.deviceTickets, pageHeadHtml: require("./public/page-head.js").pageHeadHtml };
  if (related) win.stackRelated = related;
  const ctx = {
    window: win,
    document: { getElementById: (id) => els[id] || null },
    view, els, calls,
    can,
    loadingHtml: () => "<p>lädt</p>",
    setHeaderPath: (...a) => { ctx.header = a; },
    setShellCustomer: (c) => { ctx.shell = c; },
    agentContact: () => ({ dot: "st-ok", label: "Online" }),
    moduleUrlDF: (slug, p, params) => `https://${slug}.example.test${p}?${new URLSearchParams(params)}`,
    api: async (p) => {
      calls.push(p);
      if (p.startsWith("/api/scan/")) {
        if (scan instanceof Error) throw scan;
        return scan;
      }
      if (/\/tickets$/.test(p)) { if (tickets instanceof Error) throw tickets; return tickets; }
      if (/quick-actions$/.test(p)) { if (quick instanceof Error) throw quick; return quick; }
      throw new Error(`unerwartet: ${p}`);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(read("scan-ui.js"), ctx);
  return ctx;
}

test("Browser: lädt /api/scan/<token>, zeichnet die Seite und zieht die Knopfleiste nach, sobald tickets und Fernsteuerung antworten", async () => {
  const b = browser({
    scan: DATA,
    tickets: { available: true, open: [{ label: "#1", title: "x", url: "https://t.example.test/1", statusWord: "offen" }, { label: "#2", title: "y", url: "https://t.example.test/2", statusWord: "offen" }], closed: [], canCreate: true },
    quick: { items: [{ key: "remote", ok: true }, { key: "terminal", ok: false }] },
  });
  assert.equal(typeof b.window.renderScanPage, "function");
  await b.window.renderScanPage(TOKEN);
  assert.deepEqual(b.calls, [`/api/scan/${TOKEN}`, "/api/customers/7/device-file/g12/tickets", "/api/agents/5/quick-actions"]);
  assert.match(b.view.innerHTML, /<h1>PC-12<\/h1>/);
  assert.match(b.view.innerHTML, /data-related-ref="emha:doku:device:g12"/);
  // Knopfleiste nach den Antworten: Ticket (mit Übergabe an tickets), Fernzugriff, Geräteakte.
  const bar = b.els["scan-actions"].innerHTML;
  assert.match(bar, /<a class="btn btn-primary" href="https:\/\/tickets\.example\.test\/#\/new\?[^"]*customer=central-7[^"]*">Ticket anlegen<\/a>/);
  assert.match(bar, /device=g12/);
  assert.match(bar, /from=emha%3Adoku%3Adevice%3Ag12/);
  assert.match(bar, />Fernzugriff</);
  assert.match(bar, />Zur Geräteakte</);
  assert.equal(b.els["scan-open-tickets"].innerHTML, "2");
  assert.equal(b.els["scan-hint"].innerHTML, "");
  assert.deepEqual(b.header.map((h) => (Array.isArray(h) ? h[0] : h)), ["Kunden", "Musterbau GmbH", "PC-12"]);
  assert.equal(b.shell.central_id, "central-7");
});

test("Browser: die Richtlinie sperrt die Fernsteuerung → kein Fernzugriff-Knopf; ohne Antwort aus tickets bleibt Ticket anlegen gesperrt, mit Grund", async () => {
  const b = browser({ scan: DATA, tickets: new Error("down"), quick: { items: [{ key: "remote", ok: false, reason: "Richtlinie" }] } });
  await b.window.renderScanPage(TOKEN);
  const bar = b.els["scan-actions"].innerHTML;
  assert.doesNotMatch(bar, /Fernzugriff/);
  assert.match(bar, /<button type="button" class="btn btn-primary" disabled/);
  assert.match(b.els["scan-hint"].innerHTML, /nicht prüfbar/);
  assert.equal(b.els["scan-open-tickets"].innerHTML, "nicht verfügbar");
});

test("Browser: ohne rmm.remote.desktop wird die Fernsteuerung gar nicht erst abgefragt", async () => {
  const b = browser({ scan: DATA, can: (p) => p === "rmm.view", tickets: { available: true, open: [], closed: [], canCreate: true } });
  await b.window.renderScanPage(TOKEN);
  assert.ok(!b.calls.some((c) => /quick-actions/.test(c)));
  assert.doesNotMatch(b.els["scan-actions"].innerHTML, /Fernzugriff/);
});

test("Browser: 404 → „Nicht gefunden“ (nie „Kein Zugriff“), kein weiterer Abruf", async () => {
  const err = Object.assign(new Error("Nicht gefunden"), { status: 404 });
  const b = browser({ scan: err });
  await b.window.renderScanPage(TOKEN);
  assert.match(b.view.innerHTML, /<h1>Nicht gefunden<\/h1>/);
  assert.doesNotMatch(b.view.innerHTML, /Kein Zugriff/);
  assert.deepEqual(b.calls, [`/api/scan/${TOKEN}`]);
});

test("Browser: andere Fehler gehen an den gemeinsamen Fehlerweg (dispatchRoute), kein stilles Schlucken", async () => {
  const b = browser({ scan: Object.assign(new Error("kaputt"), { status: 500 }) });
  await assert.rejects(() => b.window.renderScanPage(TOKEN), /kaputt/);
});

test("Browser: wurde inzwischen eine andere Seite geöffnet, schreibt die späte Antwort nichts mehr", async () => {
  const b = browser({ scan: DATA, tickets: { available: true, open: [], closed: [], canCreate: true }, quick: { items: [] } });
  const p = b.window.renderScanPage(TOKEN);
  b.window.location.hash = "#/kunden";
  await p;
  assert.equal(b.view.innerHTML, "<p>lädt</p>");
});

// --- ?scan=<token> in der Adresse (go-Weiterleitung) -------------------------------------------------
// Bei der Anmeldung über Authentik geht der #-Teil einer Adresse verloren, die Query nicht: der Block am
// Anfang von route() in app.js macht aus …/?scan=<token> wieder #/scan/<token>.
function scanQueryOutcome(search, hash, pathname = "/") {
  const app = require("./test/app-source").appSource();
  const start = app.indexOf("const q = new URLSearchParams(window.location.search);\n    const scanParam");
  assert.ok(start > 0, "Block in route() nicht gefunden");
  const end = app.indexOf("const [rawHash, queryString]", start);
  const block = app.slice(start, end).replace(/\n  }\n\s*$/, "\n");
  let replaced = null;
  const ctx = { URLSearchParams, window: { location: { search, hash, pathname } }, history: { replaceState: (a, b, url) => { replaced = url; } } };
  vm.runInNewContext(`(function(){ ${block} })()`, ctx);
  return replaced;
}

test("?scan=<token> ohne Hash (nach der Anmeldung) führt auf #/scan/<token>, die Query verschwindet", () => {
  assert.equal(scanQueryOutcome(`?scan=${TOKEN}`, ""), `/#/scan/${TOKEN}`);
  assert.equal(scanQueryOutcome(`?scan=${TOKEN}`, "#/kunden"), `/#/scan/${TOKEN}`);
});

test("?scan=<token> mit der Scan-Route im Hash (angemeldet): nur die Query verschwindet", () => {
  assert.equal(scanQueryOutcome(`?scan=${TOKEN}`, `#/scan/${TOKEN}`), `/#/scan/${TOKEN}`);
});

test("?scan=<ungültig> wird verworfen, der Hash bleibt; andere Query-Teile bleiben erhalten", () => {
  assert.equal(scanQueryOutcome("?scan=kurz", "#/kunden"), "/#/kunden");
  assert.equal(scanQueryOutcome(`?x=1&scan=${TOKEN}`, ""), `/?x=1#/scan/${TOKEN}`);
});

test("ohne ?scan= passiert nichts", () => {
  assert.equal(scanQueryOutcome("?customer=abc", "#/kunden"), null);
  assert.equal(scanQueryOutcome("", ""), null);
});

test("Browser: der Verknüpft-Chip kommt aus stackRelated.chipHtml (P4), ohne zentrale Kundenkennung bleibt der Platzhalter leer", async () => {
  const related = { chipHtml: (o) => `<button class="related-chip" data-ref="${o.ref}" data-customer="${o.customer}"></button>` };
  const b = browser({ scan: DATA, tickets: { available: true, open: [], closed: [], canCreate: true }, quick: { items: [] }, related });
  await b.window.renderScanPage(TOKEN);
  assert.match(b.view.innerHTML, /<div class="scan-related" data-related-ref="emha:doku:device:g12"><button class="related-chip" data-ref="emha:doku:device:g12" data-customer="central-7"><\/button><\/div>/);
  const c = browser({ scan: { ...DATA, customer: { ...DATA.customer, centralId: null } }, quick: { items: [] }, related });
  await c.window.renderScanPage(TOKEN);
  assert.match(c.view.innerHTML, /<div class="scan-related" data-related-ref="emha:doku:device:g12"><\/div>/);
});
