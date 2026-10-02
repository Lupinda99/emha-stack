// Paket rmm-im-ticket (D4): doku liest beim Öffnen die Übergabe aus der Ticketakte
// (`?customer=…&device=g12&from=tickets:T-1042&ticket=17&action=reboot#/geraet`, gelesen von
// shared/handoff.js) und führt zum passenden Werkzeug der Geräteseite — public/ticket-handoff.js.
// Geprüft: nur bekannte Aktionen, nichts ohne Klick (kein Netzzugriff in der Datei, nur Hinweis und
// Fokus), Ziel-Adresse, Kopf X-Via-Ticket nur für die vier Handlungen und nur befristet, Hinweistexte.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./public/ticket-handoff.js");

// So liefert shared/handoff.js read() die Übergabe.
const handoff = (over = {}, from = { app: "tickets", ref: "T-1042" }) => ({
  from,
  values: { customer: "11111111-2222-3333-4444-555555555555", device: "g12", ticket: "17", action: "reboot", ...over },
});
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

test("fromHandoff: gültige Übergabe aus tickets → Ticket, Beschriftung, Aktion, Gerät", () => {
  assert.deepEqual(H.fromHandoff(handoff()), { ticketId: 17, ticketLabel: "T-1042", action: "reboot", deviceKey: "g12", shown: false });
  assert.equal(H.fromHandoff(handoff({ action: "remote" })).action, "remote");
  assert.equal(H.fromHandoff(handoff({ action: "script" })).action, "script");
});

test("fromHandoff: nur bekannte Aktionen — alles andere bewirkt nichts (null)", () => {
  for (const action of ["format-c", "shutdown", "delete", "REBOOT", "__proto__", "constructor", "toString", "hasOwnProperty", "", undefined]) {
    assert.equal(H.fromHandoff(handoff({ action })), null, String(action));
  }
  assert.equal(H.fromHandoff(handoff({ action: undefined })), null);
});

test("fromHandoff: nur von tickets, mit gültiger Ticket-ID und einem Geräteschlüssel", () => {
  assert.equal(H.fromHandoff(null), null);
  assert.equal(H.fromHandoff({ from: null, values: {} }), null);
  for (const app of ["assistant", "know", "doku", "customers", "status"]) assert.equal(H.fromHandoff(handoff({}, { app, ref: "T-1" })), null, app);
  for (const ticket of [undefined, "", "0", "abc", "17x", "1234567890", "-1"]) assert.equal(H.fromHandoff(handoff({ ticket })), null, String(ticket));
  for (const device of [undefined, "", "12", "g0", "x1", "g1x"]) assert.equal(H.fromHandoff(handoff({ device })), null, String(device));
});

test("fromHandoff: eine Herkunft ohne Ticketnummer-Form heißt allgemein „Ticket“, nie ungeprüfter Text", () => {
  assert.equal(H.fromHandoff(handoff({}, { app: "tickets", ref: "T-1042" })).ticketLabel, "T-1042");
  assert.equal(H.fromHandoff(handoff({}, { app: "tickets", ref: "" })).ticketLabel, "Ticket");
  assert.equal(H.fromHandoff(handoff({}, { app: "tickets", ref: "<b>x</b>" })).ticketLabel, "Ticket");
  assert.equal(H.fromHandoff(handoff({}, { app: "tickets", ref: "T-12a" })).ticketLabel, "Ticket");
});

test("hashFor: führt zum Werkzeug der Aktion (Fernsteuerung, Benutzer und Anmeldungen, Skripte); Schrankgeräte bleiben bei der Akte", () => {
  const h = (action, deviceKey = "g12") => H.fromHandoff(handoff({ action, device: deviceKey }));
  assert.equal(H.hashFor("/kunden/5/geraete/12", h("remote")), "/kunden/5/geraete/12/werkzeuge/fernsteuerung");
  assert.equal(H.hashFor("/kunden/5/geraete/12", h("reboot")), "/kunden/5/geraete/12/details/benutzer");
  assert.equal(H.hashFor("/kunden/5/geraete/12", h("script")), "/kunden/5/geraete/12/werkzeuge/skripte");
  assert.equal(H.hashFor("/kunden/5/geraete/r7", h("reboot", "r7")), "/kunden/5/geraete/r7", "Schrankgeräte haben keinen Agenten");
  assert.equal(H.hashFor("/kunden/5/geraete/12", null), "/kunden/5/geraete/12");
});

test("Die Aktionsnamen sind genau die, die die Karte in tickets anbietet", () => {
  assert.deepEqual(Object.keys(H.ACTIONS).sort(), ["reboot", "remote", "script"]);
});

test("Nichts ohne Klick: die Datei hat keinen Netzzugriff, kein Klicken, kein Absenden", () => {
  const src = fs.readFileSync(path.join(__dirname, "public", "ticket-handoff.js"), "utf8");
  assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|\.click\s*\(|\.submit\s*\(|requestSubmit|dispatchEvent|window\.open/);
});

test("Hinweis: role=status, Ticket und Aktion genannt, ausdrücklich noch nichts ausgeführt, Rücklink nur mit Adresse", () => {
  const h = H.fromHandoff(handoff());
  const html = H.noticeHtml(h, { escape: esc, ticketUrl: "https://tickets.example.test/#/tickets/17" });
  assert.match(html, /^<div class="callout" role="status" data-ticket-handoff>/);
  assert.match(html, /<strong>T-1042<\/strong>/);
  assert.match(html, /<strong>Neustart anfragen<\/strong>/);
  assert.match(html, /noch nichts ausgeführt/);
  assert.match(html, /erst mit deinem Klick/);
  assert.match(html, /<a href="https:\/\/tickets\.example\.test\/#\/tickets\/17">Zurück zum Ticket<\/a>/);
  assert.doesNotMatch(H.noticeHtml(h, { escape: esc }), /Zurück zum Ticket/);
  // Beschriftung aus der Adresse wird nie als Markup gelesen.
  assert.doesNotMatch(H.noticeHtml({ ...h, ticketLabel: "<img src=x>" }, { escape: esc }), /<img/);
});

test("Hinweis „nicht verfügbar“, wenn das Werkzeug hier nicht erreichbar ist (Recht, Agent, Richtlinie)", () => {
  const h = H.fromHandoff(handoff({ action: "remote" }));
  const html = H.unavailableHtml(h, { escape: esc });
  assert.match(html, /^<div class="callout callout-warn" role="status" data-ticket-handoff>/);
  assert.match(html, /Fernzugriff/);
  assert.match(html, /gerade nicht verfügbar/);
});

// --- apply: Hinweis und Fokus, keine Handlung ----------------------------------------------------
function fakeRoot(found = {}) {
  const inserted = [];
  const focused = [];
  const root = {
    inserted, focused,
    insertAdjacentHTML: (pos, html) => inserted.push([pos, html]),
    querySelector: (sel) => (found[sel] ? { focus: () => focused.push(sel), scrollIntoView: () => focused.push(`scroll:${sel}`) } : null),
  };
  return root;
}
function fakeTimers() {
  const jobs = [];
  return { jobs, setInterval: (fn) => { jobs.push(fn); return jobs.length; }, clearInterval: (id) => { jobs[id - 1] = null; } };
}

test("apply: im passenden Werkzeug erscheint der Hinweis oben und das Eingabefeld bekommt den Fokus — gesendet wird nichts", () => {
  H.clear();
  const h = H.fromHandoff(handoff({ action: "reboot" }));
  H.activate(h, 1000);
  const root = fakeRoot({ "#rr-reason": true });
  const t = fakeTimers();
  assert.equal(H.apply({ tab: "details", sub: "benutzer", root, now: 2000, deps: { ...t, escape: esc } }), true);
  assert.equal(root.inserted.length, 1);
  assert.equal(root.inserted[0][0], "afterbegin");
  assert.match(root.inserted[0][1], /Neustart anfragen/);
  t.jobs.forEach((fn) => fn && fn());
  assert.deepEqual(root.focused, ["#rr-reason", "scroll:#rr-reason"]);
});

test("apply: Fokus je Aktion — Fernzugriff auf „Bildschirm“, Skript auf die Skriptauswahl (nie ein Klick)", () => {
  const cases = { remote: ["werkzeuge", "fernsteuerung", '[data-open="desktop"]'], script: ["werkzeuge", "skripte", "#run-script"], reboot: ["details", "benutzer", "#rr-reason"] };
  for (const [action, [tab, sub, selector]] of Object.entries(cases)) {
    H.clear();
    H.activate(H.fromHandoff(handoff({ action })), 1000);
    const root = fakeRoot({ [selector]: true });
    const t = fakeTimers();
    H.apply({ tab, sub, root, now: 2000, deps: { ...t, escape: esc } });
    t.jobs.forEach((fn) => fn && fn());
    assert.deepEqual(root.focused, [selector, `scroll:${selector}`], action);
  }
});

test("apply: erst wenn das Werkzeug geladen ist — der Fokus wartet, bricht nach der Frist ab und stört nie", () => {
  H.clear();
  H.activate(H.fromHandoff(handoff()), 1000);
  const found = {};
  const root = fakeRoot(found);
  const t = fakeTimers();
  H.apply({ tab: "details", sub: "benutzer", root, now: 2000, deps: { ...t, escape: esc, maxTries: 3 } });
  t.jobs[0]();
  t.jobs[0]();
  assert.deepEqual(root.focused, [], "noch nicht geladen");
  found["#rr-reason"] = true;
  t.jobs[0]();
  assert.deepEqual(root.focused, ["#rr-reason", "scroll:#rr-reason"]);
  assert.equal(t.jobs[0], null, "Wiederholung beendet");
  // Nie geladen: nach maxTries wird aufgegeben.
  H.clear();
  H.activate(H.fromHandoff(handoff()), 1000);
  const never = fakeRoot({});
  const t2 = fakeTimers();
  H.apply({ tab: "details", sub: "benutzer", root: never, now: 2000, deps: { ...t2, escape: esc, maxTries: 3 } });
  for (let i = 0; i < 6; i += 1) t2.jobs[0] && t2.jobs[0]();
  assert.deepEqual(never.focused, []);
  assert.equal(t2.jobs[0], null);
});

test("apply: nur einmal je Übergabe; am falschen Ort „nicht verfügbar“; ohne Übergabe oder nach Ablauf nichts", () => {
  H.clear();
  assert.equal(H.apply({ tab: "details", sub: "benutzer", root: fakeRoot(), now: 1, deps: fakeTimers() }), false, "ohne Übergabe");
  H.activate(H.fromHandoff(handoff({ action: "remote" })), 1000);
  const wrong = fakeRoot();
  assert.equal(H.apply({ tab: "ueberblick", sub: undefined, root: wrong, now: 2000, deps: { ...fakeTimers(), escape: esc } }), true);
  assert.match(wrong.inserted[0][1], /gerade nicht verfügbar/);
  const again = fakeRoot();
  assert.equal(H.apply({ tab: "werkzeuge", sub: "fernsteuerung", root: again, now: 3000, deps: { ...fakeTimers(), escape: esc } }), false, "schon gezeigt");
  assert.equal(again.inserted.length, 0);
  H.clear();
  H.activate(H.fromHandoff(handoff()), 1000);
  assert.equal(H.apply({ tab: "details", sub: "benutzer", root: fakeRoot(), now: 1000 + H.MAX_AGE_MS + 1, deps: fakeTimers() }), false, "nach 30 Minuten verfallen");
});

// --- Kopf für den Rückkanal ---------------------------------------------------------------------------
test("headersFor: X-Via-Ticket nur bei POST auf die vier Handlungen und nur solange die Übergabe gilt", () => {
  H.clear();
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/reboot-request", 1000), {}, "ohne Übergabe");
  H.activate(H.fromHandoff(handoff()), 1000);
  const via = { "X-Via-Ticket": "17" };
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/reboot-request", 2000), via);
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/commands", 2000), via);
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/scripts/run", 2000), via);
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/remote/session", 2000), via);
  assert.deepEqual(H.headersFor("post", "/api/agents/5/remote/session", 2000), via, "Methode unabhängig von der Schreibweise");
  for (const [m, p] of [["GET", "/api/agents/5/reboot-request"], ["DELETE", "/api/reboot-requests/5"], ["POST", "/api/agents/5/remote/install"], ["POST", "/api/customers"], ["POST", "/api/agents/5/scripts/run/x"], [undefined, "/api/agents/5/commands"]]) {
    assert.deepEqual(H.headersFor(m, p, 2000), {}, `${m} ${p}`);
  }
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/commands?x=1", 2000), via, "Abfrageteil stört nicht");
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/commands", 1000 + H.MAX_AGE_MS + 1), {}, "nach 30 Minuten kein Kopf mehr");
  H.clear();
  assert.deepEqual(H.headersFor("POST", "/api/agents/5/commands", 2000), {});
});

// --- Hinweis bleibt sichtbar, wenn der Fokus gesetzt wird (Live-Check 2026-10-01) ------------------------
// Vorher rollte scrollIntoView({ block: "center" }) das Feld in die Mitte und schob den Hinweis darüber
// („Aus Ticket … Zurück zum Ticket“) aus dem sichtbaren Bereich. Jetzt: Hinweis zuerst in Sicht, dann der
// Fokus OHNE eigenes Scrollen des Browsers, dann nur bei Bedarf minimal zum Feld nachrollen.
test("apply: Hinweis wird zuerst in Sicht gerollt, danach Fokus ohne Sprung, danach höchstens minimal zum Feld", () => {
  H.clear();
  H.activate(H.fromHandoff(handoff({ action: "reboot" })), 1000);
  const log = [];
  const notice = { scrollIntoView: (o) => log.push(`notice:${o.block}`) };
  const field = { focus: (o) => log.push(`focus:${o && o.preventScroll ? "preventScroll" : "scrollt"}`), scrollIntoView: (o) => log.push(`field:${o.block}`) };
  const root = {
    insertAdjacentHTML() {},
    querySelector: (sel) => (sel === "[data-ticket-handoff]" ? notice : sel === "#rr-reason" ? field : null),
  };
  assert.equal(H.apply({ tab: "details", sub: "benutzer", root, now: 2000, deps: { ...fakeTimers(), escape: esc } }), true);
  assert.deepEqual(log, ["notice:start", "focus:preventScroll", "field:nearest"]);
  // Nie mehr „center“: das schob den Hinweis über dem Feld aus dem Bild.
  assert.ok(!log.includes("field:center"));
});

test("apply: ohne auffindbaren Hinweis (nicht verfügbar o. Ä.) bleibt der Fokus wie zuvor, nur ohne Mittelstellung", () => {
  H.clear();
  H.activate(H.fromHandoff(handoff({ action: "script" })), 1000);
  const log = [];
  const field = { focus: () => log.push("focus"), scrollIntoView: (o) => log.push(`field:${o.block}`) };
  const root = { insertAdjacentHTML() {}, querySelector: (sel) => (sel === "#run-script" ? field : null) };
  H.apply({ tab: "werkzeuge", sub: "skripte", root, now: 2000, deps: { ...fakeTimers(), escape: esc } });
  assert.deepEqual(log, ["focus", "field:nearest"]);
});

test("Hinweis hat Abstand zur festen Kopfleiste, damit „Aus Ticket … Zurück zum Ticket“ beim Rollen nicht dahinter landet", () => {
  const css = fs.readFileSync(path.join(__dirname, "public", "styles.css"), "utf8");
  assert.match(css, /\[data-ticket-handoff\] \{[^}]*scroll-margin-top:[^;}]*var\(--shell-header-h, var\(--header-h\)\)/);
});
