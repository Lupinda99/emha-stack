"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ticketsHtml } = require("../public/device-tickets");

test("Tickets am Gerät: Nummer, Titel, Statuswort und Link", () => {
  const html = ticketsHtml({ available: true, open: [{ label: "T-1019", title: "Server <offline>", statusWord: "In Bearbeitung", url: "https://tickets.example/#/tickets/9" }], closed: [] });
  assert.match(html, /<a href="https:\/\/tickets\.example\/#\/tickets\/9">T-1019<\/a>/);
  assert.match(html, /Server &lt;offline&gt;/);
  assert.match(html, /In Bearbeitung/);
  assert.match(html, /Keine offenen|Offen/);
});

test("Tickets am Gerät: kein Link bei unzulässiger URL, nicht verfügbar, leer", () => {
  assert.doesNotMatch(ticketsHtml({ open: [{ label: "T-1", title: "x", statusWord: "Offen", url: "javascript:alert(1)" }], closed: [] }), /<a /);
  assert.match(ticketsHtml({ available: false }), /Nicht verfügbar/);
  assert.match(ticketsHtml({ available: true, open: [], closed: [] }), /Keine Tickets/);
});

test("Tickets am Gerät: erledigte getrennt", () => {
  const html = ticketsHtml({ open: [], closed: [{ label: "T-2", title: "y", statusWord: "Gelöst", url: "https://t/#/tickets/2" }] });
  assert.match(html, /Zuletzt erledigt/);
  assert.match(html, /Keine offenen Tickets/);
});

const { newTicketHtml } = require("../public/device-tickets");

test("Ticket anlegen am Gerät: Link nur bei ausdrücklichem canCreate, sonst deaktiviert mit Grund (fail-closed)", () => {
  const href = "https://tickets.example/#/new?x=1&y=2";
  assert.match(newTicketHtml(href, { available: true, canCreate: true }), /^<a class="btn btn-secondary btn-sm" href="https:\/\/tickets.example\/#\/new\?x=1&amp;y=2">Ticket anlegen<\/a>$/);
  for (const data of [null, undefined, {}, { available: true }, { available: true, canCreate: false }, { available: true, canCreate: "true" }, { available: false, canCreate: true }]) {
    const html = newTicketHtml(href, data);
    assert.match(html, /<button [^>]*disabled/, JSON.stringify(data));
    assert.doesNotMatch(html, /<a /);
    assert.match(html, /title="[^"]+"/);
  }
  assert.match(newTicketHtml(href, { available: true, canCreate: false }), /Tickets anlegen/);
  assert.match(newTicketHtml(href, null), /nicht prüfbar/);
  assert.equal(newTicketHtml("", { canCreate: true }), "");
});

// Paket D2 wiederkehrend (2026-10-01): Hinweis „Alarm 4× in 30 Tagen – Problem-Ticket T-…“.
const { recurrenceHintHtml } = require("../public/device-tickets");

test("Wiederkehrend am Gerät: Art, Anzahl, Problem-Ticket mit Wort und Link, Muster-Link", () => {
  const html = recurrenceHintHtml({ recurrences: [{ kind: "alarm", title: "Dienst <Spooler> gestoppt", countText: "4× in 30 Tagen", url: "https://tickets.example/#/wiederkehrend?id=7", problem: { label: "T-1040", word: "offen", url: "https://tickets.example/#/tickets/40" } }] });
  assert.match(html, /Alarm 4× in 30 Tagen – Problem-Ticket <a href="https:\/\/tickets\.example\/#\/tickets\/40">T-1040<\/a> \(offen\)/);
  assert.match(html, /Dienst &lt;Spooler&gt; gestoppt/);
  assert.match(html, /<a href="https:\/\/tickets\.example\/#\/wiederkehrend\?id=7">Muster ansehen<\/a>/);
  assert.match(html, /^<p class="callout callout-warn[^"]*">! /, "Zeichen und Wort, nicht nur Farbe");
});

test("Wiederkehrend am Gerät: ohne Problem-Ticket, Anfrage, unsichere Links, nichts da", () => {
  const html = recurrenceHintHtml({ recurrences: [{ kind: "anfrage", title: "x", countText: "3× in 60 Tagen", url: "javascript:alert(1)", problem: null }] });
  assert.match(html, /Anfrage 3× in 60 Tagen – noch kein Problem-Ticket/);
  assert.doesNotMatch(html, /<a /);
  assert.equal(recurrenceHintHtml({ recurrences: [] }), "");
  assert.equal(recurrenceHintHtml(null), "");
  assert.equal(recurrenceHintHtml({ available: false, recurrences: [{ kind: "alarm", countText: "3× in 30 Tagen" }] }), "");
});

test("Tickets am Gerät: der Hinweis steht über der Ticketliste, auch ohne Tickets", () => {
  const rec = { kind: "alarm", title: "t", countText: "3× in 30 Tagen", problem: null };
  const html = ticketsHtml({ available: true, open: [{ label: "T-1", title: "a", statusWord: "Offen", url: "https://t/#/tickets/1" }], closed: [], recurrences: [rec] });
  assert.ok(html.indexOf("Alarm 3× in 30 Tagen") < html.indexOf("T-1"));
  assert.match(ticketsHtml({ available: true, open: [], closed: [], recurrences: [rec] }), /Alarm 3× in 30 Tagen[\s\S]*Keine Tickets/);
});
