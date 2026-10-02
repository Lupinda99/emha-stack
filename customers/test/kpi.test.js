// Kacheln „auf einen Blick" der Kundenakte (public/kpi.js) und die Tätigkeiten-Kappung im
// Cockpit (lib/cockpit.js). Die Kacheln leiten sich nur aus der Cockpit-Antwort ab — geprüft wird,
// dass jeder Zustand ein Zeichen UND ein Wort trägt und die Deep-Links den Kunden mitnehmen.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildKpis, activityItems, KPI_TILES } = require("../public/kpi");
const { sanitizeItems, MAX_ITEMS, MAX_ACTIVITIES } = require("../lib/cockpit");

const ID = "11111111-2222-4333-8444-555555555555";
const appUrl = (slug) => `https://${slug}.example`;

const tickets = {
  slug: "tickets", label: "Service Desk", ok: true, known: true,
  items: [
    { kind: "count", label: "Offene Tickets", value: 4, url: `https://tickets.example/#/tickets?customer=${ID}` },
    { kind: "count", label: "Tickets gesamt", value: 17, url: null },
    { kind: "count", label: "Aktive Verträge", value: 2, url: `https://tickets.example/#/contracts?customer=${ID}` },
    { kind: "ticket", label: "T-1 · Drucker", value: "Offen", severity: "critical" },
    { kind: "ticket", label: "T-2 · VPN", value: "Offen" },
    { kind: "contract", label: "Wartung Basis", value: "3.5 h übrig" },
    { kind: "contract", label: "MSP Plus", value: "1.0 h über Kontingent", severity: "warning" },
  ],
};
const doku = {
  slug: "doku", label: "Dokumentation", ok: true, known: true,
  items: [
    { kind: "count", label: "Geräte", value: 12, url: "https://doku.example/#/kunden/3/geraete" },
    { kind: "count", label: "Reifegrad", value: "68 %", url: "https://doku.example/#/kunden/3/reifegrad" },
  ],
};
const status = {
  slug: "status", label: "Monitoring", ok: true, known: true,
  items: [{ kind: "count", label: "Überwachte Dienste", value: 5, url: `https://status.example/#/monitors?customer=${ID}` }],
};

function byKey(tiles) {
  return Object.fromEntries(tiles.map((t) => [t.key, t]));
}

test("vier Kacheln in fester Reihenfolge", () => {
  const tiles = buildKpis([tickets, doku, status], { centralId: ID, appUrl });
  assert.deepEqual(tiles.map((t) => t.label), KPI_TILES.map((t) => t.label));
  assert.deepEqual(tiles.map((t) => t.label), ["Offene Tickets", "Doku-Reifegrad", "Monitoring", "Verträge/Kontingent"]);
});

test("Offene Tickets: Zahl, SLA-Verletzung als Zeichen und Wort, Link der Modulantwort", () => {
  const t = byKey(buildKpis([tickets], { centralId: ID, appUrl })).tickets;
  assert.equal(t.value, "4");
  assert.equal(t.state, "crit");
  assert.equal(t.sign, "✕");
  assert.match(t.sub, /SLA verletzt/);
  assert.equal(t.url, `https://tickets.example/#/tickets?customer=${ID}`);
});

test("Offene Tickets: nichts offen ist ein ✓, keine leere Kachel", () => {
  const quiet = { ...tickets, items: [{ kind: "count", label: "Offene Tickets", value: 0 }, { kind: "count", label: "Tickets gesamt", value: 3 }] };
  const t = byKey(buildKpis([quiet], { centralId: ID, appUrl })).tickets;
  assert.equal(t.state, "ok");
  assert.equal(t.sign, "✓");
  assert.equal(t.value, "0");
  // Ohne Link in der Antwort: Startseite des Moduls mit ?customer=<uuid>.
  assert.equal(t.url, `https://tickets.example/?customer=${ID}`);
});

test("Doku-Reifegrad: Wert aus der Modulantwort, sonst ehrlich „nicht gemeldet“", () => {
  const withMaturity = byKey(buildKpis([doku], { centralId: ID, appUrl })).doku;
  assert.equal(withMaturity.value, "68 %");
  assert.match(withMaturity.sub, /12 Geräte/);
  assert.equal(withMaturity.url, "https://doku.example/#/kunden/3/reifegrad");

  const without = byKey(buildKpis([{ ...doku, items: [doku.items[0]] }], { centralId: ID, appUrl })).doku;
  assert.equal(without.value, "—");
  assert.match(without.sub, /Reifegrad nicht gemeldet/);
  assert.equal(without.url, "https://doku.example/#/kunden/3/geraete");
});

test("Monitoring: Störungen zählen, sonst „in Ordnung“ mit ✓", () => {
  const ok = byKey(buildKpis([status], { centralId: ID, appUrl })).monitoring;
  assert.equal(ok.state, "ok");
  assert.equal(ok.sign, "✓");
  assert.equal(ok.value, "in Ordnung");
  assert.match(ok.sub, /5 überwachte Dienste/);

  const down = { ...status, items: [...status.items, { kind: "alarm", label: "Mailserver", value: "down", severity: "critical", url: "https://status.example/#/m/1" }, { kind: "backup", label: "NAS", value: "kein Signal", severity: "warning" }] };
  const bad = byKey(buildKpis([down], { centralId: ID, appUrl })).monitoring;
  assert.equal(bad.state, "crit");
  assert.equal(bad.sign, "✕");
  assert.equal(bad.value, "2 Störungen");
  assert.equal(bad.url, "https://status.example/#/m/1");
});

test("Verträge/Kontingent: Überzug zuerst, als ! mit Wort", () => {
  const c = byKey(buildKpis([tickets], { centralId: ID, appUrl })).contracts;
  assert.equal(c.state, "warn");
  assert.equal(c.sign, "!");
  assert.equal(c.value, "1,0 h über Kontingent", "deutsches Dezimalkomma");
  assert.match(c.sub, /2 aktive Verträge · MSP Plus/);
  assert.equal(c.url, `https://tickets.example/#/contracts?customer=${ID}`);

  const none = { ...tickets, items: [{ kind: "count", label: "Aktive Verträge", value: 0 }] };
  assert.equal(byKey(buildKpis([none], { centralId: ID, appUrl })).contracts.value, "kein Vertrag");
});

test("nicht erreichbar vs. kein Zugriff vs. nicht angebunden bleiben unterscheidbar", () => {
  const tiles = byKey(buildKpis([{ slug: "tickets", label: "Service Desk", ok: false, items: [] }, { slug: "status", ok: true, known: false, items: [] }], { centralId: ID, appUrl }));
  assert.equal(tiles.tickets.sub, "nicht erreichbar");
  assert.equal(tiles.tickets.sign, "✕");
  assert.equal(tiles.contracts.sub, "nicht erreichbar");
  assert.equal(tiles.doku.sub, "kein Zugriff"); // doku fehlt in der Antwort = nicht freigegeben
  assert.equal(tiles.doku.url, null);
  assert.equal(tiles.monitoring.sub, "nicht angebunden");
  for (const t of Object.values(tiles)) assert.ok(t.sign, `${t.key} braucht ein Zeichen`);
});

test("Tätigkeiten nur aus tickets und nur kind=activity", () => {
  const withActs = { ...tickets, items: [...tickets.items, { kind: "activity", label: "Drucker neu eingerichtet", value: "AZ0 · 0:30", meta: { date: "22.09.", author: "Anna" } }] };
  assert.deepEqual(activityItems([withActs]).map((i) => i.label), ["Drucker neu eingerichtet"]);
  assert.deepEqual(activityItems([tickets]), []);
  assert.deepEqual(activityItems([{ ...doku, items: [{ kind: "activity", label: "x", value: 1 }] }]), []);
});

test("Cockpit-Kappung: Tätigkeiten verdrängen keine Kachelzeilen", () => {
  const rows = Array.from({ length: MAX_ITEMS }, (_, i) => ({ kind: "count", label: `Zeile ${i}`, value: i }));
  const acts = Array.from({ length: 7 }, (_, i) => ({ kind: "activity", label: `Tätigkeit ${i}`, value: "AZ0 · 0:15" }));
  const out = sanitizeItems({ items: [...rows.slice(0, 3), ...acts.slice(0, 2), ...rows.slice(3), ...acts.slice(2)] });
  assert.equal(out.filter((i) => i.kind !== "activity").length, MAX_ITEMS);
  // Das rohe Fenster ist MAX_ITEMS + MAX_ACTIVITIES breit: hier fallen die letzten Tätigkeiten
  // heraus, nie eine Kachelzeile.
  assert.ok(out.filter((i) => i.kind === "activity").length <= MAX_ACTIVITIES);
  assert.equal(out.find((i) => i.kind === "activity").label, "Tätigkeit 0");
});

// Regressionslauf 2026-09-30 (F2/F3): ohne RMM-Recht fehlt die Alarm-Zeile, „Neues Ticket“ braucht tickets.anlegen.
test("withoutRmmItems entfernt nur die Alarm-Zeile der Doku-Kachel", () => {
  const { withoutRmmItems } = require("../public/kpi");
  const apps = [
    { slug: "doku", ok: true, items: [
      { kind: "count", label: "Geräte", value: 3 },
      { kind: "alarm", label: "Offene Alarme", value: 2, url: "https://doku.example/#/alarme" },
    ] },
    { slug: "status", ok: true, items: [{ kind: "alarm", label: "Offene Alarme", value: 1 }] },
  ];
  const out = withoutRmmItems(apps);
  assert.deepEqual(out[0].items.map((i) => i.label), ["Geräte"]);
  assert.equal(out[1].items.length, 1, "andere Module bleiben unberührt");
  assert.equal(apps[0].items.length, 2, "Eingabe wird nicht verändert");
  assert.deepEqual(withoutRmmItems(null), []);
});

// Nachbesserung Welle J (Befund 2): ein doku ohne `withPerm` (Übergang beim Ausrollen) zählt die RMM-Alarme noch im freien Wert mit.
test("withoutRmmItems: „Geräte … davon n mit Problemen“ eines älteren doku wird zur nackten Zahl ohne Warnton; die freie Fassung eines aktuellen bleibt", () => {
  const { withoutRmmItems } = require("../public/kpi");
  const legacy = { kind: "count", label: "Geräte", value: "12, davon 3 mit Problemen", url: "https://doku.example/#/geraet", severity: "warning" };
  const [old] = withoutRmmItems([{ slug: "doku", ok: true, items: [legacy] }]);
  assert.deepEqual(old.items, [{ kind: "count", label: "Geräte", value: 12, url: "https://doku.example/#/geraet" }]);
  assert.equal(legacy.value, "12, davon 3 mit Problemen", "Eingabe wird nicht verändert");
  // Die freie Fassung eines aktuellen doku (abgelaufene Garantie, Dokumentation) bleibt mit Zahl und Warnton.
  const free = { kind: "count", label: "Geräte", value: "12, davon 1 mit abgelaufener Garantie", severity: "warning" };
  assert.deepEqual(withoutRmmItems([{ slug: "doku", ok: true, items: [free] }])[0].items, [free]);
  // Andere Kacheln und andere Module bleiben, wie sie sind.
  const other = { kind: "count", label: "Standorte", value: "2, davon 1 mit Problemen" };
  assert.deepEqual(withoutRmmItems([{ slug: "doku", ok: true, items: [other] }])[0].items, [other]);
  const tickets = { slug: "tickets", ok: true, items: [legacy] };
  assert.equal(withoutRmmItems([tickets])[0], tickets);
});

test("withoutRmmItems entfernt auch „RMM-Abdeckung“ (Link in den RMM-Abgleich), die Zeile selbst bleibt sonst lesbar", () => {
  const { withoutRmmItems, cockpitRow } = require("../public/kpi");
  const tile = { kind: "count", label: "RMM-Abdeckung", value: "12/15 Geräte · 3 ohne Agent", url: "https://doku.example/?customer=c#/rmm/abgleich", severity: "info", meta: { withAgent: 12, total: 15, exempt: 0, orphaned: 3 } };
  const out = withoutRmmItems([{ slug: "doku", ok: true, items: [{ kind: "count", label: "Geräte", value: 15 }, tile] }]);
  assert.deepEqual(out[0].items.map((i) => i.label), ["Geräte"]);
  // Mit Recht: Zeile mit Zeichen und Wort, die Zahlen aus meta erscheinen nicht als rohe Schlüssel.
  const row = cockpitRow(tile);
  assert.equal(row.sign, "•");
  assert.equal(row.detail, "12/15 Geräte · 3 ohne Agent");
  assert.equal(row.meta, "");
});

test("Kundenakte: Alarm-Zeile nur mit rmm.view, Neues Ticket nur mit tickets.anlegen", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(src, /can\("rmm\.view"\) \? data\.apps : withoutRmmItems\(data\.apps\)/);
  assert.match(src, /can\("tickets\.anlegen"\) \? \{ label: "Neues Ticket", href: at\("tickets", "\/#\/new"\) \} : null/);
  assert.match(src, /customerModuleLinks[\s\S]{0,900}\]\.filter\(Boolean\)/);
});

// Gesundheitsscore (Paket D1): Kachel aus doku — nur mit rmm.view, Stufe als Zeichen, Trend und
// kritische Geräte als lesbare Metazeile statt roher Schlüssel; erscheint als Risiko, wenn kritisch.
test("Gesundheitsscore-Kachel: nur mit rmm.view, Zeichen aus der Schwere, Trend und kritische Geräte lesbar", () => {
  const { withoutRmmItems, cockpitRow, metaText, riskItems } = require("../public/kpi");
  const tile = { kind: "count", label: "Gesundheitsscore", value: "58 · kritisch", url: "https://doku.example/?customer=c#/kunde", severity: "critical",
    meta: { score: 58, level: "kritisch", critical: 2, devices: 6, trend: "▼ schlechter" } };
  const out = withoutRmmItems([{ slug: "doku", ok: true, items: [{ kind: "count", label: "Geräte", value: 15 }, tile] }]);
  assert.deepEqual(out[0].items.map((i) => i.label), ["Geräte"]);
  const row = cockpitRow(tile);
  assert.equal(row.sign, "✕");
  assert.equal(row.tone, "danger");
  assert.equal(row.value, "58 · kritisch");
  assert.equal(row.meta, "▼ schlechter · 2 Geräte kritisch");
  assert.equal(metaText({ meta: { critical: 1 } }), "1 Gerät kritisch");
  assert.equal(metaText({ meta: { critical: 0, trend: "▲ besser" } }), "▲ besser");
  assert.equal(riskItems([{ slug: "doku", label: "Dokumentation", ok: true, items: [tile] }])[0].label, "Gesundheitsscore");
});
