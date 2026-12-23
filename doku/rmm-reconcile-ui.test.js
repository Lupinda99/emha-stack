// RMM › Abgleich, Oberfläche (public/rmm-reconcile-ui.js): der reine Teil ohne DOM — Zustand aus der
// Adresse, drei Reiter, Zeilen mit Wörtern statt Farben, Knöpfe je Recht — und die Einbindung
// (app.js, index.html, Seitenleiste, Sperrtitel, Deep-Link) als Quelltextprüfung. Ohne node_modules.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const U = require("./public/rmm-reconcile-ui.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const fmt = (v) => (v ? `D(${String(v).slice(0, 10)})` : "");

test("Zustand aus der Adresse: Reiter und Kunde, Unbekanntes fällt auf die Vorgabe", () => {
  assert.deepEqual(U.parseState(""), { tab: "agenten", customerId: null });
  assert.deepEqual(U.parseState("reiter=geraete&kunde=7"), { tab: "geraete", customerId: 7 });
  assert.deepEqual(U.parseState(new URLSearchParams("reiter=konflikte")), { tab: "konflikte", customerId: null });
  assert.deepEqual(U.parseState("reiter=kaputt&kunde=abc"), { tab: "agenten", customerId: null });
  assert.equal(U.hrefFor({ tab: "agenten", customerId: null }), "#/rmm/abgleich");
  assert.equal(U.hrefFor({ tab: "geraete", customerId: 7 }), "#/rmm/abgleich?reiter=geraete&kunde=7");
  assert.equal(U.apiPath({ tab: "geraete", customerId: 7 }), "/api/rmm/reconcile?customerId=7");
  assert.equal(U.apiPath({ tab: "agenten", customerId: null }), "/api/rmm/reconcile");
});

test("drei Reiter mit Zahl, der aktive mit aria-current; Kunde bleibt im Link", () => {
  const html = U.tabsHtml({ tab: "geraete", customerId: 7 }, { unlinked: 2, orphaned: 5, conflicts: 0 });
  assert.equal((html.match(/class="tab-btn/g) || []).length, 3);
  for (const w of ["Unverknüpfte Agenten", "Verwaiste Geräte", "Konflikte"]) assert.ok(html.includes(w), w);
  assert.match(html, /href="#\/rmm\/abgleich\?reiter=geraete&amp;kunde=7"[^>]*aria-current="page"/);
  assert.match(html, /Verwaiste Geräte <span class="tab-count">5<\/span>/);
  assert.ok(!/Konflikte <span class="tab-count">/.test(html), "keine Null-Zahl");
});

const AGENT = {
  id: 5, customer_id: 7, customer_name: "Muster GmbH", hostname: "PC-WEBER", os: "Windows 11 Pro", last_contact: "2026-10-01T08:00:00Z",
  newType: "PC",
  suggestions: [
    { deviceId: 12, deviceKey: "g12", name: "PC-Weber", strength: "hoch", reasons: [{ field: "serial", word: "Seriennummer stimmt" }], takenBy: null },
    { deviceId: 13, deviceKey: "g13", name: "PC-Alt", strength: "mittel", reasons: [{ field: "hostname", word: "Hostname stimmt" }], takenBy: { id: 9, hostname: "ALT-01" } },
  ],
};

test("Unverknüpfte Agenten: Vorschlag mit Wort und Stärke; Verknüpfen nur mit Recht und nur bei freiem Gerät", () => {
  const html = U.unlinkedRowsHtml([AGENT], { edit: true, dateTime: fmt });
  assert.match(html, /<a class="row-link" href="#\/kunden\/7\/geraete\/agent-5">PC-WEBER<\/a>/);
  assert.ok(html.includes("Seriennummer stimmt"));
  assert.ok(html.includes("Treffer hoch"));
  assert.ok(html.includes("Treffer mittel"));
  assert.match(html, /data-rc-link="5" data-device-key="g12"/);
  assert.ok(!/data-device-key="g13"/.test(html), "belegtes Gerät ohne Knopf");
  assert.ok(html.includes("belegt von ALT-01"));
  assert.ok(html.includes("data-rc-create=\"5\""), "Gerät aus Agent anlegen im Zeilenmenü");
  assert.ok(html.includes("data-rc-other=\"5\""));
  assert.ok(html.includes("D(2026-10-01)"));
  const ro = U.unlinkedRowsHtml([AGENT], { edit: false, dateTime: fmt });
  assert.ok(!/<button/.test(ro), "nur lesend: keine Knöpfe");
  assert.ok(!/data-row-actions/.test(ro));
  assert.ok(ro.includes("Seriennummer stimmt"), "Wörter bleiben");
});

test("Unverknüpfte Agenten ohne Vorschlag: Wort und direkter Knopf „Gerät aus Agent anlegen“", () => {
  const html = U.unlinkedRowsHtml([{ ...AGENT, suggestions: [] }], { edit: true, dateTime: fmt });
  assert.ok(html.includes("kein Vorschlag"));
  assert.match(html, /<button[^>]*data-rc-create="5"[^>]*>Gerät aus Agent anlegen \(PC\)<\/button>/);
});

const DEVICE = { id: 21, key: "g21", customer_id: 7, customer_name: "Muster GmbH", name: "PC-LAGER", kind: "Arbeitsplatz", location_id: 3, location_name: "Lager", last_seen_at: null };

test("Verwaiste Geräte: Enrollment vorbereiten (Deep-Link, mit Recht direkt die Datei des Standorts), Ausnahme im Zeilenmenü", () => {
  const html = U.orphanRowsHtml([DEVICE], { edit: true, enroll: true, dateTime: fmt });
  assert.match(html, /<a class="row-link" href="#\/kunden\/7\/geraete\/21">PC-LAGER<\/a>/);
  assert.ok(html.includes("Arbeitsplatz"));
  assert.ok(html.includes("– ohne Agent"));
  assert.ok(html.includes('href="#/kunden/7/rmm?abschnitt=installation"'));
  assert.ok(html.includes('href="/api/locations/3/agent-msi"'), "Installationsdatei des Standorts");
  assert.ok(html.includes("data-rc-exempt=\"g21\""));
  const op = U.orphanRowsHtml([{ ...DEVICE, location_id: null }], { edit: true, enroll: false, dateTime: fmt });
  assert.ok(!op.includes("agent-msi"), "ohne Recht „Enrollment verwalten“ kein Download");
  assert.ok(op.includes("Enrollment vorbereiten"));
  const ro = U.orphanRowsHtml([DEVICE], { edit: false, enroll: false, dateTime: fmt });
  assert.ok(!/<button/.test(ro) && !/Enrollment vorbereiten/.test(ro), "nur lesend: Liste ohne Knöpfe");
});

test("Bewusst ohne Agent: Grund und Datum, Aufheben nur mit Recht", () => {
  const row = { ...DEVICE, rmm_exempt_reason: "Messrechner ohne Netz", rmm_exempt_at: "2026-09-30T10:00:00Z" };
  const html = U.exemptRowsHtml([row], { edit: true, dateTime: fmt });
  assert.ok(html.includes("Messrechner ohne Netz"));
  assert.ok(html.includes("bewusst ohne"));
  assert.ok(html.includes("data-rc-unexempt=\"g21\""));
  assert.ok(!U.exemptRowsHtml([row], { edit: false, dateTime: fmt }).includes("<button"));
});

const CONFLICT = {
  agent: { id: 30, customer_id: 7, customer_name: "Muster GmbH", hostname: "SRV-1-NEU", status: "active", os: "Windows Server 2022", ip_address: "10.0.0.9", mac_address: "AA", last_contact: "2026-10-01T07:00:00Z" },
  device: { id: 3, key: "g3", name: "SRV-1", os: "Windows Server 2022", serial: "SN-9", ip_adresse: "10.0.0.5" },
  current: { id: 4, hostname: "SRV-1", status: "active", os: "Windows Server 2022", ip_address: "10.0.0.5", mac_address: "BB", last_contact: "2026-09-01T07:00:00Z" },
  since: "2026-09-30T00:00:00Z",
};

test("Konflikte: beide Seiten nebeneinander, Abweichung als Wort; drei Aktionen je Recht", () => {
  const rows = U.compareRows(CONFLICT, { dateTime: fmt });
  const ip = rows.find((r) => r.label === "IP-Adresse");
  assert.deepEqual([ip.current, ip.incoming, ip.differs], ["10.0.0.5", "10.0.0.9", true]);
  assert.equal(rows.find((r) => r.label === "Betriebssystem").differs, false);
  const html = U.conflictCardHtml(CONFLICT, { edit: true, merge: true, dateTime: fmt });
  assert.ok(html.includes("Bestehend"));
  assert.ok(html.includes("Neu gemeldet"));
  assert.ok(html.includes("≠ abweichend"));
  assert.ok(html.includes("data-rc-keep=\"30\""));
  assert.ok(html.includes("data-rc-move=\"30\""));
  assert.ok(html.includes('href="#/kunden/7/geraete?werkzeug=dubletten"'), "Zusammenführen = vorhandener Weg");
  assert.ok(!U.conflictCardHtml(CONFLICT, { edit: true, merge: false, dateTime: fmt }).includes("werkzeug=dubletten"));
  const ro = U.conflictCardHtml(CONFLICT, { edit: false, merge: false, dateTime: fmt });
  assert.ok(!/<button/.test(ro) && !/werkzeug=dubletten/.test(ro));
  // Ist das Gerät inzwischen frei (bisheriger Agent weg), sagt die Karte es.
  assert.ok(U.conflictCardHtml({ ...CONFLICT, current: null }, { edit: true, merge: false, dateTime: fmt }).includes("inzwischen frei"));
  // Quarantäne: umhängen geht nicht, das steht als Wort da.
  const q = U.conflictCardHtml({ ...CONFLICT, agent: { ...CONFLICT.agent, status: "quarantined" } }, { edit: true, merge: false, dateTime: fmt });
  assert.ok(!q.includes("data-rc-move"));
  assert.ok(q.includes("in Quarantäne"));
});

test("Seite: Kopf mit H1 und Einleitung über den Reitern, Kundenfilter, Abdeckung als Wort, Hinweis ohne Recht", () => {
  const data = {
    unlinked: [AGENT], orphaned: [DEVICE], exempt: [], conflicts: [], freeDevices: {}, counts: { unlinked: 1, orphaned: 1, exempt: 0, conflicts: 0 },
    coverageText: "12/15 Geräte · 3 ohne Agent", customers: [{ id: 7, name: "Muster GmbH" }], rights: { edit: false },
  };
  const html = U.pageHtml({ tab: "agenten", customerId: 7 }, data, { dateTime: fmt });
  assert.match(html, /^<div class="view-header page-head">/);
  assert.match(html, /<nav class="page-crumbs"[^>]*><a href="#\/rmm">RMM<\/a><span aria-hidden="true">›<\/span><span aria-current="page">Agent-Zuordnung<\/span><\/nav>/);
  assert.match(html, /<h1 data-view-title="Unverknüpfte Agenten · Agent-Zuordnung">Agent-Zuordnung<\/h1>/, "Titel je Reiter");
  assert.match(html, /<p class="page-intro">/);
  assert.ok(html.indexOf("view-header") < html.indexOf('class="tabs'), "Reiter direkt unter dem Kopf");
  assert.match(html, /<option value="7" selected>Muster GmbH<\/option>/);
  assert.ok(html.includes("RMM-Abdeckung:</strong> 12/15 Geräte · 3 ohne Agent"));
  assert.ok(html.includes("Nur lesend"));
  assert.ok(!/<button(?![^>]*data-intro-more)/.test(html), "nur „Mehr dazu“ in der Einleitung, keine Aktion");
  const edit = U.pageHtml({ tab: "geraete", customerId: null }, { ...data, coverageText: "", rights: { edit: true, enroll: true } }, { dateTime: fmt });
  assert.ok(!edit.includes("Nur lesend"));
  assert.ok(edit.includes("Enrollment vorbereiten"));
  assert.ok(!edit.includes("RMM-Abdeckung"), "ohne Kunde keine Abdeckungszeile");
});

test("Leerzustände sagen, was fehlt, mit Wort", () => {
  assert.match(U.emptyHtml("agenten"), /empty-state[\s\S]*Alle Agenten sind einem Gerät zugeordnet/);
  assert.match(U.emptyHtml("geraete"), /Jeder Arbeitsplatz, jedes Notebook und jeder Server hat einen Agenten/);
  assert.match(U.emptyHtml("konflikte"), /Keine Konflikte/);
});

test("Einbindung: Route, Skript, Seitenleiste, Sperrtitel, Deep-Link aus dem Kundenstamm", () => {
  assert.match(require("./test/app-source").appSource(), /parts\[1\] === "abgleich"[^\n]*renderRmmReconcile\(query\)/);
  assert.match(read("index.html"), /<script src="\/rmm-reconcile-ui\.js\?v=[^"]+"><\/script>/);
  const html = read("index.html");
  assert.ok(html.indexOf("/rmm-reconcile-ui.js") > html.indexOf("/app.js?"), "nach app.js");
  const M = require("./public/work-shell-map.js");
  assert.ok(M.NAV_ITEMS.some((i) => i.key === "abgleich" && i.href === "#/rmm/abgleich" && i.rmm));
  assert.deepEqual(M.activeNav("#/rmm/abgleich?reiter=geraete"), { key: "abgleich", exact: true });
  const N = require("./public/nav-map.js");
  assert.equal(N.rmmLockTitle(["rmm", "abgleich"]), "Agent-Zuordnung");
  const D = require("./public/deep-link.js");
  assert.equal(D.CUSTOMER_CONTEXT_ROUTES["/rmm/abgleich"](12), "/rmm/abgleich?kunde=12");
  // „Geräte zusammenführen" führt in die vorhandene Doppel-Einträge-Suche der Geräteliste.
  assert.match(read("device-table-ui.js"), /werkzeug"\) === "dubletten"[\s\S]{0,300}dtStartFlow\(renderDuplicatesScreen\)/);
});
