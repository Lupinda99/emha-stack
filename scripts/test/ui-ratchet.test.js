"use strict";
// Sperrklinken-Zähler je App (Playbook Abschnitt 8, Design-Welle 2): Muster, die gemeinsame Bausteine
// ersetzt haben, dürfen je App nicht mehr werden. Erlaubter Stand: fixtures/ui-ratchet/<app>.json.
// Wer bereinigt, senkt den Wert im selben Commit. Bei Rot den Code anpassen, nie den Stand anheben.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./ui-ratchet-lib.js");

const sources = L.loadSources();
const { perApp, perFile } = L.countAll(sources);
const fixtures = L.loadFixtures();

test("Sperrklinken-Zähler je App: kein Zähler über dem erlaubten Stand", (t) => {
  const { ueber, unter } = L.compare(perApp, fixtures);
  for (const u of unter) t.diagnostic(`gesunken — bitte fixtures/ui-ratchet/${u.app}.json „${u.name}“ auf ${u.ist} senken (war ${u.soll})`);
  const msg = ueber
    .map((u) => {
      const where = (perFile[u.name] || []).filter((f) => u.name === "katalog" || f.startsWith(`${u.app}/`)).join("\n      ");
      const hint = u.name === "katalog" ? "Katalog shared/design.html ergänzen bzw. tote Klasse entfernen" : L.CHECKS[u.name].hinweis;
      return `${u.app} · ${u.name}: ${u.ist} statt höchstens ${u.soll} — ${hint}\n      ${where}`;
    })
    .join("\n");
  assert.equal(ueber.length, 0, `Zähler gestiegen:\n${msg}`);
});

test("Sperrklinken-Zähler: jede App mit Fundstellen hat eine Fixture-Datei", () => {
  const fehlend = Object.keys(perApp).filter((app) => !fixtures[app]);
  assert.deepEqual(fehlend, [], "fixtures/ui-ratchet/<app>.json fehlt");
});

// Selbsttest: je Zähler einen Verstoß im Speicher an eine echte Datei hängen und Rot erwarten —
// zeigt, dass jeder Zähler wirklich greift (nichts davon landet im Repo).
for (const [name, chk] of Object.entries(L.CHECKS)) {
  test(`Selbsttest „${name}“: ein eingespielter Verstoß macht den Zähler rot`, () => {
    const datei = [...sources.keys()].find((r) => chk.probe.ext.test(r) && !r.startsWith("shared/") && r.includes("/public/"));
    assert.ok(datei, "keine passende Datei für den Selbsttest");
    const kopie = new Map(sources);
    kopie.set(datei, sources.get(datei) + chk.probe.add);
    const { ueber } = L.compare(L.countAll(kopie).perApp, fixtures);
    const app = datei.split("/")[0];
    assert.ok(ueber.some((u) => u.app === app && u.name === name), `Verstoß in ${datei} nicht erkannt`);
  });
}

test("Selbsttest „katalog“: Klasse ohne Regel im Katalog und neue gemeinsame Klasse ohne Eintrag werden rot", () => {
  const ohneRegel = new Map(sources);
  ohneRegel.set("shared/design.html", sources.get("shared/design.html").replace("</main>", '<span class="gibt-es-nicht-mehr"></span></main>'));
  assert.ok(L.compare(L.countAll(ohneRegel).perApp, fixtures).ueber.some((u) => u.name === "katalog"));

  const neueKlasse = new Map(sources);
  neueKlasse.set("shared/tokens.css", sources.get("shared/tokens.css") + "\n.probe-baustein-xy { gap: 0; }\n");
  const apps = [...new Set([...sources.keys()].filter((r) => /\/public\/.*\.js$/.test(r) && !r.startsWith("shared/")).map((r) => r.split("/")[0]))].slice(0, 2);
  for (const app of apps) {
    const f = [...sources.keys()].find((r) => r.startsWith(`${app}/public/`) && r.endsWith(".js"));
    neueKlasse.set(f, sources.get(f) + '\nel.className = "probe-baustein-xy";\n');
  }
  assert.ok(L.compare(L.countAll(neueKlasse).perApp, fixtures).ueber.some((u) => u.name === "katalog"));
});

test("Zählhilfen: Regeln auf rohe Elemente, Tags mit ${…}", () => {
  assert.equal(L.rawElementRules("table td { x: 1 } .a table { y: 1 } html { z: 1 } @keyframes k { from { o: 0 } } @media (x) { h2 { a: 1 } }"), 2);
  assert.deepEqual(L.openTags('<button class="btn-icon" ${a ? `aria-label="${b}"` : ""}>x', "button"), ['<button class="btn-icon" ${a ? `aria-label="${b}"` : ""}>']);
});
