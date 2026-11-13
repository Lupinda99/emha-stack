"use strict";
// shared/app-shell.js (Befehlspalette/Kürzel, Design-Runde 3): einzelne Funktionen aus der
// Browser-Datei herauslösen und im vm-Kontext prüfen — die Datei selbst ist ein IIFE ohne Exporte.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "app-shell.js"), "utf8");

// Quelltext einer Funktion bzw. Konstante samt passender Klammern.
function extract(name) {
  const fn = SRC.indexOf(`function ${name}(`);
  if (fn >= 0) {
    let i = SRC.indexOf("{", fn), depth = 0;
    for (; i < SRC.length; i++) {
      if (SRC[i] === "{") depth++;
      else if (SRC[i] === "}" && --depth === 0) break;
    }
    return SRC.slice(fn, i + 1);
  }
  const m = new RegExp(`const ${name} = [^\\n]*;`).exec(SRC);
  assert.ok(m, `${name} nicht gefunden`);
  return m[0];
}

function load(names, globals = {}) {
  const ctx = vm.createContext({ ...globals });
  vm.runInContext(names.map(extract).join("\n") + `\nthis.__out = { ${names.filter((n) => SRC.includes(`function ${n}(`)).join(", ")} };`, ctx);
  return ctx.__out;
}

// Minimaler DOM-Ersatz: querySelectorAll liefert nur Knoten, die zum Selektor passen — ein
// `[data-shortcut="new"]` im Selektor verlangt das Attribut, sonst reicht die Klasse btn-primary.
function fakeDocument(nodes) {
  const main = {
    querySelectorAll(sel) {
      return nodes.filter((n) => (sel.includes('[data-shortcut="new"]') ? n.shortcut === "new" : /btn-primary/.test(sel) && n.primary));
    },
  };
  return { querySelector: (s) => (s === "main" ? main : null) };
}
const node = (label, opts) => ({ label, disabled: false, closest: () => null, getClientRects: () => [1], ...opts });

test("Kürzel n / ?neu=1: ein .btn-primary ohne data-shortcut wird NICHT ausgelöst", () => {
  const run = node("Jetzt ausführen", { primary: true });
  const { primaryAction } = load(["SHORTCUT_NEW", "isVisible", "primaryAction"], { document: fakeDocument([run]) });
  assert.equal(primaryAction(), null);
});

test("Kürzel n: der sichtbare Anlegen-Knopf mit data-shortcut=\"new\" wird gewählt", () => {
  const hidden = node("Kunde anlegen", { primary: true, shortcut: "new", getClientRects: () => [] });
  const create = node("Ticket anlegen", { primary: true, shortcut: "new" });
  const { primaryAction } = load(["SHORTCUT_NEW", "isVisible", "primaryAction"], { document: fakeDocument([hidden, create]) });
  assert.equal(primaryAction().label, "Ticket anlegen");
});

test("dedupeCustomers: gleiche Kennung einmal, namensgleicher Treffer ohne Kennung fällt weg", () => {
  const { dedupeCustomers } = load(["customerKey", "dedupeCustomers"]);
  const out = dedupeCustomers([
    { label: "Musterbau GmbH", sub: "", customer: null }, // aus der Dokumentation, ohne Kennung
    { label: "Musterbau GmbH", sub: "K-1001", customer: { id: "a" } },
    { label: "Musterbau GmbH", sub: "K-1001", customer: { id: "a" } },
  ]);
  assert.deepEqual(out.map((r) => r.sub), ["K-1001"]);
});

test("dedupeCustomers: zwei Kunden mit gleichem Namen und verschiedener Kennung bleiben beide", () => {
  const { dedupeCustomers } = load(["customerKey", "dedupeCustomers"]);
  const out = dedupeCustomers([
    { label: "Müller GmbH", sub: "K-1005 · Ulm", customer: { id: "a" } },
    { label: "Müller GmbH", sub: "K-1006 · Berlin", customer: { id: "b" } },
    { label: "Schmidt KG", sub: "", customer: null },
  ]);
  assert.deepEqual(out.map((r) => r.sub), ["K-1005 · Ulm", "K-1006 · Berlin", ""]);
});

// hostLikeQuery (Design-Runde 4, Paket d4-rest): steuert, ob die Palette „Domain prüfen:
// <Eingabe>" anbietet. Dieselbe Prüfung (eigenständig) steht in lookup/public/app.js für ?host= —
// siehe scripts/test/lookup-host-param.test.js.
test("hostLikeQuery: erkennt Domain/IPv4, lehnt Suchtext und Leerzeichen ab", () => {
  const { hostLikeQuery } = load(["HOST_LIKE_RE", "hostLikeQuery"]);
  assert.equal(hostLikeQuery("example.com"), "example.com");
  assert.equal(hostLikeQuery("  example.com  "), "example.com");
  assert.equal(hostLikeQuery("192.168.1.10"), "192.168.1.10");
  assert.equal(hostLikeQuery("mail.sub.example.co.uk"), "mail.sub.example.co.uk");
  assert.equal(hostLikeQuery("ticket anlegen"), "");
  assert.equal(hostLikeQuery("a b.com"), "");
  assert.equal(hostLikeQuery(""), "");
  assert.equal(hostLikeQuery("https://example.com"), "");
});

// dynamicHostAction: der Link trägt &run=1 (Review-Nachbesserung) — NUR die Palette darf den
// Check in lookup automatisch starten, ein weitergereichter Link mit bloßem ?host= nicht (siehe
// lookup/public/app.js, hostAutoRun). nav=null hält moduleAllowed/moduleUrl/moduleLabel im
// statischen Zweig (kein safeUrl/CORE/TOOLBOX nötig); window.stack ahmt nur nach, was moduleLabel
// abfragt.
test("dynamicHostAction: Link zu lookup trägt ?host=<Eingabe>&run=1", () => {
  const { dynamicHostAction } = load(
    ["HOST_LIKE_RE", "hostLikeQuery", "moduleAllowed", "moduleUrl", "moduleLabel", "dynamicHostAction"],
    { nav: null, stack: { url: (slug) => `https://${slug}.emha.app` }, window: { stack: { appNames: {} } } }
  );
  const [entry] = dynamicHostAction("example.com");
  assert.equal(entry.label, "Domain prüfen: example.com");
  assert.equal(entry.url, "https://lookup.emha.app/?host=example.com&run=1");
});

test("dynamicHostAction: kein Treffer, wenn die Eingabe nicht wie ein Host aussieht", () => {
  const { dynamicHostAction } = load(
    ["HOST_LIKE_RE", "hostLikeQuery", "moduleAllowed", "moduleUrl", "moduleLabel", "dynamicHostAction"],
    { nav: null, stack: { url: (slug) => `https://${slug}.emha.app` }, window: { stack: { appNames: {} } } }
  );
  // .length statt deepEqual([]) — das leere Array entsteht im vm-Kontext (anderes Realm), dessen
  // Array.prototype ist nicht dasselbe Objekt wie hier, das lässt deepEqual/deepStrictEqual sonst
  // scheitern, obwohl die Struktur gleich ist.
  assert.equal(dynamicHostAction("ticket anlegen").length, 0);
});

// --- Einstellungen in der Palette (W1-S) ------------------------------------------------------------
test("staticSettingsOptions: „smtp“ und „benutzer“ finden Einstellungs-Ansichten mit Adresse, Gruppe „Einstellungen“ steht vor „Wissen“", () => {
  const idx = require("../../shared/settings-index.js");
  const globals = {
    paletteMode: "all",
    window: { stackSettingsIndex: idx },
    moduleUrl: (slug) => `https://${slug}.emha.app`,
    moduleLabel: (slug) => ({ settings: "Einstellungen", tickets: "Service Desk" })[slug] || slug,
    moduleAllowed: () => true,
  };
  const { staticSettingsOptions } = load(["staticSettingsOptions"], globals);
  const smtp = staticSettingsOptions("smtp");
  assert.equal(smtp[0].label, "Einstellungen › E-Mail");
  assert.equal(smtp[0].url, "https://settings.emha.app/#/email");
  assert.equal(smtp[0].kind, "settings");
  assert.equal(staticSettingsOptions("benutzer")[0].label, "Einstellungen › Benutzer");
  // Kundenmodus der Palette: keine Einstellungen.
  const { staticSettingsOptions: inCustomer } = load(["staticSettingsOptions"], { ...globals, paletteMode: "customer" });
  assert.equal(inCustomer("smtp").length, 0);
  // Reihenfolge der Gruppen und Wort „Apps“ statt „Module“.
  const order = /const GROUP_LABELS = \{([\s\S]*?)\};/.exec(SRC)[1];
  assert.ok(order.indexOf("settings:") > 0 && order.indexOf("settings:") < order.indexOf("knowledge:"), "Einstellungen vor Wissen");
  assert.match(order, /modules: "Apps"/);
});

test("Werkzeugmenü: Profil und Einstellungen sind nicht darunter, Werkzeug-Apps markieren „Werkzeuge“ als aktiv", () => {
  assert.match(SRC, /const ACCOUNT_APPS = \["profile", "settings"\];/);
  assert.match(SRC, /function toolboxEntries\(all\) \{\s*return TOOLBOX\.filter\(\(m\) => moduleAllowed\(m\.slug\) && \(all \|\| ACCOUNT_APPS\.indexOf\(m\.slug\) < 0\)\)/);
  assert.match(SRC, /toolboxBtn\.setAttribute\("aria-current", "page"\)/);
});
