// shared/settings-index.js gegen die echten Routen-Tabellen der Apps (W1, 2026-11-13).
// Jede Adresse des Einstellungs-Verzeichnisses (settings › Alle Apps, Strg+K) muss eine kanonische Route
// der Ziel-App sein — keine Weiterleitung, kein toter Link. Und umgekehrt: jede Einstellungsseite von
// tickets und jeder Bereich der doku-RMM-Einstellungen steht im Verzeichnis. Benennt eine App eine
// Adresse um oder kommt eine Seite dazu, schlägt dieser Test an.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const idx = require("../../shared/settings-index.js");
const ticketsMap = require("../../tickets/public/work-shell-map.js");
const dokuNav = require("../../doku/public/nav-map.js");

const itemsOf = (slug) => (idx.APPS.find((a) => a.slug === slug) || { items: [] }).items;
const split = (hash) => {
  const [p, q] = String(hash).replace(/^#\/?/, "").split("?");
  return { parts: p.split("/").filter(Boolean), query: new URLSearchParams(q || "") };
};

test("settings: jeder Bereich löst auf sich selbst auf und hat einen Renderer in app.js", () => {
  const app = read("settings/public/app.js");
  const block = /const RENDERERS = \{([\s\S]*?)\};/.exec(app)[1];
  for (const s of idx.SECTIONS) {
    assert.equal(idx.resolve(idx.hashOf(s)).section.id, s.id, s.id);
    const key = s.id.includes("/") ? `"${s.id}"` : s.id;
    assert.ok(new RegExp(`(^|[\\s,{])${key.replace(/[/"]/g, "\\$&")}:`).test(block), `Renderer für ${s.id}`);
  }
  for (const [from, to] of Object.entries(idx.LEGACY_ROUTES)) {
    assert.ok(idx.SECTIONS.some((s) => s.id === to), `#/${from} → #/${to}`);
  }
});

test("tickets: jede Adresse ist eine kanonische Einstellungsadresse (SETTINGS_AREAS), keine Weiterleitung", () => {
  const canonical = new Set(ticketsMap.SETTINGS_KEYS.map((page) => ticketsMap.settingsHref(page)));
  for (const it of itemsOf("tickets")) {
    assert.ok(canonical.has(it.hash), `${it.title}: ${it.hash} ist keine Route von tickets (${[...canonical].join(", ")})`);
    assert.equal(ticketsMap.legacyRedirect(it.hash), null, `${it.hash} wird weitergeleitet`);
  }
});

test("tickets: jede Einstellungsseite steht im Verzeichnis (neue Seite = Eintrag in settings-index.js)", () => {
  const listed = new Set(itemsOf("tickets").map((it) => it.hash));
  for (const page of ticketsMap.SETTINGS_KEYS) {
    const href = ticketsMap.settingsHref(page);
    assert.ok(listed.has(href), `${page} (${href}) fehlt in shared/settings-index.js`);
  }
});

test("doku: jede Adresse wird vom Router in app.js bedient und nicht weitergeleitet", () => {
  const app = read("doku/public/app.js");
  const dokuSettings = read("doku/public/doku-settings-ui.js");
  for (const it of itemsOf("doku")) {
    assert.equal(dokuNav.legacyRedirect(it.hash), null, `${it.hash} wird weitergeleitet`);
    const { parts } = split(it.hash);
    if (parts[0] === "rmm") {
      assert.equal(parts.length, 2, it.hash);
      assert.ok(app.includes(`parts[0] === "rmm" && parts[1] === "${parts[1]}"`), `${it.hash}: keine Route in doku/public/app.js`);
    } else if (parts[0] === "einstellungen") {
      assert.ok(dokuSettings.includes(`key: "${parts[1]}"`), `${it.hash}: keine Dokumentations-Einstellung`);
      assert.ok(app.includes('parts[0] === "einstellungen"'), "Route #/einstellungen");
    } else if (parts[0] === "ausscheiden") {
      assert.ok(app.includes('parts[0] === "ausscheiden"'), `${it.hash}: keine Route`);
    } else {
      assert.fail(`${it.hash}: unbekannter Bereich`);
    }
  }
});

test("doku: jeder Bereich der RMM-Einstellungen (RMM_ADMIN_GROUPS) steht im Verzeichnis und umgekehrt", () => {
  const src = read("doku/public/rmm-admin-ui.js");
  const block = /const RMM_ADMIN_GROUPS = \(\) => \[([\s\S]*?)\n\]\.map/.exec(src)[1];
  const nav = new Set([...block.matchAll(/href: "(#\/rmm\/[^"]+)"/g)].map((m) => m[1]));
  const listed = new Set(itemsOf("doku").map((it) => it.hash).filter((h) => h.startsWith("#/rmm/")));
  assert.ok(nav.size >= 15, `RMM_ADMIN_GROUPS gelesen (${nav.size})`);
  assert.deepEqual([...listed].sort(), [...nav].sort());
});

test("status und go: die Reiter-Adressen existieren", () => {
  const status = read("status/public/app.js");
  const tabs = JSON.parse(/const TABS = (\[[^\]]*\]);/.exec(status)[1]);
  for (const it of itemsOf("status")) assert.ok(tabs.includes(split(it.hash).parts[0]), `status ${it.hash}`);
  const go = read("go/public/app.js");
  for (const it of itemsOf("go")) assert.ok(go.includes(`q === "${split(it.hash).parts[0]}"`), `go ${it.hash}`);
});

test("know: Prüfintervalle stehen im Verzeichnis und sind in know über „Mehr“ erreichbar", () => {
  const it = itemsOf("know").find((x) => /Prüfintervall/.test(x.title));
  assert.ok(it, "Eintrag Prüfintervalle");
  assert.match(read("know/public/index.html"), /id="review-intervals-btn"[^>]*>Prüfintervalle/);
});
