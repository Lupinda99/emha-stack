// Köderdateien (Paket H4) in der Oberfläche: Karte der Geräteseite (canary-ui.js, reiner Teil) und die
// Felder im Richtlinien-Editor (rmm-tools-ui.js: Ordner je Zeile, Adressen, Prüfung wie Server und Agent).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
globalThis.stackIcon = require("./test/stack-icon-stub.js"); // der Zeichensatz ist im Browser global
const U = require("./public/canary-ui.js");
const policies = require("./rmm/policies");
const canary = require("./lib/canary");

const P = (s) => s.replace(/\//g, String.fromCharCode(92));
const HIT = {
  id: 1, at: "2026-10-02T07:12:01.000Z", receivedAt: "2026-10-02T07:12:02.000Z", event: "modified", eventWord: "geändert",
  file: "!Archiv_Rechnungen_2023.xlsx", path: P("C:/Users/Public/Documents/!Archiv_Rechnungen_2023.xlsx"), newPath: "",
  process: "WINWORD.EXE", pid: 4711, user: "MUSTER\\anna", hits: 2, action: "isolate", isolation: "waiting",
  isolationWord: "Isolierung wartet auf einen zweiten Köder", status: false, detail: "", agentState: "active", incidentId: 7,
};

test("Karte: Zeichen UND Wort je Treffer, Datei, Prozess, Benutzer, Pfad — maskiert", () => {
  const html = U.cardHtml({
    policy: { enabled: true, action: "isolate", text: "an — melden und Gerät isolieren", source: "Richtlinie Kunde Muster <GmbH>" },
    agent: { id: 3, version: "2.8.0", supported: true },
    hits: [HIT, { ...HIT, id: 2, hits: 0, status: true, isolation: "isolated", isolationWord: "isoliert durch Köder", detail: "ERGEBNIS: isoliert" }],
    incident: { id: 7, isolation: "isolated", isolationLabel: "isoliert", isolated_at: "2026-10-02T07:20:00.000Z" },
  });
  assert.match(html, /^<section class="card" id="dp-canary">/);
  assert.match(html, /<h2>Köderdateien<\/h2>/);
  assert.match(html, /<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> an<\/span> — melden und Gerät isolieren \(ab dem zweiten Köder\)/);
  assert.match(html, /Richtlinie Kunde Muster &lt;GmbH&gt;/, "Herkunft maskiert");
  assert.match(html, /<span class="st-text st-crit"><span aria-hidden="true">✕<\/span> Vorfall #7 offen<\/span> — isoliert seit/);
  assert.match(html, /<a href="#\/rmm\/vorfaelle\/7">Vorfall öffnen<\/a>/);
  assert.match(html, /<li class="st-warn">\s*<div class="feed-head"><span class="feed-glyph" aria-hidden="true">!<\/span><b>!Archiv_Rechnungen_2023\.xlsx geändert<\/b><time datetime="2026-10-02T07:12:01\.000Z" title="02\.10\.2026, 09:12">02\.10\., 09:12<\/time>/,
    "kurze Zeit in der schmalen Spalte, die volle im Titel (Berlin)");
  assert.match(html, /<span class="st-text st-warn">Isolierung wartet auf einen zweiten Köder<\/span> — WINWORD\.EXE \(PID 4711\) · Benutzer MUSTER\\anna · 2 Treffer/);
  assert.match(html, /<li class="st-crit">\s*<div class="feed-head"><span class="feed-glyph" aria-hidden="true">✕<\/span><b>Isolierung<\/b>/);
  assert.match(html, /<p>Agent: ERGEBNIS: isoliert<\/p>/);
  const evil = U.cardHtml({ policy: { enabled: true }, hits: [{ ...HIT, file: "<script>x</script>", user: "a\"b", path: "<img>" }] });
  assert.doesNotMatch(evil, /<script>|<img>/);
  assert.match(evil, /&lt;script&gt;/);
});

test("Karte: ohne Köder und ohne Treffer bleibt sie weg; an ohne Treffer sagt „keine Auslösung“; alter Agent sagt es", () => {
  assert.equal(U.cardHtml({ policy: { enabled: false, source: "Werkseinstellung" }, agent: { supported: true }, hits: [], incident: null }), "");
  const quiet = U.cardHtml({ policy: { enabled: true, action: "alert", source: "Globale Einstellungen" }, agent: { version: "2.8.1", supported: true }, hits: [], incident: null });
  assert.match(quiet, /an<\/span> — nur melden/);
  assert.match(quiet, /<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> keine Auslösung<\/span>/);
  const old = U.cardHtml({ policy: { enabled: true, action: "alert", source: "x" }, agent: { version: "2.7.4", supported: false }, hits: [] });
  assert.match(old, /<span class="st-text st-warn"><span aria-hidden="true">!<\/span> Agent 2\.7\.4:<\/span> Köderdateien gibt es erst ab Agent 2\.8/);
  const off = U.cardHtml({ policy: { enabled: false, source: "Werkseinstellung" }, agent: { supported: true }, hits: [HIT] });
  assert.match(off, /<span class="st-text st-none"><span aria-hidden="true">–<\/span> aus<\/span>/, "Treffer zeigen die Karte auch, wenn die Köder inzwischen aus sind");
  assert.match(U.cardHtml(null), /gerade nicht abrufbar/);
});

// Nachbesserung Welle H (Browser-Check Staging, Befund 6): unter „! Agent 2.7.0: Köderdateien gibt es erst ab Agent 2.8“ stand ein
// grünes „✓ keine Auslösung“ – es suggerierte Schutz, den das Gerät nicht hat. Ohne Köder-Fähigkeit steht dort neutral „–“.
test("Karte: Agent vor 2.8 – statt „✓ keine Auslösung“ neutral „– Köder erst ab Agent 2.8“ (kein Schutz vortäuschen)", () => {
  const old = U.cardHtml({ policy: { enabled: true, action: "alert", source: "Richtlinie Kunde Musterbau GmbH" }, agent: { version: "2.7.0", supported: false }, hits: [], incident: null });
  assert.match(old, /<p class="m-0 mt-2 text-sm"><span class="st-text st-none"><span aria-hidden="true">–<\/span> Köder erst ab Agent 2\.8<\/span><\/p>/);
  assert.doesNotMatch(old, /keine Auslösung/);
  // Browser-Check Welle H/I (Hinweis 8): auch die Richtlinienzeile ist dann nicht grün – „an“ ist nur die Einstellung.
  assert.match(old, /<span class="st-text st-none"><span aria-hidden="true">–<\/span> an<\/span> — nur melden/);
  assert.doesNotMatch(old, /st-ok|✓/, "kein grünes Häkchen auf der ganzen Karte");
  assert.doesNotMatch(old, /letzten 30 Tagen<\/span><\/p>/, "kein „in den letzten 30 Tagen“ hinter einer Prüfung, die es nie gab");
  assert.match(old, /Agent 2\.7\.0:<\/span> Köderdateien gibt es erst ab Agent 2\.8/, "der Hinweis darüber bleibt");
  // Version unbekannt (noch kein Heartbeat mit Version): ebenso.
  assert.match(U.cardHtml({ policy: { enabled: true, source: "x" }, agent: { version: "", supported: false }, hits: [] }), /Köder erst ab Agent 2\.8/);
  // Agent ab 2.8: weiter das grüne „keine Auslösung“ – dort wird wirklich überwacht.
  const ok = U.cardHtml({ policy: { enabled: true, action: "alert", source: "x" }, agent: { version: "2.8.0", supported: true }, hits: [], incident: null });
  assert.match(ok, /<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> keine Auslösung<\/span> <span class="muted">in den letzten 30 Tagen<\/span>/);
  assert.doesNotMatch(ok, /Köder erst ab Agent 2\.8/);
  // Mit Treffern (kann nur ein Agent ab 2.8 gemeldet haben) bleibt die Liste, nie die neutrale Zeile.
  const hit = U.cardHtml({ policy: { enabled: true, source: "x" }, agent: { version: "2.7.0", supported: false }, hits: [HIT] });
  assert.match(hit, /<ul class="feed-list mt-2">/);
  assert.doesNotMatch(hit, /Köder erst ab Agent 2\.8/);
  // Ein offener Vorfall ohne Treffer bei altem Agenten: auch hier keine Entwarnung.
  const inc = U.cardHtml({ policy: { enabled: false, source: "x" }, agent: { version: "2.7.0", supported: false }, hits: [], incident: { id: 7, isolation: "none", isolationLabel: "nicht isoliert" } });
  assert.match(inc, /Vorfall #7 offen/);
  assert.match(inc, /Köder erst ab Agent 2\.8/);
  assert.doesNotMatch(inc, /keine Auslösung/);
});

// Editor: rmm-tools-ui.js ist ein klassisches Skript; die reinen Helfer laufen hier in einem eigenen Kontext.
function editor() {
  const ctx = vm.createContext({ stackIcon: require("./test/stack-icon-stub.js"),
    escapeHtml: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    console,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "rmm-tools-ui.js"), "utf8"), ctx, { filename: "rmm-tools-ui.js" });
  return vm.runInContext("({ policyFieldsHtml, policyFieldsCheck, policyInputValue, policyPathOk, POLICY_HOST })", ctx);
}

test("Editor: Gruppe Köderdateien mit Ordnern je Zeile und Adressen; Prüfung im Browser wie auf dem Server", () => {
  const E = editor();
  const settings = JSON.parse(JSON.stringify(policies.SETTINGS));
  const inherited = policies.effectivePolicy([]);
  const html = E.policyFieldsHtml({
    settings,
    current: { canaryEnabled: true, canaryPaths: [P("D:/Daten"), P("%PUBLIC%/Buchhaltung 2024, alt")], canaryAllowHosts: ["proxy.example.test"] },
    inherited: { values: inherited.values, sources: Object.fromEntries(Object.keys(inherited.values).map((k) => [k, null])) },
  });
  assert.match(html, /<legend>Köderdateien<\/legend>/);
  assert.match(html, /<textarea id="pol-canaryPaths" data-key="canaryPaths" data-pathlist rows="3"/);
  assert.ok(html.includes(`>${P("D:/Daten")}\n${P("%PUBLIC%/Buchhaltung 2024, alt")}</textarea>`), "ein Ordner je Zeile, Komma bleibt im Pfad");
  assert.match(html, /<input id="pol-canaryAllowHosts" data-key="canaryAllowHosts" data-list type="text"[^>]*value="proxy\.example\.test"/);
  assert.match(html, /Hostnamen oder IPv4-Adressen, mit Komma getrennt/);
  assert.match(html, /data-show-if="\{&quot;canaryEnabled&quot;:\[true\],&quot;canaryAction&quot;:\[&quot;isolate&quot;\]\}"/);
  assert.match(html, /<option value="&quot;isolate&quot;" >melden und Gerät isolieren<\/option>/);

  assert.deepEqual(Array.from(E.policyInputValue(settings.canaryPaths, { value: ` ${P("D:/Daten")} \r\n\n${P("%PUBLIC%/x, y")}\n` })), [P("D:/Daten"), P("%PUBLIC%/x, y")]);
  assert.deepEqual(Array.from(E.policyInputValue(settings.canaryAllowHosts, { value: "a.example, 10.0.0.1" })), ["a.example", "10.0.0.1"]);

  // Dieselben Regeln wie lib/canary.js (Server) und CanaryConfig (Agent).
  for (const s of ["D:/Daten", "%PUBLIC%/Daten", "%USERPROFILE%", "D:/Daten/", "//srv/x", "D:/*.xlsx", "D:/../x", "Daten", "C:", "%1%/x", "D:/a|b"].map(P)) {
    assert.equal(E.policyPathOk(s), canary.validPath(s) !== null, s);
  }
  for (const h of ["proxy.example.test", "10.0.0.5", "http://x", "a b", "-x.example", "x_y.example"]) {
    assert.equal(E.POLICY_HOST.test(h), canary.normHost(h) !== null, h);
  }

  const root = (inputs) => ({ querySelectorAll: (sel) => inputs.filter((i) => i.matches(sel)) });
  const input = (key, value, kind) => ({ dataset: { key }, value, matches: (sel) => (kind === "path" ? sel.startsWith("textarea[data-pathlist]") : kind === "list" ? sel.startsWith("input[data-list]") : sel.startsWith('input[type="number"]')) });
  const errors = E.policyFieldsCheck(root([
    input("canaryPaths", `${P("D:/Daten")}\n${P("//nas/daten")}`, "path"),
    input("canaryAllowHosts", "proxy.example.test, http://x", "list"),
    input("canaryCount", "7", "number"),
  ]), { settings });
  assert.equal(errors.length, 3);
  assert.match(errors[0], /Bei Auslösung|Köder je Ordner|Zusätzliche Ordner|Beim Isolieren/);
  assert.ok(errors.some((e) => /Zusätzliche Ordner: kein lokaler Ordner/.test(e)));
  assert.ok(errors.some((e) => /Beim Isolieren zusätzlich erreichbar: kein Hostname und keine IPv4-Adresse: http:\/\/x/.test(e)));
  assert.ok(errors.some((e) => /Köder je Ordner: erlaubt sind 1 bis 6/.test(e)));
});
