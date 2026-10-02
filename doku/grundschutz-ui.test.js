"use strict";
// Grundschutz (Paket G2, 2026-10-02): reiner Teil von public/grundschutz-ui.js — Karte der Geräteseite,
// Abschnitt der Kundenakte, Karte des Lagebilds und das Formular „Soll-Vorgaben“ im Richtlinien-Editor.
// Zustand immer als Zeichen UND Wort (✓ erfüllt / ! Abweichung / – unbekannt), Namen maskiert, Handlung
// nur als Übergabe (Link in die Skripte des Geräts) und nur mit Recht.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const U = require("./public/grundschutz-ui.js");
const C = require("./lib/compliance");

const CATALOG = { ruleKinds: C.RULE_KINDS, ruleGroups: C.GROUPS, ruleTemplates: C.TEMPLATES, severityLabels: C.SEVERITY_LABELS, appliesTo: C.APPLIES_TO };
const count = (html, re) => (html.match(re) || []).length;

const DEVICE = {
  agentId: 9, customerId: 7, deviceId: 41, name: "PC-VOGEL", evaluated: true, role: "windows-workstation", roleLabel: "Windows-Arbeitsplatz",
  checkedAt: "2026-10-02T03:45:00.000Z",
  summary: { ok: 2, deviation: 1, unknown: 1, total: 4, percent: 66 },
  items: [
    { ruleId: 1, kind: "forbidden_software", label: "Verbotene Software", text: "Verbotene Software: AnyDesk*", severity: "high", severityLabel: "hoch", agent28: false,
      layer: { scope: "global", label: "Globale Einstellungen" }, state: "deviation", detail: { text: "Gefunden: AnyDesk 8.0.1 <script>" }, since: "2026-09-30T05:45:00.000Z" },
    { ruleId: 2, kind: "patch_backlog_max_days", label: "Windows-Updates eingespielt", text: "Windows-Updates höchstens 30 Tage offen", severity: "medium", severityLabel: "mittel",
      layer: { scope: "customer", label: "Richtlinie Kunde Musterbau", customerId: 7 }, state: "ok", detail: { text: "Kein kritisches oder wichtiges Update länger als 30 Tage offen" }, since: "2026-09-01T05:45:00.000Z" },
    { ruleId: 3, kind: "smb1_disabled", label: "SMBv1 aus", severity: "high", severityLabel: "hoch", agent28: true,
      layer: { scope: "global", label: "Globale Einstellungen" }, state: "unknown", detail: { text: "Liefert der Agent ab Version 2.8.", hint: "agent28" }, since: null },
    { ruleId: 4, kind: "disk_encryption", label: "Systemlaufwerk verschlüsselt", severity: "high", severityLabel: "hoch",
      layer: { scope: "device", label: "Richtlinie Gerät PC-VOGEL", customerId: 7, deviceId: 41 }, state: "ok", detail: { text: "BitLocker auf dem Systemlaufwerk aktiviert" }, since: null },
  ],
};

test("Zustand als Zeichen und Wort; hohe Abweichung rot, sonst gelb", () => {
  assert.equal(U.stateHtml({ state: "ok" }), '<span class="status-ok"><span aria-hidden="true">✓</span> erfüllt</span>');
  assert.equal(U.stateHtml({ state: "deviation", severity: "medium" }), '<span class="status-warn"><span aria-hidden="true">!</span> Abweichung</span>');
  assert.match(U.stateHtml({ state: "deviation", severity: "high" }), /^<span class="status-fail">.*! <\/span>|status-fail.*!.*Abweichung/);
  assert.equal(U.stateHtml({ state: "unknown" }), '<span class="status-unknown"><span aria-hidden="true">–</span> unbekannt</span>');
  assert.match(U.stateHtml({ state: "pending" }), /noch nicht geprüft/);
  assert.equal(U.severityHtml("high"), '<span class="badge badge-danger">Schwere hoch</span>');
  assert.equal(U.severityHtml("low"), '<span class="badge badge-info">Schwere niedrig</span>');
});

test("Geräteseite: Regeln mit Zustand, Befund, seit, Herkunft; Übergabe in die Skripte nur mit Recht", () => {
  const html = U.deviceCardHtml(DEVICE, { canScript: true });
  assert.match(html, /^<section class="card" id="dp-grundschutz">/);
  assert.match(html, /<h2>Grundschutz<\/h2>/);
  assert.match(html, /66&nbsp;% erfüllt/);
  assert.match(html, /✓<\/span> erfüllt <b>2<\/b>/);
  assert.match(html, /!<\/span> Abweichung <b>1<\/b>/);
  assert.match(html, /–<\/span> unbekannt <b>1<\/b>/);
  assert.match(html, /Gefunden: AnyDesk 8\.0\.1 &lt;script&gt;/, "Befund maskiert");
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<li class="st-crit">\s*<div class="feed-head"><span class="feed-glyph" aria-hidden="true">!<\/span><b>Verbotene Software<\/b>/, "Zeichen und Name");
  assert.match(html, /<p><span class="status-fail">Abweichung<\/span> · Schwere hoch — Gefunden/, "Wort zum Zeichen");
  assert.match(html, /<span class="status-ok">erfüllt<\/span>/);
  assert.match(html, /<span class="status-unknown">unbekannt<\/span> — Liefert der Agent ab Version 2\.8\./);
  assert.match(html, /<time datetime="2026-09-30T05:45:00\.000Z">seit 30\.09\.2026<\/time>/);
  assert.match(html, /<a href="#\/rmm\/richtlinien">Globale Einstellungen<\/a>/);
  assert.match(html, /<a href="#\/kunden\/7\/rmm\?abschnitt=richtlinie">Richtlinie Kunde Musterbau<\/a>/);
  assert.match(html, /<a href="#\/kunden\/7\/geraete\/41\/einstellungen\/richtlinie">Richtlinie Gerät PC-VOGEL<\/a>/);
  assert.equal(count(html, /href="#\/kunden\/7\/geraete\/41\/werkzeuge\/skripte"/g), 1, "nur bei der Abweichung");
  assert.match(html, /Liefert der Agent ab Version 2\.8/);
  assert.equal(count(html, /<li class="st-[a-z]+">\s*<div class="feed-head">/g), 4);
  assert.match(html, /<ul class="feed-list mt-2">/, "Verlaufsliste bricht in der schmalen Spalte um");
  assert.ok(html.indexOf("Verbotene Software") < html.indexOf("SMBv1 aus"), "Reihenfolge wie geliefert (Abweichungen zuerst)");
  const noRight = U.deviceCardHtml(DEVICE, { canScript: false });
  assert.doesNotMatch(noRight, /werkzeuge\/skripte/);
});

// Nachbesserung Welle G (Befund 4): zwölf Regeln machten die Karte in der schmalen Spalte ~1500 px hoch. Erfüllte
// Regeln stehen jetzt in einer eingeklappten Gruppe („n erfüllt“, gemeinsame .feed-group), alles andere bleibt sichtbar.
const OPEN_GROUP = /<li class="st-ok"><details class="feed-group"><summary>/;
const outside = (html) => html.replace(/<li class="st-ok"><details class="feed-group">[\s\S]*?<\/details><\/li>/, "");
const inside = (html) => (/<details class="feed-group">([\s\S]*?)<\/details>/.exec(html) || [])[1] || "";

test("Geräteseite: erfüllte Regeln eingeklappt als „n erfüllt“, Abweichung und unbekannt bleiben sichtbar", () => {
  const html = U.deviceCardHtml(DEVICE, { canScript: true });
  assert.match(html, OPEN_GROUP);
  assert.match(html, /<details class="feed-group"><summary><span class="feed-head"><span class="feed-glyph" aria-hidden="true">✓<\/span><b>2 erfüllt<\/b>/, "Zeichen und Wort");
  assert.doesNotMatch(html, /<details[^>]* open/, "eingeklappt");
  const visible = outside(html);
  assert.match(visible, /Verbotene Software/);
  assert.match(visible, /SMBv1 aus/);
  assert.match(visible, /Gefunden: AnyDesk 8\.0\.1/);
  assert.match(visible, /Skript ausführen/, "Übergabe bei der Abweichung bleibt vorn");
  assert.doesNotMatch(visible, /Windows-Updates eingespielt|Systemlaufwerk verschlüsselt/, "erfüllte Regeln nicht in der offenen Liste");
  const folded = inside(html);
  assert.match(folded, /Windows-Updates eingespielt/);
  assert.match(folded, /Systemlaufwerk verschlüsselt/);
  assert.match(folded, /<span class="status-ok">erfüllt<\/span>/, "auch hinter dem Klappen steht das Wort");
  assert.doesNotMatch(folded, /Verbotene Software|SMBv1/);
  assert.equal(count(html, /<details/g), 1, "genau eine Gruppe");
  // Zahlen und Legende bleiben die der ganzen Karte.
  assert.match(html, /66&nbsp;% erfüllt/);
  assert.match(html, /✓<\/span> erfüllt <b>2<\/b>/);
});

test("Geräteseite: noch nicht geprüfte Regeln bleiben sichtbar, nur erfüllte klappen ein", () => {
  const d = { ...DEVICE, items: [
    { ...DEVICE.items[0], state: "pending", detail: { text: "Noch nicht geprüft" }, since: null },
    DEVICE.items[1],
  ] };
  const html = U.deviceCardHtml(d);
  assert.match(outside(html), /Verbotene Software[\s\S]*noch nicht geprüft/);
  assert.match(html, /<b>1 erfüllt<\/b>/);
});

test("Geräteseite: sind alle Regeln erfüllt, steht nur die eingeklappte Gruppe; ohne erfüllte Regel gibt es keine Gruppe", () => {
  const allOk = U.deviceCardHtml({ ...DEVICE, summary: { ok: 2, deviation: 0, unknown: 0, total: 2, percent: 100 }, items: DEVICE.items.filter((it) => it.state === "ok") });
  assert.match(allOk, /<ul class="feed-list mt-2"><li class="st-ok"><details class="feed-group">/);
  assert.match(allOk, /<b>2 erfüllt<\/b>/);
  assert.match(allOk, /100&nbsp;% erfüllt/);
  const noneOk = U.deviceCardHtml({ ...DEVICE, summary: { ok: 0, deviation: 1, unknown: 1, total: 2, percent: 0 }, items: DEVICE.items.filter((it) => it.state !== "ok") });
  assert.doesNotMatch(noneOk, /<details/);
  assert.equal(count(noneOk, /<li class="st-[a-z]+">\s*<div class="feed-head">/g), 2);
  const one = U.deviceCardHtml({ ...DEVICE, items: [DEVICE.items[1]] });
  assert.match(one, /<b>1 erfüllt<\/b>/);
});

test("Geräteseite: zwölf Regeln, davon zehn erfüllt — zwei statt zwölf Zeilen in der offenen Liste", () => {
  const ok = (n) => ({ ...DEVICE.items[1], ruleId: 100 + n, label: `Regel ${n}`, state: "ok" });
  const items = [DEVICE.items[0], DEVICE.items[2], ...Array.from({ length: 10 }, (_, i) => ok(i + 1))];
  const html = U.deviceCardHtml({ ...DEVICE, items, summary: { ok: 10, deviation: 1, unknown: 1, total: 12, percent: 91 } });
  assert.equal(count(outside(html), /<li class="st-[a-z]+">\s*<div class="feed-head">/g), 2, "Abweichung und unbekannt");
  assert.match(html, /<b>10 erfüllt<\/b>/);
  assert.equal(count(inside(html), /<li class="st-ok">\s*<div class="feed-head">/g), 10);
});

test("Geräteseite: Agent ohne Abgleich, ohne Vorgabe, ohne Antwort — jeweils ein Satz statt einer leeren Karte", () => {
  assert.match(U.deviceCardHtml({ evaluated: false, note: "Der Agent wartet auf Freigabe …", items: [] }), /wartet auf Freigabe/);
  assert.match(U.deviceCardHtml({ ...DEVICE, items: [], summary: { ok: 0, deviation: 0, unknown: 0, total: 0, percent: null } }), /gilt keine Soll-Vorgabe/);
  assert.match(U.deviceCardHtml(null), /gerade nicht verfügbar/);
});

const CUSTOMER = {
  customer: { id: 7, name: "Musterbau GmbH" }, customerId: 7, available: true, ok: 40, deviation: 6, unknown: 12, total: 58, percent: 86, high: 2,
  devices: 4, devicesWithDeviation: 2, unknownAgent28: 9, origins: ["Globale Einstellungen", "Richtlinie Kunde Musterbau"], checkedAt: "2026-10-02T03:45:00.000Z",
  rules: [
    { kind: "forbidden_software", label: "Verbotene Software", ok: 3, deviation: 1, unknown: 0, severity: "high", severityLabel: "hoch", texts: ["Verbotene Software: AnyDesk*"], origins: ["Globale Einstellungen"], agent28: false, unknownAgent28: 0 },
    { kind: "smb1_disabled", label: "SMBv1 aus", ok: 0, deviation: 0, unknown: 4, severity: "high", severityLabel: "hoch", texts: ["SMBv1 aus"], origins: ["Globale Einstellungen"], agent28: true, unknownAgent28: 4 },
  ],
  deviations: [
    { agentId: 9, deviceId: 41, name: "PC-VOGEL", kind: "forbidden_software", label: "Verbotene Software", severity: "high", severityLabel: "hoch", since: "2026-09-30T05:45:00.000Z", detail: "Gefunden: AnyDesk 8.0.1" },
    { agentId: 12, deviceId: null, name: "NB-NEU<b>", kind: "patch_backlog_max_days", label: "Windows-Updates eingespielt", severity: "medium", severityLabel: "mittel", since: "2026-09-20T05:45:00.000Z", detail: "1 Update länger als 30 Tage offen" },
  ],
  deviceList: [],
};

test("Kundenakte: Prozentwert, hohe Abweichungen, Tabelle Abweichungen mit Zeilen-Link und Zeilenmenü, Nachweis-PDF", () => {
  const html = U.customerSectionHtml(CUSTOMER, { customerId: 7, canScript: true, canEdit: true });
  assert.match(html, /<h2>Grundschutz<\/h2>/);
  assert.match(html, /<span class="kpi-value">86 %<\/span><span class="kpi-label">Grundschutz<\/span>/);
  assert.match(html, /class="kpi is-danger"><span class="kpi-value">2<\/span><span class="kpi-label">Abweichungen hoch<\/span>/);
  assert.match(html, /<span class="kpi-value">12<\/span><span class="kpi-label">Unbekannt<\/span><span class="kpi-meta">9 ab Agent 2\.8<\/span>/);
  assert.equal(count(html, /<table class="data-table/g), 2, "Abweichungen und Vorgaben");
  assert.equal(count(html, /<caption class="sr-only">/g), 2);
  assert.match(html, /<a class="row-link" href="#\/kunden\/7\/geraete\/41">PC-VOGEL<\/a>/);
  assert.match(html, /<a class="row-link" href="#\/kunden\/7\/geraete\/agent-12">NB-NEU&lt;b&gt;<\/a>/, "Agent ohne Gerät, Name maskiert");
  assert.match(html, /data-row-menu=""/);
  assert.match(html, /href="#\/kunden\/7\/geraete\/41\/werkzeuge\/skripte">Skript ausführen<\/a>/);
  assert.match(html, /<td data-label="Seit">30\.09\.2026<\/td>/);
  assert.match(html, /<a class="btn btn-secondary btn-sm" href="\/api\/rmm\/customers\/7\/grundschutz\.pdf" download>Nachweis als PDF<\/a>/);
  assert.match(html, /data-gs-edit/);
  assert.match(html, /Gilt aus/);
  assert.match(html, /unbekannt zählt nicht/);
  assert.match(html, /4 unbekannt: Liefert der Agent ab Version 2\.8\./, "Hinweis nur, wo wirklich etwas fehlt");
  assert.equal(count(html, /Liefert der Agent ab Version 2\.8/g), 1, "Verbotene Software ohne Hinweis");
  const withMenu = U.customerSectionHtml(CUSTOMER, { customerId: 7, menuButton: (label) => `<button data-x="${label}">⋯</button>` });
  assert.match(withMenu, /<button data-x="Aktionen für PC-VOGEL">⋯<\/button><div data-row-actions hidden>/);
  const readOnly = U.customerSectionHtml(CUSTOMER, { customerId: 7, canScript: false, canEdit: false });
  assert.doesNotMatch(readOnly, /data-gs-edit/);
  assert.doesNotMatch(readOnly, /werkzeuge\/skripte/);
  assert.match(readOnly, /grundschutz\.pdf/, "lesen und nachweisen darf, wer RMM sehen darf");
});

test("Kundenakte ohne Vorgaben: Leerzustand, Festlegen nur mit Schreibrecht; ohne Abweichung ein Satz statt Tabelle", () => {
  const none = U.customerSectionHtml({ ...CUSTOMER, available: false }, { customerId: 7, canEdit: true });
  assert.match(none, /class="empty-state"/);
  assert.match(none, /noch keine Soll-Vorgabe/);
  assert.match(none, /Soll-Vorgaben festlegen …/);
  assert.doesNotMatch(none, /grundschutz\.pdf/);
  assert.doesNotMatch(U.customerSectionHtml({ ...CUSTOMER, available: false }, { customerId: 7, canEdit: false }), /data-gs-edit/);
  const clean = U.customerSectionHtml({ ...CUSTOMER, deviation: 0, high: 0, deviations: [] }, { customerId: 7 });
  assert.match(clean, /✓<\/span> Keine Abweichungen/);
  assert.equal(count(clean, /<table class="data-table/g), 1);
});

test("Lagebild: Abweichungen hoch als Zahl mit Zeichen, Geräte und Kunden, die ältesten mit Link", () => {
  const html = U.overviewCardHtml({ ok: 100, deviation: 9, unknown: 30, total: 139, percent: 91, high: 3, highDevices: 2, highCustomers: 1, devices: 20, customers: 2,
    top: [{ agentId: 9, deviceId: 41, name: "PC-VOGEL", customerId: 7, customerName: "Musterbau GmbH", label: "Verbotene Software", severity: "high", since: "2026-09-30T05:45:00.000Z" }] });
  assert.match(html, /^<section class="card" id="rmm-grundschutz">/);
  assert.match(html, /status-fail.*!.*3 Abweichungen hoch/);
  assert.match(html, /bei 2 Geräten von 1 Kunden/);
  assert.match(html, /91&nbsp;% der geprüften Vorgaben erfüllt/);
  assert.match(html, /<a class="row-link stripe-row-name" href="#\/kunden\/7\/geraete\/41">PC-VOGEL<\/a>/);
  assert.match(html, /Musterbau GmbH · Verbotene Software · seit 30\.09\.2026/);
  const calm = U.overviewCardHtml({ ok: 10, deviation: 0, unknown: 0, total: 10, percent: 100, high: 0, highDevices: 0, highCustomers: 0, devices: 2, customers: 1, top: [] });
  assert.match(calm, /status-ok.*✓.*Keine Abweichung mit Schwere hoch/);
  assert.match(U.overviewCardHtml({ total: 0, top: [] }), /Noch keine Soll-Vorgabe/);
});

// --- Formular „Soll-Vorgaben“ -----------------------------------------------------------------------
test("Vererbung im Formular: genaueste Ebene darüber gewinnt, Wortlaut „geerbt: …“", () => {
  const above = [
    { scope: "global", label: "Globale Einstellungen", rules: [{ kind: "forbidden_software", active: true, severity: "high", config: { patterns: ["AnyDesk*"], applies_to: "all" } }, { kind: "smb1_disabled", active: true, severity: "high", config: {} }] },
    { scope: "customer", label: "Richtlinie Kunde A", rules: [{ kind: "smb1_disabled", active: false, severity: "high", config: {} }] },
  ];
  const inh = U.inheritedRules(above);
  assert.equal(inh.forbidden_software.from, "Globale Einstellungen");
  assert.equal(inh.smb1_disabled.from, "Richtlinie Kunde A");
  assert.equal(U.inheritedText(inh.forbidden_software, CATALOG), "geerbt: an, Schwere hoch (von Globale Einstellungen)");
  assert.equal(U.inheritedText(inh.smb1_disabled, CATALOG), "geerbt: aus (von Richtlinie Kunde A)");
  assert.equal(U.inheritedText(undefined, CATALOG), "geerbt: aus (keine Vorgabe darüber)");
});

test("Formular: je Regelart ein Feldblock (Zustand, Schwere, Gilt für, Einstellungen), Vorlage-Knopf, Hinweis ab Agent 2.8", () => {
  const own = [{ kind: "forbidden_software", active: true, severity: "high", config: { patterns: ["AnyDesk*", "TeamViewer*"], applies_to: "all" } },
    { kind: "min_version", active: false, severity: "medium", config: { items: [{ pattern: "Google Chrome", version: "120" }], applies_to: "all" } }];
  const html = U.rulesFormHtml({ catalog: CATALOG, own, above: [] });
  assert.equal(count(html, /<fieldset class="field-group" data-rule-kind="/g), 15);
  assert.match(html, /<legend>Verbotene Software<\/legend>/);
  assert.match(html, /data-gs-template="grundschutz"[^>]*>Vorlage Grundschutz übernehmen …<\/button>/);
  assert.match(html, /<option value="on" selected>an<\/option>/);
  assert.match(html, /<option value="off" selected>aus<\/option>/, "abgeschaltete eigene Vorgabe");
  assert.match(html, /AnyDesk\*\nTeamViewer\*<\/textarea>/);
  assert.match(html, /Google Chrome = 120<\/textarea>/);
  assert.equal(count(html, /Liefert der Agent ab Version 2\.8/g), 4);
  assert.match(html, /Vollständig ab Agent 2\.8; bis dahin aus der Virenschutz-Überwachung/, "Manipulationsschutz hat heute schon eine Quelle");
  assert.doesNotMatch(html, /data-key=/, "keine Kollision mit den Feldern der Einstellungen");
  assert.doesNotMatch(html, /style=/);
});

test("Formularwerte → Regeln: Listen je Zeile, Versionen „Name = Version“, Zahlen, Prüfung vor dem Speichern", () => {
  assert.deepEqual(U.parseList(" AnyDesk*\n\n TeamViewer* \r\nuTorrent*"), ["AnyDesk*", "TeamViewer*", "uTorrent*"]);
  assert.deepEqual(U.parseVersions("Google Chrome = 120\n7-Zip* =23.1\n"), [{ pattern: "Google Chrome", version: "120" }, { pattern: "7-Zip*", version: "23.1" }]);
  assert.deepEqual(U.ruleFromValues("forbidden_software", { state: "on", severity: "high", applies: "all", list: "AnyDesk*\nRustDesk*" }, CATALOG),
    { active: true, severity: "high", config: { patterns: ["AnyDesk*", "RustDesk*"], applies_to: "all" } });
  assert.deepEqual(U.ruleFromValues("patch_backlog_max_days", { state: "on", severity: "medium", applies: "servers", number: "21" }, CATALOG),
    { active: true, severity: "medium", config: { days: 21, applies_to: "servers" } });
  assert.equal(U.ruleFromValues("smb1_disabled", { state: "", severity: "high", applies: "all" }, CATALOG), null, "leer = geerbt");
  assert.deepEqual(U.checkRuleValues("forbidden_software", { state: "on", list: "" }, CATALOG), ["Verbotene Software: mindestens ein Eintrag."]);
  assert.deepEqual(U.checkRuleValues("patch_backlog_max_days", { state: "on", number: "400" }, CATALOG), ["Windows-Updates eingespielt: erlaubt sind 1 bis 365."]);
  assert.deepEqual(U.checkRuleValues("min_version", { state: "on", list: "Chrome ohne Version" }, CATALOG), ["Mindestversion: je Zeile „Programm = Version“, z. B. Google Chrome = 120."]);
  assert.deepEqual(U.checkRuleValues("forbidden_software", { state: "off", list: "" }, CATALOG), [], "aus darf leer sein");
  assert.deepEqual(U.checkRuleValues("forbidden_software", { state: "on", list: "x".repeat(201) }, CATALOG), ["Verbotene Software: ein Eintrag ist länger als 200 Zeichen."]);
});

test("Kurzfassung der Vorgaben einer Ebene für die Übersicht der Richtlinien", () => {
  assert.equal(U.rulesSummaryText([]), "");
  assert.equal(U.rulesSummaryText([{ active: true }, { active: true }, { active: false }]), "Soll-Vorgaben: 2 an, 1 aus");
  assert.equal(U.rulesSummaryText([{ active: true }]), "Soll-Vorgaben: 1 an");
});
