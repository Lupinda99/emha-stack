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
