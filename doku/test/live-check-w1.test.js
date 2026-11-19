"use strict";
// Live-Check nach Welle 1 (2026-09-30, Befunde B1–B15, Teil Geräteseite/Rahmen): Quelltext-Prüfungen,
// kein Browser nötig. Die Oberfläche selbst ist in der Vorschau geprüft (Bericht ninja-fix1). Was
// shared/ betrifft, steht in scripts/test/shared-live-check-w1.test.js (hier im Container kein ../shared).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const page = read("public/device-page-ui.js");
const fnBody = (src, name) => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} fehlt`);
  const next = src.slice(start + 10).search(/\n(async )?function /);
  return src.slice(start, next < 0 ? undefined : start + 10 + next);
};

test("B5: Schnellsymbole öffnen nur den Ort — keine Sitzung, kein Weckruf aus dem Kopf", () => {
  const quick = fnBody(page, "dpQuickHtml");
  assert.doesNotMatch(quick, /<button[^`]*data-dp-remote/);
  assert.doesNotMatch(quick, /id="dp-wake-btn"/);
  assert.match(quick, /<a class="btn-icon" href="\$\{dpHref\(ctx, "details", "netzwerk"\)\}"/);
  assert.doesNotMatch(fnBody(page, "dpWireHead"), /remote\/session|wireDeviceWake/);
  // Geweckt wird mit dem Knopf in Details › Netzwerkadapter.
  assert.match(fnBody(page, "dpRenderDetail"), /id="dp-wake-btn">Jetzt aufwecken<\/button>[\s\S]*wireDeviceWake\(el\.querySelector\("#dp-wake-btn"\)/);
});

test("B1: Stern auch am Schrankgerät (Routenschlüssel r<id>)", () => {
  assert.match(read("public/device-file-ui.js"), /class="fav-star" data-fav="device:\$\{escapeHtml\(customerId\)\}:\$\{escapeHtml\(key\)\}"/);
});

test("B11: „In … überwachen“ nur mit Schreibrecht", () => {
  assert.match(fnBody(page, "dpActionsMenuHtml"), /if \(ip && meState\.canWrite\) items\.push\([^\n]*data-action="monitor"/);
});

test("B12: Werkzeuge mit sofortigem Leseauftrag fragen bei Offline-Agent erst nach", () => {
  const panel = fnBody(page, "dpToolPanel");
  assert.match(panel, /DP_AUTO_RUN_TOOLS\.includes\(toolKey\) && \(contact === "offline" \|\| contact === "never"\)/);
  assert.match(panel, /data-dp-run-anyway/);
});

test("B14: 403/404 einer Route mit Seitenkopf (H1)", () => {
  const app = require("../test/app-source").appSource();
  assert.match(fnBody(app, "routeNoticeHtml"), /<div class="view-header"><div><h1>\$\{title\}<\/h1>/);
  // Seit Runde 3 nennt der Titel die Ansicht („Kein Zugriff auf die Alarme“), weiter über routeNoticeHtml mit H1 (route-notice.test.js prüft den Text).
  assert.match(fnBody(app, "accessOrMissingHtml"), /routeNoticeHtml\(403, `Kein Zugriff auf \$\{escapeHtml\(routeAreaName\(window\.location\.hash\)\)\}`/);
  assert.match(fnBody(app, "noAppAccessHtml"), /routeNoticeHtml\(403, "Kein Zugriff"/);
});

test("B4/B6: Scrollrahmen fangen .sr-only ein, Laufliste wird nie breiter als ihr Rahmen", () => {
  const css = read("public/styles.css");
  assert.match(css, /\.table-scroll \{ overflow-x: auto; position: relative; \}/);
  assert.equal((css.match(/\.table-scroll \{/g) || []).length, 1, "nur eine Regel");
  assert.match(css, /\.run-list \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
});

test("B15: Leiste am Telefon einzeilig (die Schublade prüft scripts/test/shared-live-check-w1.test.js)", () => {
  assert.match(read("public/styles.css"), /@media \(max-width: 640px\) \{\s*\.app-header \.brand \{ flex-wrap: nowrap; \}/);
});
