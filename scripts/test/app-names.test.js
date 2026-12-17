// Eine App heißt überall gleich und trägt überall dasselbe Zeichen (Nutzerwunsch 2026-09-25:
// Navigation oben und Dashboard nannten dieselbe App verschieden, mit anderem Symbol).
//
// Die eine Liste der Namen ist APP_NAMES in shared/links.js. Gegen sie geprüft:
//   - Abbild für Servertexte packages/stack-core/app-names.js (appName(slug), TX-07) — muss gleich sein
//   - Kacheln im Dashboard (Name, Favoriten-Beschriftung, Zeichen = stackIcon("app-<slug>") aus shared/icons.js)
//   - Servertabelle der Console (customers/lib/console/modules.js)
//   - Kacheln der Kundenakte (customers/lib/apps.js), Modulgruppen in den Einstellungen
//   - Kopfzeile „Marke / App“ jeder App: data-brand="app" mit dem Namen als Vorgabetext
// Bei Rot den Namen an der abweichenden Stelle angleichen, nicht diese Prüfung.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// links.js im Sandkasten ausführen und window.stack.appNames abgreifen.
function appNames() {
  const sandbox = {
    window: {},
    location: { hostname: "know.example.test" },
    document: { documentElement: { hasAttribute: () => false, dataset: {} }, readyState: "loading", addEventListener() {} },
  };
  vm.runInNewContext(read("shared/links.js"), sandbox);
  return sandbox.window.stack.appNames;
}

// Die Zeichen stehen seit Design-Welle 2 im gemeinsamen Satz shared/icons.js (SY-09), die Shell holt sie dort.
function shellIcons() {
  const paths = require("../../shared/icons.js").paths;
  const icons = {};
  for (const [name, inner] of Object.entries(paths)) if (name.startsWith("app-")) icons[name.slice(4)] = inner;
  return icons;
}

const NAMES = appNames();

test("Dashboard-Kacheln: Name und Zeichen wie in der Shell", () => {
  const icons = shellIcons();
  const cards = read("dashboard/index.html").split('<article class="app-card"').slice(1);
  assert.ok(cards.length >= 15, "Kacheln gefunden");
  for (const card of cards) {
    const slug = card.match(/data-slug="([\w-]+)"/)[1];
    assert.ok(NAMES[slug], `${slug} fehlt in APP_NAMES (shared/links.js)`);
    const name = card.match(/<h3 class="name"[^>]*>([^<]*)<\/h3>/)[1];
    assert.equal(name, NAMES[slug], `Kachel ${slug}`);
    assert.ok(card.includes(`aria-label="${NAMES[slug]} als Favorit speichern"`), `Favoriten-Beschriftung ${slug}`);
    // Das Zeichen kommt zur Laufzeit aus shared/icons.js (dashboard/app.js: stackIcon(data-icon)), keine Kopie im Markup.
    const box = card.match(/<span class="app-icon-box" data-icon="([\w-]+)"><\/span>/);
    assert.ok(box, `Kachel ${slug}: data-icon am Zeichenfeld`);
    assert.equal(box[1], "app-" + slug, `Zeichenname ${slug}`);
    assert.ok(icons[slug], `Zeichen "app-${slug}" in shared/icons.js`);
  }
});

test("Servertabelle, Kundenakte und Einstellungen nennen die Apps wie APP_NAMES", () => {
  const lists = {
    "customers/lib/console/modules.js": read("customers/lib/console/modules.js"),
    "customers/lib/apps.js": read("customers/lib/apps.js"),
    "settings/lib/authentik/modules.js": read("settings/lib/authentik/modules.js"),
  };
  for (const [file, src] of Object.entries(lists)) {
    const rows = [...src.matchAll(/\{ slug: "([\w-]+)", label: "([^"]+)"/g)];
    assert.ok(rows.length > 3, `${file}: Einträge gefunden`);
    for (const [, slug, label] of rows) assert.equal(label, NAMES[slug], `${file}: ${slug}`);
  }
});

test("Kopfzeile jeder App: Name aus APP_NAMES über data-brand=\"app\"", () => {
  const files = fs
    .readdirSync(ROOT)
    .map((d) => path.join(d, "public", "index.html"))
    .filter((f) => fs.existsSync(path.join(ROOT, f)));
  let checked = 0;
  for (const f of files) {
    const html = read(f);
    const crumb = html.match(/<span class="brand">[\s\S]*?<span class="sep">\/<\/span>(<a[^>]*>[^<]*<\/a>)/);
    if (!crumb) continue;
    const slug = html.match(/data-app="([\w-]+)"/)[1];
    assert.match(crumb[1], /data-brand="app"/, `${f}: App-Name in der Kopfzeile ohne data-brand="app"`);
    assert.ok(crumb[1].includes(`>${NAMES[slug]}</a>`), `${f}: Vorgabetext „${NAMES[slug]}“`);
    checked++;
  }
  assert.ok(checked >= 15, `Kopfzeilen geprüft: ${checked}`);
});

// Zentrales Protokoll (settings → Protokoll → Alle Apps): „Stand je App“ und der App-Filter nannten
// das Kundenportal „portal“, weil es in APP_NAMES fehlte. Jede abgeholte Quelle braucht einen Namen.
test("Quellen des zentralen Protokolls haben einen Anzeigenamen (nie der Slug)", () => {
  const src = read("settings/lib/audit-collector.js");
  const slugs = [...src.matchAll(/\{ app: "([\w-]+)" \}/g)].map((m) => m[1]);
  assert.ok(slugs.includes("portal") && slugs.length >= 8, `Quellen gefunden: ${slugs.join(", ")}`);
  for (const slug of [...slugs, "settings"]) {
    assert.ok(NAMES[slug], `${slug}: kein Name in APP_NAMES (shared/links.js)`);
    assert.notEqual(NAMES[slug], slug, `${slug}: Name ist der Slug`);
  }
  assert.equal(NAMES.portal, "Kundenportal");
});

// Design-Welle 3, TX-07: Servertexte nennen Apps über appName() aus @emha/stack-core/app-names. Der Server kann
// shared/links.js nicht lesen; sein Abbild muss Eintrag für Eintrag gleich sein, sonst heißt eine App im Browser
// anders als in Meldungen und Mails.
test("Servertexte: @emha/stack-core/app-names hat genau die Namen aus shared/links.js", () => {
  const core = require("../../packages/stack-core/app-names.js");
  assert.deepEqual({ ...core.APP_NAMES }, { ...NAMES });
  assert.equal(core.appName("tickets"), "Service Desk");
  assert.equal(core.appName("status"), "Monitoring");
  assert.equal(core.appName("gibt-es-nicht"), "gibt-es-nicht", "unbekannt: Kürzel unverändert wie im Browser");
  assert.equal(core.appName(null), "", "null/undefined: leer, nie „undefined“ im Text");
  assert.equal(core.appName(undefined), "");
  assert.ok(Object.isFrozen(core.APP_NAMES));
});

test("Browser: stack.appName(slug) liefert den Anzeigenamen, unbekannt das Kürzel", () => {
  const sandbox = {
    window: {},
    location: { hostname: "know.example.test" },
    document: { documentElement: { hasAttribute: () => false, dataset: {} }, readyState: "loading", addEventListener() {} },
  };
  vm.runInNewContext(read("shared/links.js"), sandbox);
  assert.equal(sandbox.window.stack.appName("emergency"), "Notfallhandbuch");
  assert.equal(sandbox.window.stack.appName("x-y"), "x-y");
  // gleich wie der Server-Helfer (Review W3 shared): null/undefined → "", nie „undefined“ in einer Vorlage
  assert.equal(sandbox.window.stack.appName(null), "");
  assert.equal(sandbox.window.stack.appName(undefined), "");
});
