// page-head.js — der eine Kopf der Arbeitsfläche (Design-Welle 3, DK-02/DK-06).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pageHeadHtml, crumbsHtml } = require("./public/page-head.js");

test("Kopf: page-head mit Pfad, H1, Einleitung und Aktionen", () => {
  const h = pageHeadHtml({ crumbs: [["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], "Checks"], title: "Checks", intro: "Prüfungen.", actions: '<button class="btn btn-primary">Check anlegen</button>' });
  assert.match(h, /^<div class="view-header page-head">/);
  assert.match(h, /<nav class="page-crumbs" aria-label="Pfad"><a href="#\/rmm">RMM<\/a><span aria-hidden="true">›<\/span><a href="#\/rmm\/konfiguration">RMM-Einstellungen<\/a><span aria-hidden="true">›<\/span><span aria-current="page">Checks<\/span><\/nav>/);
  assert.match(h, /<h1>Checks<\/h1>/);
  assert.match(h, /<p class="page-intro">Prüfungen\.<\/p>/);
  assert.match(h, /<div class="page-actions"><button class="btn btn-primary">Check anlegen<\/button><\/div>/);
});

test("Pfad: der letzte Eintrag ist immer die aktuelle Seite, auch mit Ziel; ohne Pfad steht der Titel", () => {
  assert.equal(crumbsHtml([["Kunden", "#/kunden"], ["Alarme", "#/rmm/alarme"]]), '<a href="#/kunden">Kunden</a><span aria-hidden="true">›</span><span aria-current="page">Alarme</span>');
  assert.equal(crumbsHtml([], "Fristen"), '<span aria-current="page">Fristen</span>');
  assert.match(pageHeadHtml({ title: "Fristen" }), /<nav class="page-crumbs" aria-label="Pfad"><span aria-current="page">Fristen<\/span><\/nav>/);
});

test("Texte werden maskiert, Markup (titleHtml, introHtml, actions) bleibt", () => {
  const h = pageHeadHtml({ title: "<b>x</b> & \"y\"", intro: "<i>", crumbs: [["<a>", "#/x?a=1&b=2"], "Z"] });
  assert.ok(h.includes("<h1>&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;</h1>"));
  assert.ok(h.includes('<p class="page-intro">&lt;i&gt;</p>'));
  assert.ok(h.includes('<a href="#/x?a=1&amp;b=2">&lt;a&gt;</a>'));
  const m = pageHeadHtml({ titleHtml: '<span class="icon"></span> Name', introHtml: 'Siehe <a href="#/x">hier</a>', title: "Name" });
  assert.ok(m.includes('<h1><span class="icon"></span> Name</h1>'));
  assert.ok(m.includes('<p class="page-intro">Siehe <a href="#/x">hier</a></p>'));
});

test("data-view-title, Streifen, Symbol, Status und eigene Klassen/Attribute", () => {
  const h = pageHeadHtml({ title: "SRV01", viewTitle: "Alarme · SRV01", stripe: "st-crit", icon: "<svg></svg>", statusHtml: "<span>✕ Offline</span>", cls: "no-print", attrs: 'data-dp-key="1:2"', lineHtml: '<button class="fav-star"></button>' });
  assert.match(h, /^<div class="view-header page-head no-print" data-dp-key="1:2">/);
  assert.match(h, /<h1 data-view-title="Alarme · SRV01">SRV01<\/h1><button class="fav-star"><\/button>/);
  assert.match(h, /<div class="page-title has-stripe st-crit"><span class="page-icon"><svg><\/svg><\/span>/);
  assert.match(h, /<p class="page-status"><span>✕ Offline<\/span><\/p>/);
});

test("ohne Einleitung und Aktionen: kein leerer Absatz, der Aktionsplatz bleibt", () => {
  const h = pageHeadHtml({ title: "Jobs", crumbs: [["RMM", "#/rmm"], "Jobs"] });
  assert.ok(!h.includes("page-intro") && !h.includes("page-status"));
  assert.ok(h.includes('<div class="page-actions"></div>'));
});

test("index.html lädt page-head.js vor app.js", () => {
  const html = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
  const a = html.indexOf("/page-head.js"), b = html.indexOf("/app.js?v=");
  assert.ok(a > 0 && b > a);
});

test("Zusatzoptionen: h1Attrs, actionsId, actionsCls, iconTitle, belowHtml", () => {
  const h = pageHeadHtml({ title: "Rechnung", h1Attrs: 'id="doc-heading"', actionsId: "doc-page-actions", actionsCls: "no-print", icon: "<svg></svg>", iconTitle: "Switch", belowHtml: '<p class="rel">x</p>' });
  assert.match(h, /<h1 id="doc-heading">Rechnung<\/h1>/);
  assert.match(h, /<div class="page-actions no-print" id="doc-page-actions">/);
  assert.match(h, /<span class="page-icon" title="Switch"><svg><\/svg><\/span>/);
  assert.match(h, /<p class="rel">x<\/p>/);
});

test("customerSlotHtml: eingebettete Seite im Kundenrahmen, Titel als Pfad-Ende, Aktionen und Einleitung bleiben übernehmbar", () => {
  const { customerSlotHtml } = require("./public/page-head.js");
  const h = customerSlotHtml({ title: "IT-Doku", introHtml: "Einleitung", actions: '<a class="btn">Drucken</a>' });
  assert.match(h, /class="view-header page-head is-embedded"/);
  assert.match(h, /<span aria-current="page">IT-Doku<\/span>/);
  assert.match(h, /<p class="page-intro">Einleitung<\/p>/);
  assert.match(h, /<a class="btn">Drucken<\/a>/);
});

test("Arbeitsfläche: kein Quelltext schreibt mehr einen eigenen .view-header (Zähler kopf-arbeitsflaeche 0)", () => {
  const dir = path.join(__dirname, "public");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js") && x !== "page-head.js")) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    const hits = src.split(/\r?\n/).filter((l) => /class="[^"]*view-header/.test(l) && !/page-head/.test(l));
    assert.deepEqual(hits.map((l) => l.trim().slice(0, 80)), [], f);
  }
});

test("Software-Reiter haben eigene Adressen: ?ansicht=bestand|schwachstellen, Router reicht die Adresse durch", () => {
  const dev = fs.readFileSync(path.join(__dirname, "public", "rmm-device-ui.js"), "utf8");
  assert.match(dev, /wireTablist\(tabs, [^]*?\{ hash: \{ param: "ansicht", path: "#\/rmm\/software" \} \}\)/);
  assert.match(dev, /data-hash="\$\{k\}"/);
  assert.match(dev, /async function renderRmmSoftware\(query\)/);
  assert.match(fs.readFileSync(path.join(__dirname, "public", "app.js"), "utf8"), /renderRmmSoftware\(query\)/);
});

test("Alarm-Segment: der Fokus bleibt nach dem Klick auf dem aktiven Segment", () => {
  const src = fs.readFileSync(path.join(__dirname, "public", "rmm-worklist-ui.js"), "utf8");
  assert.match(src, /closest\("\[data-alarm-segment\]"\)/);
  assert.match(src, /\.seg-btn\.is-active"\);\s*if \(active\) active\.focus\(/);
});

test("Lange Einleitung: der erste Satz steht da, der Rest hinter „Mehr dazu“; kurze bleiben ganz", () => {
  const { foldIntro } = require("./public/page-head.js");
  const short = "Ein Satz. Noch einer.";
  assert.equal(foldIntro(short), short);
  const long = "Eine Regel reagiert auf ein Ereignis, z. B. einen Alarm, und führt dann <b>Aktionen</b> aus. Je Gerät gilt ein Mindestabstand, je Regel ein Stundendeckel. In einer Wartung läuft nichts, beim Notaus nur noch Regeln ohne Geräte-Aktion.";
  const out = foldIntro(long);
  assert.match(out, /^Eine Regel reagiert auf ein Ereignis, z\. B\. einen Alarm, und führt dann <b>Aktionen<\/b> aus\. <button type="button" class="intro-more" data-intro-more aria-expanded="false">Mehr dazu<\/button><span class="intro-rest" hidden> Je Gerät/);
  assert.equal(out.replace(/ <button[\s\S]*?<\/button><span class="intro-rest" hidden>/, "").replace(/<\/span>$/, ""), long, "nichts geht verloren");
  // Nie mitten in einem Element teilen, nie für einen Halbsatz.
  const nested = `<b>Alles gehört zusammen. ${"Wort ".repeat(40)}</b>`;
  assert.equal(foldIntro(nested), nested.trim());
  const tail = `${"Wort ".repeat(40)}Ende. Kurz.`;
  assert.equal(foldIntro(tail), tail);
  assert.ok(pageHeadHtml({ title: "T", introHtml: long }).includes("data-intro-more"));
});
