// Verlauf (Ticketakte): jede Ereignisart, die der Server anlegen kann, hat einen deutschen Text in
// public/app.js eventTextFor — nie ein roher Schlüssel wie „alarm“ oder „portal_confirmed“
// (E2E 2026-09-30, Punkt 3). Der Test liest die Ereignisarten aus dem Quelltext des Servers.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const appJs = read("public/app.js");

// Argumente eines Aufrufs (Text ab der öffnenden Klammer) auf oberster Ebene trennen.
function splitArgs(src, from) {
  const args = [];
  let depth = 0;
  let cur = "";
  let quote = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === "\\") cur += src[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; cur += c; continue; }
    if ("([{".includes(c)) { depth++; cur += c; continue; }
    if (")]}".includes(c)) {
      if (depth === 0) { args.push(cur.trim()); return args; }
      depth--; cur += c; continue;
    }
    if (c === "," && depth === 0) { args.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  return args;
}

// Alle Ereignisarten, die der Server über addEvent/addMergedEvent (oder direkt per SQL) schreibt.
function serverEventKinds() {
  const files = ["server.js", ...fs.readdirSync(path.join(root, "lib")).filter((f) => f.endsWith(".js")).map((f) => `lib/${f}`)];
  const kinds = new Map();
  const dynamic = [];
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/\b(?:addEvent|addMergedEvent)\(/g)) {
      const before = src.slice(Math.max(0, m.index - 10), m.index);
      if (/function\s*$/.test(before)) continue; // Definition, kein Aufruf
      const args = splitArgs(src, m.index + m[0].length);
      const arg = args[0] === "db" ? args[3] : args[2];
      if (arg === undefined || arg === "kind") continue; // fehlt oder reicht die Art nur durch (addMergedEvent)
      const literals = [...arg.matchAll(/["'`]([a-z_]+)["'`]/g)].map((x) => x[1]);
      if (!literals.length) { dynamic.push(`${f}: ${args.slice(0, 4).join(" | ").slice(0, 100)}`); continue; }
      for (const l of literals) if (!kinds.has(l)) kinds.set(l, f);
    }
    for (const m of src.matchAll(/INSERT INTO ticket_events \([^)]*\) VALUES \([^)]*'([a-z_]+)'/g)) if (!kinds.has(m[1])) kinds.set(m[1], f);
  }
  return { kinds, dynamic };
}

function eventTextBody() {
  const start = appJs.indexOf("function eventTextFor(");
  return appJs.slice(start, appJs.indexOf("\n}\n", start) + 2);
}

test("Jede vom Server angelegte Ereignisart hat einen Text im Verlauf (kein roher Schlüssel)", () => {
  const { kinds, dynamic } = serverEventKinds();
  // Der Suchlauf selbst muss funktionieren: bekannte Arten und eine Mindestzahl.
  for (const k of ["status", "created", "alarm", "portal_confirmed", "appointment_added", "kontakt_anonymisiert"]) assert.ok(kinds.has(k), `Suchlauf findet ${k} nicht`);
  assert.ok(kinds.size >= 50, `nur ${kinds.size} Ereignisarten gefunden`);
  // Dynamisch berechnete Arten gibt es nicht (sonst könnte der Test sie nicht prüfen).
  assert.deepEqual(dynamic, [], "addEvent mit nicht-literaler Ereignisart — hier prüfbar machen");
  const body = eventTextBody();
  const shown = new Set([...body.matchAll(/e\.kind === "([a-z_]+)"/g)].map((m) => m[1]));
  const prefixes = [...body.matchAll(/e\.kind\.startsWith\("([a-z_]+)"\)/g)].map((m) => m[1]);
  const missing = [...kinds.keys()].filter((k) => !shown.has(k) && !prefixes.some((p) => k.startsWith(p)));
  assert.deepEqual(missing, [], `Ereignisarten ohne Verlaufstext: ${missing.join(", ")}`);
});

test("Arten mit Präfix (appointment_, protocol_) werden in ihren Modulen einzeln beschrieben", () => {
  const { kinds } = serverEventKinds();
  const planning = read("public/planning.js");
  const protocol = read("public/protocol.js");
  for (const k of kinds.keys()) {
    if (k.startsWith("appointment_")) assert.ok(planning.includes(`"${k}"`) || k === "appointment_changed", `${k}: Text in planning.js fehlt`);
    if (k.startsWith("protocol_")) assert.ok(protocol.includes(`"${k}"`), `${k}: Text in protocol.js fehlt`);
  }
});

test("Der Rückfall zeigt nie den rohen Schlüssel", () => {
  const body = eventTextBody();
  assert.doesNotMatch(body, /return e\.kind;/);
  assert.match(body, /Weiteres Ereignis/);
});

test("Alarm- und Portal-Ereignisse lesen sich auf Deutsch", () => {
  const consts = appJs.slice(appJs.indexOf("const ALERT_SOURCE_WORDS"), appJs.indexOf("function eventTextFor("));
  const sandbox = {};
  vm.runInNewContext(`${consts}\n${eventTextBody()}\nthis.eventTextFor = eventTextFor; this.reporterShown = reporterShown;`, sandbox);
  const text = (kind, payload) => sandbox.eventTextFor({ kind, payload });
  assert.equal(text("alarm", { quelle: "doku-rmm", alarm: "check:1:device:512", schwere: "error" }), "Alarm eingegangen (Quelle Dokumentation, Schwere Fehler)");
  // Alte Melder-Namen bleiben lesbar (nur Anzeige): mit Kürzel oder als „Dokumentation (RMM)“ gespeichert.
  for (const [alt, neu] of [["Monitoring (status)", "Monitoring"], ["RMM (doku)", "Dokumentation"], ["Watchlist (lookup)", "Watchlist"], ["Dokumentation (RMM)", "Dokumentation"], ["Max Muster", "Max Muster"]]) {
    assert.equal(sandbox.reporterShown(alt), neu, alt);
  }
  assert.match(text("alarm_erneut", { quelle: "status", anzahl: 3 }), /^Alarm erneut ausgelöst \(3×\), Quelle Monitoring/);
  assert.match(text("alarm_erholt", { quelle: "lookup" }), /^Alarm hat sich erholt/);
  assert.match(text("alarm_aufgeloest", { quelle: "doku-rmm" }), /^Alarm wurde aufgelöst/);
  assert.match(text("alarm_unbekannt", { quelle: "doku-rmm" }), /Zustand unbekannt/);
  assert.match(text("alarm_schwere", { schwere: "critical" }), /Schwere kritisch/);
  assert.match(text("alarm_sammel", { limit: 5, minuten: 5 }), /mehr als 5 Alarm-Tickets in 5 Minuten/);
  assert.equal(text("portal_confirmed", { contactName: "Petra Musterfrau" }), "Im Kundenportal als behoben bestätigt von Petra Musterfrau");
  assert.equal(text("portal_closed", { contactName: "Petra", grund: "erledigt" }), "Im Kundenportal geschlossen von Petra: erledigt");
  assert.equal(text("portal_rating", { score: 5, contactName: "Petra" }), "Bewertung aus dem Kundenportal: 5 von 5 (Petra)");
  assert.equal(text("csat_requested", { contactName: "Petra" }), "Zufriedenheitsabfrage per Mail gesendet an Petra");
  assert.equal(text("csat_requested", {}), "Zufriedenheitsabfrage per Mail gesendet");
  assert.match(text("kontakt_anonymisiert", { grund: "DSGVO-Löschung im Kundenstamm" }), /^Kontaktdaten anonymisiert/);
  for (const k of ["alarm", "portal_confirmed"]) assert.notEqual(text(k, {}), k);
  assert.equal(text("unbekannte_art", {}), "Weiteres Ereignis (unbekannte art)");
});

test("Automatisierungs-Ereignisse nennen Regel, Ergebnis und Schritte auf Deutsch", () => {
  const consts = appJs.slice(appJs.indexOf("const ALERT_SOURCE_WORDS"), appJs.indexOf("function eventTextFor("));
  const sandbox = {};
  vm.runInNewContext(`${consts}\n${eventTextBody()}\nthis.eventTextFor = eventTextFor;`, sandbox);
  const text = (payload) => sandbox.eventTextFor({ kind: "automation", payload });
  assert.equal(text({ name: "Eskalation" }), "Automatisierungsregel „Eskalation“ hat gegriffen");
  assert.equal(text({ name: "Eskalation", ergebnis: "ausgefuehrt", schritte: ["Gruppe setzen auf „Notdienst“", "Interne Notiz schreiben"] }), "Automatisierungsregel „Eskalation“ hat gegriffen: Gruppe setzen auf „Notdienst“; Interne Notiz schreiben");
  assert.match(text({ name: "X", ergebnis: "wartet", schritte: ["Warten: nach 30 Minute(n), wenn die Bedingung noch gilt — die weiteren Schritte laufen später"] }), /wartet, danach laufen die weiteren Schritte/);
  assert.match(text({ name: "X", ergebnis: "fortgesetzt" }), /hat nach der Wartezeit weitergemacht/);
  assert.match(text({ name: "X", ergebnis: "abgebrochen", schritte: ["Wartezeit vorbei, aber die Bedingung gilt nicht mehr — weitere Schritte nicht ausgeführt"] }), /wurde nach der Wartezeit abgebrochen: Wartezeit vorbei/);
  assert.match(text({ name: "X", ergebnis: "gebremst", schritte: ["Rate-Bremse: mehr als 3 Ausführungen an diesem Ticket in einer Stunde"] }), /wurde gebremst \(Rate-Bremse\): Rate-Bremse/);
  assert.match(text({ name: "X", ergebnis: "fehler" }), /hatte einen Fehler/);
});
