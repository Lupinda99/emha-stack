"use strict";
// Kunde › Überblick, Karte Dokumentation und Statuszeile der Geräteliste (Abnahme Welle 2, N3/H7): jede Zahl führt auf eine Liste mit
// genau so vielen Einträgen oder nennt ihre Einheit. public/customer-overview-ui.js ist ein Browserskript ohne Exporte —
// hier läuft es in einem vm-Kontext mit dem einen Helfer, den es braucht (escapeHtml).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ctx = vm.createContext({ escapeHtml: esc });
vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8"), ctx, { filename: "customer-overview-ui.js" });
const { coDocuCardHtml, coDeviceStatusHtml } = vm.runInContext("({ coDocuCardHtml, coDeviceStatusHtml })", ctx);

const counts = {
  devices: 27, devices_without_location: 2, rack_devices: 6, pending_suggestions: 3, users: 12, linked_users: 10,
  m365_members: 12, m365_mfa: 6, m365_mfa_unknown: 3, licenses: 7, racks: 1,
};
const expiring = { licenses: [], all: { days: 90, total: 3, assets: [] } };
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const rows = (kinds) => kinds.flatMap(([rowKind, n]) => Array.from({ length: n }, () => ({ rowKind })));

test("Geräte: die Zahl ist die Länge der Liste (dokumentiert + nur Schrank + nur Agent), nicht nur der dokumentierte Bestand", () => {
  const html = coDocuCardHtml({ customerId: 33, counts, expiring, deviceRows: rows([["device", 27], ["rack", 5], ["agent", 1]]), suggestionDevices: 2 });
  assert.match(html, /<dt>Geräte<\/dt><dd><a href="#\/kunden\/33\/geraete">33<\/a>/);
  const t = text(html);
  assert.match(t, /33 · 27 dokumentiert · 5 nur im Schrank · 1 nur Agent · 2 ohne Standort/);
  assert.doesNotMatch(t, /davon im Schrank/, "das alte „27 · 6 davon im Schrank“ wirkte, als wären die Schrankgeräte schon mitgezählt");
  // Schränke zählt weiter alle eingebauten Geräte (auch die mit Doku-Datensatz) und sagt es.
  assert.match(t, /6 eingebaute Geräte/);
});

test("Geräte: ohne Zeilen der Liste (nicht geladen) bleibt die Zahl des Servers, ohne erfundene Aufteilung", () => {
  const t = text(coDocuCardHtml({ customerId: 33, counts, expiring }));
  assert.match(t, /Geräte 27 · 2 ohne Standort · 6 im Schrank/);
  assert.doesNotMatch(t, /dokumentiert/);
});

test("Erkannte Änderungen: Zahl der Vorschläge, Link auf die gefilterte Geräteliste, Zusatz nennt die Geräte", () => {
  const html = coDocuCardHtml({ customerId: 33, counts, expiring, deviceRows: rows([["device", 27]]), suggestionDevices: 2 });
  assert.match(html, /<a href="#\/kunden\/33\/geraete\?filter=vorschlaege">3<\/a>/);
  assert.match(text(html), /3 · Vorschläge des Agenten auf 2 Geräten prüfen/);
  const one = coDocuCardHtml({ customerId: 33, counts: { ...counts, pending_suggestions: 1 }, expiring, deviceRows: rows([["device", 1]]), suggestionDevices: 1 });
  assert.match(text(one), /1 · Vorschläge des Agenten auf 1 Gerät prüfen/);
  // Kein Gerät hinter den Vorschlägen: keine leere gefilterte Liste, sondern die ganze Liste.
  const none = coDocuCardHtml({ customerId: 33, counts, expiring, deviceRows: rows([["device", 27]]), suggestionDevices: 0 });
  assert.match(none, /<a href="#\/kunden\/33\/geraete">3<\/a>/);
  assert.match(text(coDocuCardHtml({ customerId: 33, counts: { ...counts, pending_suggestions: 0 }, expiring })), /Erkannte Änderungen keine/);
});

test("MFA: Konten mit MFA von den aktiven Konten; „ohne MFA“ öffnet genau diese Konten; mit + ohne + unbekannt = alle", () => {
  const html = coDocuCardHtml({ customerId: 33, counts, expiring });
  assert.match(html, /<a href="#\/kunden\/33\/it-doku\?tab=m365">6 von 12 aktiven Konten<\/a>/);
  assert.match(html, /<a href="#\/kunden\/33\/it-doku\?tab=m365&amp;filter=ohne-mfa">3 ohne MFA<\/a>/);
  assert.match(text(html), /6 von 12 aktiven Konten ✕ 3 ohne MFA · \? 3 unbekannt/);
  const all = text(coDocuCardHtml({ customerId: 33, counts: { ...counts, m365_mfa: 12, m365_mfa_unknown: 0 }, expiring }));
  assert.match(all, /12 von 12 aktiven Konten ✓ alle mit MFA/);
  const unknown = text(coDocuCardHtml({ customerId: 33, counts: { ...counts, m365_mfa: 0, m365_mfa_unknown: 12 }, expiring }));
  assert.match(unknown, /Status unbekannt \(ohne Entra ID P1\)/);
  assert.doesNotMatch(unknown, /ohne MFA/);
  assert.doesNotMatch(text(coDocuCardHtml({ customerId: 33, counts: { ...counts, m365_members: 0 }, expiring })), /MFA/, "ohne verbundenen Tenant keine Zeile");
});

test("Statuszeile der Geräteliste: der erste Befund steht nicht doppelt (Wort und Zusatz), danach die Verbindung", () => {
  const warn = { health: { st: "st-warn", sign: "!", word: "1 offener Alarm (Info)" }, issue: "1 offener Alarm (Info)", connection: { dot: "is-ok", label: "Online" } };
  const t = text(coDeviceStatusHtml(warn));
  assert.equal((t.match(/1 offener Alarm/g) || []).length, 1);
  assert.match(t, /! 1 offener Alarm \(Info\) · Online/);
  assert.match(coDeviceStatusHtml(warn), /class="dot is-ok"/, "die Verbindung bekommt wieder ihren Punkt (online)");
  // Anderer Befund als das Wort: bleibt als Zusatz, ohne Punkt.
  const other = { health: { st: "st-warn", sign: "!", word: "Warnung" }, issue: "Platte C: zu 91 % voll", connection: { dot: "is-ok", label: "Online" } };
  assert.match(text(coDeviceStatusHtml(other)), /! Warnung · Platte C: zu 91 % voll/);
  // Offline: die Verbindung sagt es („Offline seit 4 Tagen“), kein zweites Wort.
  const off = { health: { st: "st-off", sign: "○", word: "Offline" }, issue: "", connection: { dot: "is-never", label: "Offline seit 4 Tagen" } };
  assert.equal(text(coDeviceStatusHtml(off)).trim(), "○ Offline seit 4 Tagen");
});
