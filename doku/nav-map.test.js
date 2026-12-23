"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CUSTOMER_TABS, CUSTOMER_PAGES, IT_DOKU_SECTIONS, TAB_DROP_ORDER, itDokuTab, visibleCustomerTabs, groupCustomerTabs, tabUnitKey, customerTabHref, legacyRedirect, crossAppTarget, customerIdFromHash, pathToHash, rmmLockTitle } = require("./public/nav-map.js");

test("Kundenreiter: eine Reihe, die Dokumentation vorn (2026-12-23)", () => {
  assert.deepEqual(CUSTOMER_TABS.map((t) => t.key), ["ueberblick", "geraete", "zugaenge", "netzwerk", "standorte", "benutzer", "m365", "lizenzen", "assets", "dokumente",
    "aktivitaeten", "alarme", "patching", "software", "tickets"]);
  assert.ok(!CUSTOMER_TABS.some((t) => t.key === "it-doku"), "kein Reiter, hinter dem eine zweite Reihe liegt");
  // RMM-Einstellungen ist ein Knopf im Kundenkopf, kein Reiter — die Seite bleibt, CUSTOMER_PAGES kennt sie.
  assert.ok(!CUSTOMER_TABS.some((t) => t.key === "rmm"));
  assert.deepEqual(CUSTOMER_PAGES.map((t) => t.key), [...CUSTOMER_TABS.map((t) => t.key), "rmm"]);
});
test("Zähler an den Reitern: Geräte und Alarme", () => {
  assert.deepEqual(CUSTOMER_TABS.filter((t) => t.count).map((t) => [t.key, t.count]), [["geraete", "geraete"], ["alarme", "alarme"]]);
});
// Fix-Runde 1 (I2): Alarme-API verlangt rmm.view (rmm-routes.js) — der Reiter muss dasselbe
// Recht verlangen, sonst zeigt ein Klick ohne das Recht die generische Fehlerkarte statt gar nicht
// erst aufzutauchen.
test("Reiter mit RMM-Daten verlangen das Recht ihrer API, die anderen kein Recht", () => {
  const byKey = Object.fromEntries(CUSTOMER_PAGES.map((t) => [t.key, t.perm || null]));
  assert.equal(byKey.alarme, "rmm.view");
  assert.equal(byKey.rmm, "rmm.view");
  assert.equal(byKey.patching, "rmm.view");
  assert.equal(byKey.aktivitaeten, "rmm.view");
  assert.equal(byKey.software, "rmm.software.read");
  assert.equal(byKey.ueberblick, null);
  assert.equal(byKey.geraete, null);
  for (const k of IT_DOKU_SECTIONS) assert.equal(byKey[k], null, k);
  assert.equal(byKey.tickets, null);
});
test("RMM-Reiter nur, wenn es beim Kunden etwas zu sehen gibt", () => {
  const all = () => true;
  const keys = (o) => visibleCustomerTabs({ can: all, ...o }).map((t) => t.key);
  const rmm = (list) => list.filter((k) => ["alarme", "patching", "software"].includes(k));
  assert.deepEqual(rmm(keys({ counts: { agenten: 0, alarme: 0 } })), [], "ohne Agent keine leeren Reiter");
  assert.deepEqual(rmm(keys({ counts: { agenten: 3, alarme: 0 } })), ["alarme", "patching", "software"]);
  assert.deepEqual(rmm(keys({ counts: { agenten: 0, alarme: 2 } })), ["alarme"], "offene Alarme (SNMP, Datensicherung) gibt es auch ohne Agent");
  // Der offene Reiter steht immer da (Lesezeichen), und ohne Zähler fällt nichts weg.
  assert.deepEqual(rmm(keys({ counts: { agenten: 0, alarme: 0 }, active: "patching" })), ["patching"]);
  assert.deepEqual(rmm(keys({ counts: null })), ["alarme", "patching", "software"]);
  assert.deepEqual(rmm(keys({ counts: { geraete: 2, alarme: 0 } })), ["alarme", "patching", "software"], "älterer Server ohne agenten");
  // Rechte wie bisher.
  const plain = visibleCustomerTabs({ can: () => false, counts: { agenten: 3, alarme: 1 } }).map((t) => t.key);
  assert.deepEqual(plain, ["ueberblick", "geraete", "zugaenge", ...IT_DOKU_SECTIONS, "tickets"]);
});
test("Patching und Software klappen aus einem Reiter auf; steht nur einer da, bleibt er ein gewöhnlicher Reiter", () => {
  const units = groupCustomerTabs(CUSTOMER_TABS).map(tabUnitKey);
  assert.ok(units.includes("group:RMM") && !units.includes("patching") && !units.includes("software"));
  assert.deepEqual(groupCustomerTabs(CUSTOMER_TABS.filter((t) => t.key !== "software")).map(tabUnitKey).filter((k) => /RMM|patching/.test(k)), ["patching"]);
  assert.deepEqual(groupCustomerTabs([]), []);
  // „Weitere ▾“: jeder Reiter außer Überblick und Geräte kann weichen, sonst liefe die Reihe auf schmalen Fenstern über.
  const firm = units.filter((k) => !TAB_DROP_ORDER.includes(k));
  assert.deepEqual(firm, ["ueberblick", "geraete"]);
  assert.equal(new Set(TAB_DROP_ORDER).size, TAB_DROP_ORDER.length);
});
test("itDokuTab: ?tab= der Dokumentation → Reiter, auch mit alten Schlüsseln; sonst Netzwerk", () => {
  const key = (p) => itDokuTab(p).key;
  assert.deepEqual(["network-overview", "racks", "users", "m365", "licenses", "assets", "documents"].map(key), IT_DOKU_SECTIONS);
  assert.deepEqual(["netzwerk", "standorte", "benutzer", "lizenzen", "dokumente"].map(key), ["netzwerk", "standorte", "benutzer", "lizenzen", "dokumente"]);
  assert.equal(key("notes"), "dokumente");
  for (const p of [null, undefined, "", "gibt-es-nicht", "geraete"]) assert.equal(key(p), "netzwerk", String(p));
});
test("customerTabHref", () => {
  assert.equal(customerTabHref(7, "standorte"), "#/kunden/7/it-doku?tab=racks", "die Adressen der Abschnitte sind geblieben");
  assert.equal(customerTabHref(7, "netzwerk", "location=3"), "#/kunden/7/it-doku?tab=network-overview&location=3");
  assert.equal(customerTabHref(7, "ueberblick"), "#/kunden/7");
  assert.equal(customerTabHref(7, "geraete", "filter=probleme"), "#/kunden/7/geraete?filter=probleme");
});
test("alte Kundenadressen", () => {
  assert.equal(legacyRedirect("/kunden/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/kunden/7/geraete-alle"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/kunden/7/alerts"), "/kunden/7/alarme");
  // I6 (Fix-Runde 1): `open=vlan|conn|plan` öffnet den passenden Abschnitt im Netzwerk-Reiter statt
  // nur auf dem Reiter zu landen (Fold blieb vorher zu).
  assert.equal(legacyRedirect("/kunden/7/vlans"), "/kunden/7/it-doku?tab=netzwerk&open=vlan");
  assert.equal(legacyRedirect("/kunden/7/verbindungen"), "/kunden/7/it-doku?tab=netzwerk&open=conn");
  assert.equal(legacyRedirect("/kunden/7/netzwerkplan?location=3"), "/kunden/7/it-doku?tab=netzwerk&open=plan&location=3");
  // Hervorhebung aus der Geräteakte ("Im Netzwerkplan zeigen") bleibt erhalten.
  assert.equal(legacyRedirect("/kunden/7/netzwerkplan?geraet=r4"), "/kunden/7/it-doku?tab=netzwerk&open=plan&geraet=r4");
  assert.equal(legacyRedirect("/kunden/7/assets"), "/kunden/7/it-doku?tab=assets");
  assert.equal(legacyRedirect("/kunden/7/dokumente"), "/kunden/7/it-doku?tab=dokumente");
  assert.equal(legacyRedirect("/kunden/7/geraet/g12"), "/kunden/7/geraete/12");
});
test("alte RMM-Adressen", () => {
  assert.equal(legacyRedirect("/rmm/verwaltung/kunde/7"), "/kunden/7/rmm");
  assert.equal(legacyRedirect("/rmm/verwaltung/kunde/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/rmm/verwaltung"), "/rmm/konfiguration");
  // Live-Check N2: mit Kunde ohne ausdrücklichen Zustand → Kunde › Geräte mit Filter „Alle".
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7"), "/kunden/7/geraete");
  // Welle 2: #/rmm/geraete ist eine eigene Seite (Alle Geräte) — ohne Kunde bleibt die Adresse, wie sie ist.
  assert.equal(legacyRedirect("/rmm/geraete"), null);
  assert.equal(legacyRedirect("/rmm/geraete?zustand=offline&seite=2"), null);
  assert.equal(legacyRedirect("/geraete-alle"), "/rmm/geraete");
  assert.equal(legacyRedirect("/geraete-alle?typ=Server&agent=online"), "/rmm/geraete?typ=Server&agent=online");
  assert.equal(legacyRedirect("/rmm/vorfaelle"), "/rmm/alarme?ansicht=vorfaelle");
});
test("Lagebild-Umschalter → eigene Adressen, Überblick und Glocken-Links bleiben", () => {
  assert.equal(legacyRedirect("/rmm?ansicht=kunden"), "/rmm/kunden");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete"), "/rmm/geraete");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&zustand=critical&seite=2"), "/rmm/geraete?zustand=critical&seite=2");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&typ=Server&standort=Ulm&neustart=1"), "/rmm/geraete?typ=Server&standort=Ulm&neustart=1");
  assert.equal(legacyRedirect("/rmm?ansicht=kunden&liste=inventar"), "/rmm/kunden");
  assert.equal(legacyRedirect("/rmm?ansicht=nichts"), "/rmm");
  assert.equal(legacyRedirect("/rmm"), null);
  assert.equal(legacyRedirect("/rmm?bedenkzeit=12"), null);
  // Mit Kunde bleibt es Kunde › Geräte (nicht die globale Liste) — auch mit einem Filter der Gerätegesundheit.
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&kunde=7&zustand=offline"), "/kunden/7/geraete?filter=probleme");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7&filter=av-fehlt"), "/kunden/7/geraete?filter=av-fehlt");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=abc"), null, "nur eine Zahl gilt als Kunde");
});
test("alte Verwaltungsadressen", () => {
  assert.equal(legacyRedirect("/verwaltung"), "/einstellungen");
  assert.equal(legacyRedirect("/datenpflege"), "/einstellungen");
  assert.equal(legacyRedirect("/verwaltung/asset-typen"), "/einstellungen/asset-typen");
  assert.equal(legacyRedirect("/datenpflege/asset-typen"), "/einstellungen/asset-typen");
  assert.equal(legacyRedirect("/datenpflege/ausscheiden?user=x"), "/ausscheiden?user=x");
  assert.equal(legacyRedirect("/datenpflege/fristen?tage=30"), "/fristen?tage=30");
  assert.equal(legacyRedirect("/datenpflege/fristen?einstellungen=1"), "/einstellungen/fristen");
  assert.equal(legacyRedirect("/datenpflege/verlauf/7?q=a"), "/verlauf/7?q=a");
  assert.equal(legacyRedirect("/datenpflege/vorlagen"), "/einstellungen/vorlagen");
  assert.equal(legacyRedirect("/ablauf?tage=60"), "/fristen?tage=60");
  assert.equal(legacyRedirect("/vorlagen"), "/einstellungen/vorlagen");
  // Papierkorb und Abgleich: nicht mehr in doku, sondern customers (crossAppTarget)
  assert.equal(legacyRedirect("/verwaltung/papierkorb"), null);
  assert.deepEqual(crossAppTarget("#/datenpflege/papierkorb"), { app: "customers", hash: "/papierkorb" });
  assert.deepEqual(crossAppTarget("/verwaltung/abgleich?x=1"), { app: "customers", hash: "/abgleich?x=1" });
  assert.equal(crossAppTarget("/kunden/7"), null);
  assert.equal(legacyRedirect("/verlauf"), null);
});
test("IT-Doku-Abschnitte (Task 4) in fester Reihenfolge", () => {
  const { IT_DOKU_SECTIONS } = require("./public/nav-map.js");
  assert.deepEqual(IT_DOKU_SECTIONS, ["netzwerk", "standorte", "benutzer", "m365", "lizenzen", "assets", "dokumente"]);
});
// Fix-Runde 1 (C1): reine Grundlage für den Beobachter-Schutz in customer-tabs-ui.js.
test("customerIdFromHash", () => {
  assert.equal(customerIdFromHash("#/kunden/7"), "7");
  assert.equal(customerIdFromHash("#/kunden/7/geraete/5?tab=werkzeuge"), "7");
  assert.equal(customerIdFromHash("/kunden/12/dokumente/3"), "12");
  assert.equal(customerIdFromHash("#/kunden"), null);
  assert.equal(customerIdFromHash("#/rmm"), null);
  assert.equal(customerIdFromHash("#/schrank/3"), null);
  assert.equal(customerIdFromHash(""), null);
});
test("unbekannt oder schon neu → null", () => {
  assert.equal(legacyRedirect("/kunden/7/geraete"), null);
  assert.equal(legacyRedirect("/rmm/richtlinien"), null);
  assert.equal(legacyRedirect(""), null);
});

// --- Welle 2 (Navigations-Umbau): neue Ziele, Query-Erhalt (Review M3), Schleifenschutz -----------
test("Welle 2: Agent installieren und Agentenseite landen in RMM-Einstellungen", () => {
  assert.equal(legacyRedirect("/kunden/7?agent=1"), "/kunden/7/rmm?abschnitt=installation");
  assert.equal(legacyRedirect("/kunden/7"), null);
  assert.equal(legacyRedirect("/kunden/7?tab=racks"), null);
  assert.equal(legacyRedirect("/kunden/7/bericht"), "/kunden/7/geraete/bericht");
});
test("Welle 2: Query bleibt erhalten (M3)", () => {
  assert.equal(legacyRedirect("/kunden/7/assets?open=3"), "/kunden/7/it-doku?open=3&tab=assets");
  assert.equal(legacyRedirect("/rmm/verwaltung/kunde/7?x=1"), "/kunden/7/rmm?x=1");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7&zustand=offline"), "/kunden/7/geraete?filter=probleme");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7&zustand="), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/rmm/geraete?zustand=offline"), null);
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&agent=offline"), "/kunden/3/geraete?filter=probleme");
  assert.equal(legacyRedirect("/geraete-alle?agent=offline&neustart=1"), "/rmm/geraete?agent=offline&neustart=1");
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&agent=mit"), "/kunden/3/geraete?filter=agent");
  assert.equal(legacyRedirect("/verwaltung/fristen-erinnerungen"), "/einstellungen/fristen");
  assert.equal(legacyRedirect("/lizenzen-ablauf"), "/fristen?tage=60&art=license");
  assert.equal(legacyRedirect("/vorlagen?x=1"), "/einstellungen/vorlagen?x=1");
  assert.equal(legacyRedirect("/verlauf/7?request=abc"), null);
  assert.equal(legacyRedirect("/ablauf?kunde=7&tage=90"), "/fristen?kunde=7&tage=90");
  assert.equal(legacyRedirect("/rmm/vorfaelle?status=open&kunde=7"), "/kunden/7/alarme?status=open&ansicht=vorfaelle");
});
test("Welle 2: Links aus anderen Apps und Glocke bleiben unverändert (Review Focus 5)", () => {
  for (const h of ["/kunden/7/geraete/5", "/kunden/7/geraete/5/werkzeuge/dienste", "/rmm?bedenkzeit=3", "/rmm/vorfaelle/9", "/kunden/7",
    "/rmm/konfiguration", "/rmm/alarme?ansicht=vorfaelle", "/fristen", "/einstellungen/fristen", "/verlauf/7", "/ausscheiden",
    "/kunden/7/rmm?abschnitt=installation", "/rmm/checks?kunde=7"]) {
    assert.equal(legacyRedirect(h), null, h);
  }
});
test("Schleifenschutz: kein Umleitungsziel wird erneut umgeleitet", () => {
  const samples = ["/kunden/7?agent=1", "/kunden/7/agenten", "/kunden/7/geraete-alle", "/kunden/7/alerts", "/kunden/7/bericht",
    "/kunden/7/vlans", "/kunden/7/verbindungen", "/kunden/7/netzwerkplan?geraet=r4", "/kunden/7/assets", "/kunden/7/dokumente", "/kunden/7/schraenke",
    "/kunden/7/geraet/g12", "/rmm/verwaltung/kunde/7/agenten", "/rmm/verwaltung/kunde/7", "/rmm/verwaltung",
    "/rmm/geraete?kunde=7", "/geraete-alle", "/geraete-alle?kunde=3", "/rmm?ansicht=kunden", "/rmm?ansicht=geraete&zustand=critical", "/rmm/vorfaelle", "/verwaltung",
    "/verwaltung/asset-typen", "/verwaltung/ausscheiden",
    "/verwaltung/fristen-erinnerungen", "/ablauf", "/lizenzen-ablauf", "/vorlagen"];
  for (const s of samples) {
    const to = legacyRedirect(s);
    assert.ok(to, s);
    assert.equal(legacyRedirect(to), null, `${s} → ${to}`);
  }
});

// --- Abschluss-Fixrunde (I1/D3, D1, D2, D7, F1, M5) ------------------------------------------------
test("Abschluss: Agentenseite → Geräte › Mit Agent, Schrankgerät-Akte → Geräteliste", () => {
  assert.equal(legacyRedirect("/kunden/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/rmm/verwaltung/kunde/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/kunden/7/geraet/r4"), "/kunden/7/geraete/r4");
  // Ninja-Umbau (2026-09-30): der Reiter steht jetzt im Pfad — in EINEM Schritt, nicht über ?tab=.
  assert.equal(legacyRedirect("/kunden/7/geraet/g12?tab=werkzeuge"), "/kunden/7/geraete/12/werkzeuge");
});

// --- Geräteseite (Ninja-Umbau Welle 1, 2026-09-30) ---------------------------------------------
test("Geräteseite: alte ?tab=-Links landen auf Reiter und Unterpunkt im Pfad", () => {
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=werkzeuge"), "/kunden/7/geraete/5/werkzeuge");
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=inventar"), "/kunden/7/geraete/5/details/hardware");
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=richtlinie"), "/kunden/7/geraete/5/einstellungen/richtlinie");
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=verlauf"), "/kunden/7/geraete/5/aktivitaeten");
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=doku"), "/kunden/7/geraete/5/doku");
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=ueberblick"), "/kunden/7/geraete/5");
  // Unbekannter Reiter: Überblick; andere Parameter bleiben.
  assert.equal(legacyRedirect("/kunden/7/geraete/5?tab=quatsch&x=1"), "/kunden/7/geraete/5?x=1");
  assert.equal(legacyRedirect("/kunden/7/geraete/agent-9?tab=werkzeuge"), "/kunden/7/geraete/agent-9/werkzeuge");
});
test("Geräteseite: Agent ohne Gerät bleibt agent-<id>, a<id> ist nur ein Alias; Geräteakte mit Reiter in einem Schritt", () => {
  assert.equal(legacyRedirect("/kunden/7/geraete/a12"), "/kunden/7/geraete/agent-12");
  assert.equal(legacyRedirect("/kunden/7/geraete/a12?tab=werkzeuge"), "/kunden/7/geraete/agent-12/werkzeuge");
  assert.equal(legacyRedirect("/kunden/7/geraete/a12/werkzeuge/dienste"), "/kunden/7/geraete/agent-12/werkzeuge/dienste");
  assert.equal(legacyRedirect("/kunden/7/geraet/g12?tab=richtlinie"), "/kunden/7/geraete/12/einstellungen/richtlinie");
  // Routenschlüssel, Schrankgeräte und der Compliance-Bericht bleiben unberührt.
  for (const h of ["/kunden/7/geraete/agent-12", "/kunden/7/geraete/agent-12/werkzeuge/terminal", "/kunden/7/geraete/r4", "/kunden/7/geraete/bericht",
    "/kunden/7/geraete/5/details/leistung", "/kunden/7/geraete/5?filter=probleme", "/kunden/7/geraete?filter=agent&q=pc"]) {
    assert.equal(legacyRedirect(h), null, h);
  }
});
test("Geräteseite: jedes Umleitungsziel wird nicht erneut umgeleitet", () => {
  for (const s of ["/kunden/7/geraete/5?tab=werkzeuge", "/kunden/7/geraete/agent-3?tab=verlauf", "/kunden/7/geraete/a3", "/kunden/7/geraete/a3/details",
    "/kunden/7/geraet/g12?tab=inventar", "/kunden/7/it-doku?tab=general-devices&open=12", "/kunden/7/geraete?ansicht=pflege&open=5"]) {
    const to = legacyRedirect(s);
    assert.ok(to, s);
    assert.equal(legacyRedirect(to), null, `${s} → ${to}`);
  }
});
test("Abschluss D2: verdeckter IT-Doku-Reiter Geräte → Kunde › Geräte", () => {
  assert.equal(legacyRedirect("/kunden/7/it-doku?tab=general-devices"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/kunden/7/it-doku?tab=general-devices&open=12"), "/kunden/7/geraete/12");
  assert.equal(legacyRedirect("/kunden/7/it-doku?tab=users"), null);
  assert.equal(legacyRedirect("/kunden/7/it-doku"), null);
});
test("Abschluss D1/D7: Kundenauswahl in RMM oben → Kunde", () => {
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&kunde=7"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&kunde=7&zustand=offline"), "/kunden/7/geraete?filter=probleme");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&liste=inventar&agent=offline"), "/rmm/geraete?agent=offline");
  assert.equal(legacyRedirect("/rmm/alarme?kunde=7&status=aufgeloest"), "/kunden/7/alarme?status=aufgeloest");
  assert.equal(legacyRedirect("/rmm/vorfaelle?kunde=7&status=open"), "/kunden/7/alarme?status=open&ansicht=vorfaelle");
  assert.equal(legacyRedirect("/rmm?bedenkzeit=3"), null);
  assert.equal(legacyRedirect("/rmm/alarme?status=aufgeloest"), null);
});
test("Abschluss M5: Befund-Filter von „Alle Geräte“ mit Kunde → Probleme", () => {
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&probleme=1"), "/kunden/3/geraete?filter=probleme");
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&neustart=1"), "/kunden/3/geraete?filter=probleme");
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&alarme=1"), "/kunden/3/geraete?filter=probleme");
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&agent=ohne"), "/kunden/3/geraete?filter=ohne");
});
test("Abschluss: Schleifenschutz für die neuen Regeln", () => {
  for (const s of ["/kunden/7/geraet/r4", "/kunden/7/it-doku?tab=general-devices&open=3", "/rmm?kunde=7", "/rmm?liste=inventar",
    "/rmm/alarme?kunde=7", "/rmm/vorfaelle?kunde=7", "/rmm/geraete?kunde=7&zustand=", "/geraete-alle?neustart=1"]) {
    const to = legacyRedirect(s);
    assert.ok(to, s);
    assert.equal(legacyRedirect(to), null, `${s} → ${to}`);
  }
});

// --- Abschluss-Fixrunde 2 -------------------------------------------------------------------------
test("Fixrunde 2: Suchbegriff alter Links landet in Kunde › Geräte (?q=)", () => {
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&q=srv"), "/kunden/3/geraete?q=srv");
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&q=srv&agent=offline"), "/kunden/3/geraete?filter=probleme&q=srv");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7&zustand=&q=pc"), "/kunden/7/geraete?q=pc");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&kunde=7&q=nas"), "/kunden/7/geraete?q=nas");
  assert.equal(legacyRedirect("/kunden/7/agenten?q=pc"), "/kunden/7/geraete?q=pc&filter=agent");
  assert.equal(legacyRedirect("/kunden/7/geraete?q=srv"), null);
});
test("Fixrunde 2: Umschaltung „Pflege“ entfällt", () => {
  assert.equal(legacyRedirect("/kunden/7/geraete?ansicht=pflege"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/kunden/7/geraete?ansicht=pflege&open=12"), "/kunden/7/geraete/12");
  assert.equal(legacyRedirect("/kunden/7/geraete?ansicht=pflege&neu=1&filter=agent"), "/kunden/7/geraete?filter=agent");
  for (const h of ["/kunden/7/geraete?ansicht=pflege", "/kunden/7/geraete?ansicht=pflege&open=12"]) assert.equal(legacyRedirect(legacyRedirect(h)), null, h);
});

// --- Abschluss-Fixrunde 3 -------------------------------------------------------------------------
test("Fixrunde 3: Kunde nur als Zahl (N3), Randfälle der Filterzuordnung (M9)", () => {
  assert.equal(legacyRedirect("/geraete-alle?kunde=abc"), "/rmm/geraete?kunde=abc");
  assert.equal(legacyRedirect("/rmm?ansicht=geraete&kunde=abc"), "/rmm/geraete?kunde=abc");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=abc"), null);
  assert.equal(legacyRedirect("/rmm/alarme?kunde=abc"), null);
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7&zustand=ok"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7&zustand=critical"), "/kunden/7/geraete?filter=probleme");
  assert.equal(legacyRedirect("/geraete-alle?kunde=3&agent=online"), "/kunden/3/geraete?filter=agent");
});

// --- Live-Check 2026-09-29 ------------------------------------------------------------------------
test("Live-Check N2: #/rmm/geraete?kunde= → Kunde › Geräte mit Filter „Alle“", () => {
  assert.equal(legacyRedirect("/rmm/geraete?kunde=33"), "/kunden/33/geraete");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=33&zustand=problems"), "/kunden/33/geraete?filter=probleme");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=33&q=nas"), "/kunden/33/geraete?q=nas");
});
test("Live-Check N3: alte Adresse als echter Pfad wird zum Hash und dann umgeleitet", () => {
  assert.equal(pathToHash("/", ""), null);
  assert.equal(pathToHash("/index.html", ""), null);
  assert.equal(pathToHash("", ""), null);
  // Hash vorhanden: der gilt, der Pfad nicht.
  assert.equal(pathToHash("/vlans", "#/kunden/3"), null);
  assert.equal(pathToHash("/kunden/33/vlans", "#"), "#/kunden/33/vlans");
  assert.equal(pathToHash("/kunden/33/vlans/", ""), "#/kunden/33/vlans");
  const via = (p) => legacyRedirect(pathToHash(p, "").slice(1));
  assert.equal(via("/kunden/33/geraete-alle"), "/kunden/33/geraete");
  assert.equal(via("/kunden/33/alerts"), "/kunden/33/alarme");
  assert.equal(via("/kunden/33/vlans"), "/kunden/33/it-doku?tab=netzwerk&open=vlan");
  assert.equal(via("/kunden/33/verbindungen"), "/kunden/33/it-doku?tab=netzwerk&open=conn");
  assert.equal(via("/kunden/33/netzwerkplan"), "/kunden/33/it-doku?tab=netzwerk&open=plan");
  assert.equal(via("/kunden/33/assets"), "/kunden/33/it-doku?tab=assets");
  assert.equal(via("/kunden/33/dokumente"), "/kunden/33/it-doku?tab=dokumente");
  // Ohne Kunde: kundenübergreifender Ort bzw. Kundenliste statt „Seite nicht gefunden".
  assert.equal(via("/geraete-alle"), "/rmm/geraete");
  assert.equal(via("/alerts"), "/rmm/alarme");
  for (const p of ["/vlans", "/verbindungen", "/netzwerkplan", "/assets", "/dokumente"]) assert.equal(via(p), "/kunden", p);
  // Ziele sind stabil (keine Umleitungsschleife).
  for (const p of ["/alerts", "/vlans"]) assert.equal(legacyRedirect(via(p)), null, p);
});

test("Durchklick K2: die alte Schränke-Adresse führt in den IT-Doku-Reiter Standorte & Schränke", () => {
  assert.equal(legacyRedirect("/kunden/33/schraenke"), "/kunden/33/it-doku?tab=racks");
  assert.equal(legacyRedirect("/kunden/33/it-doku?tab=racks"), null);
});

// Abnahme Welle 2, H6: ohne rmm.view zeigt die Route sofort die Sperrseite — jede RMM-Adresse hat einen Titel, und die Kundenreiter mit
// rmm.view auch; alles andere (Kundenliste, Überblick, Geräteseite, IT-Doku, Software-Reiter) bleibt offen.
test("rmmLockTitle: Titel jeder RMM-Ansicht und der Kundenreiter, die rmm.view verlangen", () => {
  const t = (p) => rmmLockTitle(p.split("/").filter(Boolean));
  assert.equal(t("rmm"), "RMM-Lagebild");
  assert.equal(t("rmm/alarme"), "Alarme");
  assert.equal(t("rmm/vorfaelle/12"), "Vorfälle");
  assert.equal(t("rmm/konfiguration"), "RMM-Einstellungen");
  assert.equal(t("rmm/flags"), "Funktionsschalter und Notaus");
  assert.equal(t("rmm/programme"), "Software");
  assert.equal(t("rmm/irgendwas"), "RMM", "unbekannte RMM-Adresse: trotzdem gesperrt, Titel RMM");
  assert.equal(t("kunden/33/rmm"), "RMM für diesen Kunden");
  assert.equal(t("kunden/33/alarme"), "Alarme");
  assert.equal(t("kunden/33/patching"), "Patching");
  assert.equal(t("kunden/33/aktivitaeten"), "Aktivitäten");
  for (const open of ["kunden", "kunden/33", "kunden/33/geraete", "kunden/33/geraete/511", "kunden/33/it-doku", "kunden/33/tickets", "kunden/33/software", "fristen", "schrank/4", ""]) {
    assert.equal(t(open), null, open || "(leer)");
  }
  assert.equal(rmmLockTitle(undefined), null);
  // Jede Seite unter #/rmm, die app.js kennt, hat einen eigenen Titel (nicht nur den Rückfall).
  const src = require("./test/app-source").appSource();
  const keys = new Set([...src.matchAll(/parts\[0\] === "rmm"[^\n]*?parts\[1\] === "([a-z-]+)"/g)].map((m) => m[1]));
  assert.ok(keys.size >= 15, "die Routen unter #/rmm wurden gefunden");
  for (const k of keys) assert.notEqual(t("rmm/" + k), "RMM", `rmm/${k} hat einen Titel`);
});

// Kunden-Starter (Welle 3): eine Adresse #/kunde-einrichten, mit Entwurf #/kunde-einrichten/<id>.
test("starterRoute: Adresse des Kunden-Starters, Entwurfs-ID nur als positive Zahl", () => {
  const { starterRoute, starterHref } = require("./public/nav-map.js");
  assert.deepEqual(starterRoute(["kunde-einrichten"]), { draftId: null });
  assert.deepEqual(starterRoute(["kunde-einrichten", "12"]), { draftId: 12 });
  assert.equal(starterRoute(["kunde-einrichten", "abc"]), null);
  assert.equal(starterRoute(["kunde-einrichten", "0"]), null);
  assert.equal(starterRoute(["kunde-einrichten", "12", "x"]), null);
  assert.equal(starterRoute(["kunden"]), null);
  assert.equal(starterRoute(undefined), null);
  assert.equal(starterHref(), "#/kunde-einrichten");
  assert.equal(starterHref(7), "#/kunde-einrichten/7");
  assert.equal(starterHref(null, "uebernehmen=abc"), "#/kunde-einrichten?uebernehmen=abc");
});
test("Kunden-Starter: Route in app.js und kein Rechte-Sperrtitel", () => {
  const src = require("./test/app-source").appSource();
  assert.match(src, /parts\[0\] === "kunde-einrichten"/);
  assert.equal(rmmLockTitle(["kunde-einrichten"]), null);
  assert.equal(require("./public/work-shell-map.js").activeNav("#/kunde-einrichten").key, "kunden");
});
