// Reiter Patching · Software · Aktivitäten, Oberfläche (public/rmm-overview-ui.js): der reine Teil ohne DOM
// (Zustand aus der Adresse, API-Adressen, Zeilen als HTML, Zeit, CSV) und die Einbindung (app.js, index.html,
// device-page-ui.js) als Quelltextprüfung. Ohne node_modules lauffähig.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
globalThis.stackIcon = require("./test/stack-icon-stub.js"); // der Zeichensatz ist im Browser global
const O = require("./public/rmm-overview-ui.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const G = O.scopeOf(null, null);
const C = O.scopeOf(33, null);
const D = O.scopeOf(33, "513");

test("Ebenen aus Kunde und Gerät", () => {
  assert.deepEqual(G, { level: "global", customerId: null, device: null });
  assert.deepEqual(C, { level: "customer", customerId: "33", device: null });
  assert.deepEqual(D, { level: "device", customerId: "33", device: "513" });
});

test("Zustand aus der Adresse: Unbekanntes fällt auf die Vorgabe, nie ein 400 durch einen getippten Link", () => {
  assert.deepEqual(O.parsePatchState(""), { status: "pending", q: "", category: "", days: null });
  assert.deepEqual(O.parsePatchState("status=failed&q=KB5043050&kategorie=Sicherheitsupdates"), { status: "failed", q: "KB5043050", category: "Sicherheitsupdates", days: null });
  // Zeitraum der installierten Updates (Karte „Ausgeführte Aktionen“): 1..90, sonst Vorgabe.
  assert.equal(O.parsePatchState("status=installed&days=7").days, 7);
  assert.equal(O.parsePatchState("days=0").days, null);
  assert.equal(O.parsePatchState("days=500").days, null);
  assert.equal(O.parsePatchState("days=abc").days, null);
  assert.equal(O.parsePatchState("status=open").status, "open", "Lagebild-Zahl „Updates ausstehend“ → status=open");
  assert.equal(O.parsePatchState("status=kaputt").status, "pending");
  assert.equal(O.parsePatchState("q=" + "x".repeat(300)).q.length, 100);
  assert.deepEqual(O.parseSoftwareState("filter=updates&programm=Google%20Chrome"), { filter: "updates", q: "", program: "Google Chrome" });
  assert.equal(O.parseSoftwareState("filter=alles").filter, "all");
  assert.deepEqual(O.parseActivityState("kind=alerts&days=30"), { kind: "alerts", days: 30 });
  assert.deepEqual(O.parseActivityState("kind=x&days=500"), { kind: "all", days: 7 });
  assert.equal(O.parseActivityState("days=14").days, 14);
  assert.equal(O.parseActivityState("days=0").days, 7);
  assert.equal(O.parsePatchState(new URLSearchParams("status=rejected")).status, "rejected");
  // Arten der Karte: eigene Schlüssel; „days=all“ = ohne Zeitgrenze; auf dem Gerät ist das die Vorgabe.
  for (const k of ["scripts", "reboots", "swupdates"]) assert.equal(O.parseActivityState(`kind=${k}&days=7`).kind, k, k);
  assert.deepEqual(O.parseActivityState("days=all"), { kind: "all", days: null });
  assert.deepEqual(O.parseActivityState("", null), { kind: "all", days: null }, "Gerät: keine Zeitgrenze");
  assert.equal(O.parseActivityState("days=30", null).days, 30);
  assert.equal(O.parseActivityState("days=500", null).days, null);
});

test("Adresse zeigt nur, was von der Vorgabe abweicht", () => {
  assert.equal(O.patchQuery({ status: "pending", q: "", category: "", days: null }), "");
  assert.equal(O.patchQuery({ status: "failed", q: "kb 1", category: "Treiber", days: null }), "status=failed&q=kb+1&kategorie=Treiber");
  assert.equal(O.patchQuery({ status: "installed", q: "", category: "", days: 7 }), "status=installed&days=7");
  assert.equal(O.softwareQuery({ filter: "all", q: "", program: "" }), "");
  assert.equal(O.softwareQuery({ filter: "vulns", q: "chrome", program: "" }), "filter=vulns&q=chrome");
  assert.equal(O.softwareQuery({ filter: "all", q: "", program: "7-Zip" }), "programm=7-Zip");
  assert.equal(O.activityQuery({ kind: "all", days: 7 }), "");
  assert.equal(O.activityQuery({ kind: "updates", days: 90 }), "kind=updates&days=90");
  assert.equal(O.activityQuery({ kind: "scripts", days: null }), "kind=scripts&days=all");
  assert.equal(O.activityQuery({ kind: "all", days: null }, null), "", "Gerät: ohne Zeitgrenze ist die Vorgabe");
  assert.equal(O.activityQuery({ kind: "all", days: 7 }, null), "days=7");
  // Rundlauf: was in die Adresse geschrieben wird, liest die Seite wieder.
  for (const s of [{ status: "rejected", q: "a&b=c", category: "Update-Rollups", days: null }, { status: "installed", q: "", category: "", days: 7 }]) {
    assert.deepEqual(O.parsePatchState(O.patchQuery(s)), s);
  }
  for (const s of [{ kind: "reboots", days: 30 }, { kind: "scripts", days: null }, { kind: "all", days: 1 }]) {
    assert.deepEqual(O.parseActivityState(O.activityQuery(s)), s);
    assert.deepEqual(O.parseActivityState(O.activityQuery(s, null), null), s);
  }
});

test("API-Adressen: Bereich, Filter, Seiten", () => {
  assert.equal(O.patchUrl(G, { status: "pending", q: "", category: "", days: null }, 0, 100), "/api/rmm/patching?status=pending&limit=100&offset=0");
  assert.equal(O.patchUrl(C, { status: "installed", q: "", category: "", days: 7 }, 0, 100), "/api/rmm/patching?status=installed&limit=100&offset=0&customerId=33&days=7");
  assert.equal(O.patchUrl(C, { status: "failed", q: "KB 5", category: "Sicherheitsupdates" }, 100, 100),
    "/api/rmm/patching?status=failed&limit=100&offset=100&customerId=33&q=KB+5&category=Sicherheitsupdates");
  assert.equal(O.softwareUrl(G, { filter: "updates", q: "", program: "" }, 0, 100), "/api/rmm/software?limit=100&offset=0&filter=updates");
  assert.equal(O.softwareUrl(C, { filter: "all", q: "chrome", program: "" }, 0, 100), "/api/rmm/software?limit=100&offset=0&customerId=33&filter=all&q=chrome");
  // Ein Programm: keine Filter dazu (die API kennt sie dort nicht).
  assert.equal(O.softwareUrl(G, { filter: "updates", q: "x", program: "Google Chrome" }, 0, 100), "/api/rmm/software?limit=100&offset=0&program=Google+Chrome");
  assert.equal(O.activityUrl(D, { kind: "all", days: 7 }, null, 50), "/api/rmm/activity?kind=all&days=7&limit=50&customerId=33&device=513");
  assert.equal(O.activityUrl(D, { kind: "all", days: null }, null, 50), "/api/rmm/activity?kind=all&days=all&limit=50&customerId=33&device=513", "Gerät ohne Zeitgrenze");
  assert.equal(O.activityUrl(G, { kind: "scripts", days: 7 }, null, 50), "/api/rmm/activity?kind=scripts&days=7&limit=50");
  assert.equal(O.activityUrl(G, { kind: "alerts", days: 1 }, "2026-09-30T12:00:00.123456Z|audit:14", 50),
    "/api/rmm/activity?kind=alerts&days=1&limit=50&before=2026-09-30T12%3A00%3A00.123456Z%7Caudit%3A14", "Blätter-Marke unverändert zurück");
});

test("Adressen der Ebenen und Regeln", () => {
  assert.equal(O.baseHash("patching", G), "#/rmm/patching");
  assert.equal(O.baseHash("software", G), "#/rmm/programme", "#/rmm/software bleibt der Softwarekatalog der Konfiguration");
  assert.equal(O.baseHash("activity", G), "#/rmm/aktivitaeten");
  assert.equal(O.baseHash("patching", C), "#/kunden/33/patching");
  assert.equal(O.baseHash("software", C), "#/kunden/33/software");
  assert.equal(O.baseHash("activity", C), "#/kunden/33/aktivitaeten");
  assert.equal(O.deviceHref(33, "agent-9", "patching"), "#/kunden/33/geraete/agent-9/patching");
  assert.equal(O.deviceHref(33, "513"), "#/kunden/33/geraete/513");
  assert.equal(O.rulesLink("patching", G).href, "#/rmm/updates");
  assert.equal(O.rulesLink("patching", C).href, "#/kunden/33/rmm?abschnitt=updates");
  assert.equal(O.rulesLink("software", C).href, "#/kunden/33/rmm?abschnitt=software-updates");
  assert.equal(O.rulesLink("software", G).href, "#/rmm/software");
});

test("Zeit: heute/gestern/Datum in Berlin, auch über die Tagesgrenze", () => {
  const now = new Date("2026-09-30T14:00:00Z");   // 16:00 MESZ
  assert.equal(O.whenText("2026-09-30T12:16:00Z", now), "heute 14:16");
  assert.equal(O.whenText("2026-09-29T22:30:00Z", now), "heute 00:30", "22:30 UTC ist in Berlin schon der 30.");
  assert.equal(O.whenText("2026-09-29T21:30:00Z", now), "gestern 23:30");
  assert.equal(O.whenText("2026-09-28T18:14:00Z", now), "28.09.2026 20:14");
  assert.equal(O.whenText("2026-01-15T12:00:00Z", now), "15.01.2026 13:00", "Winterzeit");
  assert.equal(O.whenText("", now), "–");
  assert.equal(O.whenText("kein Datum", now), "–");
  assert.equal(O.dateText("2026-09-10T13:36:09.161Z"), "10.09.2026");
  assert.equal(O.dateTimeText("2026-09-28T18:14:00Z"), "28.09.2026 20:14");
  assert.equal(O.isoDateText("2024-11-15"), "15.11.2024");
  assert.equal(O.isoDateText(null), "–");
});

const patch = (o = {}) => ({
  customerId: 33, customerName: "Muster GmbH", device: "513", deviceName: "PC-1", updateId: "u1", kb: "KB5043050",
  title: "2026-09 Kumulatives Update (KB5043050)", category: "Sicherheitsupdates", severity: "Critical", severityLabel: "kritisch", cvss: null,
  approval: "Genehmigt", releasedAt: "2026-09-10T13:36:00Z", installedAt: null, status: "pending", detail: "freigegeben — Installation im Wartungsfenster",
  href: "#/kunden/33/geraete/513", ...o,
});
const cells = (html) => (html.match(/<(td|th)\b/g) || []).length;

test("Patching-Zeile: Zeichen und Wort je Zustand, ganze Zeile führt auf die Geräteseite Patching", () => {
  const want = { pending: ["!", "Ausstehend", "st-warn"], installed: ["✓", "Installiert", "st-ok"], failed: ["✕", "Fehlgeschlagen", "st-crit"], rejected: ["○", "Abgelehnt", "st-off"] };
  for (const [status, [glyph, word, st]] of Object.entries(want)) {
    const html = O.patchRowHtml(patch({ status }), G, "<button></button>");
    assert.match(html, new RegExp(`<tr class="${st}"`), status);
    assert.ok(html.includes(`<span aria-hidden="true">${glyph}</span> ${word}`), `${status}: Zeichen und Wort`);
  }
  const html = O.patchRowHtml(patch(), G);
  assert.match(html, /<th scope="row" class="cell-wrap" data-card="title"><a class="row-link" href="#\/kunden\/33\/geraete\/513\/patching">/);
  assert.ok(html.includes("✕</span> kritisch") && html.includes("Genehmigt"));
  assert.ok(html.includes('<span class="ov-sub">Sicherheitsupdates</span>'), "der Titel nennt die KB-Nummer schon: darunter nur die Kategorie, nicht noch einmal KB");
  assert.ok(O.patchRowHtml(patch({ title: "Kumulatives Update 2026-09" }), G).includes('<span class="ov-sub">KB5043050 · Sicherheitsupdates</span>'), "ohne KB im Titel steht sie unter dem Titel");
  const noAgent = O.patchRowHtml(patch({ device: "agent-9" }), G);
  assert.ok(noAgent.includes('href="#/kunden/33/geraete/agent-9/patching"'));
});

test("Patching: Spalten je Ebene stimmen in Kopf und Zeile überein", () => {
  for (const [scope, n] of [[G, 9], [C, 8], [D, 7]]) {
    const head = O.patchHeadHtml(scope);
    assert.equal(cells(head), n, `Kopf ${scope.level}`);
    assert.equal(cells(O.patchRowHtml(patch(), scope, "<b></b>")), n, `Zeile ${scope.level}`);
    assert.equal(O.patchColumnCount(scope), n);
  }
  assert.ok(O.patchHeadHtml(G).includes(">Kunde<") && !O.patchHeadHtml(C).includes(">Kunde<") && !O.patchHeadHtml(D).includes(">Gerät<"));
  // Handy-Karten: Titel, Status und Kurzangaben tragen ihre Rolle.
  const row = O.patchRowHtml(patch(), G);
  for (const role of ['data-card="title"', 'data-card="status"', 'data-card="meta"', 'data-card="hide"']) assert.ok(row.includes(role), role);
  assert.match(row, /data-label="Status"/);
});

test("Patching: installiert mit Datum, Schwere ohne CVSS mit Wort, mit CVSS ergänzt", () => {
  const inst = O.patchRowHtml(patch({ status: "installed", installedAt: "2026-09-28T18:14:00Z", detail: "Neustart ausstehend", approval: "Automatisch" }), G);
  assert.ok(inst.includes('<span class="ov-sub">am 28.09.2026 · Neustart ausstehend</span>'));
  assert.ok(inst.includes("↻</span> Automatisch"));
  assert.ok(O.severityHtml({ severity: "Important", severityLabel: "wichtig" }).includes("! </span> wichtig") || O.severityHtml({ severity: "Important", severityLabel: "wichtig" }).includes("wichtig"));
  assert.equal(O.severityHtml({ severity: null, severityLabel: null, cvss: null }), '<span class="muted">–</span>');
  assert.ok(O.severityHtml({ severity: "Critical", cvss: 9.8 }).includes("(CVSS 9,8)"));
  assert.ok(O.severityHtml({ severity: "Moderate", severityLabel: "mittel" }).includes("mittel"));
});

test("Eingaben aus der Datenbank stehen nie als Markup in der Zeile", () => {
  const evil = `<img src=x onerror="alert(1)">`;
  const html = [
    O.patchRowHtml(patch({ title: evil, deviceName: evil, customerName: evil, detail: evil, category: evil, kb: evil, approval: evil }), G),
    O.softwareRowHtml({ name: evil, publisher: evil, versions: [evil], available: evil, wingetId: evil, deviceCount: 1, updateCount: 1, vulns: 1, cvssMax: 5, kev: false }, G, "#/rmm/programme"),
    O.programRowHtml({ customerId: 1, customerName: evil, device: "5", deviceName: evil, version: evil, available: evil, vulns: 0, installedAt: null, wingetId: evil }, G),
    O.activityItemHtml({ at: "2026-09-30T12:00:00Z", kind: "commands", level: "ok", title: evil, detail: evil, actor: evil, customerId: 1, customerName: evil, device: "5", deviceName: evil, href: `#/x"${evil}` }, G),
  ].join("");
  assert.ok(!html.includes("<img"), "kein eingeschleustes Element");
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
});

test("Software: Zeile führt zur Geräteliste des Programms, Versionen, Update, Schwachstellen mit Zeichen und Wort", () => {
  const r = { publisher: "Google LLC", name: "Google Chrome", versions: ["129.0.6668.59", "128.0.6613.120", "127.0.6533.100", "126.0"], versionCount: 5, deviceCount: 3, updateCount: 2,
    available: "129.0.6668.59", vulns: 2, cvssMax: 7.8, kev: true, wingetId: "Google.Chrome" };
  const html = O.softwareRowHtml(r, G, "#/rmm/programme", "<b></b>");
  assert.ok(html.includes('href="#/rmm/programme?programm=Google+Chrome"'), "?programm= in der Adresse der Ebene");
  assert.ok(html.includes("129.0.6668.59, 128.0.6613.120, 127.0.6533.100 und 2 weitere"));
  assert.ok(html.includes("↑</span> 129.0.6668.59") && html.includes("2 Geräte"));
  assert.ok(html.includes("✕</span> 2 Schwachstellen</span>") && html.includes('<span class="ov-sub">CVSS bis 7,8 · wird ausgenutzt</span>'));
  assert.ok(html.includes('<span class="ov-sub">Google LLC</span>'), "Herausgeber unter dem Programm");
  assert.match(html, /<tr class="st-crit"/);
  assert.ok(html.includes('title="Geräte mit diesem Programm anzeigen">3</a>'));
  assert.equal(cells(html), cells(O.softwareHeadHtml()));
  const calm = O.softwareRowHtml({ publisher: "", name: "Foo", versions: [], deviceCount: 1, updateCount: 0, available: null, vulns: 0, wingetId: null }, C, "#/kunden/33/software");
  assert.ok(calm.includes("aktuell") && !calm.includes("st-warn") && !calm.includes("st-crit"));
  assert.ok(calm.includes('href="#/kunden/33/software?programm=Foo"'));
  const one = O.vulnHtml({ vulns: 1, cvssMax: null, kev: false });
  assert.ok(one.includes("1 Schwachstelle</span>") && one.includes("!"));
});

test("Geräte zum Programm: Spalten je Ebene, Zeile → Software des Geräts", () => {
  const r = { customerId: 33, customerName: "Muster GmbH", device: "513", deviceName: "PC-1", version: "128.0", available: "129.0", vulns: 0, cvssMax: null, kev: false, installedAt: "2024-11-15", wingetId: "Google.Chrome" };
  for (const [scope, n] of [[G, 9], [C, 8]]) {
    assert.equal(cells(O.programHeadHtml(scope)), n);
    assert.equal(cells(O.programRowHtml(r, scope, "<b></b>")), n);
  }
  const html = O.programRowHtml(r, C);
  assert.ok(html.includes('href="#/kunden/33/geraete/513/software"') && html.includes("15.11.2024") && html.includes("↑</span> 129.0"));
});

test("Aktivitäten: Zeichen und Wort je Stufe, Links je Ebene, Zeit mit Titel", () => {
  const row = (o = {}) => ({ at: "2026-09-30T12:16:00Z", kind: "commands", level: "ok", title: "Skript ausgeführt: Temp-Ordner bereinigen", detail: "Erfolg", actor: "M. Häberle",
    customerId: 33, customerName: "Muster GmbH", device: "513", deviceName: "PC-1", href: "#/kunden/33/geraete/513", ...o });
  const now = new Date("2026-09-30T14:00:00Z");
  const ok = O.activityItemHtml(row(), G, now);
  assert.match(ok, /^<li class="st-ok" data-kind="commands">/);
  assert.ok(ok.includes('<span class="feed-glyph" aria-hidden="true">✓</span>') && ok.includes('<span class="st-text st-ok is-quiet">Erfolgreich</span>'));
  assert.ok(ok.includes('datetime="2026-09-30T12:16:00Z" title="30.09.2026 14:16">heute 14:16</time>'));
  assert.ok(ok.includes('<a class="row-sublink" href="#/kunden/33/geraete/513">PC-1</a>') && ok.includes('<a class="row-sublink" href="#/kunden/33">Muster GmbH</a>'));
  const cust = O.activityItemHtml(row(), C, now);
  assert.ok(cust.includes(">PC-1</a>") && !cust.includes("Muster GmbH"), "Kunde: Gerät ja, Kundenname nein");
  const dev = O.activityItemHtml(row(), D, now);
  assert.ok(!dev.includes(">PC-1</a>") && !dev.includes("Muster GmbH"), "Gerät: weder Gerät noch Kunde");
  const glyph = { warn: ["!", "Warnung", "st-warn"], crit: ["✕", "Fehler", "st-crit"] };
  for (const [level, [g, word, st]] of Object.entries(glyph)) {
    const h = O.activityItemHtml(row({ level }), G, now);
    assert.ok(h.startsWith(`<li class="${st}"`) && h.includes(`>${g}</span>`) && h.includes(`>${word}</span>`), level);
  }
  const info = O.activityItemHtml(row({ level: "info", kind: "changes" }), G, now);
  assert.ok(info.includes('>·</span>') && info.includes('<span class="sr-only">Hinweis</span>'), "Hinweis ohne Wort sichtbar, aber für Screenreader");
  assert.ok(O.activityItemHtml(row({ kind: "alerts", level: "ok" }), G, now).includes('<span class="st-text st-ok is-quiet">Behoben</span>'));
  const alarm = O.activityItemHtml(row({ kind: "alerts", href: "#/rmm/alarme?alarm=5", device: null, deviceName: "SRV-1" }), G, now);
  assert.ok(alarm.includes('data-alarm="1"') && alarm.includes('href="#/rmm/alarme?alarm=5"') && alarm.includes("SRV-1"));
  const dup = O.activityItemHtml(row({ detail: "nicht rechtzeitig ausgeführt · Patchverwaltung", actor: "Patchverwaltung" }), G, now);
  assert.equal((dup.match(/Patchverwaltung/g) || []).length, 1, "Person nicht doppelt");
  const bare = O.activityItemHtml(row({ href: null, detail: "", actor: "" }), D, now);
  assert.ok(bare.includes("<b>Skript ausgeführt"));
});

test("Leere Zustände: deutsch, mit Zeichen wo es gut ist", () => {
  assert.equal(O.patchEmptyText({ status: "pending", q: "", category: "" }), "✓ Keine ausstehenden Updates.");
  assert.equal(O.patchEmptyText({ status: "failed", q: "", category: "" }), "✓ Keine fehlgeschlagenen Updates.");
  assert.match(O.patchEmptyText({ status: "installed", q: "", category: "", days: null }), /90 Tagen/);
  assert.match(O.patchEmptyText({ status: "installed", q: "", category: "", days: 7 }), /7 Tagen/);
  assert.equal(O.patchEmptyText({ status: "pending", q: "kb", category: "" }), "Kein Update passt zu Suche oder Filter.");
  assert.equal(O.softwareEmptyText({ filter: "vulns", q: "" }), "✓ Keine bekannten Schwachstellen.");
  assert.equal(O.softwareEmptyText({ filter: "all", q: "x" }), "Kein Programm passt zur Suche.");
  // Hat noch nichts gemessen (kein Gerät mit Agent), steht da kein „✓“ (2026-12-23).
  const none = { pending: 0, installed: 0, failed: 0, rejected: 0 };
  assert.match(O.patchEmptyText({ status: "pending", q: "", category: "" }, none), /^Keine Updates gemeldet\. Die Angaben kommen von Geräten mit Agent/);
  assert.equal(O.patchEmptyText({ status: "pending", q: "", category: "" }, { ...none, installed: 12 }), "✓ Keine ausstehenden Updates.");
  assert.match(O.softwareEmptyText({ filter: "vulns", q: "" }, { all: 0, updates: 0, vulns: 0 }), /^Noch kein Softwarebestand/);
  assert.equal(O.softwareEmptyText({ filter: "vulns", q: "" }, { all: 40, updates: 0, vulns: 0 }), "✓ Keine bekannten Schwachstellen.");
  assert.match(O.activityEmptyText({ kind: "all" }), /nichts geschehen/);
  assert.match(O.activityEmptyText({ kind: "alerts" }), /dazu nichts/);
  assert.equal(O.activityEmptyText({ kind: "all", days: null }), "Hier ist noch nichts geschehen.");
});

test("CSV: Semikolon, Anführungszeichen, Formeln entschärft, Spalten je Ebene", () => {
  assert.equal(O.csvCell("a;b"), '"a;b"');
  assert.equal(O.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(O.csvCell("=SUMME(A1)"), "'=SUMME(A1)");
  assert.equal(O.csvCell("@x"), "'@x");
  assert.equal(O.csvCell(null), "");
  const rows = [patch({ title: "Update; mit Semikolon", severity: "Critical", status: "failed", detail: "Zugriff verweigert — Versuch 2" })];
  const g = O.patchCsv(rows, G).split("\r\n");
  assert.equal(g[0], "Update;KB;Kategorie;Schwere;CVSS;Freigabe;Veröffentlicht;Installiert;Gerät;Kunde;Status;Hinweis");
  assert.equal(g[1], '"Update; mit Semikolon";KB5043050;Sicherheitsupdates;kritisch;;Genehmigt;10.09.2026;;PC-1;Muster GmbH;Fehlgeschlagen;Zugriff verweigert — Versuch 2');
  assert.ok(!O.patchCsv(rows, C).split("\r\n")[0].includes("Kunde"));
  assert.ok(!O.patchCsv(rows, D).split("\r\n")[0].includes("Gerät"));
  const sw = O.softwareCsv([{ name: "7-Zip", publisher: "7-Zip", versions: ["23.01"], available: "24.08", updateCount: 1, vulns: 2, cvssMax: 7.8, kev: true, wingetId: "7zip.7zip", deviceCount: 3 }]).split("\r\n");
  assert.equal(sw[0], "Programm;Herausgeber;Versionen;Verfügbar;Geräte mit Update;Schwachstellen;CVSS höchster;wird ausgenutzt;WinGet-ID;Geräte");
  assert.equal(sw[1], "7-Zip;7-Zip;23.01;24.08;1;2;7.8;ja;7zip.7zip;3");
  const pg = O.programCsv([{ deviceName: "PC-1", customerName: "M", version: "1", available: null, vulns: 0, installedAt: "2024-11-15", wingetId: null }], C).split("\r\n");
  assert.equal(pg[0], "Gerät;Version;Verfügbar;Schwachstellen;Installiert am;WinGet-ID");
  assert.equal(pg[1], "PC-1;1;;0;15.11.2024;");
  assert.equal(O.csvName("windows-updates", "Muster & Söhne GmbH", new Date("2026-09-30T10:00:00Z")), "windows-updates-muster-söhne-gmbh-2026-09-30.csv");
  assert.equal(O.csvName("software", "", new Date("2026-09-30T10:00:00Z")), "software-2026-09-30.csv");
});

test("Bedienbausteine sind vollständig: vier Segmente, drei Filter, sieben Arten, Zeiträume", () => {
  assert.deepEqual(O.PATCH_SEGMENTS.map((s) => s[1]), ["Ausstehend", "Installiert", "Fehlgeschlagen", "Abgelehnt"]);
  assert.deepEqual(O.SOFTWARE_FILTERS.map((s) => s[1]), ["Alle", "Update verfügbar", "Mit Schwachstellen"]);
  assert.deepEqual(O.ACTIVITY_KINDS.map((s) => s[1]), ["Alle", "Befehle und Skripte", "Alarme", "Updates", "Gerät", "Änderungen", "Fernsteuerung"]);
  assert.deepEqual(O.ACTIVITY_KINDS.map((s) => s[0]), ["all", "commands", "alerts", "updates", "device", "changes", "remote"], "Schlüssel der API");
  assert.deepEqual(O.ACTIVITY_DAYS.map((d) => d[0]), [1, 7, 30, 90]);
  // Nur über die Karte „Ausgeführte Aktionen“ erreichbar: eigene Arten mit eigenem Segment, solange gewählt.
  assert.deepEqual(O.ACTIVITY_EXTRA_KINDS.map((s) => s[0]), ["scripts", "reboots", "swupdates"]);
  assert.deepEqual(O.ACTIVITY_EXTRA_KINDS.map((s) => s[1]), ["Skripte und Jobs", "Neustarts", "Software-Updates"]);
  assert.equal(O.ACTIVITY_DAYS_ALL[0], null);
});

test("Karte „Ausgeführte Aktionen“ (rmm-fleet-ui.js): jede Zahl führt in die Liste mit genau dieser Menge und diesem Zeitraum", () => {
  const src = read("rmm-fleet-ui.js");
  const i = src.indexOf("function rmmActionsCardHtml(");
  const fn = src.slice(i, src.indexOf("</section>`;", i));
  const link = (label) => new RegExp(`\\["${label}", a\\.\\w+, \`\\$\\{seg\\("(\\w+)"\\)\\}\\?([^\`]*)\`\\]`).exec(fn);
  const expect = { "Windows-Updates installiert": ["patching", "status=installed"], "Software-Updates": ["aktivitaeten", "kind=swupdates"],
    "Skripte und Jobs": ["aktivitaeten", "kind=scripts"], Fernsteuerungen: ["aktivitaeten", "kind=remote"], Neustarts: ["aktivitaeten", "kind=reboots"] };
  for (const [label, [tab, q]] of Object.entries(expect)) {
    const m = link(label);
    assert.ok(m, label);
    assert.equal(m[1], tab, label);
    assert.ok(m[2].startsWith(q), `${label}: ${m[2]}`);
    assert.ok(m[2].includes("days=${a.days || 7}"), `${label}: Zeitraum der Zahl wird mitgegeben`);
  }
  // Der Empfänger versteht jede dieser Adressen.
  assert.equal(O.parseActivityState("kind=swupdates&days=7").kind, "swupdates");
  assert.equal(O.parsePatchState("status=installed&days=7").days, 7);
});

test("Ladeanzeige: aria-busy bleibt nie stehen (Patching, Software, Aktivitäten)", () => {
  const src = read("rmm-overview-ui.js");
  const part = (from, to) => { const a = src.indexOf(from); return src.slice(a, src.indexOf(to, a)); };
  for (const [name, next] of [["ovMountPatching", "let ovCustomerSlug"], ["ovMountSoftware", "// --- Aktivitäten"]]) {
    const p = part(`async function ${name}(`, next);
    assert.ok(/function draw\(\) \{[^]*?setAttribute\("aria-busy", "false"\)/.test(p), `${name}: draw() setzt zurück`);
    assert.ok(/catch \(err\) \{\s*if \(seq !== S\.seq[^]*?setAttribute\("aria-busy", "false"\)/.test(p), `${name}: auch nach einem Fehler`);
  }
  const a = part("async function ovMountActivity(", "// --- Routen");
  assert.ok(a.includes('removeAttribute("aria-busy")'));
  assert.ok(/removeAttribute\("aria-busy"\);\s*\$\("ov-feed"\)\.innerHTML = ovErrorHtml/.test(a), "Aktivitäten: auch nach einem Fehler");
});

// --- Einbindung ----------------------------------------------------------------------------------

test("app.js: Routen der drei Reiter auf RMM- und Kundenebene über die Rahmen-Funktionen", () => {
  const app = require("./test/app-source").appSource();
  for (const [seg, key, fn] of [["patching", "patching", "renderRmmPatching"], ["programme", "programme", "renderRmmProgramme"], ["aktivitaeten", "aktivitaeten", "renderRmmActivity"]]) {
    assert.ok(app.includes(`parts[1] === "${seg}") return dispatchRoute(withRmmTabs("${key}", ${fn}(query)))`), `RMM ${seg}`);
  }
  for (const [seg, fn] of [["patching", "renderCustomerPatching"], ["software", "renderCustomerSoftware"], ["aktivitaeten", "renderCustomerActivity"]]) {
    assert.ok(app.includes(`parts[2] === "${seg}")\n    return dispatchRoute(withCustomerTabs(parts[1], "${seg}", ${fn}(parts[1], query)))`), `Kunde ${seg}`);
  }
  // #/rmm/software bleibt der Softwarekatalog der Konfiguration.
  assert.ok(app.includes('parts[1] === "software") return dispatchRoute(withRmmAdmin("software", renderRmmSoftware(query)'));
});

test("Geräteseite: der Feed ersetzt den Verlauf nur mit rmm.view, sonst bleibt der bisherige", () => {
  const dp = read("device-page-ui.js");
  const i = dp.indexOf("function dpRenderActivity(ctx, body)");
  const fn = dp.slice(i, dp.indexOf("// Reiter „Dokumentation“", i));
  assert.ok(fn.includes("ctx.rmm") && fn.includes('renderDeviceActivity(body.querySelector("#dp-activity-host"), ctx.customerId, ctx.dev, query, dpName(ctx))'));
  assert.ok(fn.includes('new URLSearchParams(location.hash.split("?")[1] || "")'), "Art und Zeitraum aus der Adresse");
  assert.ok(fn.includes("dpFeedHtml(ctx.data.audit, 50)"), "Rückfall ohne Recht");
  assert.ok(fn.includes("Alle Änderungen des Kunden"));
});

test("Geräte-Überblick: die Karte Aktivitäten kommt aus dem Feed (deutsche Texte), ohne rmm.view bleibt der Verlauf ohne Rohcode", () => {
  const dp = read("device-page-ui.js");
  const card = dp.slice(dp.indexOf("function dpActivityCardHtml(ctx)"), dp.indexOf("function dpWireAlerts"));
  assert.ok(card.includes("ctx.rmm && typeof renderDeviceActivityCard") && card.includes('id="dp-activity-card"'), "Feed speist die Karte");
  assert.ok(card.includes("dpFeedHtml(ctx.data.audit, 15)"), "Rückfall ohne Recht");
  const overview = dp.slice(dp.indexOf("function dpRenderOverview("), dp.indexOf("function dpAgentShortcutsHtml"));
  assert.ok(overview.includes('renderDeviceActivityCard(activityCard, ctx.customerId, ctx.dev)'));
  // Der Rückfall zeigt nie „command-created“ oder einen Befehlscode.
  const words = dp.slice(dp.indexOf("// Befehls-Einträge tragen Befehlscode"), dp.indexOf("function dpFeedHtml"));
  // Die Wörter kommen als `label` vom Server (eine Quelle, TX-12): jeder dieser Codes hat dort eine Überschrift.
  const heading = require("./lib/rmm-overview-text").auditActionHeading;
  for (const code of ["command-created", "alert-noted", "alert-ticket", "remote-session"]) assert.notEqual(heading(code), "Geändert", code);
  const detail = new Function(`${words.slice(words.indexOf("function dpFeedDetail"))}; return dpFeedDetail;`)();
  assert.equal(detail({ action: "command-created", detail: 'SERVICE_LIST {"x":1} [check]' }), "");
  assert.equal(detail({ action: "command-created", detail: "RESTART_SERVICE" }), "");
  assert.equal(detail({ action: "updated", detail: "Standort gesetzt: Bauhof" }), "Standort gesetzt: Bauhof", "andere Einträge unverändert");
});

test("Geräteseite: Fernsteuerung im Werkzeuge-Menü nur mit dem Recht zur Fernsteuerung; Statuszeile ohne zweiten Offline-Punkt", () => {
  const dp = read("device-page-ui.js");
  assert.ok(dp.includes('(k !== "fernsteuerung" || can("rmm.remote.desktop"))'));
  const i = dp.indexOf('<span class="dp-contact">');
  const line = dp.slice(i, dp.indexOf("\n", i));
  assert.ok(line.includes('contact.dot === "is-never" || health.st === "st-off" ? ""'), "kein blasser Punkt hinter dem Zustandswort ○ Offline");
});

test("Aktivitäten auf dem Gerät: Adresse der Geräteseite, Art und Zeitraum bleiben in der Adresse", () => {
  assert.equal(O.baseHash("activity", D), "#/kunden/33/geraete/513/aktivitaeten");
  assert.equal(O.baseHash("activity", O.scopeOf(33, "agent-42")), "#/kunden/33/geraete/agent-42/aktivitaeten");
  assert.equal(O.baseHash("activity", C), "#/kunden/33/aktivitaeten", "Kunde unverändert");
  assert.equal(O.baseHash("activity", G), "#/rmm/aktivitaeten");
  const src = read("rmm-overview-ui.js");
  const sync = src.slice(src.indexOf("function ovSyncHash("), src.indexOf("// Alle Einträge eines Feeds"));
  assert.ok(sync.includes('scope.level === "device" && kind !== "activity"'), "nur die Aktivitäten schreiben auf dem Gerät in die Adresse");
  assert.ok(sync.includes("history.replaceState(history.state,"), "gemerkte Scrollposition des Verlaufseintrags bleibt");
  // Rundlauf Gerät: ohne Zeitgrenze ist die Vorgabe, abweichende Auswahl steht in der Adresse.
  assert.equal(O.activityQuery({ kind: "changes", days: null }, null), "kind=changes");
  assert.deepEqual(O.parseActivityState("kind=changes&days=30", null), { kind: "changes", days: 30 });
});

test("CSV der Alarme: Spalten wie die Tabelle, Wörter statt Codes, Formeln entschärft, Knopf holt alle Seiten der Filter", () => {
  const rows = [{ title: "=Laufwerk D: voll", detail: "Check Speicherplatz", severity: "critical", status: "acknowledged", device_name: "PC-1", customer_name: "Muster GmbH",
    opened_at: "2026-09-30T12:05:00.000Z", assignee: "J. Weber", note: "Kunde informiert; Rückruf", ticket_label: "T-1042" }];
  const lines = O.alertCsv(rows).split("\r\n");
  assert.equal(lines[0], "Alarm;Details;Schwere;Status;Gerät;Kunde;Seit;Zuständig;Notiz;Ticket");
  assert.equal(lines[1], "'=Laufwerk D: voll;Check Speicherplatz;Kritisch;bestätigt;PC-1;Muster GmbH;30.09.2026 14:05;J. Weber;\"Kunde informiert; Rückruf\";T-1042");
  assert.equal(O.alertCsv([]), "Alarm;Details;Schwere;Status;Gerät;Kunde;Seit;Zuständig;Notiz;Ticket");
  const wl = read("rmm-worklist-ui.js");
  assert.ok(wl.includes('id="wl-csv"') && wl.includes("window.dokuOverview.alertCsv(rows)"));
  assert.ok(wl.includes("wlApiUrl(wlState.filters, offset, 200)"), "alle Seiten, gleiche Filter");
  assert.ok(wl.includes("function wlApiUrl(f, offset = (f.page - 1) * WL_PAGE, limit = WL_PAGE)"), "Liste selbst unverändert (Seite × 50)");
});

test("CSV der Aktivitäten: Spalten je Ebene, Zeit in Berlin, Stufe als Wort, Formeln entschärft", () => {
  const rows = [
    { at: "2026-09-30T12:05:00.000Z", kind: "commands", level: "ok", title: "=SUMME(A1)", detail: "Erfolg; mit Semikolon", actor: "M. Häberle", deviceName: "PC-1", customerName: "Muster GmbH" },
    { at: "2026-09-30T10:00:00.000Z", kind: "alerts", level: "ok", title: "Alarm behoben: Laufwerk D", detail: "", actor: "", deviceName: "SRV-1", customerName: "Muster GmbH" },
    { at: "2026-09-29T09:00:00.000Z", kind: "changes", level: "info", title: "Gerät „PC-1“ geändert", detail: "@Standort", actor: "A. Weber", deviceName: "PC-1", customerName: "Muster GmbH" },
    { at: "2026-09-29T08:00:00.000Z", kind: "remote", level: "crit", title: "Fernsteuerung abgelehnt", detail: "", actor: "J. Weber", deviceName: "PC-1", customerName: "Muster GmbH" },
  ];
  const g = O.activityCsv(rows, G).split("\r\n");
  assert.equal(g[0], "Zeit;Art;Stufe;Titel;Details;Person;Gerät;Kunde");
  assert.ok(g[1].startsWith("30.09.2026 14:05;Befehle und Skripte;Erfolgreich;'=SUMME(A1);\"Erfolg; mit Semikolon\";M. Häberle;PC-1;Muster GmbH"), g[1]);
  assert.ok(g[2].includes(";Alarme;Behoben;"), "Alarm: Behoben statt Erfolgreich");
  assert.ok(g[3].includes(";Änderungen;;") && g[3].includes(";'@Standort;"), "Information ohne Wort, Formel am Zellanfang entschärft");
  assert.ok(g[4].includes(";Fernsteuerung;Fehler;"));
  assert.equal(O.activityCsv(rows, C).split("\r\n")[0], "Zeit;Art;Stufe;Titel;Details;Person;Gerät", "Kunde: ohne Kundenspalte");
  assert.equal(O.activityCsv(rows, D).split("\r\n")[0], "Zeit;Art;Stufe;Titel;Details;Person", "Gerät: ohne Geräte- und Kundenspalte");
  assert.equal(O.activityCsv([], G), "Zeit;Art;Stufe;Titel;Details;Person;Gerät;Kunde");
  // Extra-Arten der Karte „Ausgeführte Aktionen“ tragen ihren Namen.
  assert.ok(O.activityCsv([{ ...rows[0], kind: "scripts" }], G).includes(";Skripte und Jobs;"));
  // Der Knopf holt alle Seiten über die Marke (nicht nur die angezeigten) und meldet die Obergrenze ohne bekannte Gesamtzahl.
  const src = read("rmm-overview-ui.js");
  assert.ok(src.includes("ovFetchAllActivity((before) => api(O.activityUrl(scope, st, before, 200)))"));
  assert.ok(src.includes('cut === true ? "weitere"'));
  assert.ok(src.includes('id="ov-csv"'));
});

test("index.html: Skript nach device-table-ui.js, alle mit Cache-Kennung", () => {
  const html = read("index.html");
  const at = (name) => html.indexOf(`/${name}?v=`);
  assert.ok(at("rmm-overview-ui.js") > at("device-table-ui.js") && at("device-table-ui.js") > 0);
  assert.ok(at("rmm-overview-ui.js") > at("rmm.js") && at("rmm.js") > at("app.js")); // nach dem ganzen App-Block (app.js … rmm.js)
  // Die Kennung setzt seit 2026-11-18 der Build ein (?v=__BUILD__, Architektur-Review S4) — im
  // Arbeitsbaum steht der Platzhalter, im Image die Build-Kennung. Von Hand wird nichts mehr hochgezählt.
  for (const f of ["app.js", "device-page-ui.js", "styles.css", "rmm-overview-ui.js"]) {
    assert.match(html, new RegExp(`/${f.replace(".", "\\.")}\\?v=[\\w.-]+"`), f);
  }
});

test("Rechte in der Oberfläche: Software braucht rmm.software.read, Patching und Aktivitäten rmm.view", () => {
  const src = read("rmm-overview-ui.js");
  const section = (name) => { const i = src.indexOf(`async function ${name}(`); return src.slice(i, i + 500); };
  assert.match(section("ovMountSoftware"), /can\("rmm\.software\.read"\)/);
  assert.match(section("ovMountPatching"), /can\("rmm\.view"\)/);
  assert.match(section("ovMountActivity"), /can\("rmm\.view"\)/);
  // Ohne Recht wird kein Abruf gemacht: die Prüfung steht vor dem ersten api(...).
  for (const name of ["ovMountSoftware", "ovMountPatching", "ovMountActivity"]) {
    const s = section(name);
    assert.ok(s.indexOf("ovNoAccessHtml") > 0 && (s.indexOf("api(") < 0 || s.indexOf("ovNoAccessHtml") < s.indexOf("api(")), name);
  }
});

test("Konventionen: keine Popups, kein style=, kein onclick, kein Klick-Zuhörer auf Zeilen, Zeilenmenü angemeldet", () => {
  const src = read("rmm-overview-ui.js");
  assert.ok(!/(?<![\w$.])(?:window\.)?(alert|confirm|prompt)\s*\(/.test(src));
  assert.ok(!/\sstyle="/.test(src) && !/\sonclick=/.test(src) && !/tabindex=/.test(src));
  assert.ok(!/\b(row|tr)\.addEventListener\(\s*["']click/.test(src));
  assert.ok(src.includes('stackRowMenu.define("doku-overview-row"'));
  assert.ok(!/\bstyle\./.test(src.replace(/\/\/.*$/gm, "")), "Handy/Desktop: nichts von Hand am Stil");
});

// --- Geräte-Ereignisse (Paket P2 timeline) ---------------------------------------------------------

const devRow = (o = {}) => ({ at: "2026-10-02T08:15:00.000Z", kind: "device", sub: "software.installed", level: "info", title: "Programm installiert: 7-Zip 24.08",
  detail: "Igor Pavlov", actor: "", customerId: 33, customerName: "Muster GmbH", device: "513", deviceName: "PC-1", href: "#/kunden/33/geraete/513", ...o });

test("Geräte-Ereignisse: Zeichen und Wort je Art (+ installiert, − entfernt, ↻ aktualisiert, ⟲ Neustart, ≠ geändert)", () => {
  const now = new Date("2026-10-02T10:00:00Z");
  const want = {
    "software.installed": ["+", "installiert"], "software.removed": ["−", "entfernt"], "software.updated": ["↻", "aktualisiert"],
    "device.rebooted": ["⟲", "Neustart"], "hardware.changed": ["≠", "geändert"], "device.renamed": ["≠", "geändert"],
    "device.ip_changed": ["≠", "geändert"], "user.changed": ["≠", "geändert"], "agent.installed": ["+", "installiert"], "agent.updated": ["↻", "aktualisiert"],
    "unbekannt": ["≠", "geändert"],
  };
  for (const [sub, [glyph, word]] of Object.entries(want)) {
    const h = O.activityItemHtml(devRow({ sub }), G, now);
    assert.ok(h.startsWith('<li class="st-none" data-kind="device"'), sub);
    assert.ok(h.includes(`<span class="feed-glyph" aria-hidden="true">${glyph}</span>`), `${sub}: Zeichen`);
    assert.ok(h.includes(`>${word}</span>`), `${sub}: Wort sichtbar`);
    assert.equal(O.activityLevelWord(devRow({ sub })), word, `${sub}: Wort in der CSV`);
  }
  assert.ok(O.activityCsv([devRow()], G).split("\r\n")[1].includes(";Gerät;installiert;Programm installiert: 7-Zip 24.08;Igor Pavlov;"));
});

test("Geräte-Ereignisse: mehr als 10 Programme derselben Minute und desselben Geräts werden zu einem aufklappbaren Eintrag", () => {
  const now = new Date("2026-10-02T10:00:00Z");
  const many = Array.from({ length: 23 }, (_, i) => devRow({
    at: `2026-10-02T08:15:${String(i).padStart(2, "0")}.000Z`, sub: i < 5 ? "software.installed" : i < 8 ? "software.removed" : "software.updated", title: `Programm ${i}`,
  }));
  const other = devRow({ at: "2026-10-02T08:15:30.000Z", sub: "device.rebooted", title: "Neustart erkannt" });
  const otherDevice = devRow({ device: "514", deviceName: "PC-2", title: "Fremd" });
  const items = O.groupActivityRows([other, ...many.slice(0, 12), otherDevice, ...many.slice(12)]);
  assert.equal(items.length, 3, "Neustart, Gruppe, anderes Gerät");
  assert.equal(items[0].row, other);
  assert.equal(items[1].group, true);
  assert.equal(items[1].rows.length, 23);
  assert.equal(items[2].row, otherDevice);
  const html = O.activityListHtml([other, ...many, otherDevice], D, now);
  assert.equal((html.match(/<details class="feed-group">/g) || []).length, 1);
  assert.ok(html.includes("<b>23 Programme geändert</b>"));
  assert.ok(html.includes("5 installiert · 3 entfernt · 15 aktualisiert"));
  assert.ok(html.includes('data-group="23"') && html.includes('<time datetime="2026-10-02T08:15:00.000Z"'));
  assert.equal((html.match(/data-kind="device"/g) || []).length, 1 + 1 + 23 + 1, "Einträge bleiben in der Gruppe einzeln lesbar");
  // Bis zehn bleiben einzeln; andere Minute bricht die Gruppe.
  assert.ok(O.groupActivityRows(many.slice(0, 10)).every((x) => x.row));
  const split = O.groupActivityRows([...many.slice(0, 6), ...many.slice(6, 12).map((r) => ({ ...r, at: "2026-10-02T08:16:01.000Z" }))]);
  assert.ok(split.every((x) => x.row));
  // Gruppe zeigt Gerät und Kunde je Ebene wie ein Einzeleintrag.
  const g = O.activityListHtml(many, G, now);
  assert.ok(g.includes('<a class="row-sublink" href="#/kunden/33/geraete/513">PC-1</a>') && g.includes(">Muster GmbH</a>"));
  // Eingaben aus der Datenbank nie als Markup.
  const evil = O.activityListHtml(many.map((r) => ({ ...r, deviceName: "<img src=x>" })), G, now);
  assert.ok(!evil.includes("<img"));
});

test("Ladeanzeige und Feed: Liste und Karte zeichnen über activityListHtml (Bündelung auch nach „Mehr laden“)", () => {
  const src = read("rmm-overview-ui.js");
  const mount = src.slice(src.indexOf("async function ovMountActivity("), src.indexOf("// --- Routen (app.js)"));
  assert.ok(mount.includes("O.activityListHtml(S.rows, scope, now())"));
  const card = src.slice(src.indexOf("async function renderDeviceActivityCard("));
  assert.ok(card.includes("O.activityListHtml(data.rows, scope, now)"));
});

test("Geräte-Überblick: Karte „Zuletzt am Gerät“ mit den letzten 5 Geräte-Ereignissen und Link auf Aktivitäten › Gerät", () => {
  const src = read("rmm-overview-ui.js");
  const fn = src.slice(src.indexOf("async function renderDeviceRecentCard("));
  assert.ok(fn.includes('{ kind: "device", days: null }') && fn.includes("limit = 5"));
  assert.ok(fn.includes("data-ov-retry"), "Fehler mit Erneut-Knopf");
  const dp = read("device-page-ui.js");
  const card = dp.slice(dp.indexOf("function dpRecentCardHtml(ctx)"), dp.indexOf("function dpRecentCardHtml(ctx)") + 900);
  assert.ok(card.includes("Zuletzt am Gerät"));
  assert.ok(card.includes('dpHref(ctx, "aktivitaeten")}?kind=device'));
  assert.ok(card.includes('typeof renderDeviceRecentCard !== "function"') && card.includes("!ctx.rmm") && card.includes('ctx.kind !== "device"'), "nur mit rmm.view, an einem Doku-Gerät und mit geladenem Skript");
  const overview = dp.slice(dp.indexOf("function dpRenderOverview("), dp.indexOf("function dpAgentShortcutsHtml"));
  assert.ok(overview.includes("dpRecentCardHtml(ctx)") && overview.includes('renderDeviceRecentCard(recentCard, ctx.customerId, ctx.dev)'));
});

test("Kabel eines Tages werden ein Eintrag: Zahl je Handlung, Schränke, Person; aufgeklappt jedes Kabel", () => {
  const now = new Date("2026-12-23T18:00:00Z");
  const cable = (sub, at, title, detail = "Schrank Verteiler 1", o = {}) => ({ at, kind: "changes", level: "info", sub: `cable.${sub}`, title, detail, actor: "du", customerId: 52, customerName: "Muster GmbH", ...o });
  const other = { at: "2026-12-23T12:00:00Z", kind: "changes", level: "info", title: "Gerät „X“ geändert", detail: "", actor: "du", customerId: 52 };
  const rows = [
    cable("created", "2026-12-23T14:59:00Z", "Kabel gesteckt: B Port 7 ↔ S Port 21"),
    cable("moved", "2026-12-23T14:54:00Z", "Kabel umgesteckt: C Port 1 ↔ S Port 2", "Umgesteckt: C Port 1 → S Port 2 · Schränke Verteiler 1 und Verteiler 2"),
    other,
    cable("deleted", "2026-12-23T11:00:00Z", "Kabel getrennt: A Port 1 ↔ S Port 1", "Schrank Verteiler 1 · über den Assistenten"),
    cable("created", "2026-12-22T11:00:00Z", "Kabel gesteckt: A Port 9 ↔ S Port 9"),
  ];
  const items = O.groupActivityRows(rows);
  assert.equal(items.length, 3, "ein Bündel für heute, der andere Eintrag, das eine Kabel von gestern");
  assert.equal(items[0].rows.length, 3);
  assert.equal(items[2].row, rows[4], "ein einzelnes Kabel bleibt ein gewöhnlicher Eintrag");
  const html = O.activityListHtml(rows, C, now);
  assert.ok(html.includes("<b>3 Kabel: 1 gesteckt, 1 getrennt, 1 umgesteckt</b>"));
  assert.ok(html.includes('<span class="feed-group-meta">Verteiler 1, Verteiler 2 · du</span>'), "Schränke einmal, ohne den Zusatz des Assistenten");
  assert.ok(html.includes("Kabel getrennt: A Port 1 ↔ S Port 1"));
  // Andere Person, anderer Kunde: eigenes Bündel bzw. einzeln.
  assert.ok(O.groupActivityRows([rows[0], { ...rows[1], actor: "Kollege" }]).every((x) => x.row));
  assert.ok(O.groupActivityRows([rows[0], { ...rows[1], customerId: 53 }]).every((x) => x.row));
  // Ein Schrank, dessen Name „ und “ enthält, bleibt ganz; Einträge mit dem alten Zusatz „Schrank EG › B, Port 7 ↔ …“ nennen nur den Schrank am Ende.
  const place = (detail) => O.activityListHtml([1, 2].map((n) => cable("created", "2026-12-23T14:00:00Z", `Kabel gesteckt: B Port ${n} ↔ S Port ${n}`, detail)), C, now);
  assert.ok(place("Schrank Lager und Versand").includes('<span class="feed-group-meta">Lager und Versand · du</span>'));
  assert.ok(place("Schrank EG › B, Port 7 ↔ Schrank EG › Aruba · Schrank EG").includes('<span class="feed-group-meta">EG · du</span>'));
  // limit zählt Einträge nach dem Bündeln.
  assert.equal((O.activityListHtml(rows, C, now, { limit: 1 }).match(/data-group="3"/g) || []).length, 1);
  assert.ok(!O.activityListHtml(rows, C, now, { limit: 1 }).includes("Gerät „X“"));
});

test("Import: dreißig Geräte einer Minute sind ein Eintrag; gemischte Quellen heißen nur „Import“", () => {
  const now = new Date("2026-12-23T18:00:00Z");
  const imp = (n, src, sub = "import.general_device.created") => ({ at: "2026-12-23T11:09:00Z", kind: "changes", level: "info", sub, title: `Gerät „PC-${n}“ angelegt`, detail: src, actor: "du", customerId: 52 });
  const same = O.activityListHtml([1, 2, 3].map((n) => imp(n, "Import via Netzwerk-Scan")), C, now);
  assert.ok(same.includes("<b>3 Geräte angelegt</b>") && same.includes('<span class="feed-group-meta">Import via Netzwerk-Scan · du</span>'));
  const mixed = O.activityListHtml([imp(1, "Import via X (AD)"), imp(2, "Import via X (Drucker)")], C, now);
  assert.ok(mixed.includes('<span class="feed-group-meta">Import · du</span>'));
  assert.ok(O.activityListHtml([imp(1, "Import via X", "import.gibt_es_nicht.updated"), imp(2, "Import via X", "import.gibt_es_nicht.updated")], C, now).includes("<b>2 Einträge geändert</b>"));
  // Das Bündel nennt nicht das Gerät seiner ersten Zeile; im Verlauf eines Geräts bleibt jeder Abgleich ein eigener Eintrag.
  const two = [1, 2].map((n) => ({ ...imp(n, "Import via Netzwerk-Scan"), device: "g17", deviceName: "PC-17" }));
  assert.ok(O.activityListHtml(two, C, now).includes('<span class="feed-group-meta">Import via Netzwerk-Scan · du</span>'));
  assert.ok(!O.activityListHtml(two, D, now).includes("feed-group"));
});

test("Person: „du“ fehlt nicht, nur weil das Detail diese Buchstaben enthält; ein Name im Detail steht nicht doppelt", () => {
  const now = new Date("2026-12-23T18:00:00Z");
  const row = (detail, actor) => ({ at: "2026-12-23T12:00:00Z", kind: "changes", level: "info", title: "Lizenz „X“ geändert", detail, actor, customerId: 52 });
  assert.match(O.activityListHtml([row("Geändert: Produkt", "du")], C, now), /Geändert: Produkt · du<\/p>/);
  assert.doesNotMatch(O.activityListHtml([row("Quelle Patchverwaltung", "Patchverwaltung")], C, now), /Patchverwaltung · Patchverwaltung/);
});
