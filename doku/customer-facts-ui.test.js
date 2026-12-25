"use strict";
// Kunden-Überblick, Karten Netzwerk, Standorte & Schränke und Läuft ab (public/customer-facts-ui.js). Browser-Skript ohne Exporte: es
// läuft in einem vm-Kontext mit den Helfern, die es braucht.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
function load({ canWrite = true, canEnroll = true } = {}) {
  const ctx = vm.createContext({
    escapeHtml: esc, meState: { canWrite, canViewSecrets: true }, can: () => canEnroll, COPY_ICON: "<svg></svg>",
    window: { dokuNav: require("./public/nav-map.js"), dokuRackCanvas: require("./public/racks-canvas.js") },
    sensitiveWrapHtml: (n, has, url) => `<span data-reveal-url="${esc(url)}">${has ? "••••••••" : "—"}</span>`,
  });
  // Felder und Wertdarstellung aus den echten Dateien, damit Karte und Reiter Netzwerk dasselbe zeigen.
  const layout = read("app-itdoku.js");
  vm.runInContext(layout.slice(layout.indexOf("const NETWORK_OVERVIEW_LAYOUT = ["), layout.indexOf("const NETWORK_OVERVIEW_GROUPS")), ctx);
  const tabs = read("app-itdoku-tabs.js");
  vm.runInContext(tabs.slice(tabs.indexOf("function networkValueHtml("), tabs.indexOf("// opts.title: Name des Standorts")), ctx);
  vm.runInContext(read("customer-facts-ui.js"), ctx, { filename: "customer-facts-ui.js" });
  return vm.runInContext("({ coNetworkBodyHtml, coNetworkCardHtml, coPlacesCardHtml, coExpiringCardHtml, coMainLocation, coNoAgentsCardHtml })", ctx);
}
const F = load();

const overview = { oeffentliche_ip: "203.0.113.7", ip_adressbereich: "192.0.2.0/24", gateway: "192.0.2.1", dns: "", domaene: "kunde.example", telefonanlage: "3CX", telefonanlage_link: "https://pbx.example", has_secret: true };

test("Netzwerk: nur ausgefüllte Felder, Adressen mit Kopierknopf, das Fehlende in einer Zeile", () => {
  const html = F.coNetworkBodyHtml({ customerId: "3", locationId: 9, overview });
  const t = text(html);
  assert.match(t, /Öffentliche IP 203\.0\.113\.7/);
  assert.match(t, /Netz 192\.0\.2\.0\/24/, "kurze Bezeichnung in der schmalen Karte");
  assert.doesNotMatch(html, /<dt>DNS<\/dt>/);
  assert.match(t, /Fehlt noch: DHCP-Bereich, DNS, Domänen-Admin, Mailsystem/);
  assert.match(html, /data-copy="192\.0\.2\.1"[^>]*aria-label="Gateway kopieren"/);
  assert.doesNotMatch(html, /aria-label="Telefonanlage kopieren"/, "nur, was man woanders eintippt");
  assert.match(html, /href="https:\/\/pbx\.example"[^>]*rel="noopener noreferrer"/);
  // Das Passwort steht nie im Markup, nur sein Abruf.
  assert.match(html, /data-reveal-url="\/api\/locations\/9\/network-overview\/reveal"/);
  assert.match(html, /href="#\/kunden\/3\/it-doku\?tab=network-overview&amp;location=9&amp;open=bearbeiten">Ergänzen<\/a>/);
});

test("Netzwerk: leer mit einem Weg nach vorn, Lesende ohne Knopf; Werte aus der Datenbank nie als Markup", () => {
  assert.match(text(F.coNetworkBodyHtml({ customerId: "3", locationId: 9, overview: {} })), /noch nichts eingetragen\. Netzwerkdaten eintragen/);
  const R = load({ canWrite: false });
  assert.doesNotMatch(R.coNetworkBodyHtml({ customerId: "3", locationId: 9, overview: {} }), /<a /);
  assert.doesNotMatch(R.coNetworkBodyHtml({ customerId: "3", locationId: 9, overview }), /Ergänzen/);
  const evil = F.coNetworkBodyHtml({ customerId: "3", locationId: 9, overview: { gateway: '"><img src=x>' } });
  assert.ok(!evil.includes("<img"));
});

test("Netzwerk: Auswahl nur bei mehreren Standorten, der größte zuerst", () => {
  const one = F.coNetworkCardHtml({ customerId: "3", locations: [{ id: 1, name: "Zentrale" }], locationId: 1 });
  assert.doesNotMatch(one, /<select/);
  const two = F.coNetworkCardHtml({ customerId: "3", locations: [{ id: 1, name: "Bauhof" }, { id: 2, name: "Zentrale" }], locationId: 2 });
  assert.match(two, /<option value="2" selected>Zentrale<\/option>/);
  assert.match(two, /tab=network-overview&amp;location=2/);
  assert.equal(F.coMainLocation([{ id: 1, device_count: 4 }, { id: 2, device_count: 30 }]).id, 2);
  assert.equal(F.coMainLocation([{ id: 1, rack_count: 0 }, { id: 2, rack_count: 0 }]).id, 1);
  assert.equal(F.coMainLocation([]), null);
  assert.match(text(F.coNetworkCardHtml({ customerId: "3", locations: [], locationId: null })), /Noch kein Standort angelegt/);
});

const locations = [{ id: 1, name: "Hauptstandort", notes: "", device_count: 30, rack_count: 3, rack_device_count: 23, wlan_count: 1 }];
const racks = [
  { id: 32, name: "Verteiler 1", location_id: 1, room_id: 3, room_row: 1, room_pos: 1, height_u: 42, used_u: 7 },
  { id: 33, name: "Verteiler 2", location_id: 1, room_id: 3, room_row: 1, room_pos: 2, height_u: 42, used_u: 12 },
  { id: 40, name: "Werkstatt", location_id: 1, room_id: null, height_u: 20, used_u: 5 },
];
test("Standorte & Schränke: jeder Schrank ein Klick, Räume mit „nebeneinander“, Zahl neben dem Balken", () => {
  const html = F.coPlacesCardHtml({ customerId: "3", locations, details: [{ id: 1, street: "Weg 1", zip: "89000", city: "Ulm", access_notes: "Klingel" }], racks, rooms: [{ id: 3, name: "Serverraum", location_id: 1 }], counts: { devices_without_location: 0 } });
  const t = text(html);
  for (const id of [32, 33, 40]) assert.match(html, new RegExp(`href="#/schrank/${id}"`));
  assert.match(html, /href="#\/raum\/3">Serverraum<\/a><a class="text-xs" href="#\/schrank\/32\?neben=33">nebeneinander<\/a>/);
  assert.match(t, /Verteiler 1 7 von 42 HE/);
  assert.match(html, /data-bar="17"/, "Balken über data-bar (kein style im Markup)");
  assert.match(t, /Weg 1, 89000 Ulm Zugang: Klingel/);
  assert.match(t, /30 Geräte 23 im Schrank 1 WLAN/);
  assert.match(t, /Ohne Raum/);
});

test("Standorte & Schränke: viele Schränke werden begrenzt, Schränke ohne Standort gehen nicht verloren", () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, name: `S${i + 1}`, location_id: 1, room_id: null, height_u: 42, used_u: 1 }));
  const html = F.coPlacesCardHtml({ customerId: "3", locations, racks: many, rooms: [], counts: { devices_without_location: 0 } });
  assert.equal((html.match(/class="co-rack"/g) || []).length, 12);
  assert.match(text(html), /und 3 weitere Schränke/);
  const lost = F.coPlacesCardHtml({ customerId: "3", locations: [], racks: [{ ...racks[2], location_id: null }], rooms: [], counts: { devices_without_location: 2 } });
  assert.match(lost, /href="#\/schrank\/40"/);
  assert.match(text(lost), /Ohne Standort 2 Geräte noch keinem Standort zugeordnet/);
});

test("Läuft ab: alle Arten von Fristen, jede führt an ihren Ort; ohne Termine keine Karte", () => {
  assert.equal(F.coExpiringCardHtml({ customerId: "3", expiring: { days: 90, total: 0, items: [] } }), "");
  assert.equal(F.coExpiringCardHtml({ customerId: "3" }), "");
  const html = F.coExpiringCardHtml({
    customerId: "3",
    expiring: { days: 90, total: 9, items: [
      { kind: "license", id: 6, typeName: "Lizenz", title: "AV", field: "Ablaufdatum", daysLeft: -3, url: "/kunden/3/it-doku?tab=licenses" },
      { kind: "credential", id: 4, typeName: "Zugang", title: "Firewall", field: "Erneuerung fällig", daysLeft: 0, url: "/kunden/3/zugaenge" },
      { kind: "asset", id: 8, typeName: "Domain", title: "example.de", field: "Läuft ab am", daysLeft: 12, url: "/kunden/3/assets/8" },
      { kind: "warranty", id: 7, typeName: "Garantie", title: "SRV-01", field: "Garantie bis", daysLeft: 40, url: "/kunden/3/geraete/7" },
      { kind: "m365", id: 2, typeName: "Microsoft 365", title: "Business Premium", field: "Verlängerung (5 Lizenzen)", daysLeft: 41, url: "/kunden/3/it-doku?tab=m365" },
    ] },
  });
  const t = text(html);
  assert.match(t, /AV ✕ seit 3 Tagen abgelaufen · Lizenz /);
  assert.match(t, /Firewall ! läuft heute ab · Zugang · Erneuerung fällig/);
  assert.match(t, /example\.de ! in 12 Tagen · Domain · Läuft ab am/);
  assert.match(t, /SRV-01 in 40 Tagen · Garantie /);

  for (const href of ["#/kunden/3/it-doku?tab=licenses&amp;open=6", "#/kunden/3/zugaenge?open=4", "#/kunden/3/assets/8", "#/kunden/3/geraete/7", "#/kunden/3/it-doku?tab=m365"]) {
    assert.ok(html.includes(`href="${href}"`), href);
  }
  assert.match(html, /href="#\/fristen\?tage=90&amp;kunde=3">Alle 9<\/a>/);
});

test("Läuft ab: eine Schrankprüfung ist fällig, nicht abgelaufen – Wort und Zeichen, Link auf den Schrank", () => {
  const html = F.coExpiringCardHtml({
    customerId: "3",
    expiring: { days: 90, total: 3, items: [
      { kind: "rackcheck", id: 9, typeName: "Schrankprüfung", title: "Verteiler EG", field: "Prüfung vor Ort", daysLeft: -12, url: "/schrank/9" },
      { kind: "rackcheck", id: 10, typeName: "Schrankprüfung", title: "Verteiler OG", field: "Prüfung vor Ort", daysLeft: 0, url: "/schrank/10" },
      { kind: "rackcheck", id: 11, typeName: "Schrankprüfung", title: "Verteiler UG", field: "Prüfung vor Ort", daysLeft: 20, url: "/schrank/11" },
    ] },
  });
  const t = text(html);
  assert.match(t, /Verteiler EG ✕ überfällig seit 12 Tagen · Schrankprüfung(?! ·)/);
  assert.match(t, /Verteiler OG ! heute fällig · Schrankprüfung/);
  assert.match(t, /Verteiler UG ! in 20 Tagen · Schrankprüfung/);
  for (const id of [9, 10, 11]) assert.ok(html.includes(`href="#/schrank/${id}"`), id);
});

test("Ohne Agent: leiser Hinweis, der Knopf nur mit Recht", () => {
  assert.match(F.coNoAgentsCardHtml("3"), /btn btn-secondary btn-sm" href="#\/kunden\/3\/rmm\?abschnitt=installation"/);
  assert.doesNotMatch(load({ canEnroll: false }).coNoAgentsCardHtml("3"), /<a /);
});
