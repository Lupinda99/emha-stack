"use strict";
// Geräteseite (Ninja-Umbau Welle 1, 2026-09-30): reiner Teil von public/device-page-ui.js —
// Reiter und Unterpunkte je Gerät und Recht, Adressen, Zustand, Symbolwahl, Verlaufslinie.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("./public/device-page-ui.js");

const ALL_TOOLS = P.TOOL_SUBS.map((s) => s.key);
const full = { device: true, agent: true, rmm: true, software: true, hyperv: false, tools: ALL_TOOLS, alerts: 2 };
const keys = (tabs) => tabs.map((t) => t.key);

test("Reiter eines Geräts mit Agent und allen Rechten: neun in fester Reihenfolge, Alarme mit Zahl", () => {
  const tabs = P.tabsFor(full);
  assert.deepEqual(keys(tabs), ["ueberblick", "details", "patching", "software", "werkzeuge", "alarme", "aktivitaeten", "doku", "einstellungen"]);
  assert.equal(tabs.find((t) => t.key === "alarme").count, 2);
  assert.ok(tabs.find((t) => t.key === "patching").menu);
  assert.ok(tabs.find((t) => t.key === "werkzeuge").menu);
});

test("Gerät ohne Agent: kein Patching, keine Software, keine Werkzeuge; Details ohne Agent-Punkte", () => {
  const c = { ...full, agent: false, software: false, tools: [] };
  // Die Dokumentation steht ohne Agent gleich im Überblick (dpRenderDocuOverview); Alarme nur, wenn welche offen sind.
  assert.deepEqual(keys(P.tabsFor({ ...c, alerts: 2 })), ["ueberblick", "details", "alarme", "aktivitaeten", "einstellungen"]);
  assert.deepEqual(keys(P.tabsFor({ ...c, alerts: 0 })), ["ueberblick", "details", "aktivitaeten", "einstellungen"]);
  assert.equal(P.resolve("doku", "", c).tab, "ueberblick", "alte Adresse …/doku landet im Überblick");
  assert.equal(P.resolve("doku", "", c).valid, false);
  const details = P.tabsFor(c).find((t) => t.key === "details");
  assert.deepEqual(keys(details.subs), ["laufwerke", "netzwerk", "hardware"]);
  const settings = P.tabsFor(c).find((t) => t.key === "einstellungen");
  assert.deepEqual(keys(settings.subs), ["allgemein", "richtlinie", "wartung"]);
});

test("ohne rmm.view: keine RMM-Reiter und -Unterpunkte (kein Knopf, kein Abruf) — auch nicht Alarme und Laufwerke", () => {
  // Alarme und Messwerte (Laufwerke) sind RMM-Angaben (Nachbesserung Welle H, Hinweis 8): ohne das Recht fehlen sie ganz.
  const c = { device: true, agent: true, rmm: false, software: false, hyperv: false, tools: [], alerts: 0 };
  assert.deepEqual(keys(P.tabsFor(c)), ["ueberblick", "details", "aktivitaeten", "doku", "einstellungen"]);
  const details = P.tabsFor(c).find((t) => t.key === "details");
  assert.deepEqual(keys(details.subs), ["netzwerk", "hardware"]);
  assert.deepEqual(keys(P.tabsFor(c).find((t) => t.key === "einstellungen").subs), ["allgemein"]);
});

test("Agent ohne Doku-Gerät (agent-<id>): keine Alarme/Aktivitäten/Dokumentation, Einstellungen nur Agent", () => {
  const c = { device: false, agent: true, rmm: true, software: true, hyperv: false, tools: ALL_TOOLS, alerts: 0 };
  assert.deepEqual(keys(P.tabsFor(c)), ["ueberblick", "details", "patching", "software", "werkzeuge", "einstellungen"]);
  assert.deepEqual(keys(P.tabsFor(c).find((t) => t.key === "einstellungen").subs), ["agent"]);
  // Betriebssystem und Software (Agent 2.9, Inventar-Tiefe) wie Benutzer: nur mit Agent und rmm.view
  assert.deepEqual(keys(P.tabsFor(c).find((t) => t.key === "details").subs), ["laufwerke", "netzwerk", "hardware", "benutzer", "system"]);
});

test("Hyper-V nur für Hosts; Werkzeuge nur mit Recht je Werkzeug, gruppiert", () => {
  assert.ok(!keys(P.tabsFor(full).find((t) => t.key === "details").subs).includes("hyper-v"));
  assert.ok(keys(P.tabsFor({ ...full, hyperv: true }).find((t) => t.key === "details").subs).includes("hyper-v"));
  const tools = P.tabsFor({ ...full, tools: ["dienste", "terminal"] }).find((t) => t.key === "werkzeuge").subs;
  assert.deepEqual(keys(tools), ["terminal", "dienste"]);
  assert.deepEqual(tools.map((t) => t.group), ["Zugriff", "System"]);
  // Die übrigen RMM_TOOLS (Windows Update, Software, Hardware, Benutzer, Netzwerk) stehen woanders.
  for (const k of ["updates", "software", "hardware", "benutzer", "netzwerk"]) assert.ok(!ALL_TOOLS.includes(k), k);
});

test("resolve: Standard-Unterpunkt, Werkzeuge beginnen bei Dienste, Unbekanntes fällt zurück", () => {
  assert.deepEqual((({ tab, sub, valid }) => ({ tab, sub, valid }))(P.resolve("", "", full)), { tab: "ueberblick", sub: "", valid: true });
  assert.equal(P.resolve("details", "", full).sub, "leistung");
  assert.equal(P.resolve("werkzeuge", "", full).sub, "dienste");
  assert.equal(P.resolve("werkzeuge", "registry", full).sub, "registry");
  assert.equal(P.resolve("patching", "", full).sub, "windows-updates");
  const bad = P.resolve("quatsch", "", full);
  assert.equal(bad.tab, "ueberblick");
  assert.equal(bad.valid, false);
  const badSub = P.resolve("details", "gibtsnicht", full);
  assert.equal(badSub.sub, "leistung");
  assert.equal(badSub.valid, false);
  // Ohne Agent gibt es Werkzeuge nicht — ein Lesezeichen darauf landet im Überblick.
  assert.equal(P.resolve("werkzeuge", "dienste", { ...full, agent: false, tools: [] }).tab, "ueberblick");
});

test("pageHref: Reiter und Unterpunkt im Pfad, Überblick ohne Zusatz", () => {
  assert.equal(P.pageHref(33, 513), "#/kunden/33/geraete/513");
  assert.equal(P.pageHref(33, 513, "ueberblick", "x"), "#/kunden/33/geraete/513");
  assert.equal(P.pageHref(33, 513, "details"), "#/kunden/33/geraete/513/details");
  assert.equal(P.pageHref(33, "agent-12", "werkzeuge", "terminal"), "#/kunden/33/geraete/agent-12/werkzeuge/terminal");
});

test("healthOf: Zeichen und Wort je Zustand, Befund aus dem Lagebild", () => {
  assert.deepEqual(P.healthOf({ hasAgent: false }), { st: "st-none", sign: "–", word: "ohne Agent" });
  assert.equal(P.healthOf({ hasAgent: true, pending: true }).word, "wartet auf Freigabe");
  const crit = P.healthOf({ hasAgent: true, fleet: { state: "critical", issues: [{ level: "warning", text: "2 Updates offen" }, { level: "critical", text: "Virenschutz aus" }] } });
  assert.deepEqual(crit, { st: "st-crit", sign: "✕", word: "Virenschutz aus" });
  // Offline: nur das Wort — „seit wann" steht in der Verbindung daneben (nicht zweimal dasselbe).
  assert.deepEqual(P.healthOf({ hasAgent: true, fleet: { state: "offline", issues: [{ level: "critical", text: "offline seit 3 h" }] } }), { st: "st-off", sign: "○", word: "Offline" });
  assert.equal(P.healthOf({ hasAgent: true, fleet: { state: "offline", issues: [{ level: "critical", text: "hat sich noch nie gemeldet" }] } }).word, "Noch nie gemeldet");
  assert.equal(P.healthOf({ hasAgent: true, fleet: { state: "warning", issues: [{ level: "warning", text: "Laufwerk D: 91 % voll" }] } }).word, "Laufwerk D: 91 % voll");
  assert.deepEqual(P.healthOf({ hasAgent: true, fleet: { state: "ok", issues: [] } }), { st: "st-ok", sign: "✓", word: "In Ordnung" });
  // Ohne Lagebild: Kontakt und Alarme.
  assert.equal(P.healthOf({ hasAgent: true, contact: "never" }).word, "Noch nie gemeldet");
  assert.equal(P.healthOf({ hasAgent: true, contact: "online", worstAlert: "error" }).st, "st-crit");
  assert.equal(P.healthOf({ hasAgent: true, contact: "stale" }).st, "st-warn");
  assert.equal(P.healthOf({ hasAgent: true, contact: "online" }).st, "st-ok");
  // Review Welle I: ohne rmm.view (rmm: false) weder „ohne Agent“ noch ein Zustand aus Alarmen – neutral der Grund; ohne Angabe wie bisher.
  for (const c of [{ hasAgent: false }, { hasAgent: true, worstAlert: "critical" }, { hasAgent: true, fleet: { state: "ok", issues: [] } }]) {
    assert.deepEqual(P.healthOf({ ...c, rmm: false }), { st: "st-none", sign: "–", word: "nur mit RMM-Recht" }, JSON.stringify(c));
  }
  assert.equal(P.healthOf({ hasAgent: false, rmm: true }).word, "ohne Agent");
  assert.equal(P.healthOf({ hasAgent: false, rmm: undefined }).word, "ohne Agent");
});

test("kindOf: Symbol aus Gerätetyp, sonst aus dem Betriebssystem", () => {
  assert.equal(P.kindOf("Server"), "server");
  assert.equal(P.kindOf("Hyper-V-Host"), "server");
  assert.equal(P.kindOf("Notebook"), "notebook");
  assert.equal(P.kindOf("PC"), "pc");
  assert.equal(P.kindOf("Multifunktionsdrucker"), "printer");
  assert.equal(P.kindOf("Firewall"), "network");
  assert.equal(P.kindOf("Access Point"), "network");
  assert.equal(P.kindOf("USV"), "ups");
  assert.equal(P.kindOf("", "Windows Server 2022"), "server");
  assert.equal(P.kindOf("", "Windows 11 Pro"), "pc");
  assert.equal(P.kindOf("Sonstiges", ""), "device");
});

test("sparkPath: Punkte im Feld, Werte begrenzt, Lücken (null) übersprungen, leer → null", () => {
  assert.equal(P.sparkPath([]), null);
  assert.equal(P.sparkPath([null, undefined]), null);
  const p = P.sparkPath([0, 50, 100, 150], 200, 40);
  const pts = p.line.split(" ").map((x) => x.split(",").map(Number));
  assert.equal(pts.length, 4);
  assert.equal(pts[0][0], 0);
  assert.equal(pts[3][0], 200);
  assert.equal(pts[0][1], 38);
  assert.equal(pts[2][1], 2);
  assert.equal(pts[3][1], 2, "über 100 wird auf 100 begrenzt");
  assert.ok(p.area.startsWith("0,38 ") && p.area.endsWith(" 200,38"));
  assert.equal(P.sparkPath([42]).line.split(" ").length, 2, "ein Wert wird eine waagerechte Linie");
});

test("feedTime: heute, gestern, sonst Datum mit Zeit", () => {
  const now = new Date(2026, 8, 30, 15, 0);
  assert.equal(P.feedTime(new Date(2026, 8, 30, 14, 12).toISOString(), now), "heute 14:12");
  assert.equal(P.feedTime(new Date(2026, 8, 29, 17, 5).toISOString(), now), "gestern 17:05");
  assert.equal(P.feedTime(new Date(2026, 8, 28, 20, 14).toISOString(), now), "28.09.2026, 20:14");
  assert.equal(P.feedTime("kein Datum", now), "");
});

test("startsOnTop: anderes Gerät oder Tabelle ↔ Gerät oben, Reiterwechsel und Zurück mit Position nicht (Review B, M1)", () => {
  assert.equal(P.startsOnTop(null, "33:511"), false, "erster Aufruf: scroll-memory entscheidet (Neuladen)");
  assert.equal(P.startsOnTop("33:511", "33:511"), false, "Reiterwechsel desselben Geräts hält die Position");
  assert.equal(P.startsOnTop("33:geraete", "33:511"), true, "Tabelle → Gerät");
  assert.equal(P.startsOnTop("33:511", "33:513"), true, "Gerät → Gerät");
  assert.equal(P.startsOnTop("33:511", "33:geraete"), true, "Gerät → Tabelle");
  assert.equal(P.startsOnTop("33:geraete", "33:511", 2400), false, "Zurück/Vorwärts: gemerkte Position gilt");
  assert.equal(P.startsOnTop("33:geraete", "33:511", 0), false, "gemerkte 0 ist auch eine Position");
  assert.equal(P.startsOnTop("33:geraete", "33:agent-42", undefined), true);
});

test("contactText: Verbindung wiederholt das Zustandswort nicht (Live-Check B15)", () => {
  assert.equal(P.contactText("Offline", "Offline seit 4 Tagen"), "seit 4 Tagen");
  assert.equal(P.contactText("Noch nie gemeldet", "noch nie gemeldet"), "");
  assert.equal(P.contactText("In Ordnung", "Online"), "Online");
  assert.equal(P.contactText("Kontakt unregelmäßig", "Zuletzt vor 2 Stunden"), "Zuletzt vor 2 Stunden");
  assert.equal(P.contactText("ohne Agent", ""), "");
});

// Abnahme Welle 2, H5: ein wartender Agent (NB-NEU-01) meldete in Patching/Software/Werkzeuge nur „läuft nur als geplante Aufgabe" —
// der wichtigere Grund „wartet auf Freigabe" steht jetzt zuerst.
test("toolBlock: wartet auf Freigabe vor geplanter Aufgabe; freigegebener Dienst blockiert nichts", () => {
  assert.equal(P.toolBlock(null), null, "ohne Agent kein Hinweis (die Reiter fehlen dann ohnehin)");
  assert.equal(P.toolBlock({ service_mode: true, approval_pending_at: null }), null);
  const wait = P.toolBlock({ service_mode: false, approval_pending_at: "2026-09-30T10:00:00Z" });
  assert.deepEqual([wait.pending, wait.taskOnly], [true, true]);
  assert.match(wait.reason, /wartet auf Freigabe/, "der Grund nennt zuerst die Freigabe");
  assert.doesNotMatch(wait.reason, /geplante Aufgabe/);
  const task = P.toolBlock({ service_mode: false, approval_pending_at: null });
  assert.deepEqual([task.pending, task.taskOnly], [false, true]);
  assert.match(task.reason, /geplante Aufgabe \(Dienst ab Version 2\.0\)/);
  // Ein wartender Agent als Dienst bekommt trotzdem keine Befehle: die Freigabe blockiert allein.
  const svc = P.toolBlock({ service_mode: true, approval_pending_at: "2026-09-30T10:00:00Z" });
  assert.deepEqual([svc.pending, svc.taskOnly], [true, false]);
});

// Review Welle I (niedrig): die Info-Karte zeigt „Zuletzt gemeldet“, „Quelle“ (Collector) und „Stand …“ nur mit rmm.view – der Server
// lässt beide Felder ohne das Recht schon weg (lib/device-detail-routes.js), die Karte zusätzlich, falls ein älterer Server sie schickt.
test("Info-Karte: Collector-Zeit und -Herkunft nur mit rmm.view (Verdrahtung)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "public", "device-page-ui.js"), "utf8");
  const body = src.slice(src.indexOf("function dpInfoCardHtml("), src.indexOf("function dpClockSkew("));
  for (const part of [
    "const seen = d && ctx.rmm && d.last_seen_at ? d.last_seen_at : null;",
    'seen ? dpKv("Zuletzt gemeldet", window.stackFormat.dateTime(d.last_seen_at)) : ""',
    'ctx.rmm ? dpKv("Quelle", d.last_source) : ""',
    "${seen ? `<span class=\"card-meta\">Stand ",
  ]) assert.ok(body.includes(part), part);
  assert.ok(!/d\.last_seen_at \? `<span class="card-meta">/.test(body), "kein „Stand“ am Recht vorbei");
});
